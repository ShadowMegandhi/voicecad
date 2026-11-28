# Build status

Updated 2026-11-28 ~4:00 pm EST.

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
