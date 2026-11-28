# VoiceCAD — Speak. Verify. Build.

Voice-controlled parametric CAD for the Terminal X26 hackathon. You speak to **VoiceOS**; VoiceOS calls
VoiceCAD's **MCP tools**; every geometry change is first shown as a **PrecisionGuard** proposal (command
read-back + cyan ghost preview) and only touches the model after you say **"confirm"**.

```
VoiceOS ──stdio MCP──▶ mcp/server.ts ──HTTP──▶ Express command engine ──▶ scene store ──SSE──▶ React + Three.js
                                                  ▲ typed text / manual UI use the same pipeline
```

## Quick start

Requires Node.js 20+ (built and tested on Node 22).

```bash
npm install
npm run dev
```

Open <http://localhost:8787>. One process serves the API, the live event stream and the UI
(localhost only). The app is fully usable without VoiceOS via the text bar and manual controls.

## Connect VoiceOS

VoiceOS runs custom integrations as local **stdio MCP servers**
([official guide](https://www.voiceos.com/guide/build-mcp-integration)).

1. Keep `npm run dev` running.
2. Print the launch command for your machine:
   ```bash
   npm run -s mcp:command
   ```
   It prints something like `node C:/voicecad/mcp/voicecad.mjs`, with the absolute path to *your* copy
   of the project. `mcp/voicecad.mjs` is a small plain-Node launcher for `mcp/server.ts`.
3. In VoiceOS, open **App Store** and paste that line, and nothing else, into the **Build anything** box.
   The hint *"Looks like an MCP server. Sending connects Voicecad directly"* should appear. Click
   **Generate**; it should say **Voicecad connected** and save the app under **My Apps**.
   VoiceOS only connects a pasted command directly if it starts with a bare `node`, `npx`, `uvx`, `bunx`,
   `pnpx`, `deno` or `docker`, so don't paste a full path to `node.exe`.
   (Older VoiceOS builds: **Settings → Integrations → Custom Integrations → Add**, and paste the same line
   as the launch command.)
4. Check the bottom-right status in VoiceCAD. It turns green — *MCP server connected* — once VoiceOS has
   launched the server. This indicator is driven by real heartbeats and tool calls from the MCP process.
5. Use **Agent Mode** (hold your Agent Mode shortcut; on Windows the default is Left Ctrl + Left Alt) and
   say **"Check VoiceCAD status."** VoiceOS should call `voicecad_status` and the status bar shows the call.

If the backend uses another port, set `VOICECAD_PORT` for both processes.

Troubleshooting: the MCP server logs to stderr (`[voicecad-mcp] …`). If a tool answers *"The VoiceCAD app
is not running"*, start `npm run dev`. You can test the server without VoiceOS using
`npx @modelcontextprotocol/inspector $(npm run -s mcp:command)`.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` | Backend + UI with hot reload at `localhost:8787` |
| `npm run build` / `npm start` | Production build, then serve it |
| `npm run mcp` | Run the MCP server on stdio (what VoiceOS launches) |
| `npm run mcp:command` | Print the launch command for VoiceOS |
| `npm test` | Vitest suite (engine, parser, MCP end-to-end, export) |
| `npm run typecheck` | TypeScript check |
| `npm run check` | Typecheck + tests + build |

## MCP tools

`voicecad_status`, `create_shape`, `modify_dimensions`, `select_object`, `move_object`, `rotate_object`,
`set_color`, `delete_object`, `confirm_operation`, `cancel_operation`, `undo`, `redo`, `describe_scene`,
plus `place_on_top`, `duplicate_object`, `rename_object`, `reset_scene`.

All inputs use strict Zod schemas (unknown arguments are rejected). Tools only send structured commands
to the backend — there is no code execution path.

## How it behaves

- **Units**: stored in millimetres. Inputs accept mm, cm (×10), m (×1000), inches (×25.4).
- **Axes**: X = width, Y = height (up), Z = depth. `position` is the object's centre. New objects rest on Y = 0.
- **Primitives**: box (width, height, depth), cylinder (diameter or radius, height), sphere (diameter or radius).
  Geometry is regenerated from the stored parameters; volume and surface area use closed-form formulas.
- **PrecisionGuard** (default): create, resize, move, rotate and delete produce one pending operation with a
  unique ID, tied to the scene revision. A new proposal replaces the pending one (that is how
  "actually, make it 90" works). Stale or repeated confirmations are rejected. Colour, rename and selection
  apply immediately (colour/rename are undoable).
- **Rapid Mode** (toolbar toggle): valid non-destructive changes apply immediately with undo. Delete and
  reset still need confirmation.
- **Validation** happens in the backend for every source. Rejected commands never change the model or the
  undo history, raise a pop-up in the UI, and return the reason over MCP.
- **Wording shown in the panel**: typed text is shown verbatim. MCP does not give VoiceCAD the raw speech
  transcript, so voice commands show the agent-relayed wording, labelled as *not a verbatim transcript*,
  alongside the exact interpreted command.
- When an upright object's height changes, its base stays where it was (the centre moves by half the change;
  this is listed in the proposal).

## Export

- **Project JSON** — exact parametric state (committed objects only).
- **STL** — ASCII mesh of committed objects only; no grid, labels or ghost geometry. STL has no unit field:
  VoiceCAD writes **millimetres**, with Y up as modelled.

## HTTP API (localhost)

`GET /api/health` · `GET /api/scene` · `GET /api/events` (SSE) · `POST /api/command` (proposal) ·
`POST /api/text` · `POST /api/confirm` · `POST /api/cancel` · `POST /api/select` · `POST /api/undo` ·
`POST /api/redo` · `POST /api/mode` · `GET /api/export/json`

## Implemented

Voice (MCP), typed-text and manual input through one validated pipeline · two-stage PrecisionGuard with
ghost preview, correction, confirm/cancel · red pending-delete highlight · snapshot undo/redo · CAD-style
dimension annotations (committed vs pending) · inspector with editable numeric inputs, volume and surface
area · object tree and command history with source/outcome · camera presets and orientation gizmo ·
approximate bounding-box overlap warnings · JSON and STL export · Rapid Mode · place-on-top, duplicate,
rename, reset.

## Known limitations

- Not implemented: cones, hollow tubes, boolean subtraction.
- The scene lives in memory; restarting the backend clears it (export JSON to keep a record — there is no import yet).
- The text parser is a small deterministic fallback for the demo phrasings, not natural-language understanding.
- Overlap warnings use axis-aligned bounding boxes and are approximate.
- Curved surfaces are tessellated for display/STL (64 segments); parametric values stay exact.
- Dimension annotations are drawn for the selected object and the pending ghost only.
- VoiceOS itself decides which tool to call from speech; VoiceCAD verifies the result rather than the audio.
- A demonstration tool: it makes no claim of industrial CAD accuracy, structural safety or manufacturing readiness.
