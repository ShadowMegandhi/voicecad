# VoiceCAD demo script

Setup: `npm run dev`, open <http://localhost:8787>, VoiceOS integration added (see README). The status
bar bottom-right should read **MCP server connected**.

Each line can be **spoken to VoiceOS** or **typed in the text bar** (typed input is labelled as such).

| # | Say | What you should see |
| - | --- | --- |
| 0 | "Check VoiceCAD status." | Status bar: `last: voicecad_status`. |
| 1 | "Create a box named base plate, 80 millimetres wide, 50 millimetres deep and 10 millimetres tall." | Cyan ghost box. PrecisionGuard: Width 80, Height 10, Depth 50 mm — *Awaiting confirmation*. Object list still empty. |
| 2 | "Confirm." | Solid box, selected, with W/H/D dimension lines. |
| 3 | "Create a cylinder named mounting boss, 20 millimetres in diameter and 30 millimetres tall." | Ghost cylinder at the origin, plus an *approximate overlap* warning (it starts inside the plate). |
| 4 | "Confirm." | Solid cylinder. |
| 5 | "Move the mounting boss to X 0, Y 25, Z 0." (or "Place the mounting boss on top of the base plate.") | Ghost on top of the plate; Position Y 15 → 25 mm. Then "Confirm." |
| 6 | "Change the base plate width to 100 millimetres." | Panel: Width 80 mm → 100 mm; wider cyan ghost; original plate unchanged. |
| 7 | — | Point out the command read-back, proposed measurement and ghost. |
| 8 | "Actually, make it 90 millimetres." | Proposal replaced: Width 80 mm → 90 mm. History marks the 100 mm proposal *replaced*. |
| 9 | "Confirm." | Plate is 90 mm wide. Inspector: volume 45000 mm³. |
| 10 | "Make the base plate height negative five millimetres." | Red pop-up: *Height must be greater than 0 mm.* Panel: *Rejected — model unchanged*. |
| 11 | — | Inspector still shows height 10 mm; no new undo step. |
| 12 | "Undo." | Width returns to 80 mm. |
| 13 | Click **Export → Project JSON** (and **STL mesh**). | Files download; they contain committed geometry only. |

## Blender, holes and the monkey

With Blender connected (README → Connect Blender), put Blender and VoiceCAD side by side. Everything from
the table above appears in Blender as you confirm it. Then:

| Say | What you should see |
| --- | --- |
| "Drill a 10 millimetre hole through the base plate." | VoiceCAD: cyan rod through the plate + volume before/after. Blender: cyan wireframe preview. |
| "Confirm." | Hole appears in both. In Blender the plate has a *VoiceCAD Hole 1* Boolean modifier. |
| "Drill a 60 millimetre hole through the base plate." | Rejected: *The hole does not fit inside the face.* Nothing changes anywhere. |
| "Create a monkey named Suzanne, 40 millimetres tall." → "Confirm." | Suzanne in both apps. |
| "Place Suzanne on top of the base plate." → "Confirm." | Suzanne sits centred on the plate. |
| "Create a monkey." | Rejected: *Please specify the height.* (no guessed sizes) |

## Plain-language designs

| Say | What you should see |
| --- | --- |
| "Make me a desk, height 1 metre, width 300 centimetres, depth 250 centimetres." | Cyan ghost of a top on four legs. Panel: overall 3000 × 1000 × 2500 mm, each part listed, amber notes for the sizes chosen automatically. |
| "Confirm." | Five parts, grouped as "desk", in VoiceCAD and Blender. |
| "Move the desk to X 2000." → "Confirm." | The whole desk moves. |
| (AI designer on) "Make me a chair about 90 centimetres tall." | Banner "Claude is drafting…", then a multi-part ghost with an *drafted by AI — check every size* note. |
| "Delete the desk." | All five parts turn red; nothing is removed until "Confirm". |

Extras that show the guard: "Delete the mounting boss." (turns red, nothing removed until confirmed) ·
"Cancel." · "Redo." · "Rotate the base plate 45 degrees about Y."

## Verification status

- Steps 1–13 are covered by automated tests: `tests/parser.test.ts` runs the exact sentences above through the
  typed path; `tests/mcp.integration.test.ts` drives the same flow through a real MCP client → stdio server →
  backend → SSE stream.
- The typed path was also run in a real browser (headless Chromium) against the live app, checking the ghost
  preview, rejection pop-up, delete highlight and viewport picking.
- Holes, the monkey and the Blender mirror: `tests/features.test.ts`, plus `scripts/verify-blender-bridge.py`,
  which ran the add-on in real Blender 5.3 (headless) against the live backend — sizes, positions, rotations
  and volumes of what Blender built match the web geometry and the exact formulas; preview, pending-delete
  and undo are mirrored.
- **Not verified by us:** the add-on's panel/button inside the interactive Blender window (only its sync
  logic, polling thread and timer function were run headlessly).
- **Not verified by us:** the speech step inside the VoiceOS app itself (it needs the macOS app and a
  microphone). Run step 0 first on the demo machine; if VoiceOS picks a different tool or phrasing than
  expected, the PrecisionGuard panel shows exactly what was received before anything is applied.
