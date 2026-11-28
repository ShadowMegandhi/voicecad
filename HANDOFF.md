# VoiceCAD — engineering handoff

Read this, then `BUILD_STATUS.md` and `REMAINING_TASKS.md`. A paste-in prompt for a new session is in
`RESUME_PROMPT.md`. Last updated 2026-11-28 ~2:15 pm EST. Hackathon feature freeze 3:15 pm, deadline 4:00 pm.

## A. What this is

VoiceCAD is a voice-controlled parametric modeller for the Terminal X26 hackathon. You speak to VoiceOS;
VoiceOS calls VoiceCAD's MCP tools; every geometry change is first shown as a **PrecisionGuard** proposal
(what was understood, current → proposed values, a cyan ghost in the 3D view) and only applies after
"confirm". Blender can mirror the committed scene one-way through an add-on.

Product direction: say it, get exact editable geometry, never have the model change before you've seen it.
It is not trying to match Blender's feature list (see `docs/TOOLS.md`).

## B. Repository and recovery

- Remote: `https://github.com/ShadowMegandhi/voicecad.git` (Megh's repo; Joseph has push access)
- Base branch: `main` — auto-deploys to the hosted site `voicecad.vercel.app` within about a minute
- Working branch for the current task: **`feat/grouping`** (see `BUILD_STATUS.md` for its last commit)
- Never force-push, never push unfinished work to `main`, never merge without the owner saying so

```bash
git clone https://github.com/ShadowMegandhi/voicecad.git && cd voicecad
git checkout feat/grouping
npm install          # Node 20+ (developed on 22 and 24), npm
npm run dev          # http://localhost:8787  (API + events + UI in one process)
npm run check        # typecheck + all tests + build — must stay green
npm test             # tests only
```

## C. Environment (names only — never commit values)

- `.env` in the repo root is git-ignored and loaded by `npm run dev`. See `.env.example`.
- `OPENROUTER_API_KEY` **or** `ANTHROPIC_API_KEY` — turns the AI designer on. Without one, desks, tables and
  the built-in shapes still work. Keys are trimmed and unquoted before use.
- Optional: `VOICECAD_AI_MODEL`, `VOICECAD_AI_EFFORT` (low | medium | high), `VOICECAD_AI_BUDGET_MS`,
  `VOICECAD_PORT` (default 8787).
- Hosted site: the same variables are set in the hosting dashboard by Megh; scenes are stored in Redis
  (`KV_REST_API_URL` / `KV_REST_API_TOKEN` or the Upstash equivalents).
- VoiceOS: Connect button in the app's status bar shows the exact command / URL for the current scene.
- Blender: the Connect panel offers a pre-configured `voicecad_bridge.py` add-on download.

## D. Architecture map

```
VoiceOS ─ MCP ─▶ mcp/tools.ts ─ HTTP ─▶ server/app.ts ─▶ server/store.ts ─ SSE ─▶ src/ (React + three.js)
typed text ─▶ server/parser.ts ─┘            │                  ▲
free-form text ─▶ server/designer.ts (AI) ───┘                  └─ blender/voicecad_bridge.py polls committed state
```

| Path | Responsibility |
| --- | --- |
| `server/store.ts` | **The authority.** `propose()` turns a command into a `PendingOperation`; `confirm` applies it once; undo/redo snapshots; one pending operation at a time; revisions; stale-confirmation rejection. |
| `server/parser.ts` | Deterministic typed-command parser (`stripPolite`, shape aliases, dimension extraction). |
| `server/designer.ts` | AI designer: structured output → `assembly` command, validated by the store, retried with the validation error, time budget. |
| `server/app.ts` | HTTP routes; `/api/text` routes unknown text to the designer; sizeless desk/table handling. |
| `server/hosted.ts`, `scripts/build-vercel.mjs` | Hosted build: one function, per-scene sessions at `/s/<id>`. |
| `mcp/tools.ts`, `mcp/server.ts` | MCP tools (shared by local stdio and the hosted URL endpoint). |
| `shared/shapes.ts` | **Shape registry**: label, category, parameters, extents, exact volume/area, rules, Blender flag. |
| `shared/geometry.ts`, `shared/stl.ts` | Extents/volume/holes; three.js mesh generation used by viewport and STL export. |
| `shared/types.ts` | `CadObject`, `Command` union, `PendingOperation`, `SceneState`. |
| `shared/pending.ts` | `ghostsOf` / `deletingIdsOf` for multi-part proposals. |
| `src/App.tsx` | Shell: toolbar, command dock, status bar, dialogs. |
| `src/Panels.tsx` | Object list, command history, PrecisionGuard panel, inspector. |
| `src/Viewport.tsx` | three.js scene, ghosts, dimension lines, `DrawLayer`. |
| `src/ShapeLibrary.tsx`, `src/Draw.tsx`, `src/ConnectPanel.tsx` | Shape library + describe box; draw-lines panel; connect instructions. |
| `src/styles.css` | "Precision Studio" design tokens and all styles. |
| `blender/voicecad_bridge.py` | Blender add-on; builds only shapes listed in `BLENDER_SHAPES`. |
| `tests/*.test.ts` | Vitest. Registry-driven shape tests, parser, engine, designer (stand-in model), MCP integration. |
| `docs/TOOLS.md` | Which modelling tools exist, which to build next, and how. |

Key data facts:
- All lengths are millimetres; Y is up; an object's `position` is its centre; rotations are XYZ Euler degrees.
- A "design" / group is a **flat label**: each member object has `group: "<name>"`. Coordinates are world
  coordinates. There is no parent transform and no nesting.
- A proposal with several objects carries `items: { before, after }[]` and commits atomically.

## E. Decisions made (do not undo by accident)

1. **A tool is a command.** UI, typed text, AI and MCP all send the same `Command`; nothing mutates geometry
   in the frontend.
2. **Results are ordinary objects.** Draw-lines, desks and AI designs produce boxes/cylinders/etc. grouped by
   label, so move, resize, export and the Blender mirror need no special cases.
3. **The store never guesses a size.** Megh has a test for this. Typical desk/table sizes are filled only in
   the typed `/api/text` route and listed in the proposal as assumptions.
4. **Cyan means proposed.** Selection is a silver outline. Do not use the accent colour for anything else.
5. **Inspector edits build on the pending proposal** (a second field edit sends the first one too). This was
   the "dimensions lock after confirm" bug; `tests/repeated-edit.test.ts` guards it.
6. **Shape aliases apply only to the shape slot of a create command**, never inside names or targets.
7. **Resize is uniform only** (`scale` command), so round parts stay round and parts stay in contact.
8. **Web-only shapes are skipped by the Blender add-on**, never substituted; the UI labels them.

## F. Completed and verified (all on `main`)

| Feature | Where | Verified by |
| --- | --- | --- |
| Precision Studio restyle, narrow layouts | `src/styles.css`, `src/App.tsx`, `src/Panels.tsx` | browser at 1280×720, 1440×900, 1920×1080, 768, 600 |
| Repeated-edit fix | `Num` / `ObjectSpecs` in `src/Panels.tsx` | `tests/repeated-edit.test.ts`, browser |
| Shape registry + 7 shapes | `shared/shapes.ts`, `shared/stl.ts` | `tests/shapes.test.ts` (every shape) |
| Shape library + describe box | `src/ShapeLibrary.tsx` | browser |
| Polite phrasing, sizeless desk | `server/parser.ts`, `server/app.ts` | `tests/natural-language.test.ts`, hosted site |
| Whole-design resize | `case 'scale'` in `server/store.ts` | `tests/scale.test.ts`, hosted site |
| AI key tidy-up and 401 message | `server/designer.ts` | tests; hosted site answered after the fix |
| AI time budget, hosted limit 300 s | `server/designer.ts`, `scripts/build-vercel.mjs` | tests; hosted laptop request returned 11 parts in 58 s |
| Draw lines | `case 'path'`, `src/Draw.tsx`, `DrawLayer` | `tests/path.test.ts`, browser click flow |

## G. Grouping (branch `feat/grouping`, pull request open)

Built: multi-selection, group, ungroup, and move / resize / rotate / duplicate / rename / delete for a whole
group; object list as a tree; group inspector; typed commands; MCP tools `group_objects` and `ungroup`.

How it works:
- `SceneState.selectedIds` sits beside `selectedId` (the most recent). `SceneStore.selection()` prunes it and
  collapses it to `[selectedId]` whenever other code sets only `selectedId`.
- `select { target, add }`: `add` toggles; a design name selects all members.
- `group { name?, targets? }` and `ungroup { target? }` are handled in `execute()` next to rename: no geometry
  changes, so they apply immediately with an undo snapshot. Renaming a group goes through the same block.
- Group rotate (`case 'rotate'`) turns members rigidly about the bounding-box centre using three.js
  quaternions and converts back to XYZ Euler degrees. Group duplicate (`case 'duplicate'`) copies members
  with new ids; `execute()` advances `nextObject` by the member count.
- UI: `ObjectTree` and `SelectionSpecs` in `src/Panels.tsx`; modifier-click in `Solid` (`src/Viewport.tsx`);
  Ctrl/Cmd+G and Ctrl/Cmd+Shift+G in `src/App.tsx`.

Limits: one flat level (no groups inside groups); no lock or hide; Blender receives the parts but not the
grouping; a part's colour or holes are edited on the part, not the group.

## M. Professional interactions and materials (branch `feat/pro-interactions-materials`, not merged)

Built on top of the teammate branch `feat/box-select-ungroup-delete` (merged in, not rewritten).

**Delete key — root causes (both confirmed in the running app).**
1. `main` had no Delete/Backspace handler at all; the only one lived on the unmerged branch above.
2. On that branch, pressing Delete straight after clicking an object did nothing: selecting is a round trip to the
   backend, and the key read the old (empty) selection. `src/selectionSync.ts` now makes Delete and Duplicate wait
   for the selection that is still on its way. Holding the key acts once. Deleting is always a proposal (Rapid Mode too).

**Keyboard (`src/App.tsx`, one handler; rules in `src/shortcuts.ts`).** Never fires while typing in a text field or with a
dialog open. Z/L hold + drag = box select; Shift-click; Ctrl/Cmd+A; Escape (cancel, then clear selection); Delete/Backspace;
Ctrl/Cmd+D; Ctrl/Cmd+G; Ctrl/Cmd+Shift+G; F2; Ctrl/Cmd+Z; Ctrl/Cmd+Shift+Z; Ctrl+Y; F (frame selection); Home (frame all);
? (reference). The reference is the keyboard button in the toolbar (`src/ShortcutsPanel.tsx`).

**Box select (`src/Viewport.tsx`, maths in `src/boxSelect.ts`).** Objects are projected through the live camera (oriented
box, or the real surface for balls, cylinders and cones). Drag right = fully inside; drag left = anything touched. The
rectangle is moved on the DOM node and candidates are computed once per frame. It cancels on Escape, window blur, a hidden
tab and a cancelled pointer, so the camera can never stay locked. Silver, not cyan: cyan stays reserved for proposals.

**Materials (`shared/materials.ts` is the single definition).**
- `CadObject.material` = preset id (36 presets; the original six ids are unchanged). `CadObject.appearance` = optional
  adjustments (`roughness`, `metalness`, `opacity`, `texture`, `textureScale`, `textureRotation`). `resolveLook()` turns
  both into what is drawn. The object's colour is the base colour (a red metal part is red metal, as on `main`); only an
  object still in the default colour with no `appearance` shows the preset's own colour.
- One command, `material`, applies at once and is one undo step: `target` (object or design name), `targets`, or the
  selection. `material: "default"` removes it; `reset: true` drops adjustments. `color` also accepts `targets`.
- Web: `MeshPhysicalMaterial`, studio reflections generated in the browser (`RoomEnvironment`, no download), glass by
  transmission. Textures are ten procedural greyscale tiles (`src/materialLook.ts`) mapped in millimetres from each
  face (`withBoxUVs`), so a pattern keeps its size on every face and after resizing.
- Inspector: `src/MaterialPanel.tsx` (library with thumbnails rendered once on one off-screen canvas, sliders that preview
  live and commit on release, texture controls). Works on one object or the whole selection.
- Blender: the payload carries `look` (resolved surface) per object. The six original presets, unadjusted, still go
  through `preset_material()` (the path verified in Blender on `main`); newer presets and adjusted ones go through
  `look_material()`, which builds a Principled BSDF from `look`. **Compiled only — never run in Blender here.** Texture images are not sent; Blender shows its own
  procedural grain / bump. Users must re-download the add-on from the Connect dialog to get it.
- These are visual finishes only. No density, strength or thermal data; nothing feeds a calculation.

**What each export keeps:** Project JSON — geometry, colour, material, adjustments, texture settings, groups. STL —
geometry only. GLB / FBX / OBJ via Blender — geometry plus whatever Blender's material holds (unverified, see above).

**Also fixed:** the toolbar overflowed at laptop widths once Group / Ungroup / Delete were added (Export was off-screen
at 1440 px); labels now drop in two steps (`src/styles.css`, 1720 px and 1436 px).

## H. Known bugs and limits

| Item | Severity | Detail |
| --- | --- | --- |
| Typed command can't name a numbered part | Low | "make desk leg 1 50 mm wide" → "Four objects match". `server/parser.ts` cuts the name at the first digit. Workaround: select the part and use the inspector. Fix: try the longest object name that matches before splitting. |
| One overall dimension of a design can't be changed | Medium | "make the desk wider" (not taller) is unsupported; resize is uniform. Needs template parameters stored on the group or an AI revise + replace operation. |
| Blender builders for cone, pyramid, wedge, ellipsoid | Unknown | Written, never run in Blender. If wrong: remove from `BLENDER_SHAPES` and set `blender: false` in `shared/shapes.ts` (a test keeps them in step). |
| After a hole is drilled the plate's top shades in triangles | Cosmetic | Normals from the extruded profile in `drilledGeometry` (`shared/stl.ts`). |
| Draw: closed outline is a frame, not a filled plate; straight segments only | By design | See `docs/TOOLS.md` task 7. |

## I. Remaining plan

The ordered, task-by-task plan with files, changes, edge cases, tests and acceptance criteria is in
`REMAINING_TASKS.md`. Longer-term tool designs are in `docs/TOOLS.md`.

## J. Verification status

- `npm run check` on `main` at `d4be944`: typecheck clean, 158 tests pass, build succeeds.
- Hosted site serves the current `main` (checked by bundle contents and by commands against a test scene).
- **Never verified by anyone on this work:** real spoken commands through VoiceOS; the interactive Blender
  window; the new Blender shape builders; keyboard-only use beyond Escape/Enter/Tab.

## K. Demo

1. `npm run dev`, open `http://localhost:8787` (or use the hosted site).
2. Type or say: "Can you build me a desk?" → proposal with assumed sizes listed → Confirm.
3. "make the desk a little bigger" → Confirm. Click a leg, change its width twice in the inspector.
4. Add shape → pick Hexagonal prism → sizes → Propose → Confirm.
5. Draw → click three points → width 5, height 20 → Propose → Confirm.
6. With an AI key: "build a simple chair about 90 cm tall".
7. Export → STL.

Avoid in a demo: changing a single overall dimension of a design; naming numbered parts in typed commands;
claiming Blender mirrors hemisphere / capsule / hexagonal prism (it skips them); anything in "not built".
If the AI designer errors, desks, tables, shapes and drawing all work without it.

## L. Resume by doing this first

1. Hand-verify the grouping items marked "Not yet tried by hand" under G4 and G5 in `REMAINING_TASKS.md`
   (`npm run dev`, build a desk and two shapes, then try modifier-click in the 3D view, the header Group
   button, Ctrl/Cmd+G, and the group inspector's rename / Duplicate / Delete). Fix what fails in
   `src/Panels.tsx` / `src/Viewport.tsx` / `src/App.tsx`.
2. Then take the first row of "Not started — designed, not built" in `REMAINING_TASKS.md` (nested groups).
Run `npm run check` before and after each.
