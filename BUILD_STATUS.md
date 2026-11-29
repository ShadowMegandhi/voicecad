# Build status

Updated 2026-11-28 ~9:00 pm EST.

## Shape catalogue (branch `feat/star-shape`)

- `shared/shapeKit.ts`: a solid is described as a flat outline with a thickness (`slab`), a cross-section with a length (`bar`), a profile turned about Y with an optional partial sweep (`turn`), or a mesh. `kitMesh()` turns any of them into polygons, centred and wound outward.
- `shared/kitShapes.ts`: 70 shapes on top of it (flat outlines, structural profiles, turned solids, half/quarter cuts, polyhedra, spring). Adding one is a single entry; the registry-driven tests in `tests/shapes.test.ts` then cover it.
- `star` is a hand-built primitive (web + Blender builder). The AI designer lists every shape and is told to pick the closest single shape.
- Blender: the scene payload carries `build` + `extents` for catalogue shapes and `build_kit()` builds them. Its pure part `kit_mesh()` was compared with the website mesh for all 70 shapes outside Blender (same vertex and face counts, same volume). **Not run in Blender.**
- Proportions that are not parameters (tube wall 12 %, frustum top 50 %, profile walls 20 %) are fixed and stated in each hint; shapes still take only width / height / depth / diameter.
- `npm run check`: 747 tests pass.

## Regression fixes after the afternoon pushes (branch `fix/regressions-after-recent-pushes`)

An audit of `d4be944..e990d88` found behaviour regressions that the tests did not catch. Fixed, features kept:

- Reference picture attached: "make it red / bigger / 90 mm" are ordinary edits again (only a bare "make it" / "design this" goes to the AI designer) — `server/app.ts`
- 3D view: plain parts have the original lit look (studio reflections go only to materials that need them, per material, never on the scene); glass fades instead of using transmission — `src/materialLook.ts`, `src/Viewport.tsx`
- A material keeps the object's own colour — `server/store.ts`
- Blend always needs confirmation and uses `selection()`; `import` is not a part or a voice primitive
- Orbit-drag no longer counts as a click on a part; Backspace right after leaving a field does not delete
- Toolbar breakpoints (Export fits), mode label kept at 1300–1500 px, dock passes clicks through to the canvas — `src/styles.css`
- Tools link follows the tab last used; VoiceOS check goes stale after 30 min; home status poll slows after a minute
- Blender add-on: auto-connect leaves a saved file without a VoiceCAD collection alone until Connect; painted models keep vertex colours; blend colours use the material colour
- AI designer prompt: 12–25 parts from a picture, material only when named or plainly made of it, none for painted/coloured parts

`npm run check` passes (246 tests). Checked in the browser: look of plain / glass / wood parts, toolbar at 800–1440 px. **Not verified:** everything in `blender/voicecad_bridge.py` (compiles only), the prompt changes against the real model, the tools-link change on the hosted site. The hosted AI designer (OpenRouter, `anthropic/claude-opus-5.5`) was called and returned an accurate 10-part Captain America shield in 29 s.

The sections below describe the state before these fixes.

- **Branch:** `main` at `9513934` (pull request #12, `feat/pro-interactions-materials`, merged 2026-11-28; it also brought in `feat/box-select-ungroup-delete`)
- **Last checkpoint:** professional interactions (Z box-select, Delete key, shortcuts + reference) and the material system (36 presets, textures, inspector, typed/voice, Blender payload); merged to `main`
- **`npm run check`:** passes (typecheck, 243 tests, build)
- **Hosted site:** serving `main` at `9513934` — the build that followed the merge succeeded and the live bundle contains the new features (checked by its contents; not clicked through on the hosted site)
- **Current focus:** none in progress; the next owed check is running the new material code in Blender (section M of `HANDOFF.md`)
- **Blockers:** none
- **Unverified:** the Blender side of materials (Blender is not installed on the build machine — the add-on only compiles), real VoiceOS speech, custom texture upload (not built)

## Milestones today (all merged to `main`)

1. UI fixes (Confirm always visible, narrow layouts, dialog behaviour)
2. Precision Studio restyle
3. Repeated-edit fix; shape registry with 7 new shapes; shape library
4. Plain-language requests; desk without sizes; AI designer uses all shapes
5. Whole-design resize
6. AI key handling; AI time budget and hosted limit
7. Draw lines; `docs/TOOLS.md`
