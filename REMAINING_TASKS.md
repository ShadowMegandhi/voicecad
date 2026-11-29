# Remaining tasks

Status values: **Done and verified** · **Done, not verified** · **Partial** · **Not started** · **Blocked** · **Deferred**.
A task is not done because a button exists; it is done when its acceptance line is true and tested.

## Grouping (current work, branch `feat/grouping`)

Background: a group is a flat label — each member has `group: "<name>"` in `shared/types.ts` (`CadObject`).
Positions are world coordinates, so grouping and ungrouping never move anything. Whole-group move, delete
and resize already exist in `server/store.ts` (`groupMembers()` finds members by name).

### G1 — Multi-selection in the store — Done and verified (`tests/grouping.test.ts`)
- Files: `shared/types.ts` (`SceneState.selectedIds`, `select` command gains `add?: boolean`), `server/store.ts`, `server/app.ts` (`/api/select` passes `add`), `src/api.ts` (`api.select(target, add)`).
- Change: keep `selectedId` as the primary (last) selection. Maintain `selectedIds` beside it: plain select → `[id]`; `add` toggles; a group name selects all members; clear → `[]`. Prune ids of objects that no longer exist after every commit, undo and redo.
- Edge cases: toggling off the primary makes the previous one primary; selecting during a pending proposal must not disturb it.
- Acceptance: `selectedIds` is always a subset of existing object ids and contains `selectedId` when that is set. Existing tests untouched.

### G2 — `group` and `ungroup` commands — Done and verified (`tests/grouping.test.ts`)
- Files: `shared/types.ts`, `server/store.ts`.
- `group { name?, targets?: string[] }`: targets default to `selectedIds`; needs ≥ 2 objects (or ≥ 1 when adding to an existing group name). Name default `group`, `group 2`… via `uniqueGroupName`. A name equal to an existing object name is rejected (same rule as designs). Members already in another group move to the new one; the message says how many.
- `ungroup { target }`: a group name clears `group` on all members; an object name clears it on that object only. Unknown target → clear error.
- No geometry changes → apply immediately (like rename), push an undo snapshot, bump the revision, add a history entry.
- Acceptance: positions, rotations and dimensions are identical before and after; one undo restores the labels; works on desk/table, AI designs and drawn paths.

### G3 — Group rename, rotate, duplicate — Done and verified (`tests/grouping.test.ts`)
- Rename: `rename` with a group target renames the label; member names that start with the old name get the new prefix.
- Rotate: `rotate` with a group target rotates every member about the group's bounding-box centre. Position = pivot + R·(position − pivot); orientation = R ∘ member rotation, converted back to XYZ Euler degrees (use three.js `Euler`/`Quaternion`, order 'XYZ'). One proposal with `items`, one undo.
- Duplicate: `duplicate` with a group target copies all members with new ids, a new unique group name, shifted along +X by the group's width + 10 mm. One proposal with `items`; advance `nextObject` by the member count on commit (see the `table`/`assembly`/`path` line in `execute`).
- Acceptance: relative positions inside the group are preserved by rotate; copies have distinct ids and names; a second operation right after confirm works.

### G4 — Outliner tree and multi-select UI — Done; partly verified
- Verified in the browser: tree with part counts, shift-click in the list, Ungroup button on a group row.
- **Not yet tried by hand:** modifier-click in the 3D view, the header Group button with its name field, Ctrl/Cmd+G and Ctrl/Cmd+Shift+G, collapse/expand.
- Files: `src/Panels.tsx` (`ObjectTree`), `src/Viewport.tsx` (`Solid` click, outline for every selected id), `src/App.tsx` (shortcuts), `src/styles.css`.
- Tree: one collapsible row per group (chevron, folder icon, name, part count, Ungroup button), members indented; ungrouped objects at the top level. Click a group row → select the group; click a part → select it; shift/cmd/ctrl-click → add or remove.
- Header "Group" button enabled with ≥ 2 selected: inline name field → `group`. Cmd/Ctrl+G groups, Cmd/Ctrl+Shift+G ungroups the selected group.
- Acceptance: no control is shown that does nothing; selection survives confirm, cancel, undo and redo without getting stuck.

### G5 — Inspector for a group or multi-selection — Done; partly verified
- Verified in the browser: loose multi-selection panel and its Group form (created "computer").
- **Not yet tried by hand:** the whole-group panel (rename field, Ungroup / Duplicate / Delete buttons).
- `src/Panels.tsx` (`Inspector`): when more than one object is selected show name (editable when they form exactly one whole group), part count, overall W × H × D, and Ungroup / Duplicate / Delete. One selected part keeps the existing `ObjectSpecs`.

### G6 — Typed and voice — Done; typed verified by tests, voice not run
- `tests/grouping.test.ts` covers the typed phrasings. MCP tools `group_objects` and `ungroup` are registered in `mcp/tools.ts` but have not been called by a real client.
- `server/parser.ts`: "group these [as|named] X", "group the selected objects", "ungroup X", "remove X from the group", and group names as targets for rotate / duplicate / rename / select.
- `mcp/tools.ts`: `group_objects { name?, targets? }`, `ungroup { target }`; update descriptions of rotate / duplicate / rename / select to say a design name is accepted.
- Tests: `tests/grouping.test.ts` covering the 25-step acceptance list in the brief that applies to flat groups.

## Professional interactions and materials (merged to `main`, pull request #12)

| Task | Status | Evidence / next change |
| --- | --- | --- |
| P0 Delete / Backspace key | Done and verified | Browser: single, multi, group, cancel, confirm, undo, redo, Rapid Mode, click-then-Delete at once. `tests/pro-interactions.test.ts`. |
| P0 Hold Z + drag box select | Done and verified | Browser: both directions, Shift-add, Escape, early key release, release outside, blur. Tests cover the projection maths. |
| P0 Shortcuts never fire while typing | Done and verified | Browser: Z, Backspace, Delete in the command field. Tests: `isTyping`. |
| P0 Shortcut reference | Done and verified | Toolbar keyboard button and `?`. |
| P1 Material presets, PBR, inspector, multi-selection, undo | Done and verified | Browser + tests. |
| P2 Procedural textures and mapping controls | Done and verified | Ten patterns; scale and rotation; survives resize. |
| P2 Typed and voice (MCP `set_material`, select all, delete / duplicate selection) | Done; typed verified by tests, voice not run | Run through VoiceOS. |
| P2 Blender material sync | Done, not verified | Run `scripts/verify-blender-bridge.py` in Blender and look at a walnut, a glass and a chrome object. |
| P3 Custom texture upload | Not started | Needs per-project image storage next to imported meshes (`/api/import/model` is the pattern), size and type checks, and a texture reference in `appearance`. |
| P3 Texture images in Blender / GLB | Not started | Would need the tiles uploaded to Blender as images; today Blender uses its own procedural stand-ins. |
| Live marquee screenshot | Not captured | The screenshot tool blurs the window, which (correctly) cancels the drag. |

## Sculpt lane — detailed AI-generated models (planned, Phase 0 in progress)

Full plan: [`docs/SCULPT-PLAN.md`](docs/SCULPT-PLAN.md). A second way to make models, next to the exact one:
prompt → approved concept picture → hosted image-to-3D service → mesh that enters the scene as an `import`
object (exact overall size, materials, grouping; precise cuts later). First step is a measured comparison of
providers (`scripts/sculpt-eval.mts`, branch `feat/sculpt-eval`); nothing user-facing is built yet.

## Not started — designed, not built

| Task | Design | Acceptance |
| --- | --- | --- |
| Nested groups | Replace the flat label with `parentId` on objects plus a `groups` table (`id`, `name`, `parentId`); keep world coordinates on objects so nothing needs transform composition; reject cycles; `groupMembers` becomes recursive. | A group inside a group moves with its parent; ungrouping the inner group leaves parts in the outer one. |
| Lock / hide | `locked` and `hidden` flags per group/object in the store; locked members reject geometry commands with a clear message; hidden ones are skipped by the viewport and by export only if the user asks. | A locked group cannot be changed by any input source. |
| Saved assemblies | Export a group as JSON (parts with positions relative to the group's base centre); import through the same Zod validation as `assembly`. | A saved desk can be dropped into a new scene as one proposal. |
| Drag-and-drop reparenting | Drag row onto group row → `group` with that name. (Box selection is done.) | — |
| Blender hierarchy | Create a child collection per group inside the VoiceCAD collection in `blender/voicecad_bridge.py`; must be run in Blender to verify. | Group appears as a collection; ungroup moves objects back. |
| Change one overall size of a design | See `docs/TOOLS.md` item 4. | "make the desk wider" changes width only. |
| Everything in `docs/TOOLS.md` "Next" | Pattern, mirror, align, gizmos, tube/torus/rounded box, filled profile, revolve, open/save, OBJ/GLB, ortho/measure, materials. | Per item there. |

## Verification still owed (no code needed)

- After the regression fixes (2026-11-28 evening): run the add-on in Blender (auto-connect guard in a saved file, painted model colours, blend colours); ask the real AI designer for a picture-based design and a painted object and check part count and that no material is guessed; two project windows side by side on the hosted site.

- Run Blender with the add-on and `scripts/verify-blender-bridge.py`; confirm cone, pyramid, wedge, ellipsoid.
- Say a command through real VoiceOS against the hosted scene URL.
- Run one AI request that takes longer than 60 s on the hosted site to confirm the 300 s limit in practice.
