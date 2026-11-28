# Build status

Updated 2026-11-28 ~4:30 pm EST.

- **Branch:** `feat/pro-interactions-materials` (from `origin/main`; `origin/feat/box-select-ungroup-delete` and `origin/main` at `5842c53` merged in)
- **Last checkpoint:** professional interactions (Z box-select, Delete key, shortcuts + reference) and the material system (36 presets, textures, inspector, typed/voice, Blender payload); pull request open against `main`, not merged
- **`npm run check`:** passes (typecheck, 243 tests, build)
- **Hosted site:** serving `main` (none of this is live until the branch is merged)
- **Current focus:** owner review of this branch; see section M of `HANDOFF.md`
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
