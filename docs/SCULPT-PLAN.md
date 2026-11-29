# VoiceCAD Sculpt — models as detailed as Automatic3D, with VoiceCAD's precision

## Context

The owner saw https://www.automatic3d.com/ (and similar tools) producing far more detailed models than VoiceCAD
and asked what it would take to build like that. Owner's decisions so far: **both lanes combined** (sculpted
detail + exact CAD), **pay-per-model with hard caps**, **real product**, **start with a provider experiment**,
**plan lives in the VoiceCAD repo**.

**What Automatic3D is (read from 12 pages of its site).** It is not CAD. Its pipeline:

1. Text or image in, rewritten into an "object, not scene" prompt.
2. A **2D concept**: one 2×2 multi-view collage (front / back / bottom…) the user approves before any 3D work —
   multi-view "gives the mesh stage better geometry constraints and reduces warped backs".
3. A **commercial neural image-to-3D model**, routed to third-party providers (they run none themselves). Same
   family as Hunyuan3D, Tripo, Meshy, Rodin, TRELLIS.2.
4. **Post-hoc repair**: non-manifold edges, holes, inverted normals, floating parts, single-sided planes.
5. **Watertight STL up to 2M triangles (~100 MB), no textures**; multi-colour 3MF in beta. About 5 minutes.

Its own stated limits: "no dimensional accuracy guarantees, no parametric control, no editability after the
fact"; no readable text; mechanical parts "need CAD, full stop". It tells users to generate the organic body and
then add "screw holes, magnet recesses, or snap-fits" in real CAD. **That hybrid step is what VoiceCAD can own.**
Price reference: free 3 models/month; $19.99 for 20 models + 40 concepts.

**Where VoiceCAD is today (code read at `2643d93`).** The AI designer (`server/designer.ts`) emits a flat list of
≤ 40 fixed-shape parts (83 registry shapes, ≤ 4 sizes each) → `assembly` proposal. Solids are never combined; no
free profiles; rounded edges only through a connected Blender; no feature history. Exports: ASCII STL + project
JSON (GLB/FBX/OBJ only through Blender, 3 MB). Hosting: one 300 s Vercel function; whole scene in Redis; every
`/api/*` request holds a 30 s per-scene lock for its full duration; blobs are Redis strings; no accounts, queue or
object storage.

**Outcome wanted.** Say "a dragon phone stand" → approve a concept picture → a detailed sculpt is ready → place it
as a PrecisionGuard proposal → confirm → it is a normal scene object: exact millimetre size, materials, grouping
with exact parts, later precise cuts and holes, print-ready export.

---

## Strategy: two lanes, one scene

| | Exact lane (exists) | Sculpt lane (new) |
|---|---|---|
| Made by | parser / AI part list | concept image → image-to-3D service |
| Output | parametric primitives | dense triangle mesh |
| Good at | sizes, fits, holes, furniture, brackets | creatures, vehicles, figurines, decorative forms |
| In the scene as | `box`, `cylinder`, kit shapes… | **`import` object** (exists: `meshId`, stretched to W×H×D) |

Reuse: a finished sculpt becomes `create shape:'import'`, the same path a Blender "blend" result takes today, so
resize, scale, materials, grouping, delete, undo, project files and Blender mirroring work from day one.
Lane choice: explicit ("sculpt a…", a Sculpt button, MCP `sculpt_model`), later automatic (designer gains a
`sculpt` status for requests it cannot honestly build from primitives).

---

## One generation, step by step

1. **Intake.** Prompt (≤ 500 chars) and/or the existing reference picture (`reference` blob). Kill switch, bot
   check, policy screen, then reserve budget (daily global, per scene, per IP-hash). Over a cap → 402, no paid call.
2. **Record first, then spend.** The job is saved as `concept_queued` *before* the provider is called, so no paid
   request is ever untracked. No provider id after 60 s → failed and refunded.
3. **Prompt rewrite** (existing LLM client, small model): noun → pose → 1–2 features → one style word, plus
   "single object, plain background, flat base, chunky details"; sizes and scene words removed. Read-back shown.
4. **Concept.** Image model → multi-view sheet, 1–3 candidates → `concept_ready`. Waits here at no cost.
   User approves or re-rolls (cents). Approval is a spending decision: by voice it carries the same
   "never on your own initiative" rule as `confirm_operation`.
5. **Mesh.** Reserve mesh cost → provider (geometry-only, face count capped ~500k) → GLB.
6. **Post-process** in one invocation after claiming the job: store original; weld; drop degenerate faces and
   specks; drop to Y = 0 and centre; manifold statistics; write print mesh, 150k LOD, and an **80k compatibility
   mesh in today's import wire format** (so the viewer, Blender add-on and project files need no change at first).
   → `ready`, ledger settled.
7. **Place.** The job does **not** propose itself (a late proposal would discard whatever the user has pending).
   The user says/clicks *place*; the server derives W×H×D from the mesh's aspect ratio and one stated or assumed
   size ("Not stated by you — overall height chosen automatically"), then creates the pending proposal. Always
   needs confirmation, in Rapid Mode too.
8. **After.** Exact resize, material, group; (later) cut / drill / split; export STL / 3MF / GLB.

Failure rules: provider failure → `failed` + refund, retry reuses the approved concept. Deadlines 3 min
(concept) / 15 min (mesh). Tab closed → the provider hook still finishes the job. Duplicate hook → no-op unless a
claim is older than 120 s; asset keys are deterministic so reprocessing is safe; 2 failed attempts → `bad_mesh`,
original stays downloadable.

---

## Architecture (checked against the code)

**Jobs live in the scene, not beside it.** `SceneStore.sculpts: SculptJob[]`, like `blends` / `exports`
(`server/store.ts`). `serialize()` persists it and the existing SSE diff shows progress in every tab with no new
transport. The `Kv` wrapper has no compare-and-set, so the scene lock is the read-modify-write primitive.

**Short locks only.** Extract `mutateScene(sid, fn)` from the handler's lock → load → run → save → notices block
(`server/hosted.ts` ~279–291); local mode is just `fn(store)`. Sculpt routes are dispatched **before** `withLock`
(as `events` and `mcp` already are) and call `mutateScene` only for brief state changes — never across a provider
call. Fix the same flaw in the designer path (a long AI call outlives the 30 s lock and can save a stale scene
over newer edits — an existing lost-update bug).

**Providers.** `server/sculpt/providers.ts`: `ConceptProvider` and `MeshProvider`, both `submit` / `status`.
First adapter `server/sculpt/fal.ts` (fal queue API: one key reaches Hunyuan3D v3 / 3.1 Pro, Tripo, Rodin, Hi3D
and image models). Injected via `createApp(store, { complete, sculpt: { concept, mesh, assets, now } })` so tests
stub them the way `complete` is stubbed. `fakeProviders()` behind `VOICECAD_SCULPT_FAKE=1` returns a bundled
GLB + PNG so the UI is built without spending.

**Driving a job.** One function `advance(job)`, called by (a) the browser polling `GET /api/sculpt/:id` every 4 s,
(b) the provider hook, (c) locally an in-process interval. Hook URL is per scene and per job —
`/s/<sid>/api/sculpt/hook/<jobId>?k=<secret>` (the build only routes `/s/<sid>/api/*`) — and is a **poke**: the
body is ignored and the provider is re-queried, so no raw-body signature handling is needed.

**Big files.** New `AssetStore` (`put(stream)`, `signedGet`, `signedPut`, `del`) beside the string-only
`BlobStore` (`server/app.ts:23`): Cloudflare R2 or Vercel Blob hosted, a git-ignored folder locally. Holds concept
images, original GLB, print mesh, LOD. `GET /api/sculpt/asset/*` answers 302 to a signed URL. Nothing large
crosses Redis, the 100 kB default body limit, or the platform's request cap.

**Money.** `Kv.incrBy` (new) for `voicecad:spend:<day>` and per-scene / per-IP-hash counters; reserve before a
paid call, settle or refund after. `UsageEntry` ledger rows. `SceneState.sculpt = { enabled, remainingToday }`.

**Data model.** New `shared/sculpt.ts`: `SculptStatus` (`concept_queued | concept_ready | mesh_queued |
processing | ready | failed | cancelled | refused`), `SculptJob` (prompt, rewritten, target size, concepts,
approved concept, provider refs, hook secret [stripped from `getState()`], claim, attempts, assets, `meshId`,
stats {triangles, watertight, components, aspect}, reserved / actual cents, error, deadlines), `SculptSource`,
`UsageEntry`. In `shared/types.ts`: `CadObject.source?: SculptSource` (small — every undo snapshot copies it);
`create` gains `source?` and `assumptions?`; `importProject` must validate and keep `source`.

**Routes.** `POST /api/sculpt`; `GET /api/sculpt/:id`; `POST /api/sculpt/:id/concept` {approve | regenerate};
`POST /api/sculpt/:id/place` {name?, one size}; `POST /api/sculpt/:id/cancel`; `POST /api/sculpt/hook/:id`;
`GET /api/sculpt/asset/*`. **MCP** (`mcp/tools.ts`, all return at once; `call()` defaults to 5 s):
`sculpt_model`, `sculpt_status`, `approve_concept`, `place_sculpt`, then the existing `confirm_operation`.

**Store changes** (`server/store.ts`): Rapid Mode exception at ~1429–1432 extended so a `create import` with
`source` always stays pending; size derivation from aspect ratio + one size (today `resolveDims` demands all
three); `hole` currently assumes `volume()` is non-null and `holeProblem` rejects non-box/cylinder — untouched
until the hybrid phase.

**Post-processing location.** MVP in the function (glTF-Transform to read / merge / weld, union-find components,
half-edge manifold stats in typed arrays, `meshoptimizer` to 150k and 80k); set the function's `memory`
explicitly in `scripts/build-vercel.mjs`. Full-resolution export is assembled **in the browser** by a Worker that
fetches the print mesh by URL and applies the object's exact size. Guaranteed-watertight 2M-triangle output
needs a separate Python worker (trimesh + pymeshfix + manifold3d), added as a `RepairProvider` with the same
submit / status / hook contract.

---

## Phases (all behind `VOICECAD_SCULPT`; private until accounts exist)

### Phase 0 — Measure what quality is reachable (first; 2–3 days; ≈ $30–50)
- `scripts/sculpt-eval.mts` + `scripts/sculpt-eval.prompts.json`: 24 prompts × 3–4 mesh models × 2 concept
  styles (single view vs multi-view sheet). Set: 8 functional prints, 8 creatures / figurines, 4 vehicles /
  hard-surface (their go-kart prompt included), 4 known-bad (lettering, thin wings, exact-tooth gear).
- Per run: dollars, seconds, triangles, components, watertight?, four rendered views; owner scores 1–5.
- Also settle: best concept model for consistent views; whether "geometry" modes are already watertight;
  output licence and region limits per provider; hook retry behaviour; how long result URLs live.
- Guards: `--dry-run` prints call count and estimated dollars; `--max-usd` hard stop. **The dry-run total is shown
  and a yes is required before any paid call.** Smoke pass of 6 prompts (≈ $5) before the full set.
- **Exit:** `docs/SCULPT-EVAL.md` with contact sheets, a primary + fallback provider, measured cost per accepted
  model, go / no-go.

### Phase 1 — Foundations (nothing visible to users)
`server/hosted.ts` (`mutateScene`, unlocked dispatch, designer call moved outside the lock, `Kv.incrBy`),
`server/app.ts` + new `server/assets.ts` (`AssetStore`), `shared/stl.ts` (`exportStlBinary`), `src/api.ts`
(`download()` accepts binary). Tests: drive `handler` with an in-memory `Kv` and two concurrent requests.
Risk: regressing the hosted request path — ship alone, watch for a day.

### Phase 2 — Sculpt MVP (private flag)
`shared/sculpt.ts`, `shared/types.ts`, `server/sculpt/{providers,fal,jobs,postprocess,budget,router}.ts`,
`server/store.ts`, `src/SculptPanel.tsx` (prompt, concept cards, stage progress, cost shown before each paid
step, history, place), `mcp/tools.ts`. Uses the 80k compatibility mesh, so viewer / Blender / project files are
unchanged. `tests/sculpt.test.ts` with `fakeProviders({ donePollsAfter, glb, failWith })`: happy path to a
proposal with sizes and `source`; duplicate hook and wrong secret; failure and deadline both refund; cap
exceeded → zero provider calls; an existing pending proposal is not clobbered; Rapid Mode still pending;
post-processing on synthetic meshes (speck dropped; open box reported not watertight).
Risks: orphaned paid requests; bundle size and cold start.
**Exit:** all 24 eval prompts run end-to-end on the hosted site; a sculpt is set to an exact height, given a
material, grouped with a parametric base, saved, reopened, exported.

### Phase 3 — Full resolution
`src/Viewport.tsx` (`useImportedMesh` loads the 150k LOD by URL with `GLTFLoader` + bundled `MeshoptDecoder`,
falls back to the compatibility blob; `Ghost` stops drawing `<Edges>` on imports; profile `<Outlines>`),
`shared/imported.ts` (`decodeMesh(wire, max)`), `src/exportWorker.ts` (binary STL, 3MF via `fflate`, GLB via
`GLTFExporter`; applies exact size; merges parametric parts). Tests: binary STL round-trip; scaled export matches
the object's dimensions. Risks: browser memory at 2M triangles; storage CORS.

### Phase 4 — Accounts and credits (required before opening it to the public)
A share link lets anyone spend, so spend must bind to a **user**, not a scene. Sign-in, credit balance, Stripe
credit packs, durable ledger in Postgres (not Redis), retention tiers, per-user history, bot protection, alerts
on spend or failure spikes. Tests: reservation / refund; payment-webhook idempotency.

### Phase 5 — Print-ready and colour
Python repair worker (`server/sculpt/repair.ts` adapter): watertight guarantee, true flat-base cut, optional
hollowing, 2M triangles, texture → vertex colours → multi-colour 3MF. Printability report in the inspector.
**Exit:** ≥ 95 % of accepted eval models open in a slicer with no repair warnings.

### Phase 6 — Hybrid precision (what the others don't have)
`manifold-3d` (WASM) in a web Worker: `CadObject.cuts` on import objects, in mm in the object's local frame,
evaluated after the stretch (LOD for display, full-res for export); commands `cut` (hole / pocket / flat cut by a
parametric tool body), `union`, `split`; each a proposal with a cyan preview; requires `watertight`. Same engine
gives the exact lane "make printable" (today multi-part designs export as overlapping shells).
**Exit:** "drill a 6 mm hole through the dragon's base and add a 100 × 60 × 4 mm plate under it" by voice, each
step confirmed, exported as one watertight solid.

### Phase 7 — Deeper exact lane (parallel, independent)
Let the AI designer reach holes, bevel, pattern, mirror; free extrude / revolve profiles (`docs/TOOLS.md`
"Next"); a real kernel (OpenCascade WASM via replicad) for fillets, chamfers, shells and STEP — driven by a
constrained feature list, never generated code.

---

## Status (2026-11-29)

Plan approved by the owner. In progress: Phase 0 on branch `feat/sculpt-eval` (provider comparison script;
needs `FAL_KEY` in `.env`; no paid call is made before the owner approves the dry-run total).

## Cost and caps (to confirm in Phase 0)
List prices found: Hunyuan3D v3 on fal $0.225 geometry-only, $0.375 standard, +$0.15 multi-view input;
others $0.10–0.80; premium tiers $2+. Concept sheets: cents each. Planning figure **≈ $0.35–0.60 per accepted
model** including re-rolls. Caps: global daily dollars, per scene / IP per day, max 2 active jobs per scene, and
the concept-approval gate before the expensive step.

## Safety and legal
Refuse functional weapon parts and similar before any paid call; log refusals. Never run generated code;
providers return data only. State who owns outputs and that prompts / images go to a named provider. Label a
sculpt "approximate shape, exact overall size" — never implied dimensional accuracy.

## Verification
- Unit: job state machine, caps and ledger, mesh tools on fixtures, placement proposal + undo (see Phase 2 list).
- Integration: Phase 0 script against real providers; results committed to `docs/SCULPT-EVAL.md`.
- Browser (local with fake providers, then hosted with real ones): prompt → concept → approve → ready → place →
  confirm → resize → material → export; reload mid-job resumes; second tab sees progress; LOD orbits smoothly.
- Slicer: exported STL / 3MF open without repair prompts (Phase 5 exit).
- `npm run check` stays green; no existing test edited.

## Open questions
- Provider quality per dollar and real watertightness (Phase 0) — decides whether Phase 5 must precede Phase 6.
- R2 vs Vercel Blob; signed vs unguessable URLs. Vercel plan, function memory, Upstash request limits.
- Default size when none is stated; whether sculpts may be stretched non-uniformly.
- Who owns jobs and assets on anonymous share links; retention; portability of project files with sculpts.
- Whether user imports should also move to `AssetStore` and lift the 80k cap.
- Overlap with Megh's current designer work before starting Phase 7.
