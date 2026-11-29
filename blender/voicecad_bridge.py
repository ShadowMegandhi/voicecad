# VoiceCAD Bridge — Blender add-on.
#
# Mirrors the VoiceCAD scene into Blender, live. VoiceCAD stays the source of truth (voice
# commands, validation, PrecisionGuard confirmation, undo); Blender is the modelling kernel
# and viewport: real meshes, non-destructive Boolean modifiers for holes, the Suzanne monkey.
#
# How it works: a background thread polls the local VoiceCAD backend (plain HTTP on
# localhost); a Blender timer applies each new scene on the main thread using bpy/bmesh.
# The add-on only understands a fixed set of shapes and parameters. It never receives or
# runs code.
#
# Install: Edit > Preferences > Add-ons > Install from Disk… > pick this file, enable it.
# Use: 3D Viewport > press N > "VoiceCAD" tab > Connect.

bl_info = {
    "name": "VoiceCAD Bridge",
    "author": "VoiceCAD",
    "version": (1, 0, 0),
    "blender": (3, 6, 0),
    "location": "View3D > Sidebar (N) > VoiceCAD",
    "description": "Live mirror of the VoiceCAD voice-controlled scene",
    "category": "3D View",
}

import json
import math
import os
import queue
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

import bpy  # isort: skip — must come before bmesh when used as a module
import bmesh
from mathutils import Matrix, Vector

COLLECTION = "VoiceCAD"
PREVIEW_ID = "__preview__"
# Shapes this add-on can build. Keep in step with `blender: true` in shared/shapes.ts.
BLENDER_SHAPES = ("box", "cylinder", "sphere", "monkey", "cone", "pyramid", "wedge", "ellipsoid", "import", "capsule", "hemisphere", "prism", "star")
SUZANNE_HEIGHT = 1.96875  # bounding-box height of bmesh's monkey, in Blender units
CYAN = (0.13, 0.83, 0.93, 1.0)
RED = (0.96, 0.25, 0.37, 1.0)

# VoiceCAD is Y-up (X width, Y height, Z depth); Blender is Z-up.
# A VoiceCAD point (x, y, z) is the Blender point (x, -z, y).
TO_BLENDER = Matrix(((1, 0, 0), (0, 0, -1), (0, 1, 0)))


def to_blender(v):
    return Vector((v["x"], -v["z"], v["y"]))


def rotation_to_blender(rot):
    """VoiceCAD rotation (degrees, three.js Euler order XYZ, i.e. R = Rx·Ry·Rz) as a Blender matrix."""
    rx = Matrix.Rotation(math.radians(rot["x"]), 3, "X")
    ry = Matrix.Rotation(math.radians(rot["y"]), 3, "Y")
    rz = Matrix.Rotation(math.radians(rot["z"]), 3, "Z")
    return TO_BLENDER @ (rx @ ry @ rz) @ TO_BLENDER.transposed()


# ---------------------------------------------------------------- geometry


def extents(data):
    """Unrotated size along VoiceCAD X, Y, Z in mm."""
    d = data["dimensions"]
    shape = data["shape"]
    if isinstance(data.get("extents"), dict):
        return data["extents"]  # catalogue shape: VoiceCAD sends its exact size
    if shape == "box":
        return {"x": d["width"], "y": d["height"], "z": d["depth"]}
    if shape == "cylinder":
        return {"x": d["diameter"], "y": d["height"], "z": d["diameter"]}
    if shape == "sphere":
        return {"x": d["diameter"], "y": d["diameter"], "z": d["diameter"]}
    if shape == "monkey":
        k = d["height"] / SUZANNE_HEIGHT
        return {"x": 2.734375 * k, "y": d["height"], "z": 1.703125 * k}
    if shape in ("cone", "capsule"):
        return {"x": d["diameter"], "y": d["height"], "z": d["diameter"]}
    if shape == "hemisphere":
        return {"x": d["diameter"], "y": d["diameter"] / 2, "z": d["diameter"]}
    if shape == "prism":
        return {"x": 0.8660254037844386 * d["diameter"], "y": d["height"], "z": d["diameter"]}
    if shape == "star":
        return {"x": d["diameter"] * math.sin(2 * math.pi / 5), "y": d["height"], "z": d["diameter"] / 2 * (1 + math.cos(math.pi / 5))}
    if shape in ("pyramid", "wedge", "ellipsoid", "import"):
        return {"x": d["width"], "y": d["height"], "z": d["depth"]}
    raise ValueError("Unsupported shape: %r" % shape)


TURN_SEGMENTS = 48  # same as shared/shapeKit.ts


def kit_mesh(build):
    """A catalogue shape as (vertices, faces, smooth) in VoiceCAD coordinates, centred on its bounding box.
    Mirrors kitMesh() in shared/shapeKit.ts: an outline with a thickness, a cross-section with a length, a
    profile turned about the vertical axis, or a ready mesh. No Blender calls, so it can be checked on its own."""
    kind = build["kind"]
    verts, faces = [], []
    if kind in ("slab", "bar"):
        outline = [p for i, p in enumerate(build["outline"])
                   if math.hypot(p[0] - build["outline"][i - 1][0], p[1] - build["outline"][i - 1][1]) > 1e-9]
        n = len(outline)
        half = (build["thickness"] if kind == "slab" else build["length"]) / 2
        place = (lambda x, z, w: [x, w, z]) if kind == "slab" else (lambda x, y, w: [x, y, w])
        verts = [place(p[0], p[1], half) for p in outline] + [place(p[0], p[1], -half) for p in outline]
        faces = [list(range(n)), [2 * n - 1 - i for i in range(n)]]
        for i in range(n):
            j = (i + 1) % n
            faces.append([i, n + i, n + j, j])
    elif kind == "turn":
        profile = build["profile"]
        sweep = build.get("sweep") or 360
        full = sweep >= 360
        steps = TURN_SEGMENTS if full else max(1, round(TURN_SEGMENTS * sweep / 360))
        rings = steps if full else steps + 1
        index = [[0] * len(profile) for _ in range(rings)]
        for i, (r, y) in enumerate(profile):
            on_axis = abs(r) < 1e-9
            pole = -1
            for k in range(rings):
                if on_axis and pole >= 0:
                    index[k][i] = pole
                    continue
                a = k * sweep * math.pi / (180 * steps)
                index[k][i] = len(verts)
                if on_axis:
                    pole = len(verts)
                verts.append([r * math.cos(a), y, r * math.sin(a)])

        def unique(seq):
            out = []
            for v in seq:
                if v not in out:
                    out.append(v)
            return out

        for k in range(steps):
            a, b = index[k], index[(k + 1) % rings]
            for i in range(len(profile) - 1):
                quad = unique([a[i], a[i + 1], b[i + 1], b[i]])
                if len(quad) >= 3:
                    faces.append(quad)
        if not full:
            first, last = unique(index[0]), unique(index[rings - 1])
            if len(first) >= 3:
                faces.append(list(reversed(first)))
                faces.append(last)
    elif kind == "mesh":
        verts = [list(v) for v in build["vertices"]]
        faces = [list(f) for f in build["faces"]]
    else:
        raise ValueError("Unsupported shape description: %r" % kind)
    lo = [min(v[k] for v in verts) for k in range(3)]
    hi = [max(v[k] for v in verts) for k in range(3)]
    verts = [[v[k] - (lo[k] + hi[k]) / 2 for k in range(3)] for v in verts]
    smooth = True if kind == "turn" else bool(build.get("smooth"))
    return verts, faces, smooth


def build_kit(mesh, build):
    """NOT YET RUN IN BLENDER. Build a catalogue shape from the description VoiceCAD sent (see kit_mesh)."""
    verts, faces, smooth = kit_mesh(build)
    bm = bmesh.new()
    made = [bm.verts.new((v[0], -v[2], v[1])) for v in verts]  # VoiceCAD (x, y, z) -> Blender (x, -z, y)
    for f in faces:
        try:
            bm.faces.new([made[i] for i in f])
        except ValueError:
            pass  # a repeated face (zero-size detail): leave it out
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for face in bm.faces:
        face.smooth = smooth
    if smooth:
        for edge in bm.edges:  # keep real corners crisp: only gentle bends are shaded smooth
            if len(edge.link_faces) == 2 and edge.calc_face_angle(0.0) > 0.6:
                edge.smooth = False
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def build_mesh(mesh, data):
    """Regenerate the mesh from exact parameters (1 Blender unit = 1 mm)."""
    d = data["dimensions"]
    shape = data["shape"]
    if shape == "import":
        build_import_mesh(mesh, data)
        return
    if data.get("build"):
        build_kit(mesh, data["build"])
        return
    bm = bmesh.new()
    if shape == "box":
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(d["width"], d["depth"], d["height"]), verts=bm.verts)
    elif shape == "cylinder":
        r = d["diameter"] / 2
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=64, radius1=r, radius2=r, depth=d["height"])
    elif shape == "sphere":
        bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=d["diameter"] / 2)
    elif shape == "monkey":
        bmesh.ops.create_monkey(bm)
        k = d["height"] / SUZANNE_HEIGHT
        bmesh.ops.scale(bm, vec=(k, k, k), verts=bm.verts)
    elif shape == "cone":
        # NOT YET RUN IN BLENDER (added with the shape registry) - verify with scripts/verify-blender-bridge.py.
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=64, radius1=d["diameter"] / 2, radius2=0.0, depth=d["height"])
    elif shape == "ellipsoid":
        bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=0.5)
        bmesh.ops.scale(bm, vec=(d["width"], d["depth"], d["height"]), verts=bm.verts)
    elif shape == "capsule":
        # A sphere pulled apart along Z (up) with a cylinder covering the straight middle. Overall height = d["height"].
        r = d["diameter"] / 2
        half = max(d["height"] / 2 - r, 0.0)
        bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=r)
        for v in bm.verts:
            v.co.z += half if v.co.z >= 0 else -half
        if half > 0:
            bmesh.ops.create_cone(bm, cap_ends=False, segments=48, radius1=r, radius2=r, depth=2 * half)
    elif shape == "hemisphere":
        # Dome with a flat base; the object's centre is the middle of its bounding box (height = radius).
        r = d["diameter"] / 2
        bmesh.ops.create_uvsphere(bm, u_segments=48, v_segments=24, radius=r)
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        cut = bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, 0), plane_no=(0, 0, 1), clear_inner=True)
        rim = [e for e in cut["geom_cut"] if isinstance(e, bmesh.types.BMEdge)]
        if rim:
            bmesh.ops.holes_fill(bm, edges=rim, sides=len(rim) + 1)
        bmesh.ops.translate(bm, vec=(0, 0, -r / 2), verts=bm.verts)
    elif shape == "prism":
        # Hexagonal bar. In VoiceCAD its corners lie along Z (Blender Y); across the flats is X.
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=6, radius1=d["diameter"] / 2, radius2=d["diameter"] / 2, depth=d["height"])
    elif shape == "star":
        # NOT YET RUN IN BLENDER. Flat five-point star, thickness along Blender Z. Same outline as shared/shapes.ts
        # (starOutline): one tip along VoiceCAD -Z, which is Blender +Y; centred on its bounding box.
        R = d["diameter"] / 2
        inner = math.sin(math.pi / 10) / math.sin(3 * math.pi / 10)
        shift = R * (1 - math.cos(math.pi / 5)) / 2
        h = d["height"] / 2
        ring = []
        for i in range(10):
            r = R if i % 2 == 0 else R * inner
            a = i * math.pi / 5
            ring.append((-r * math.sin(a), r * math.cos(a) - shift))  # (X, -Z)
        top = [bm.verts.new((x, y, h)) for x, y in ring]
        bottom = [bm.verts.new((x, y, -h)) for x, y in ring]
        centre_top = bm.verts.new((0.0, -shift, h))
        centre_bottom = bm.verts.new((0.0, -shift, -h))
        for i in range(10):
            j = (i + 1) % 10
            bm.faces.new((centre_top, top[i], top[j]))        # a star is not convex: fan it from the centre
            bm.faces.new((centre_bottom, bottom[j], bottom[i]))
            bm.faces.new((top[i], bottom[i], bottom[j], top[j]))
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    elif shape in ("pyramid", "wedge"):
        # Blender axes here: X = width, Y = depth, Z = height (same mapping as the box above).
        x, y, z = d["width"] / 2, d["depth"] / 2, d["height"] / 2
        if shape == "pyramid":
            pts = [(-x, -y, -z), (x, -y, -z), (x, y, -z), (-x, y, -z), (0.0, 0.0, z)]
            faces = [(0, 1, 2, 3), (0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)]
        else:  # right-triangle profile in X/Z (tall side at -X), extruded along Y
            pts = [(-x, -y, -z), (x, -y, -z), (-x, -y, z), (-x, y, -z), (x, y, -z), (-x, y, z)]
            faces = [(0, 1, 2), (3, 5, 4), (0, 3, 4, 1), (0, 2, 5, 3), (1, 4, 5, 2)]
        verts = [bm.verts.new(p) for p in pts]
        for f in faces:
            bm.faces.new([verts[i] for i in f])
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    else:
        bm.free()
        raise ValueError("Unsupported shape: %r" % shape)
    smooth = shape in ("sphere", "monkey", "ellipsoid", "capsule", "hemisphere")
    for face in bm.faces:
        face.smooth = smooth
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


VERTEX_COLOR_LAYER = "VoiceCAD Colour"


class Imports:
    """Meshes of imported models (STL/OBJ/GLB/PLY files added on the website), by mesh id."""
    cache = {}  # mesh id -> (positions, indices): unit box centred on the origin, VoiceCAD axes (Y up)
    failed = set()


def fetch_import(mesh_id, timeout=20.0):
    """Download one imported model's mesh from the project. Network only - safe off the main thread."""
    import array
    import base64
    import re

    if mesh_id in Imports.cache:
        return True
    if not re.match(r"^[a-z0-9]{8,24}$", str(mesh_id)):
        return False
    try:
        req = urllib.request.Request("%s/api/import/model/%s" % (Link.url.rstrip("/"), mesh_id))
        with urllib.request.urlopen(req, timeout=timeout) as res:
            wire = json.loads(res.read().decode("utf-8"))
        positions = array.array("f")
        positions.frombytes(base64.b64decode(wire["positions"]))
        indices = array.array("I")
        indices.frombytes(base64.b64decode(wire["indices"]))
        if indices.itemsize != 4 or len(positions) % 3 or len(indices) % 3 or (indices and max(indices) >= len(positions) // 3):
            raise ValueError("bad mesh")
        colors = base64.b64decode(wire["colors"]) if wire.get("colors") else None
        if colors is not None and len(colors) != len(positions):  # 3 bytes per vertex, like 3 floats per vertex
            colors = None
        Imports.cache[mesh_id] = (positions, indices, colors)
        Imports.failed.discard(mesh_id)
        return True
    except (urllib.error.URLError, OSError, ValueError, KeyError):
        Imports.failed.add(mesh_id)
        return False


def prefetch_imports(payload):
    """Fetch every imported model the scene uses, before the scene is applied on the main thread."""
    for data in list(payload.get("objects", [])) + list(payload.get("previews", [])):
        if data.get("shape") == "import" and data.get("meshId"):
            fetch_import(data["meshId"])


def build_import_mesh(mesh, data):
    """An imported model, stretched from its unit box to the object's size. A plain box stands in if it is missing."""
    d = data["dimensions"]
    w, h, dp = d["width"], d["height"], d["depth"]
    loaded = Imports.cache.get(data.get("meshId"))
    mesh.clear_geometry()
    if loaded is None:
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(w, dp, h), verts=bm.verts)
        bm.to_mesh(mesh)
        bm.free()
    else:
        positions, indices, colors = loaded
        # VoiceCAD (x, y, z), Y up  ->  Blender (x, -z, y), Z up. A pure rotation, so triangle winding is kept.
        verts = [(positions[i] * w, -positions[i + 2] * dp, positions[i + 1] * h) for i in range(0, len(positions), 3)]
        faces = [(indices[i], indices[i + 1], indices[i + 2]) for i in range(0, len(indices), 3)]
        mesh.from_pydata(verts, [], faces)
        if colors:
            layer = mesh.color_attributes.get(VERTEX_COLOR_LAYER) or mesh.color_attributes.new(VERTEX_COLOR_LAYER, "BYTE_COLOR", "POINT")
            flat = []
            for i in range(0, len(colors), 3):  # sRGB bytes -> linear floats, RGBA per vertex
                flat += [srgb_to_linear(colors[i] / 255), srgb_to_linear(colors[i + 1] / 255), srgb_to_linear(colors[i + 2] / 255), 1.0]
            layer.data.foreach_set("color", flat)
            for poly in mesh.polygons:
                poly.use_smooth = True
    mesh.update()


def build_cutter_mesh(mesh, hole, length):
    """A cylinder along the hole axis, slightly longer than the part so the Boolean cuts cleanly."""
    r = hole["diameter"] / 2
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=64, radius1=r, radius2=r,
                          depth=length + 2 * max(1.0, length * 0.05))
    # The cone is built along Blender Z, which is VoiceCAD Y.
    if hole["axis"] == "x":
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(90), 3, "Y"))
    elif hole["axis"] == "z":
        bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(math.radians(90), 3, "X"))
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


# ---------------------------------------------------------------- scene sync


def get_collection(scene):
    col = bpy.data.collections.get(COLLECTION)
    if col is None:
        col = bpy.data.collections.new(COLLECTION)
    if col.name not in scene.collection.children:
        scene.collection.children.link(col)
    return col


def remove_object(obj):
    mesh = obj.data
    bpy.data.objects.remove(obj, do_unlink=True)
    if mesh is not None and mesh.users == 0:
        bpy.data.meshes.remove(mesh)


def clear_holes(obj):
    for mod in [m for m in obj.modifiers if m.name.startswith("VoiceCAD Hole")]:
        obj.modifiers.remove(mod)
    for child in [c for c in obj.children if c.get("voicecad_cutter")]:
        remove_object(child)


def add_holes(col, obj, data):
    size = extents(data)
    for i, hole in enumerate(data.get("holes", [])):
        mesh = bpy.data.meshes.new("%s hole %d" % (data["name"], i + 1))
        build_cutter_mesh(mesh, hole, size[hole["axis"]])
        cutter = bpy.data.objects.new(mesh.name, mesh)
        cutter["voicecad_cutter"] = True
        col.objects.link(cutter)
        cutter.parent = obj
        cutter.location = to_blender(hole["offset"])
        cutter.display_type = "WIRE"
        cutter.hide_render = True
        cutter.hide_select = True
        mod = obj.modifiers.new("VoiceCAD Hole %d" % (i + 1), "BOOLEAN")
        mod.operation = "DIFFERENCE"
        mod.object = cutter
        mod.solver = "EXACT"


def set_color(obj, hex_color, override=None):
    # VoiceCAD colours are sRGB hex; Blender wants linear values (without this, colours look washed out).
    rgba = hex_to_linear(hex_color) if override is None else override
    name = "VoiceCAD %s" % obj["voicecad_id"]
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.diffuse_color = rgba
    nt = _node_tree(mat)
    if nt is not None:
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf is not None:
            _set_input(bsdf, rgba, "Base Color")
    if not obj.data.materials:
        obj.data.materials.append(mat)
    else:
        obj.data.materials[0] = mat
    obj.color = rgba


# ---------------------------------------------------------------- finishes (materials, rounded edges, smoothing)

# Principled BSDF presets. Colours are sRGB hex (as shown in VoiceCAD); they are converted to linear for Blender.
MATERIAL_PRESETS = {
    "plastic": {"color": "#d9dde3", "roughness": 0.45},
    "metal": {"color": "#b8bec6", "roughness": 0.25, "metallic": 1.0},
    "wood": {"color": "#a0703f", "roughness": 0.7, "grain": True},
    "glass": {"color": "#cfe8f0", "roughness": 0.05, "transmission": 1.0},
    "rubber": {"color": "#2b2d31", "roughness": 0.95},
    "concrete": {"color": "#9a9a96", "roughness": 0.9, "bump": True},
}
DEFAULT_OBJECT_COLOR = "#8fa3bf"  # VoiceCAD's "no colour chosen"; a material keeps its natural colour then
PRESET_VERSION = 2  # bump to rebuild preset materials saved in older .blend files
MAX_BEVEL_MODIFIER_MM = 1000.0
MAX_SMOOTH_LEVEL = 3


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear(hex_color):
    h = hex_color.lstrip("#")
    return tuple(srgb_to_linear(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1.0,)


def _socket(node, *names):
    """An input socket by name, tolerating renames between Blender versions (e.g. Transmission Weight)."""
    for n in names:
        s = node.inputs.get(n)
        if s is not None:
            return s
    return None


def _set_input(node, value, *names):
    s = _socket(node, *names)
    if s is not None:
        s.default_value = value
    return s


def _node_tree(mat):
    if mat.node_tree is None or not getattr(mat, "use_nodes", True):
        try:
            mat.use_nodes = True  # deprecated (always on) in Blender 5
        except (AttributeError, TypeError):
            pass
    return mat.node_tree


def preset_material(name, tint=None):
    """The shared material for a preset, e.g. "VoiceCAD Wood" - or "VoiceCAD Wood #b01818" when the object has
    its own colour (tint, sRGB hex), so a red metal part is red metal rather than plain grey metal."""
    preset = MATERIAL_PRESETS[name]
    if tint:
        preset = dict(preset, color=tint)
    title = "VoiceCAD %s" % name.capitalize() + (" %s" % tint if tint else "")
    mat = bpy.data.materials.get(title)
    if mat is not None and mat.get("voicecad_preset") == PRESET_VERSION and mat.node_tree is not None:
        return mat
    mat = mat or bpy.data.materials.new(title)
    color = hex_to_linear(preset["color"])
    mat.diffuse_color = color  # solid-mode viewport colour
    mat.roughness = preset["roughness"]
    mat.metallic = preset.get("metallic", 0.0)
    nt = _node_tree(mat)
    if nt is None:
        return mat
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (400, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.name = "Principled BSDF"
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    _set_input(bsdf, color, "Base Color")
    _set_input(bsdf, preset["roughness"], "Roughness")
    _set_input(bsdf, preset.get("metallic", 0.0), "Metallic")
    if "transmission" in preset:
        _set_input(bsdf, preset["transmission"], "Transmission Weight", "Transmission")
        _set_input(bsdf, 1.45, "IOR")
    if preset.get("grain"):
        # Procedural grain: wave bands between a darker and the base wood colour.
        wave = nt.nodes.new("ShaderNodeTexWave")
        wave.location = (-600, 200)
        _set_input(wave, 4.0, "Scale")
        _set_input(wave, 8.0, "Distortion")
        _set_input(wave, 2.0, "Detail")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.location = (-350, 200)
        ramp.color_ramp.elements[0].color = tuple(c * 0.55 for c in color[:3]) + (1.0,)
        ramp.color_ramp.elements[1].color = color
        nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
        base = _socket(bsdf, "Base Color")
        if base is not None:
            nt.links.new(ramp.outputs["Color"], base)
    if preset.get("bump"):
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.location = (-600, -250)
        _set_input(noise, 30.0, "Scale")
        bump = nt.nodes.new("ShaderNodeBump")
        bump.location = (-350, -250)
        _set_input(bump, 0.15, "Strength")
        height = _socket(bump, "Height")
        normal = _socket(bsdf, "Normal")
        if height is not None and normal is not None:
            nt.links.new(noise.outputs["Fac"], height)
            nt.links.new(bump.outputs["Normal"], normal)
    mat["voicecad_preset"] = PRESET_VERSION
    return mat


def vertex_color_material():
    """Material that shows a mesh's own per-vertex colours (blended models keep each part's colour this way)."""
    title = "VoiceCAD Vertex Colours"
    mat = bpy.data.materials.get(title)
    if mat is not None and mat.get("voicecad_preset") == PRESET_VERSION and mat.node_tree is not None:
        return mat
    mat = mat or bpy.data.materials.new(title)
    mat.diffuse_color = (0.8, 0.8, 0.8, 1.0)
    nt = _node_tree(mat)
    if nt is None:
        return mat
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (400, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    _set_input(bsdf, 0.5, "Roughness")
    attr = nt.nodes.new("ShaderNodeVertexColor")
    attr.location = (-300, 0)
    attr.layer_name = VERTEX_COLOR_LAYER
    base = _socket(bsdf, "Base Color")
    if base is not None:
        nt.links.new(attr.outputs["Color"], base)
    mat["voicecad_preset"] = PRESET_VERSION
    return mat


LOOK_VERSION = 1  # bump to rebuild per-object look materials saved in older .blend files


def look_material(obj, look):
    """A Principled BSDF material for one object, built from the surface VoiceCAD resolved for it.

    VoiceCAD sends the finished look (base colour, roughness, metallic, opacity, clearcoat, glow, texture),
    so every preset and every per-object adjustment arrives the same way and no preset table is needed here.
    Mapped: colour, roughness, metallic, glass transmission, alpha, clearcoat, emission, and a procedural
    stand-in for the wood grain / relief textures. NOT mapped: the website's exact texture images, and the
    texture rotation - Blender shows its own procedural grain or bump instead.
    """
    name = "VoiceCAD %s look" % obj["voicecad_id"]
    signature = json.dumps([LOOK_VERSION, look], sort_keys=True)
    mat = bpy.data.materials.get(name)
    if mat is not None and mat.get("voicecad_look") == signature and mat.node_tree is not None:
        return mat
    mat = mat or bpy.data.materials.new(name)

    def number(key, default, lo=0.0, hi=1.0):
        try:
            return min(hi, max(lo, float(look.get(key, default))))
        except (TypeError, ValueError):
            return default

    try:
        color = hex_to_linear(str(look.get("color") or "#8fa3bf"))
    except (ValueError, IndexError):
        color = hex_to_linear("#8fa3bf")
    roughness = number("roughness", 0.5)
    metallic = number("metallic", 0.0)
    opacity = number("opacity", 1.0, 0.05, 1.0)
    glassy = bool(look.get("transmissive")) and opacity < 1.0
    mat.diffuse_color = color[:3] + (opacity,)
    mat.roughness = roughness
    mat.metallic = metallic
    nt = _node_tree(mat)
    if nt is None:
        return mat
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (400, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.name = "Principled BSDF"
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    _set_input(bsdf, color, "Base Color")
    _set_input(bsdf, roughness, "Roughness")
    _set_input(bsdf, metallic, "Metallic")
    _set_input(bsdf, number("clearcoat", 0.0), "Coat Weight", "Clearcoat")
    _set_input(bsdf, number("clearcoatRoughness", 0.0), "Coat Roughness", "Clearcoat Roughness")
    glow = number("emissive", 0.0, 0.0, 50.0)
    if glow > 0:
        _set_input(bsdf, color, "Emission Color", "Emission")
        _set_input(bsdf, glow, "Emission Strength")
    if glassy:
        _set_input(bsdf, 1.0 - opacity, "Transmission Weight", "Transmission")
        _set_input(bsdf, 1.45, "IOR")
    elif opacity < 1.0:
        _set_input(bsdf, opacity, "Alpha")
        for attr, value in (("blend_method", "BLEND"), ("surface_render_method", "BLENDED")):
            try:
                setattr(mat, attr, value)  # which one exists depends on the Blender version
            except (AttributeError, TypeError):
                pass
    texture = look.get("texture")
    scale = number("textureScale", 1.0, 0.1, 20.0)
    if texture == "wood":
        # Procedural grain: wave bands between a darker and the base colour.
        wave = nt.nodes.new("ShaderNodeTexWave")
        wave.location = (-600, 200)
        _set_input(wave, 4.0 / scale, "Scale")
        _set_input(wave, 8.0, "Distortion")
        _set_input(wave, 2.0, "Detail")
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.location = (-350, 200)
        ramp.color_ramp.elements[0].color = tuple(c * 0.55 for c in color[:3]) + (1.0,)
        ramp.color_ramp.elements[1].color = color
        nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
        base = _socket(bsdf, "Base Color")
        if base is not None:
            nt.links.new(ramp.outputs["Color"], base)
    elif texture in ("concrete", "stone", "brick", "leather", "fabric", "carbon", "brushed"):
        # Relief only: a noise bump stands in for the pattern the website draws.
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.location = (-600, -250)
        _set_input(noise, {"brushed": 120.0, "fabric": 90.0, "carbon": 90.0, "leather": 60.0}.get(texture, 30.0) / scale, "Scale")
        bump = nt.nodes.new("ShaderNodeBump")
        bump.location = (-350, -250)
        _set_input(bump, 0.15, "Strength")
        height = _socket(bump, "Height")
        normal = _socket(bsdf, "Normal")
        if height is not None and normal is not None:
            nt.links.new(noise.outputs["Fac"], height)
            nt.links.new(bump.outputs["Normal"], normal)
    mat["voicecad_look"] = signature
    return mat


def assign_material(obj, mat):
    if not obj.data.materials:
        obj.data.materials.append(mat)
    else:
        obj.data.materials[0] = mat
    obj.color = tuple(mat.diffuse_color)


def finish_values(data):
    """(bevel mm, smoothing level) from the payload, clamped to safe ranges; 0 means none."""
    try:
        bevel = float(data.get("bevel") or 0)
    except (TypeError, ValueError):
        bevel = 0.0
    try:
        smooth = int(data.get("smooth") or 0)
    except (TypeError, ValueError):
        smooth = 0
    bevel = bevel if math.isfinite(bevel) and bevel > 0 else 0.0
    return min(bevel, MAX_BEVEL_MODIFIER_MM), max(0, min(smooth, MAX_SMOOTH_LEVEL))


def clear_finish(obj):
    for mod in [m for m in obj.modifiers if m.name in ("VoiceCAD Bevel", "VoiceCAD Smooth")]:
        obj.modifiers.remove(mod)


def add_bevel(obj, bevel):
    """Rounded edges. Added before the hole Booleans so the holes stay crisp."""
    if bevel <= 0:
        return
    mod = obj.modifiers.new("VoiceCAD Bevel", "BEVEL")
    mod.width = bevel
    mod.segments = 3
    mod.limit_method = "ANGLE"


def add_smooth(obj, smooth):
    """Subdivision smoothing, always the last modifier."""
    if smooth <= 0:
        return
    mod = obj.modifiers.new("VoiceCAD Smooth", "SUBSURF")
    mod.levels = smooth
    mod.render_levels = smooth


def sync_object(col, existing, data, preview=False):
    oid = (PREVIEW_ID + data["id"]) if preview else data["id"]
    bevel, smooth = finish_values(data)
    mesh_id = data.get("meshId") if data["shape"] == "import" else None
    # For an imported model the signature also records whether its mesh has arrived, so it rebuilds when it does.
    signature = json.dumps([data["shape"], data["dimensions"], data.get("holes", []), bevel, smooth,
                            mesh_id, mesh_id in Imports.cache if mesh_id else None], sort_keys=True)
    obj = existing.get(oid)
    if obj is None:
        obj = bpy.data.objects.new(data["name"], bpy.data.meshes.new(data["name"]))
        obj["voicecad_id"] = oid
        col.objects.link(obj)
    if obj.get("voicecad_sig") != signature:
        build_mesh(obj.data, data)
        clear_holes(obj)
        clear_finish(obj)
        add_bevel(obj, bevel)  # order: bevel, hole Booleans, smoothing
        add_holes(col, obj, data)
        add_smooth(obj, smooth)
        obj["voicecad_sig"] = signature
    name = ("PREVIEW (not applied): " + data["name"]) if preview else data["name"]
    if obj.name != name:
        obj.name = name
    obj.rotation_mode = "XYZ"
    obj.location = to_blender(data["position"])
    obj.rotation_euler = rotation_to_blender(data["rotation"]).to_euler("XYZ")
    if preview:
        # The proposal: wireframe, drawn in front, never rendered.
        obj.display_type = "WIRE"
        obj.show_in_front = True
        obj.hide_render = True
        obj.hide_select = True
        set_color(obj, data["color"], CYAN)
    elif data.get("pendingDelete"):
        set_color(obj, data["color"], RED)
    elif (data["shape"] == "import" and not data.get("material") and not (data.get("look") or {}).get("texture")
          and (Imports.cache.get(data.get("meshId")) or (None, None, None))[2]):
        assign_material(obj, vertex_color_material())  # a blended / painted model keeps its per-area colours
    elif isinstance(data.get("look"), dict) and (data.get("material") not in MATERIAL_PRESETS or data.get("appearance")):
        # A newer preset, or one the user adjusted: build it from the resolved surface VoiceCAD sent.
        assign_material(obj, look_material(obj, data["look"]))
    elif data.get("material") in MATERIAL_PRESETS:
        own = (data.get("color") or "").lower()
        assign_material(obj, preset_material(data["material"], own if own and own != DEFAULT_OBJECT_COLOR else None))
    elif data["shape"] == "import" and (Imports.cache.get(data.get("meshId")) or (None, None, None))[2]:
        assign_material(obj, vertex_color_material())  # a blended / painted model keeps its per-area colours
    else:
        set_color(obj, data["color"])
    return obj


def apply_scene(payload, scene=None):
    """Make Blender match a VoiceCAD scene payload. Only objects tagged by this add-on are touched."""
    scene = scene or bpy.context.scene
    col = get_collection(scene)
    existing = {o["voicecad_id"]: o for o in col.objects if "voicecad_id" in o}
    keep = set()
    for data in payload["objects"]:
        if data["shape"] not in BLENDER_SHAPES and not data.get("build"):
            continue  # web-only shape: skipped (and removed below if it was here), never substituted
        sync_object(col, existing, data)
        keep.add(data["id"])
    for data in payload.get("previews", []):
        if data["shape"] not in BLENDER_SHAPES and not data.get("build"):
            continue
        sync_object(col, existing, data, preview=True)
        keep.add(PREVIEW_ID + data["id"])
    for oid, obj in existing.items():
        if oid not in keep:
            clear_holes(obj)
            remove_object(obj)


def setup_units(scene):
    """1 Blender unit = 1 mm, displayed as millimetres."""
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 0.001
    scene.unit_settings.length_unit = "MILLIMETERS"
    screen = getattr(bpy.context, "screen", None)
    for area in (screen.areas if screen else []):
        if area.type == "VIEW_3D":
            for space in area.spaces:
                if space.type == "VIEW_3D":
                    space.clip_start = 1.0
                    space.clip_end = 100000.0


# ---------------------------------------------------------------- link to the backend


# DEFAULT_URL is swapped for the scene link when the add-on is downloaded from a VoiceCAD website scene
# (server/app.ts replaces that exact quoted string). LOCAL_URL is built in two parts so the swap leaves it alone.
DEFAULT_URL = "http://127.0.0.1:8787"
LOCAL_URL = "http://127.0.0.1" + ":8787"
# Filled in when the add-on is downloaded from the website: a private code shared with the browser it was
# downloaded in. With it, Blender connects by itself and FOLLOWS whichever project that browser has open -
# install once, nothing to paste or re-download for a new project.
LINK_CODE = ""
FOLLOW_EVERY_S = 3.0
FOLLOW_FRESH_S = 150.0  # the browser counts as "has a project open" this long after its last ping


def site_root():
    """https://host of the website this add-on came from, or None for the local app."""
    import re
    m = re.match(r"^(https?://[^/]+)/s/[a-z0-9]+/?$", DEFAULT_URL)
    return m.group(1) if m else None


def follow_once(timeout=6.0):
    """Ask the website which project the paired browser has open. Returns its backend URL, or None."""
    root = site_root()
    if not (LINK_CODE and root):
        return None
    # The version header tells the website "Blender is running", which it shows as a check mark.
    req = urllib.request.Request("%s/api/link/%s" % (root, LINK_CODE), headers={"X-Blender-Version": bpy.app.version_string})
    with urllib.request.urlopen(req, timeout=timeout) as res:
        info = json.loads(res.read().decode("utf-8"))
    sid = info.get("sid")
    if not sid or float(info.get("age", 1e9)) > FOLLOW_FRESH_S:
        return None
    return "%s/s/%s" % (root, sid)


def effective_url(scene_value):
    """The backend to use. A per-scene download replaces a stale local address left in the .blend file."""
    url = (scene_value or "").strip()
    if DEFAULT_URL != LOCAL_URL and url in ("", LOCAL_URL, "http://localhost:8787"):
        return DEFAULT_URL
    return url or DEFAULT_URL


def show_materials_in_viewports():
    """Blender's default "Solid" view shows flat colours only. Switch 3D views to Material Preview so wood grain,
    metal, glass and painted colours are visible. Done once per connection; the user can switch back freely."""
    switched = 0
    wm = bpy.context.window_manager
    for window in (wm.windows if wm else []):
        for area in window.screen.areas:
            if area.type != "VIEW_3D":
                continue
            for space in area.spaces:
                if space.type == "VIEW_3D" and space.shading.type == "SOLID":
                    space.shading.type = "MATERIAL"
                    switched += 1
    return switched


class Link:
    viewport_done = False  # True once this connection has switched the 3D views to Material Preview
    url = DEFAULT_URL  # None while waiting (auto mode) for the browser to open a project
    auto = False  # True when Blender connected by itself at start-up (nobody pressed Connect in this file)
    following = False  # True when started automatically / with a link code: follow the browser's open project
    last_follow = 0.0
    units_url = None  # the project whose scene units have been set up
    running = False
    thread = None
    inbox = queue.Queue()
    key = ""  # scene key last received
    applied_revision = None
    status = "Not connected"


def poll_once(timeout=2.0):
    """Ask the backend for the scene. Returns the payload if it changed, otherwise None."""
    query = {"key": Link.key}
    if Link.applied_revision is not None:
        query["applied"] = Link.applied_revision
    req = urllib.request.Request(
        "%s/api/blender/scene?%s" % (Link.url.rstrip("/"), urllib.parse.urlencode(query)),
        headers={"X-Blender-Version": bpy.app.version_string},
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        payload = json.loads(res.read().decode("utf-8"))
    if payload.get("unchanged"):
        return None
    prefetch_imports(payload)
    Link.key = payload["key"]
    return payload


def _switch_project(url):
    """Poll thread: start mirroring another project (the one the browser just opened)."""
    Link.url = url
    Link.key = ""
    Link.applied_revision = None
    with Results.lock:
        Results.uploaded.clear()
        Results.queued.clear()
        Results.exports_handled.clear()
    while not Link.inbox.empty():
        Link.inbox.get_nowait()
    Link.status = "Connecting to the project open in your browser…"


def _follow_step():
    """Poll thread: every few seconds, check which project the paired browser has open and switch to it."""
    if not Link.following or time.time() - Link.last_follow < FOLLOW_EVERY_S:
        return
    Link.last_follow = time.time()
    try:
        target = follow_once()
    except (urllib.error.URLError, OSError, ValueError):
        return
    if target and target != Link.url:
        _switch_project(target)


def _poll_loop():
    while Link.running:
        _follow_step()
        if Link.url is None:
            Link.status = "Ready - open a project at %s and it appears here" % (site_root() or "VoiceCAD")
            time.sleep(1.0)
            continue
        local = "127.0.0.1" in Link.url or "localhost" in Link.url
        try:
            payload = poll_once(timeout=2.0 if local else 8.0)
            if payload is not None:
                Link.inbox.put(payload)
            if Link.status.startswith("Waiting") or Link.status.startswith("Connecting"):
                Link.status = "Connected"
            time.sleep(0.25 if local else 0.8)  # the website is polled more gently than the local app
        except (urllib.error.URLError, OSError, ValueError):
            hint = "is 'npm run dev' running?" if local else "check the link and your internet"
            Link.status = "Waiting for VoiceCAD at %s (%s)" % (Link.url, hint)
            Link.key = ""
            time.sleep(1.0)


# ---------------------------------------------------------------- results sent back: finished meshes, exports
#
# Blender computes (main thread, inside the timer) and the worker thread uploads, so the UI never waits on
# the network. Only two fixed endpoints are used, with JSON bodies built here.

MAX_UPLOAD_TRIANGLES = 150000  # keep in step with MAX_MESH_TRIANGLES in shared/finish.ts
MAX_EXPORT_FILE_BYTES = 3000000  # keep in step with MAX_EXPORT_BYTES in shared/finish.ts
EXPORT_FORMATS = ("glb", "fbx", "obj")
TOOLS_LINE = "Blender tools: materials, rounded edges, smoothing, export"


class Results:
    outbox = queue.Queue()  # batches of upload tasks for the worker
    worker = None
    lock = threading.Lock()
    uploaded = set()  # (object id, mesh key) the backend accepted
    queued = set()  # (object id, mesh key) waiting in the outbox
    exports_handled = set()  # export job ids already exported (or failed) here
    last = ""  # last result, shown in the panel


def post_json(path, body, timeout=30.0):
    """POST a JSON body to the backend and return its JSON reply (error replies included)."""
    req = urllib.request.Request(
        Link.url.rstrip("/") + path,
        data=json.dumps(body, separators=(",", ":")).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Blender-Version": bpy.app.version_string},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            return json.loads(exc.read().decode("utf-8"))
        except ValueError:
            return {"ok": False, "message": "HTTP %d" % exc.code}


def _clean(x):
    v = round(x, 3)
    return 0.0 if v == 0 else v  # no "-0.0"


def mesh_payload(obj, depsgraph):
    """The evaluated mesh (bevel, hole Booleans, smoothing applied) in the object's local VoiceCAD frame.

    Returns (positions, indices) or raises ValueError when it is too large to upload.
    """
    ev = obj.evaluated_get(depsgraph)
    mesh = ev.to_mesh()
    try:
        mesh.calc_loop_triangles()
        tri_count = len(mesh.loop_triangles)
        if tri_count > MAX_UPLOAD_TRIANGLES:
            raise ValueError("%s has %d triangles (limit %d)" % (obj.name, tri_count, MAX_UPLOAD_TRIANGLES))
        co = [0.0] * (3 * len(mesh.vertices))
        mesh.vertices.foreach_get("co", co)
        indices = [0] * (3 * tri_count)
        mesh.loop_triangles.foreach_get("vertices", indices)
    finally:
        ev.to_mesh_clear()
    # Inverse of to_blender(): Blender local (x, y, z) is VoiceCAD local (x, z, -y). A proper rotation, so the
    # triangle winding (outward normals) is unchanged.
    positions = []
    for i in range(0, len(co), 3):
        positions += (_clean(co[i]), _clean(co[i + 2]), _clean(-co[i + 1]))
    return positions, indices


def collect_mesh_uploads(payload, scene=None):
    """Main thread: evaluate every committed object the backend wants a finished mesh for. Returns tasks."""
    scene = scene or bpy.context.scene
    col = bpy.data.collections.get(COLLECTION)
    if col is None:
        return []
    objs = {o["voicecad_id"]: o for o in col.objects if "voicecad_id" in o}
    wanted = []
    for data in payload.get("objects", []):
        key = data.get("meshKey")
        pair = (data.get("id"), key)
        if not data.get("wantMesh") or not isinstance(key, str) or pair in Results.uploaded or pair in Results.queued:
            continue
        obj = objs.get(data["id"])  # committed objects only: previews carry PREVIEW_ID, cutters no voicecad_id
        if obj is not None:
            wanted.append((obj, pair))
    if not wanted:
        return []
    view_layer = bpy.context.view_layer or scene.view_layers[0]  # a timer may have no window context
    depsgraph = view_layer.depsgraph
    depsgraph.update()
    tasks = []
    for obj, (oid, key) in wanted:
        try:
            positions, indices = mesh_payload(obj, depsgraph)
        except ValueError as exc:
            Results.last = "Mesh not sent: %s" % exc
            Link.status = Results.last
            Results.uploaded.add((oid, key))  # don't retry the same oversized mesh on every poll
            continue
        tasks.append(("mesh", (oid, key), {"id": oid, "key": key, "positions": positions, "indices": indices}))
    return tasks


def _selection_state(view_layer):
    return [o for o in view_layer.objects if o.select_get(view_layer=view_layer)], view_layer.objects.active


def _restore_selection(view_layer, state):
    selected, active = state
    for o in view_layer.objects:
        o.select_set(False, view_layer=view_layer)
    for o in selected:
        try:
            o.select_set(True, view_layer=view_layer)
        except (ReferenceError, RuntimeError):
            pass
    try:
        view_layer.objects.active = active
    except (ReferenceError, RuntimeError):
        pass


def _operator_override():
    """Context for running export operators from a timer: a window/3D view when the UI exists, none in -b mode."""
    wm = bpy.context.window_manager
    win = bpy.context.window or (wm.windows[0] if wm is not None and len(wm.windows) else None)
    if win is None or not hasattr(bpy.context, "temp_override"):
        return None
    kw = {"window": win, "screen": win.screen}
    area = next((a for a in win.screen.areas if a.type == "VIEW_3D"), None)
    if area is not None:
        kw["area"] = area
        region = next((r for r in area.regions if r.type == "WINDOW"), None)
        if region is not None:
            kw["region"] = region
    return kw


def _run_export_operator(fmt, path, parts=()):
    if fmt == "glb":
        # glTF is always in metres and the exporter ignores the scene's millimetre unit scale, so shrink the
        # exported parts 1000x for the export only (hole cutters are children and follow), then restore them.
        saved = [(o, o.location.copy(), o.scale.copy()) for o in parts if o.parent is None]
        try:
            for o, loc, scl in saved:
                o.location = loc * 0.001
                o.scale = scl * 0.001
            bpy.context.view_layer.update()
            bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_apply=True)
        finally:
            for o, loc, scl in saved:
                o.location = loc
                o.scale = scl
            bpy.context.view_layer.update()
    elif fmt == "fbx":
        bpy.ops.export_scene.fbx(filepath=path, use_selection=True, use_mesh_modifiers=True)
    else:
        bpy.ops.wm.obj_export(filepath=path, export_selected_objects=True, apply_modifiers=True)


def export_file(fmt, scene=None):
    """Main thread: export the committed VoiceCAD objects (no previews, no hole cutters). Returns the upload body."""
    import base64
    import shutil
    import tempfile

    if fmt not in EXPORT_FORMATS:
        return {"error": "Unknown format %r" % fmt}
    scene = scene or bpy.context.scene
    view_layer = bpy.context.view_layer or scene.view_layers[0]
    col = bpy.data.collections.get(COLLECTION)
    parts = [o for o in (col.objects if col else []) if "voicecad_id" in o and not o["voicecad_id"].startswith(PREVIEW_ID)]
    if not parts:
        return {"error": "Blender has no VoiceCAD objects to export"}
    state = _selection_state(view_layer)
    folder = tempfile.mkdtemp(prefix="voicecad-export-")
    try:
        for o in view_layer.objects:
            o.select_set(False, view_layer=view_layer)
        for o in parts:
            o.select_set(True, view_layer=view_layer)
        view_layer.objects.active = parts[0]
        path = os.path.join(folder, "voicecad." + fmt)
        override = _operator_override()
        if override:
            with bpy.context.temp_override(**override):
                _run_export_operator(fmt, path, parts)
        else:
            _run_export_operator(fmt, path, parts)
        size = os.path.getsize(path)
        if size > MAX_EXPORT_FILE_BYTES:
            return {"error": "The %s file is %.1f MB; the limit is %.1f MB" % (fmt.upper(), size / 1e6, MAX_EXPORT_FILE_BYTES / 1e6)}
        with open(path, "rb") as fh:
            return {"data": base64.b64encode(fh.read()).decode("ascii")}
    except Exception as exc:  # operator failures become a readable reason for the website
        return {"error": ("%s export failed: %s" % (fmt.upper(), exc))[:200]}
    finally:
        _restore_selection(view_layer, state)
        shutil.rmtree(folder, ignore_errors=True)


def collect_exports(payload):
    """Main thread: run each waiting export job not handled yet. Returns upload tasks."""
    tasks = []
    for job in payload.get("exports", []) or []:
        jid = str(job.get("id", ""))
        if not jid or job.get("status", "waiting") != "waiting" or jid in Results.exports_handled:
            continue
        Results.exports_handled.add(jid)
        fmt = str(job.get("format", ""))
        tasks.append(("export", (jid, fmt), export_file(fmt)))
    return tasks


BLEND_MAX_TRIANGLES = 70000


def blend_parts(job, payload):
    """Main thread: merge the job's objects into ONE smooth, continuous mesh (voxel remesh + smoothing).

    Each vertex keeps the colour of the part it came from. Returns the upload body: the mesh in the website's
    import format (unit box, VoiceCAD axes), its size and centre in mm - or {"error": reason}.
    """
    import array
    import base64
    from mathutils.bvhtree import BVHTree

    wanted = set(job.get("objectIds", []))
    by_id = {o["id"]: o for o in payload.get("objects", [])}
    col = bpy.data.collections.get(COLLECTION)
    parts = [o for o in (col.objects if col else []) if o.get("voicecad_id") in wanted]
    if not parts:
        return {"error": "Blender does not have those objects yet. Try again in a moment."}
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    src = bmesh.new()
    face_colors = []
    for obj in parts:
        data = by_id.get(obj["voicecad_id"], {})
        look = MATERIAL_PRESETS.get(data.get("material")) if "MATERIAL_PRESETS" in globals() else None
        sent = data.get("look") if isinstance(data.get("look"), dict) else {}
        hex_color = sent.get("color") or (look or {}).get("color") or data.get("color") or "#8fa3bf"
        h = hex_color.lstrip("#")
        rgb = tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
        ev = obj.evaluated_get(deps)
        me = ev.to_mesh()
        me.transform(ev.matrix_world)
        before = len(src.faces)
        src.from_mesh(me)
        ev.to_mesh_clear()
        src.faces.ensure_lookup_table()
        face_colors += [rgb] * (len(src.faces) - before)
    bmesh.ops.triangulate(src, faces=src.faces)
    src.faces.ensure_lookup_table()
    # Triangulating keeps face order per original face only loosely, so rebuild colours by nearest ORIGINAL part below.
    lo = Vector((min(v.co.x for v in src.verts), min(v.co.y for v in src.verts), min(v.co.z for v in src.verts)))
    hi = Vector((max(v.co.x for v in src.verts), max(v.co.y for v in src.verts), max(v.co.z for v in src.verts)))
    largest = max(hi.x - lo.x, hi.y - lo.y, hi.z - lo.z)
    if largest <= 0:
        src.free()
        return {"error": "Those objects have no size."}
    detail = min(max(float(job.get("detail", 1.0) or 1.0), 0.5), 2.0)
    voxel = largest / (130.0 * detail)

    joined = bpy.data.meshes.new("VoiceCAD blend source")
    src.to_mesh(joined)
    src.free()
    tmp = bpy.data.objects.new("VoiceCAD blend", joined)
    bpy.context.scene.collection.objects.link(tmp)
    try:
        remesh = tmp.modifiers.new("Remesh", "REMESH")
        remesh.mode = "VOXEL"
        remesh.voxel_size = voxel
        remesh.use_smooth_shade = True
        smooth = tmp.modifiers.new("Smooth", "SMOOTH")
        smooth.factor = 0.6
        smooth.iterations = 8
        deps = bpy.context.evaluated_depsgraph_get()
        deps.update()
        out = tmp.evaluated_get(deps).to_mesh()
        out.calc_loop_triangles()
        if len(out.loop_triangles) > BLEND_MAX_TRIANGLES:
            tmp.evaluated_get(deps).to_mesh_clear()
            dec = tmp.modifiers.new("Decimate", "DECIMATE")
            dec.ratio = BLEND_MAX_TRIANGLES / float(len(out.loop_triangles)) * 0.95
            deps = bpy.context.evaluated_depsgraph_get()
            deps.update()
            out = tmp.evaluated_get(deps).to_mesh()
            out.calc_loop_triangles()
        if len(out.loop_triangles) < 4:
            return {"error": "Blending produced no surface. The parts may be too thin; try a higher detail."}

        # Colour every output vertex from the nearest original part (per-part BVH trees, world space).
        trees = []
        for obj in parts:
            data = by_id.get(obj["voicecad_id"], {})
            sent = data.get("look") if isinstance(data.get("look"), dict) else {}
            preset = MATERIAL_PRESETS.get(data.get("material")) or {}
            h = (sent.get("color") or preset.get("color") or data.get("color") or "#8fa3bf").lstrip("#")
            rgb = tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))
            bm = bmesh.new()
            ev = obj.evaluated_get(deps)
            me = ev.to_mesh()
            bm.from_mesh(me)
            ev.to_mesh_clear()
            bm.transform(obj.matrix_world)
            trees.append((BVHTree.FromBMesh(bm), rgb))
            bm.free()
        verts = [v.co.copy() for v in out.vertices]
        colors = array.array("B")
        for co in verts:
            best, best_d = (143, 163, 191), 1e30
            for tree, rgb in trees:
                hit = tree.find_nearest(co)
                if hit[0] is not None and hit[3] < best_d:
                    best_d, best = hit[3], rgb
            colors.extend(best)
        lo = Vector((min(c.x for c in verts), min(c.y for c in verts), min(c.z for c in verts)))
        hi = Vector((max(c.x for c in verts), max(c.y for c in verts), max(c.z for c in verts)))
        size = hi - lo
        centre = (lo + hi) / 2
        sx, sy, sz = max(size.x, 0.01), max(size.y, 0.01), max(size.z, 0.01)
        positions = array.array("f")
        for c in verts:
            # Blender (x, y, z), Z up  ->  VoiceCAD (x, z, -y), Y up; then into the unit box.
            positions.extend(((c.x - centre.x) / sx, (c.z - centre.z) / sz, -(c.y - centre.y) / sy))
        indices = array.array("I")
        for t in out.loop_triangles:
            indices.extend(t.vertices)
        if indices.itemsize != 4:
            indices = array.array("L", indices) if array.array("L").itemsize == 4 else indices
        triangles = len(out.loop_triangles)
        tmp.evaluated_get(deps).to_mesh_clear()
        return {
            "mesh": {
                "positions": base64.b64encode(positions.tobytes()).decode("ascii"),
                "indices": base64.b64encode(indices.tobytes()).decode("ascii"),
                "colors": base64.b64encode(colors.tobytes()).decode("ascii"),
            },
            "width": round(sx, 3), "height": round(sz, 3), "depth": round(sy, 3),
            "centre": {"x": round(centre.x, 3), "y": round(centre.z, 3), "z": round(-centre.y, 3)},
            "triangles": triangles,
        }
    except Exception as exc:
        return {"error": ("Blending failed: %s" % exc)[:200]}
    finally:
        bpy.data.objects.remove(tmp, do_unlink=True)
        if joined.users == 0:
            bpy.data.meshes.remove(joined)


def collect_blends(payload):
    """Main thread: run each waiting blend job not handled yet. Returns upload tasks."""
    tasks = []
    for job in payload.get("blends", []) or []:
        jid = str(job.get("id", ""))
        if not jid or jid in Results.exports_handled:
            continue
        Results.exports_handled.add(jid)
        tasks.append(("blend", (jid, "blend"), blend_parts(job, payload)))
    return tasks


def run_tasks(tasks):
    """Upload a batch (worker thread, or inline in tests). Returns a short summary of what happened."""
    meshes, exported, problems = 0, [], []
    for kind, ident, body in tasks:
        try:
            if kind == "mesh":
                reply = post_json("/api/blender/mesh", body)
                with Results.lock:
                    Results.queued.discard(ident)
                    if reply.get("ok"):
                        Results.uploaded.add(ident)
                        meshes += 1
                    elif not reply.get("stale"):
                        problems.append("mesh for %s refused (%s)" % (ident[0], reply.get("message", "no reason")))
            elif kind == "blend":
                reply = post_json("/api/blender/blend/%s" % urllib.parse.quote(ident[0], safe=""), body)
                if "error" in body:
                    problems.append(body["error"])
                elif reply.get("ok"):
                    exported.append("blended mesh (%d triangles)" % body.get("triangles", 0))
                else:
                    problems.append("blend refused (%s)" % reply.get("message", "no reason"))
            else:
                jid, fmt = ident
                reply = post_json("/api/blender/export/%s" % urllib.parse.quote(jid, safe=""), body)
                if "error" in body:
                    problems.append(body["error"])
                elif reply.get("ok"):
                    exported.append(fmt.upper())
                else:
                    problems.append("%s upload refused (%s)" % (fmt.upper(), reply.get("message", "no reason")))
        except (urllib.error.URLError, OSError, ValueError) as exc:
            with Results.lock:
                if kind == "mesh":
                    Results.queued.discard(ident)
                else:
                    Results.exports_handled.discard(ident[0])
            Link.key = ""  # re-fetch the scene so the task is retried
            problems.append("upload failed (%s)" % exc)
    parts = []
    if meshes:
        parts.append("Uploaded %d finished mesh%s" % (meshes, "" if meshes == 1 else "es"))
    if exported:
        parts.append("Exported " + ", ".join(exported))
    parts += problems
    if parts:
        Results.last = "; ".join(parts)
    return Results.last


def _worker_loop():
    while True:
        tasks = Results.outbox.get()
        if tasks is None:
            return
        try:
            run_tasks(tasks)
        except Exception as exc:  # never let the worker die
            Results.last = "Upload error: %s" % exc


def process_results(payload, inline=False):
    """Main thread, after apply_scene: compute finished meshes and exports, then hand them to the worker.

    With inline=True (headless tests) the uploads run right here and the summary is returned.
    """
    tasks = collect_mesh_uploads(payload) + collect_exports(payload) + collect_blends(payload)
    if not tasks:
        return ""
    with Results.lock:
        Results.queued.update(ident for kind, ident, _ in tasks if kind == "mesh")
    if inline:
        return run_tasks(tasks)
    if Results.worker is None or not Results.worker.is_alive():
        Results.worker = threading.Thread(target=_worker_loop, name="voicecad-uploads", daemon=True)
        Results.worker.start()
    Results.outbox.put(tasks)
    return ""


def _apply_timer():
    if not Link.running:
        return None
    payload = None
    while not Link.inbox.empty():
        payload = Link.inbox.get_nowait()  # only the newest scene matters
    if payload is not None and Link.auto and bpy.data.filepath and bpy.data.collections.get(COLLECTION) is None:
        # Connected by itself while the user has their own saved file open: leave that file alone (units,
        # clipping, shading, objects) until they press Connect. New files and VoiceCAD files mirror at once.
        Link.status = "Ready - press Connect to bring your project into this file"
        payload = None
    if payload is not None:
        try:
            if Link.units_url != Link.url:  # first scene from this project: millimetres, and show its link
                setup_units(bpy.context.scene)
                Link.units_url = Link.url
                if bpy.context.scene.voicecad_url != Link.url:
                    bpy.context.scene.voicecad_url = Link.url
            apply_scene(payload)
            if not Link.viewport_done and (payload.get("objects") or payload.get("previews")):
                Link.viewport_done = True
                show_materials_in_viewports()
            Link.applied_revision = payload["revision"]
            Link.status = "Connected — in sync (revision %d)" % payload["revision"]
        except Exception as exc:  # keep the link alive and show the problem in the panel
            Link.status = "Sync error: %s" % exc
        else:
            try:
                process_results(payload)
            except Exception as exc:
                Results.last = "Blender tools error: %s" % exc
        for window in bpy.context.window_manager.windows:
            for area in window.screen.areas:
                if area.type == "VIEW_3D":
                    area.tag_redraw()
    return 0.15


def start(url, follow=None):
    """Start mirroring. url=None waits for the paired browser to open a project (auto mode)."""
    stop()
    Link.following = bool(LINK_CODE and site_root()) if follow is None else follow
    Link.viewport_done = False
    Link.last_follow = 0.0
    Link.units_url = None
    Link.url = url
    Link.key = ""
    Link.applied_revision = None
    Link.status = "Connecting…"
    with Results.lock:  # a new backend (or restarted one) starts with nothing uploaded
        Results.uploaded.clear()
        Results.queued.clear()
        Results.exports_handled.clear()
    Results.last = ""
    Link.running = True
    Link.thread = threading.Thread(target=_poll_loop, name="voicecad-bridge", daemon=True)
    Link.thread.start()
    bpy.app.timers.register(_apply_timer, first_interval=0.1, persistent=True)


def stop():
    Link.running = False
    if Link.thread is not None:
        Link.thread.join(timeout=3.0)
        Link.thread = None
    Link.status = "Not connected"


# ---------------------------------------------------------------- UI


class VOICECAD_OT_connect(bpy.types.Operator):
    bl_idname = "voicecad.connect"
    bl_label = "Connect to VoiceCAD"
    bl_description = "Mirror the VoiceCAD scene into this Blender scene (units are set to millimetres)"

    def execute(self, context):
        Link.auto = False  # the user asked for this file to be used
        if LINK_CODE and site_root():
            # Paired with a browser: connect to whatever project it has open (falls back to the typed link).
            typed = effective_url(context.scene.voicecad_url)
            start(typed if typed and typed != LOCAL_URL else None, follow=True)
            return {"FINISHED"}
        setup_units(context.scene)
        url = effective_url(context.scene.voicecad_url)
        if url != context.scene.voicecad_url:
            context.scene.voicecad_url = url  # show the scene link the add-on came with
        start(url)
        return {"FINISHED"}


class VOICECAD_OT_disconnect(bpy.types.Operator):
    bl_idname = "voicecad.disconnect"
    bl_label = "Disconnect"
    bl_description = "Stop mirroring. Objects already in the scene are kept"

    def execute(self, context):
        stop()
        return {"FINISHED"}


class VOICECAD_PT_panel(bpy.types.Panel):
    bl_label = "VoiceCAD"
    bl_idname = "VOICECAD_PT_panel"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "VoiceCAD"

    def draw(self, context):
        layout = self.layout
        layout.prop(context.scene, "voicecad_url", text="Backend")
        if Link.running:
            layout.operator("voicecad.disconnect", icon="UNLINKED")
        else:
            layout.operator("voicecad.connect", icon="LINKED")
        layout.label(text=Link.status)
        if LINK_CODE and site_root():
            layout.label(text="Follows the project open in your browser", icon="LINKED")
        layout.label(text="Cyan wireframe = proposed, not applied")
        layout.separator()
        layout.label(text=TOOLS_LINE, icon="MODIFIER")
        if Results.last:
            layout.label(text=Results.last)


CLASSES = (VOICECAD_OT_connect, VOICECAD_OT_disconnect, VOICECAD_PT_panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.voicecad_url = bpy.props.StringProperty(
        name="VoiceCAD backend", default=DEFAULT_URL,
        description="VoiceCAD scene link (https://…/s/<id>) or the local app (http://127.0.0.1:8787)")
    if LINK_CODE and site_root():
        # Paired with a browser: connect by itself shortly after Blender starts, and wait for a project to be opened.
        bpy.app.timers.register(_auto_start, first_interval=2.0, persistent=True)


def _auto_start():
    if not Link.running:
        start(None, follow=True)
        Link.auto = True
    return None  # run once


def unregister():
    stop()
    del bpy.types.Scene.voicecad_url
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    register()
