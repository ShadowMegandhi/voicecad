"""Headless check of the Blender add-on against a running VoiceCAD backend.

Needs Blender's Python module:  pip install bpy   (or run with Blender's own Python).
Usage:  python scripts/verify-blender-bridge.py [http://127.0.0.1:8787]

Drives the backend with typed commands, lets the add-on pull and apply each scene, then compares
what Blender actually built (evaluated meshes, Boolean holes included) with the web/STL geometry
and the closed-form volumes.
"""
import importlib.util
import json
import pathlib
import shutil
import subprocess
import sys
import urllib.request

import bpy  # isort: skip — must come before bmesh when used as a module
import bmesh

ROOT = pathlib.Path(__file__).resolve().parent.parent
# Under real Blender (`blender -b --python this.py -- URL`) Blender's own flags fill sys.argv; only args
# after "--" are ours.
_args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
URL = _args[0] if _args else "http://127.0.0.1:8787"

spec = importlib.util.spec_from_file_location("voicecad_bridge", ROOT / "blender" / "voicecad_bridge.py")
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)
bridge.register()
bridge.Link.url = URL
bridge.setup_units(bpy.context.scene)

failures = []


def check(label, ok, detail=""):
    print(("  ok   " if ok else "  FAIL ") + label + (("  " + detail) if detail else ""))
    if not ok:
        failures.append(label)


def say(text):
    req = urllib.request.Request(URL + "/api/text", data=json.dumps({"text": text}).encode(), headers={"Content-Type": "application/json"})
    try:
        return json.loads(urllib.request.urlopen(req).read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read())


def sync():
    """One poll + apply, exactly what the add-on's thread and timer do."""
    bridge.Link.key = ""
    payload = bridge.poll_once()
    bridge.apply_scene(payload)
    bridge.Link.applied_revision = payload["revision"]
    return payload


def blender_objects():
    return {o["voicecad_id"]: o for o in bpy.data.collections["VoiceCAD"].objects if "voicecad_id" in o}


def measure(obj):
    """World-space bounding box (in VoiceCAD axes) and volume of what Blender actually evaluates."""
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    ev = obj.evaluated_get(deps)
    mesh = ev.to_mesh()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.transform(ev.matrix_world)
    pts = [(v.co.x, v.co.z, -v.co.y) for v in bm.verts]  # Blender -> VoiceCAD axes
    vol = bm.calc_volume()
    bm.free()
    ev.to_mesh_clear()
    return [min(p[i] for p in pts) for i in range(3)], [max(p[i] for p in pts) for i in range(3)], vol


def compare(payload):
    npx = shutil.which("npx") or "npx"  # Windows needs the full npx.cmd path when shell=False
    ref = json.loads(subprocess.run([npx, "tsx", "scripts/blender-reference.ts"], input=json.dumps(payload), text=True,
                                    capture_output=True, cwd=ROOT, check=True).stdout)
    objs = blender_objects()
    for r in ref:
        lo, hi, vol = measure(objs[r["id"]])
        size = max(hi[i] - lo[i] for i in range(3))
        off = max(max(abs(lo[i] - r["min"][i]), abs(hi[i] - r["max"][i])) for i in range(3))
        check("%s: Blender bounding box matches web mesh" % r["name"], off <= 0.005 * size + 1e-4, "max diff %.4f mm" % off)
        if r["exactVolume"] is not None:
            err = abs(vol - r["exactVolume"]) / r["exactVolume"]
            check("%s: Blender volume matches exact formula" % r["name"], err < 0.005,
                  "blender %.1f  exact %.1f  web mesh %.1f mm3" % (vol, r["exactVolume"], r["meshVolume"]))
        else:
            err = abs(vol - r["meshVolume"]) / abs(r["meshVolume"])
            check("%s: Blender mesh matches web mesh volume" % r["name"], err < 0.001, "blender %.1f  web %.1f" % (vol, r["meshVolume"]))


print("Blender", bpy.app.version_string, "->", URL)
for line in ["reset scene", "confirm"]:
    say(line)

print("1. demo parts + pending preview")
for line in ["create a box named base plate, 80 millimetres wide, 50 millimetres deep and 10 millimetres tall", "confirm",
             "create a cylinder named mounting boss, 20 millimetres in diameter and 30 millimetres tall", "confirm",
             "place mounting boss on top of base plate", "confirm",
             "change the base plate width to 100 millimetres"]:
    say(line)
p = sync()
objs = blender_objects()
check("two committed objects + one preview object in Blender", set(objs) == {"obj_1", "obj_2", "__preview__obj_1"}, str(sorted(objs)))
check("preview is wireframe, not rendered", objs["__preview__obj_1"].display_type == "WIRE" and objs["__preview__obj_1"].hide_render)
check("committed plate still 80 mm wide while proposal is pending", abs(objs["obj_1"].dimensions.x - 80) < 1e-4)
check("preview shows the proposed 100 mm", abs(objs["__preview__obj_1"].dimensions.x - 100) < 1e-4)
check("scene units are millimetres", bpy.context.scene.unit_settings.length_unit == "MILLIMETERS" and abs(bpy.context.scene.unit_settings.scale_length - 0.001) < 1e-9)
say("actually, make it 90 millimetres")
say("confirm")
p = sync()
objs = blender_objects()
check("preview removed after confirm; plate is 90 mm", "__preview__obj_1" not in objs and abs(objs["obj_1"].dimensions.x - 90) < 1e-4)
compare(p)

print("2. holes (Boolean modifiers)")
for line in ["drill a 10 millimetre hole through the base plate at x 30 z 12", "confirm",
             "drill a 6 mm hole through the base plate at x -30 z -12", "confirm",
             "move mounting boss to x 150 y 15 z 0", "confirm",
             "drill an 8 mm hole through the mounting boss", "confirm"]:
    r = say(line)
    if not r.get("ok"):
        check("command accepted: " + line, False, r.get("message", ""))
p = sync()
objs = blender_objects()
mods = [m for m in objs["obj_1"].modifiers if m.type == "BOOLEAN"]
check("plate has two live Boolean DIFFERENCE modifiers", len(mods) == 2 and all(m.operation == "DIFFERENCE" and m.object for m in mods))
compare(p)

print("3. rotation + monkey + colour + pending delete")
for line in ["rotate the base plate 30 degrees about y", "confirm", "rotate the base plate 20 degrees about x", "confirm",
             "rotate the mounting boss 90 degrees about z", "confirm",
             "create a monkey named suzanne 60 millimetres tall", "confirm",
             "move suzanne to x -120 y 30 z 40", "confirm", "rotate suzanne 45 degrees about y", "confirm",
             "colour suzanne red", "delete the mounting boss"]:
    r = say(line)
    if not r.get("ok"):
        check("command accepted: " + line, False, r.get("message", ""))
p = sync()
objs = blender_objects()
compare(p)
check("monkey has Blender's Suzanne topology (507 vertices)", len(objs["obj_3"].data.vertices) == 507)
monkey_hex = next(o["color"] for o in p["objects"] if o["id"] == "obj_3")
check("monkey is red (its VoiceCAD colour, converted to Blender's linear colour space)",
      all(abs(a - b) < 1e-3 for a, b in zip(objs["obj_3"].data.materials[0].diffuse_color[:3], bridge.hex_to_linear(monkey_hex)[:3]))
      and monkey_hex.lower() != "#8fa3bf", monkey_hex)
check("object pending deletion is still present, shown red", "obj_2" in objs and objs["obj_2"].data.materials[0].diffuse_color[0] > 0.9)
say("confirm")
sync()
objs = blender_objects()
leftovers = [o.name for o in bpy.data.collections["VoiceCAD"].objects if o.get("voicecad_cutter") and o.parent is None]
check("deleted object and its hole cutter are gone from Blender", "obj_2" not in objs and not leftovers, str(leftovers))

print("4. undo returns Blender to the previous state")
say("undo")
sync()
check("undo restores the deleted object in Blender", "obj_2" in blender_objects())

print("5. backend sees the Blender link")
state = json.loads(urllib.request.urlopen(URL + "/api/scene").read())["state"]
bridge.poll_once()
state = json.loads(urllib.request.urlopen(URL + "/api/scene").read())["state"]
check("backend reports Blender connected and in sync", state["blender"]["connected"] and state["blender"]["appliedRevision"] == state["revision"], json.dumps(state["blender"]))

print("6. Blender tools: materials, rounded edges, smoothing, finished-mesh upload, export")


def api(path, body=None):
    req = urllib.request.Request(URL + path, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        return json.loads(urllib.request.urlopen(req).read())
    except urllib.error.HTTPError as e:
        return json.loads(e.read())


def scene_state():
    return api("/api/scene")["state"]


def command(cmd):
    """A structured command; confirms it if PrecisionGuard made it a pending proposal."""
    r = api("/api/command", {"command": cmd})
    check("command accepted: %s" % json.dumps(cmd), bool(r.get("ok")), r.get("message", ""))
    if scene_state().get("pending"):
        api("/api/confirm", {})
    return r


def bsdf_of(obj):
    mat = obj.data.materials[0]
    return mat, mat.node_tree.nodes.get("Principled BSDF")


def near(a, b, tol=1e-3):
    return all(abs(x - y) <= tol for x, y in zip(a, b))


command({"type": "material", "target": "base plate", "material": "wood"})
command({"type": "material", "target": "suzanne", "material": "metal"})
command({"type": "material", "target": "mounting boss", "material": "glass"})
p = sync()
objs = blender_objects()
mat, bsdf = bsdf_of(objs["obj_1"])
check("plate uses the shared 'VoiceCAD Wood' Principled BSDF preset",
      mat.name == "VoiceCAD Wood" and bsdf is not None
      and near(bsdf.inputs["Base Color"].default_value[:3], bridge.hex_to_linear("#a0703f")[:3])
      and abs(bsdf.inputs["Roughness"].default_value - 0.7) < 1e-4 and bsdf.inputs["Metallic"].default_value == 0,
      mat.name)
check("wood has procedural grain driving the base colour", bsdf.inputs["Base Color"].is_linked)
mat, bsdf = bsdf_of(objs["obj_3"])
check("suzanne is metal that keeps its own red colour (metallic 1, roughness 0.25)", mat.name == "VoiceCAD Metal %s" % monkey_hex.lower()
      and abs(bsdf.inputs["Metallic"].default_value - 1) < 1e-4 and abs(bsdf.inputs["Roughness"].default_value - 0.25) < 1e-4
      and near(bsdf.inputs["Base Color"].default_value[:3], bridge.hex_to_linear(monkey_hex)[:3]), mat.name)
mat, bsdf = bsdf_of(objs["obj_2"])
trans = bsdf.inputs.get("Transmission Weight") or bsdf.inputs.get("Transmission")
check("mounting boss is 'VoiceCAD Glass' (transmission 1, roughness 0.05)", mat.name == "VoiceCAD Glass"
      and trans is not None and abs(trans.default_value - 1) < 1e-4 and abs(bsdf.inputs["Roughness"].default_value - 0.05) < 1e-4)

command({"type": "finish", "target": "base plate", "bevel": 3})
p = sync()
objs = blender_objects()
names = [(m.name, m.type) for m in objs["obj_1"].modifiers]
check("bevel modifier comes before the hole Booleans",
      [t for _, t in names] == ["BEVEL", "BOOLEAN", "BOOLEAN"], str(names))
bev = objs["obj_1"].modifiers["VoiceCAD Bevel"]
check("bevel is 3 mm, 3 segments, angle-limited", abs(bev.width - 3) < 1e-6 and bev.segments == 3 and bev.limit_method == "ANGLE")
plate = next(o for o in p["objects"] if o["id"] == "obj_1")
check("backend asks Blender for the plate's finished mesh", plate.get("wantMesh") is True and plate.get("meshKey"))
summary = bridge.process_results(p, inline=True)
state = scene_state()
check("finished mesh upload accepted (blenderMeshes populated)", state["blenderMeshes"].get("obj_1") == plate["meshKey"], summary)
check("an unchanged scene does not upload again", bridge.process_results(p, inline=True) == "")


def uploaded_box(oid):
    m = api("/api/blender/mesh/" + oid)
    pos = m["positions"]
    pts = [pos[i:i + 3] for i in range(0, len(pos), 3)]
    return [min(q[i] for q in pts) for i in range(3)], [max(q[i] for q in pts) for i in range(3)], len(m["indices"]) // 3


d = next(o for o in state["objects"] if o["id"] == "obj_1")["dimensions"]
half = [d["width"] / 2, d["height"] / 2, d["depth"] / 2]
lo, hi, tris = uploaded_box("obj_1")
off = max(max(abs(lo[i] + half[i]), abs(hi[i] - half[i])) for i in range(3))
check("uploaded mesh bounding box = plate size in VoiceCAD's local Y-up frame (no cutters)", off <= 0.5,
      "min %s max %s, %d triangles, max diff %.3f mm" % (lo, hi, tris, off))

command({"type": "finish", "target": "base plate", "smooth": 2})
p = sync()
objs = blender_objects()
names = [(m.name, m.type) for m in objs["obj_1"].modifiers]
check("order is bevel, hole Booleans, subdivision last",
      [t for _, t in names] == ["BEVEL", "BOOLEAN", "BOOLEAN", "SUBSURF"], str(names))
sub = objs["obj_1"].modifiers["VoiceCAD Smooth"]
check("subdivision levels = render levels = 2", sub.levels == 2 and sub.render_levels == 2)
plate = next(o for o in p["objects"] if o["id"] == "obj_1")
summary = bridge.process_results(p, inline=True)
state = scene_state()
check("smoothed mesh uploaded under its new key", state["blenderMeshes"].get("obj_1") == plate["meshKey"], summary)
lo, hi, tris = uploaded_box("obj_1")
check("smoothed mesh stays inside the plate's box", all(lo[i] >= -half[i] - 0.5 and hi[i] <= half[i] + 0.5 for i in range(3)),
      "min %s max %s, %d triangles" % (lo, hi, tris))

MAGIC = {"glb": lambda b: b[:4] == b"glTF", "fbx": lambda b: b.startswith(b"Kaydara FBX Binary"),
         "obj": lambda b: b"\nv " in b and b"\nf " in b}
for fmt in ("glb", "fbx", "obj"):
    bridge.poll_once()  # heartbeat: the backend only accepts export requests while Blender is connected
    r = api("/api/export/request", {"format": fmt})
    if not r.get("ok"):
        check("%s export requested" % fmt.upper(), False, r.get("message", ""))
        continue
    jid = r["job"]["id"]
    p = sync()
    check("%s job reaches Blender in the scene payload" % fmt.upper(), any(j["id"] == jid for j in p.get("exports", [])))
    summary = bridge.process_results(p, inline=True)
    job = next((j for j in scene_state()["exports"] if j["id"] == jid), {})
    check("%s export ready" % fmt.upper(), job.get("status") == "ready" and job.get("size", 0) > 0, "%s  %s" % (job, summary))
    try:
        blob = urllib.request.urlopen(URL + "/api/export/file/" + jid).read()
    except urllib.error.HTTPError as e:
        blob = b""
    check("%s file downloads (%d bytes) and looks like %s" % (fmt.upper(), len(blob), fmt.upper()),
          job.get("size") == len(blob) and MAGIC[fmt](blob))
    if fmt == "glb" and MAGIC["glb"](blob):
        # glTF is in metres: the whole design must span ~0.09 m (the 90 mm plate), not 90 "metres".
        import struct
        jlen = struct.unpack_from("<I", blob, 12)[0]
        gltf = json.loads(blob[20:20 + jlen])
        acc = [gltf["accessors"][prim["attributes"]["POSITION"]] for m in gltf["meshes"] for prim in m["primitives"]]
        nodes_scale = [n.get("scale", [1, 1, 1]) for n in gltf.get("nodes", [])]
        widest = max(max(a["max"][i] - a["min"][i] for i in range(3)) * max(max(s) for s in nodes_scale or [[1]]) for a in acc)
        check("GLB is in metres (largest part spans %.4f m)" % widest, 0.01 < widest < 0.2)
check("export restored the user's selection (cutters untouched, previews never selected)",
      not any(o.select_get() for o in bpy.data.collections["VoiceCAD"].objects if o.get("voicecad_cutter")))

print("7. imported model (a file added on the website) is fetched and built at its size")
import array
import base64

# A tetrahedron in the import wire format: unit box centred on the origin, VoiceCAD axes (Y up).
tetra_pos = array.array("f", [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5])
tetra_idx = array.array("I", [0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3])
wire = {"positions": base64.b64encode(tetra_pos.tobytes()).decode(), "indices": base64.b64encode(tetra_idx.tobytes()).decode()}
r = api("/api/import/model", {"name": "tetra part.stl", "mesh": wire, "width": 30, "height": 60, "depth": 90})
check("import accepted as a proposal", r.get("ok") and r.get("outcome") == "pending", r.get("message", ""))
p = sync()
prev = [o for o in bpy.data.collections["VoiceCAD"].objects if str(o.get("voicecad_id", "")).startswith(bridge.PREVIEW_ID)]
check("import preview is the real model (4 faces), not a placeholder box", len(prev) == 1 and len(prev[0].data.polygons) == 4,
      str([len(o.data.polygons) for o in prev]))
say("confirm")
p = sync()
imp = next((o for o in p["objects"] if o["shape"] == "import"), None)
check("confirmed import is in the scene with a mesh id", bool(imp and imp.get("meshId")))
if imp:
    lo, hi, vol = measure(blender_objects()[imp["id"]])
    size = [round(hi[i] - lo[i], 3) for i in range(3)]
    check("Blender built it at 30 x 60 x 90 mm (VoiceCAD X, Y, Z), resting on the ground", size == [30, 60, 90] and abs(lo[1]) < 1e-3,
          "size %s, bottom at Y %.3f" % (size, lo[1]))
    check("its volume is the tetrahedron's (27000 mm3) - faces the right way out", abs(vol - 27000) < 1, "%.1f" % vol)
    command({"type": "modify", "target": imp["name"], "height": 120})
    say("confirm")
    sync()
    lo, hi, vol = measure(blender_objects()[imp["id"]])
    check("resizing by voice stretches the model (height 120 mm)", abs((hi[1] - lo[1]) - 120) < 1e-3, "%.3f" % (hi[1] - lo[1]))

print("\n%s" % ("ALL CHECKS PASSED" if not failures else "%d CHECK(S) FAILED: %s" % (len(failures), failures)))
sys.exit(1 if failures else 0)
