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

Extras that show the guard: "Delete the mounting boss." (turns red, nothing removed until confirmed) ·
"Cancel." · "Redo." · "Rotate the base plate 45 degrees about Y."

## Verification status

- Steps 1–13 are covered by automated tests: `tests/parser.test.ts` runs the exact sentences above through the
  typed path; `tests/mcp.integration.test.ts` drives the same flow through a real MCP client → stdio server →
  backend → SSE stream.
- The typed path was also run in a real browser (headless Chromium) against the live app, checking the ghost
  preview, rejection pop-up, delete highlight and viewport picking.
- **Not verified by us:** the speech step inside the VoiceOS app itself (it needs the macOS app and a
  microphone). Run step 0 first on the demo machine; if VoiceOS picks a different tool or phrasing than
  expected, the PrecisionGuard panel shows exactly what was received before anything is applied.
