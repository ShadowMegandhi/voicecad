# VoiceCAD modelling tools — what exists, what to build next, and how

Written 2026-11-28. This is a design document, not a feature list: only the tools marked **Built** exist.

## Where VoiceCAD can beat Blender (and where it shouldn't try)

Blender has hundreds of tools because it covers sculpting, rigging, animation, simulation, rendering and
video. Matching that list is years of work and is not the goal. VoiceCAD's advantage is narrower:

- **Say it, get exact editable geometry.** A sentence becomes parts with real dimensions, not a mesh you
  then have to measure.
- **Nothing changes until you've seen it.** PrecisionGuard shows what was understood and what will change.
- **Everything is a parameter.** Any size can be changed again later, by voice, text or the inspector.

So the tool list below is chosen by one test: *does it turn an intention into precise, editable geometry
faster than clicking through a modelling program?* Sculpting, rigging, animation, UV/texturing and render
tools fail that test and are out of scope.

## How every tool must be built here (the rules that keep it reliable)

1. **A tool is a command.** It is validated in `server/store.ts`, proposed through PrecisionGuard, confirmed
   once, and undone in one step. Voice (MCP in `mcp/tools.ts`), typed text (`server/parser.ts`) and the UI
   all send the same command.
2. **The result is ordinary objects with parameters** (shapes from `shared/shapes.ts`, optionally grouped as
   a design). Then move, resize, edit, export and the Blender mirror keep working without new code.
3. **No guessed engineering sizes.** A missing size is rejected, or — for conversational requests — filled
   with a typical value that is listed in the proposal as an assumption.
4. **Only show what works.** No toolbar button for an unbuilt tool.

## Built

| Tool | How you use it | How it is built |
| --- | --- | --- |
| Shape library (11 solids) | Add shape, or "create a cone 30 mm diameter and 40 mm tall" | Registry in `shared/shapes.ts` |
| Describe it (AI designer) | "build a simple chair about 90 cm tall" | Megh's `server/designer.ts`; drafts a multi-part design |
| Desk / table template | "can you build me a desk" | `table` command; typical sizes listed as assumptions |
| Through-holes | "drill a 10 mm hole through the base plate" | Exact profile extrusion, no boolean |
| Move, rotate, place on top, duplicate, rename, colour, delete | voice / text / inspector | existing commands |
| Materials: 36 presets, roughness / metalness / opacity, ten textures with scale and rotation | voice / text / inspector | `material` (applies at once, undoable; one object, a design name, several targets or the selection) |
| Box select (hold Z + drag), select all, delete / duplicate the selection | viewport / keyboard / voice / text | `select` with `targets` or `"all"`; `delete` / `duplicate` with `targets` or no target |
| Keyboard shortcuts | keyboard | listed in the app: toolbar keyboard button or `?` |
| Resize whole object or design | "make the desk a little bigger", "resize the desk to 1400 mm wide" | `scale` command, uniform |
| **Draw lines** | Draw button: click points or type length + angle per segment, one width and height; or "draw a line 500 mm long, 20 mm wide and 10 mm tall at 90 degrees"; MCP `draw_path` | `path` command → a box per segment and a round joint per corner, grouped as one design |

### Draw lines — design notes

- Points lie on the ground plane. Angles are read in the top view: 0° points right (+X), 90° points away (−Z).
- Clicks snap to 10 mm; typed lengths and angles are exact. Width and height are required.
- Up to 20 segments. "Close the shape" joins the last point to the first (a frame or outline).
- Because the result is boxes and cylinders, Blender mirrors it with the builders it already has.
- Limits: straight segments only; the line sits on the ground; a closed outline is a frame, not a filled plate.

## Next, in order (each is small because of rule 2)

| # | Tool | Why it matters | Design | Size |
| --- | --- | --- | --- | --- |
| 1 | **Pattern** (row / grid / circle of copies) | "four legs", "six bolts in a circle" in one sentence | `pattern` command: N copies of an object or design with a spacing, or around an axis with an angle. Produces a design of ordinary copies. | Small |
| 2 | **Mirror** | Symmetric parts without arithmetic | `mirror` command across the X = c or Z = c plane: copies with mirrored position and rotation. Wedge needs a mirrored variant flag. | Small |
| 3 | **Align and distribute** | "centre the boss on the plate", "space these evenly" | `align` command using existing bounding boxes; proposes moves only. | Small |
| 4 | **Change one overall size of a design** | "make the desk wider" without making it taller | Store the template parameters on the design (width, depth, leg thickness…) and regenerate its parts; for AI designs, ask the designer for a revised part list and propose it as a replace. Needs a replace-design operation in the store. | Medium |
| 5 | **Move / rotate gizmo** | Direct manipulation next to voice | drei `TransformControls`; local preview while dragging, one `move` / `rotate` command on release, so validation and PrecisionGuard still apply. | Medium |
| 6 | **Tube, torus, rounded box** | Hollow and soft-edged parts | New registry shapes. Needs one more parameter key each (inner diameter, tube diameter, corner radius) through Zod, parser and inspector. | Medium |
| 7 | **Filled profile** (extrude a closed outline) | Custom plates and brackets from a drawing | Reuse the Draw tool's points; new shape `profile` holding its points, built with `THREE.ExtrudeGeometry` (already used for holes). Needs points stored on the object and a matching Blender builder. | Medium |
| 8 | **Revolve** (lathe a profile) | Knobs, vases, chess pieces | Same points, `THREE.LatheGeometry` (already used for the hemisphere). | Medium |
| 9 | **Open / save project** | Don't lose work; share a model | JSON import with the same Zod validation as commands, a schema version, size limits. Export already exists. | Medium |
| 10 | **OBJ / GLB export** | Hand-off to other tools | `OBJExporter` / `GLTFExporter` ship with three.js; same committed-only scene as STL. | Small |
| 11 | **Orthographic views, fit selection, measure between two points** | Precision work | Camera toggle and a read-only measure overlay; no model changes. | Small |
| 12 | **Material presets** (steel, wood, plastic…) | Readable, good-looking models | Colour + roughness + metalness per object; appearance only, clearly not a physical simulation. | Small |

## Later (real work, worth doing properly or not at all)

| Tool | What it needs | Honest note |
| --- | --- | --- |
| Union / subtract / intersect between any solids | A robust mesh boolean library (Manifold, Apache-2.0, has a WebAssembly build) and a decision on how results stay editable | Results are meshes, so "exact volume" and parametric editing no longer apply to them. Keep the existing exact holes. |
| Fillet and chamfer on arbitrary edges | A CAD kernel (OpenCascade via WebAssembly) | Too heavy for this codebase today; the rounded-box shape covers the common case. |
| Editing regions of a mesh (Suzanne's ears) | Named vertex groups and a deformation applied identically in the browser and in Blender | The monkey is one mesh, not parts. A separate parametric character made of parts is the cheaper route. |
| Vertex / edge / face editing | A half-edge mesh structure, selection modes, a second undo granularity | This is the core of a mesh modeller; a separate project. |
| Two-way Blender sync | Change detection and conflict rules in the add-on | Today the mirror is one-way by design. |

## Out of scope

Sculpting, rigging, animation, physics, texturing and UVs, rendering and compositing, and claims of
manufacturing readiness or structural analysis.

## Research note

The list above comes from working knowledge of Blender, Onshape, Fusion, FreeCAD, Shapr3D, Tinkercad and
OpenSCAD, and from reading this codebase; the product sites were not browsed for this document. The
library names (Manifold, OpenCascade, three.js exporters, drei TransformControls) should be re-checked for
current versions and licences before anything is added to `package.json`.
