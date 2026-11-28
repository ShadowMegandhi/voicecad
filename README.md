# VoiceCAD — Speak. Verify. Build.

Voice-controlled CAD for the Terminal X26 hackathon. You speak to **VoiceOS**; VoiceOS calls VoiceCAD's
**MCP tools**; every geometry change is first shown as a **PrecisionGuard** proposal (command read-back +
ghost preview) and only touches the model after you say **"confirm"**. The confirmed model is mirrored
live into **Blender**, which builds the real geometry with its own API (meshes, Boolean holes, Suzanne).

```
VoiceOS ──stdio MCP──▶ mcp/server.ts ──HTTP──▶ Express command engine ──▶ scene store ──SSE──▶ web verification UI
                                                  ▲ typed text / manual UI            └──HTTP poll──▶ Blender add-on (bpy)
```

VoiceCAD is the voice + verification layer; Blender is the modeller you finish, render and export in.
The web app also works on its own if Blender is not running.

## Quick start

Requires Node.js 20+ (built and tested on Node 22).

```bash
npm install
npm run dev
```

Open <http://localhost:8787>. One process serves the API, the live event stream and the UI
(localhost only). The app is fully usable without VoiceOS via the text bar and manual controls.

## Website (hosted on Vercel)

**<https://voicecad.vercel.app>** runs the same app online. Opening it creates a new scene at `/s/<id>`;
share that link to work in the same scene together. Every push to `main` redeploys the site
(`.github/workflows/deploy.yml`), so after pulling or pushing just reload the page.

- How it works: `scripts/build-vercel.mjs` builds the web app plus one serverless function
  (`server/hosted.ts`). Each request loads that scene from Upstash Redis, runs the normal API on it and
  saves it back. Without Redis it falls back to memory, and scenes can reset between requests.
- **VoiceOS → website scene:** add the scene link to the launch command:
  `node C:/voicecad/mcp/voicecad.mjs https://voicecad.vercel.app/s/<id>`
- **Blender → website scene:** in the add-on's VoiceCAD tab, set the backend URL to the scene link
  (`https://voicecad.vercel.app/s/<id>`) and click **Connect**.
- Server settings live in Vercel (Project → Settings → Environment Variables): `OPENROUTER_API_KEY` for the
  AI designer, and the `KV_REST_API_*` variables that the Upstash Redis integration adds.
- Build it locally with `node scripts/build-vercel.mjs` (writes `.vercel/output`).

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

If the backend uses another port, set `VOICECAD_PORT` for both processes. After pulling new code that adds
MCP tools, turn the Voicecad app off and on in VoiceOS's **My Apps** (or restart VoiceOS) so it reloads them.

Troubleshooting: the MCP server logs to stderr (`[voicecad-mcp] …`). If a tool answers *"The VoiceCAD app
is not running"*, start `npm run dev`. You can test the server without VoiceOS using
`npx @modelcontextprotocol/inspector $(npm run -s mcp:command)`.

## Connect Blender

1. Install [Blender](https://www.blender.org/download/) (add-on written for 3.6+; verified on 5.3).
2. In Blender: **Edit → Preferences → Add-ons → Install from Disk…** (the small arrow at the top right;
   on older versions the **Install…** button). Pick `blender/voicecad_bridge.py` from this folder, then tick
   **VoiceCAD Bridge** to enable it.
3. In the 3D viewport press **N**, open the **VoiceCAD** tab and click **Connect to VoiceCAD**
   (`npm run dev` must be running).
4. The VoiceCAD status bar shows **Blender x.y linked · in sync**. Objects appear in a `VoiceCAD` collection.

What you get in Blender:

- Every confirmed object, at exact size. The add-on sets the scene to millimetres (1 unit = 1 mm) and
  converts axes (VoiceCAD Y-up → Blender Z-up).
- Holes as live, non-destructive **Boolean modifiers** (the cutter is a hidden wire object parented to the part).
- The monkey is Blender's own Suzanne primitive.
- The pending proposal as a cyan **wireframe** object — nothing is applied in Blender until you confirm.
  An object pending deletion turns red.
- Undo/redo in VoiceCAD is mirrored too.

The link is one-way: VoiceCAD → Blender. Use VoiceCAD (voice) to change the mirrored objects; anything
else you add or do in Blender (materials, lights, renders, your own meshes, export) is left alone, but
manual edits to a mirrored object are overwritten the next time that object changes in VoiceCAD.

The add-on accepts only a fixed list of shapes and parameters over localhost. It never receives or runs
code. (The public "MCP for Blender" project works by letting the AI execute arbitrary Python inside
Blender; that would bypass PrecisionGuard, so VoiceCAD uses its own narrow bridge instead.)

## Plain-language requests ("make me a desk")

You do not have to describe parts. Three layers handle everyday requests, and all of them end in a
PrecisionGuard proposal that lists every part and flags every size you did not state:

1. **Desk / table (built in, no AI):** "Make me a desk, height 1 m, width 300 cm, depth 250 cm" builds a top
   on four legs at exactly that overall size. Units can be mixed. Top and leg thickness are chosen
   automatically unless you say them, and shown as *not stated by you*.
2. **VoiceOS's own assistant** can compose any object from parts with the `create_assembly` tool. The backend
   rejects the design if the parts do not add up to the overall size you stated.
3. **AI designer (optional, Claude API):** free-form requests such as "make me a chair about 90 cm tall" or
   "a bookshelf 2 m high with four shelves" are drafted by Claude with the current scene as context. The draft
   is validated by the engine (and sent back to Claude with the error if it fails) before you see it.

A finished design is a named group: "move the desk to x 2000", "delete the desk" act on all its parts, and
one undo removes it.

### Turning on the AI designer

It needs an API key, and usage is billed to that key's account. Two kinds work:

- an **OpenRouter** key (`sk-or-…`, from openrouter.ai/settings/keys) — Claude is reached through
  OpenRouter's Anthropic-compatible endpoint; or
- an **Anthropic** key (`sk-ant-…`, from console.anthropic.com).

Copy `.env.example` to `.env` in this folder, paste the key after `OPENROUTER_API_KEY=` (or
`ANTHROPIC_API_KEY=`), and restart `npm run dev`. The status bar should say **AI designer on**.
`.env` is git-ignored — never commit a key or paste it into chat.

Default model is Claude Opus 5.5 (override with `VOICECAD_AI_MODEL`; reasoning depth with
`VOICECAD_AI_EFFORT` = low | medium | high). A draft takes roughly 15–20 seconds. Without a key the
feature is off and everything else works as before.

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
| `python scripts/verify-blender-bridge.py` | Optional: headless check of the Blender add-on against the running app (needs `pip install bpy`) |

## MCP tools

`voicecad_status`, `create_shape`, `modify_dimensions`, `select_object`, `move_object`, `rotate_object`,
`set_color`, `delete_object`, `confirm_operation`, `cancel_operation`, `undo`, `redo`, `describe_scene`,
plus `design_object`, `create_table`, `create_assembly`, `add_hole`, `remove_holes`, `place_on_top`, `duplicate_object`, `rename_object`, `reset_scene`.

All inputs use strict Zod schemas (unknown arguments are rejected). Tools only send structured commands
to the backend — there is no code execution path.

## How it behaves

- **Units**: stored in millimetres. Inputs accept mm, cm (×10), m (×1000), inches (×25.4).
- **Axes**: X = width, Y = height (up), Z = depth. `position` is the object's centre. New objects rest on Y = 0.
- **Primitives**: box (width, height, depth), cylinder (diameter or radius, height), sphere (diameter or radius),
  monkey (height — Blender's Suzanne). Geometry is regenerated from the stored parameters; volume and
  surface area use closed-form formulas (not available for the monkey, which is a free-form mesh).
- **Holes**: round through-holes in boxes (along X, Y or Z) and cylinders (along the axis), centred or offset
  from the object's centre. A hole must fit inside the face, may not overlap another hole, and all holes
  in one object share an axis — those rules keep volume and area exact. Resizing a part so that a hole no
  longer fits is rejected.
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
ghost preview, correction, confirm/cancel · multi-part designs (desk/table template, assistant-composed assemblies, optional Claude AI designer) · live Blender mirror (add-on) · through-holes · monkey primitive · red pending-delete highlight · snapshot undo/redo · CAD-style
dimension annotations (committed vs pending) · inspector with editable numeric inputs, volume and surface
area · object tree and command history with source/outcome · camera presets and orientation gizmo ·
approximate bounding-box overlap warnings · JSON and STL export · Rapid Mode · place-on-top, duplicate,
rename, reset.

## Known limitations

- Designs are assemblies of boxes, cylinders and spheres. That covers furniture and blocky objects; organic
  shapes ("make a dragon") come out as rough block approximations at best. The monkey works because Suzanne
  is a Blender primitive.
- The AI designer was tested live through OpenRouter (a chair request returned a valid 7-part design in about
  18 s) and with a stand-in model for the retry and clarification paths. The direct-Anthropic-key path uses the
  same code with a different client setup and was not run live.
- AI-drafted and template designs include sizes nobody stated. They are listed for you to check, and such
  designs always need confirmation, even in Rapid Mode.
- Holes are round through-holes only: no blind holes, slots, or holes in spheres/monkeys, and no general
  Boolean operations between objects.
- The Blender link is one-way and was verified with Blender's Python module (5.3) headlessly; the add-on's
  panel and live timer were not exercised inside the interactive Blender app.
- Not implemented: cones, hollow tubes.
- The scene lives in memory; restarting the backend clears it (export JSON to keep a record — there is no import yet).
- The text parser is a small deterministic fallback for the demo phrasings, not natural-language understanding.
- Overlap warnings use axis-aligned bounding boxes and are approximate.
- Curved surfaces are tessellated for display, STL and Blender (48–64 segments); parametric values stay exact.
- Dimension annotations are drawn for the selected object and the pending ghost only.
- VoiceOS itself decides which tool to call from speech; VoiceCAD verifies the result rather than the audio.
- A demonstration tool: it makes no claim of industrial CAD accuracy, structural safety or manufacturing readiness.
