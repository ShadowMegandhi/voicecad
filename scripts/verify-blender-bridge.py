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
check("monkey is red", tuple(round(c, 2) for c in objs["obj_3"].data.materials[0].diffuse_color[:3]) == (0.9, 0.28, 0.3))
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

print("\n%s" % ("ALL CHECKS PASSED" if not failures else "%d CHECK(S) FAILED: %s" % (len(failures), failures)))
sys.exit(1 if failures else 0)
