# VoiceCAD — handoff (continue on any machine)

Last updated: 2026-11-28 ~12:55 pm EST. Feature freeze 3:15 pm, deadline 4:00 pm.

## Get running

```bash
git clone https://github.com/ShadowMegandhi/voicecad.git && cd voicecad
git checkout feat/v3-editing-shapes
npm install
npm run dev        # http://localhost:8787
npm run check      # typecheck + tests + build — must stay green
```

## Branches and pull requests (stacked — merge in order)

| PR | Branch | What | State |
| --- | --- | --- | --- |
| #1 | `fix/ui-must-fixes` | Confirm always visible, common create phrasings, narrow layout, dialog fixes | open, mergeable |
| #2 | `design/precision-studio` | "Precision Studio" restyle (frontend only) | open, mergeable |
| #3 | `feat/v3-editing-shapes` | repeated-edit fix, shape registry, shape library | **in progress — see below** |

## Progress on this branch

- [x] Step 1 — repeated editing fix (inspector) + `tests/repeated-edit.test.ts`
- [x] Step 2 — `shared/shapes.ts` registry + cone, pyramid, wedge, ellipsoid, hemisphere, capsule, hexagonal prism + `tests/shapes.test.ts`
- [ ] Step 3 — shape library dialog (search, categories, real previews, generated parameter form)
- [ ] Step 4 — browser QA at 1280×720 and 1440×900, open PR #3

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
