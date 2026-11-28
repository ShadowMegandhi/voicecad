# VoiceCAD — handoff (continue on any machine)

Last updated: 2026-11-28 ~1:05 pm EST. **All four planned steps are done and pushed.** Feature freeze 3:15 pm, deadline 4:00 pm.

## Get running

```bash
git clone https://github.com/ShadowMegandhi/voicecad.git && cd voicecad
git checkout feat/v3-editing-shapes
npm install
npm run dev        # http://localhost:8787
npm run check      # typecheck + tests + build — must stay green
```

## Pull requests

**#1, #2 and #3 are merged into `main` (about 1:20 pm). Open: #4 `feat/resize-design`.** The table below is history.

## (history) Pull requests — merge #3 only

| PR | Branch | State |
| --- | --- | --- |
| **#3** | `feat/v3-editing-shapes` | **Merge this one.** Contains #1 and #2 and has `main` merged in (multi-part designs, AI designer) as of ~1:10 pm. 138 tests pass. |
| #2 | `design/precision-studio` | Superseded by #3. Conflicts with `main` now — close it, don't resolve. |
| #1 | `fix/ui-must-fixes` | Superseded by #3. Conflicts with `main` now — close it, don't resolve. |

If `main` moves again before #3 is merged: `git merge origin/main` on this branch. Expect conflicts in
`server/parser.ts`, `src/App.tsx`, `src/Panels.tsx`, `src/Viewport.tsx`, `src/styles.css`. Keep both sides;
`npm run check` must stay green.

## Progress on this branch

- [x] Step 1 — repeated editing fix (inspector) + `tests/repeated-edit.test.ts`
- [x] Step 2 — `shared/shapes.ts` registry + cone, pyramid, wedge, ellipsoid, hemisphere, capsule, hexagonal prism + `tests/shapes.test.ts`
- [x] Step 3 — shape library dialog (search, categories, real previews, generated parameter form)
- [x] Step 4 — browser QA at 1280×720 and 1440×900, PR #3 opened

## Step 1 — what the bug actually is (confirmed)

The backend is fine: ten modify → confirm cycles in a row commit correctly. The "locked" feeling is in
the inspector (`Num` / `ObjectSpecs` in `src/Panels.tsx`):

1. Editing a second field before confirming replaces the first proposal, so the first edit is lost.
2. The field snaps back to the committed number while its proposal is pending, so it looks refused.
3. Clicking Confirm straight out of a field blurs it, creating a new proposal; the click then confirms
   the old id and gets "Stale confirmation".

Fix: while a proposal targets the selected object, fields show the proposed value (marked pending) and a
further edit sends the proposal's values plus the new one; a blur caused by clicking Confirm/Cancel does
not submit. Server rules are not changed.

## Step 2 — registry design

`shared/shapes.ts`: one entry per shape — key, label, category, description, dimension keys, `extents`,
closed-form `volume` / `area` (or `null` when there is no exact formula), Three.js geometry builder, hole
support, Blender support flag. `shared/types.ts`, `shared/geometry.ts`, `shared/stl.ts`, `mcp/server.ts`,
`server/parser.ts`, `src/Panels.tsx`, `src/Viewport.tsx` read from it instead of `switch (shape)`.

New shapes only use existing parameter keys (width, height, depth, diameter), so validation, units,
PrecisionGuard, undo and export need no new code paths. Missing dimensions are rejected, never defaulted.

Blender (`blender/voicecad_bridge.py`): add bmesh builders where they map directly; anything without a
builder must be skipped by the bridge (not crash the sync) and labelled "not mirrored in Blender" in the app.

## Plain-language requests (added ~1:20 pm, builds on Megh's AI designer)

- Courtesy words are dropped before parsing: "can you / could you / please / I'd like" (`stripPolite` in `server/parser.ts`).
- Typed "build me a desk" with sizes left out (`/api/text` in `server/app.ts`): AI designer on → goes to the
  designer; off → the desk/table template with typical sizes, each **listed as an assumption** in the proposal.
  The store rule is unchanged: `create_table` over MCP and direct commands still reject missing sizes.
- The AI designer's part shapes come from `shared/shapes.ts`, so drafts can use cones, capsules, prisms, etc.
- Shape library has a "What would you like to build?" box; it reports the designer's real on/off state.
- To turn the designer on: put `OPENROUTER_API_KEY` or `ANTHROPIC_API_KEY` in `.env` (see `.env.example`), restart.
  The live model call has NOT been exercised on this branch — only the stand-in used by the tests.
- Resize a whole design or object, keeping proportions (branch `feat/resize-design`, PR #4): "make the desk a
  little bigger", "make the desk 20% smaller", "scale the desk by 1.5", "resize the desk to 1400 mm wide".
  One atomic proposal, one undo. MCP tool `scale_object`. Uniform only.
- Not built: changing ONE overall dimension of a finished design ("make the desk wider" without making it
  taller). Edit its parts in the inspector.

## If there is time left before the freeze (in this order)

1. Run Blender with the add-on and `scripts/verify-blender-bridge.py`: the cone, pyramid, wedge and
   ellipsoid builders in `blender/voicecad_bridge.py` have never been run. If one is wrong, remove that
   shape from `BLENDER_SHAPES` and set `blender: false` in `shared/shapes.ts` (a test keeps the two in step).
2. Say a new-shape command through real VoiceOS ("create a cone 30 millimetres in diameter and 40 tall").
3. Add a shape: one entry in `shared/shapes.ts`, one `case` in `makeGeometry` (`shared/stl.ts`), one icon
   in `SHAPE_ICON` (`src/Panels.tsx`). `tests/shapes.test.ts` then covers it automatically.

## Rules that must not be broken

- A proposal never changes committed geometry; confirm applies exactly once; one pending operation;
  stale/duplicate confirms rejected; every source goes through backend validation.
- No guessed dimensions. No fake connection, listening or microphone state.
- VoiceOS wording keeps the label "agent wording, not a verbatim transcript".
- Do not edit existing tests to make them pass.

## Not implemented (roadmap, do not claim in the demo)

Suzanne region editing (ears/eyes), mesh edit mode, component hierarchies, robot/human models, tube,
torus, gear, bolt, spring, move/rotate gizmos, general CSG, fillets, patterns, extrude/revolve, JSON
import, editable feature history.

## Not verified by anyone on this branch

Real VoiceOS speech; the interactive Blender window; any new Blender builders (unless Blender was run).

## Prompt to continue in Claude Code on another machine

> Read HANDOFF.md in this repo. Continue from the first unchecked step under "Progress on this branch".
> Keep `npm run check` green, do not edit existing tests, commit and push after each step, tick the step
> in HANDOFF.md, and open or update the pull request for `feat/v3-editing-shapes` into `main` on
> ShadowMegandhi/voicecad. Do not merge. Feature freeze is 3:15 pm EST: after that, bug fixes only.
