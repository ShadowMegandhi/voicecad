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
BLENDER_SHAPES = ("box", "cylinder", "sphere", "monkey", "cone", "pyramid", "wedge", "ellipsoid")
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
    if shape == "box":
        return {"x": d["width"], "y": d["height"], "z": d["depth"]}
    if shape == "cylinder":
        return {"x": d["diameter"], "y": d["height"], "z": d["diameter"]}
    if shape == "sphere":
        return {"x": d["diameter"], "y": d["diameter"], "z": d["diameter"]}
    if shape == "monkey":
        k = d["height"] / SUZANNE_HEIGHT
        return {"x": 2.734375 * k, "y": d["height"], "z": 1.703125 * k}
    if shape == "cone":
        return {"x": d["diameter"], "y": d["height"], "z": d["diameter"]}
    if shape in ("pyramid", "wedge", "ellipsoid"):
        return {"x": d["width"], "y": d["height"], "z": d["depth"]}
    raise ValueError("Unsupported shape: %r" % shape)


def build_mesh(mesh, data):
    """Regenerate the mesh from exact parameters (1 Blender unit = 1 mm)."""
    d = data["dimensions"]
    shape = data["shape"]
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
    smooth = shape in ("sphere", "monkey", "ellipsoid")
    for face in bm.faces:
        face.smooth = smooth
    bm.to_mesh(mesh)
    bm.free()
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
    if override is None:
        h = hex_color.lstrip("#")
        rgba = tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)) + (1.0,)
    else:
        rgba = override
    name = "VoiceCAD %s" % obj["voicecad_id"]
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    mat.diffuse_color = rgba
    if mat.node_tree is not None:
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf is not None:
            bsdf.inputs["Base Color"].default_value = rgba
    if not obj.data.materials:
        obj.data.materials.append(mat)
    else:
        obj.data.materials[0] = mat
    obj.color = rgba


def sync_object(col, existing, data, preview=False):
    oid = (PREVIEW_ID + data["id"]) if preview else data["id"]
    signature = json.dumps([data["shape"], data["dimensions"], data.get("holes", [])], sort_keys=True)
    obj = existing.get(oid)
    if obj is None:
        obj = bpy.data.objects.new(data["name"], bpy.data.meshes.new(data["name"]))
        obj["voicecad_id"] = oid
        col.objects.link(obj)
    if obj.get("voicecad_sig") != signature:
        build_mesh(obj.data, data)
        clear_holes(obj)
        add_holes(col, obj, data)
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
    else:
        set_color(obj, data["color"], RED if data.get("pendingDelete") else None)
    return obj


def apply_scene(payload, scene=None):
    """Make Blender match a VoiceCAD scene payload. Only objects tagged by this add-on are touched."""
    scene = scene or bpy.context.scene
    col = get_collection(scene)
    existing = {o["voicecad_id"]: o for o in col.objects if "voicecad_id" in o}
    keep = set()
    for data in payload["objects"]:
        if data["shape"] not in BLENDER_SHAPES:
            continue  # web-only shape: skipped (and removed below if it was here), never substituted
        sync_object(col, existing, data)
        keep.add(data["id"])
    for data in payload.get("previews", []):
        if data["shape"] not in BLENDER_SHAPES:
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


def effective_url(scene_value):
    """The backend to use. A per-scene download replaces a stale local address left in the .blend file."""
    url = (scene_value or "").strip()
    if DEFAULT_URL != LOCAL_URL and url in ("", LOCAL_URL, "http://localhost:8787"):
        return DEFAULT_URL
    return url or DEFAULT_URL


class Link:
    url = DEFAULT_URL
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
    Link.key = payload["key"]
    return payload


def _poll_loop():
    while Link.running:
        try:
            payload = poll_once()
            if payload is not None:
                Link.inbox.put(payload)
            if Link.status.startswith("Waiting") or Link.status == "Connecting…":
                Link.status = "Connected"
            time.sleep(0.25)
        except (urllib.error.URLError, OSError, ValueError):
            hint = "is 'npm run dev' running?" if "127.0.0.1" in Link.url or "localhost" in Link.url else "check the link and your internet"
            Link.status = "Waiting for VoiceCAD at %s (%s)" % (Link.url, hint)
            Link.key = ""
            time.sleep(1.0)


def _apply_timer():
    if not Link.running:
        return None
    payload = None
    while not Link.inbox.empty():
        payload = Link.inbox.get_nowait()  # only the newest scene matters
    if payload is not None:
        try:
            apply_scene(payload)
            Link.applied_revision = payload["revision"]
            Link.status = "Connected — in sync (revision %d)" % payload["revision"]
        except Exception as exc:  # keep the link alive and show the problem in the panel
            Link.status = "Sync error: %s" % exc
        for window in bpy.context.window_manager.windows:
            for area in window.screen.areas:
                if area.type == "VIEW_3D":
                    area.tag_redraw()
    return 0.15


def start(url):
    stop()
    Link.url = url
    Link.key = ""
    Link.applied_revision = None
    Link.status = "Connecting…"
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
        layout.label(text="Cyan wireframe = proposed, not applied")


CLASSES = (VOICECAD_OT_connect, VOICECAD_OT_disconnect, VOICECAD_PT_panel)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.Scene.voicecad_url = bpy.props.StringProperty(
        name="VoiceCAD backend", default=DEFAULT_URL,
        description="VoiceCAD scene link (https://…/s/<id>) or the local app (http://127.0.0.1:8787)")


def unregister():
    stop()
    del bpy.types.Scene.voicecad_url
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    register()
