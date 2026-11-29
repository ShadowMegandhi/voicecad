// VoiceCAD MCP tools, shared by the stdio server VoiceOS launches locally (mcp/server.ts) and the
// hosted website's per-scene URL endpoint (server/hosted.ts). Every tool forwards to the VoiceCAD backend at
// `BASE`, so the web UI and voice commands always share one authoritative scene.
import { MATERIAL_PRESETS, TEXTURES } from '../shared/materials';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { CREATABLE_SHAPES, SHAPE_DEFS } from '../shared/shapes';
import type { Command, CommandResult, SceneState } from '../shared/types';

export function createVoicecadMcp(BASE: string, log: (...args: unknown[]) => void = () => undefined): McpServer {
const server = new McpServer(
  { name: 'voicecad', version: '1.0.0' },
  {
    instructions:
      'VoiceCAD is a precise CAD modeller. Geometry changes are PROPOSED first and shown to the user as a preview; '
      + 'they only take effect after the user explicitly says "confirm". Never call confirm_operation on your own initiative. '
      + 'Never invent or guess a dimension the user did not say — call the tool with only what was said and relay any error. '
      + 'The user may have uploaded a REFERENCE PICTURE to the project (voicecad_status tells you). When they say "design this/that", '
      + '"build what is in the picture", call design_object with their words: its AI designer sees the picture. '
      + 'An edit of an existing object ("make it red", "make it bigger", "make it 90 millimetres") is NOT a design request: use the normal editing tools. '
      + 'Use get_reference_picture if you need to see the picture yourself.',
  },
);

const clientName = () => server.server.getClientVersion()?.name ?? '';

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };
const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], isError });

async function call(tool: string, method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = 5000): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-voicecad-mcp-tool': tool,
        'x-voicecad-mcp-client': clientName(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    log(`${tool}: backend unreachable at ${BASE}:`, e instanceof Error ? e.message : e);
    throw new Error(`The VoiceCAD app is not running at ${BASE}. Start it with "npm run dev" in the voicecad folder, then try again.`);
  }
  const json = await res.json();
  log(`${tool} → HTTP ${res.status}`);
  return json;
}

/** Turn a backend CommandResult into a spoken-friendly tool result. */
function reply(r: CommandResult): ToolResult {
  if (!r.ok) return text(`REJECTED — nothing was changed. ${r.message}`, true);
  const lines = [r.message];
  if (r.outcome === 'pending' && r.operation) {
    lines.push(`Operation ID: ${r.operation.id} (scene revision ${r.operation.baseRevision}).`);
    for (const c of r.operation.changes) lines.push(`  ${c.label}: ${c.from ?? '—'} → ${c.to ?? '—'}`);
    for (const w of r.operation.warnings) lines.push(`Warning: ${w}`);
    lines.push('A preview is on screen. Ask the user to say "confirm" to apply it, "cancel" to discard it, or to state a correction.');
  }
  return text(lines.join('\n'));
}

async function run(tool: string, command: Command, spoken?: string): Promise<ToolResult> {
  try {
    return reply((await call(tool, 'POST', '/api/command', { command, relayedText: spoken })) as CommandResult);
  } catch (e) {
    return text((e as Error).message, true);
  }
}

async function post(tool: string, path: string, body: unknown = {}): Promise<ToolResult> {
  try {
    return reply((await call(tool, 'POST', path, body)) as CommandResult);
  } catch (e) {
    return text((e as Error).message, true);
  }
}

// ---------- schemas ----------

const unit = z.enum(['mm', 'cm', 'm', 'in']).optional()
  .describe('Unit for every length in this call: mm (default), cm, m or in (inches). Pass the unit the user said. Only if the user mixes units in one request, convert all values to mm and pass mm.');
const spoken = z.string().max(500).optional()
  .describe("The user's request as you heard it, in their words. Shown to the user for verification.");
const target = z.string().min(1).optional()
  .describe('Object name or ID. Omit to use the currently selected object.');
const targets = z.array(z.string().min(1)).max(200).optional()
  .describe('Several object names, IDs or design names. Omit (with target) to use the current selection.');
const len = (what: string) => z.number().optional().describe(what);

// ---------- tools ----------

/** One line telling the voice assistant whether a reference picture is attached, and what to do with it. */
const referenceLine = (state: SceneState) => (state.reference
  ? `Reference picture attached: "${state.reference.name}" (${state.reference.width}×${state.reference.height}). The AI designer sees it: for "design this/that" call design_object. Call get_reference_picture to look at it yourself.`
  : 'No reference picture attached (the user can add one with "Upload image (reference)" under the command box).');

server.registerTool('get_reference_picture', {
  description: 'Look at the reference picture the user uploaded to this project. Returns the image itself so you can see what it shows '
    + '(subject, parts, colours) and talk about it or describe it to the user. To BUILD what it shows, call design_object - the AI designer also sees the picture.',
  inputSchema: z.strictObject({}),
}, async () => {
  try {
    const res = await fetch(`${BASE}/api/reference`, {
      headers: { 'x-voicecad-mcp-tool': 'get_reference_picture', 'x-voicecad-mcp-client': clientName() },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 404) return text('No reference picture is attached to this project. The user can add one with "Upload image (reference)" under the command box.', true);
    if (!res.ok) return text(`The reference picture could not be loaded (HTTP ${res.status}).`, true);
    const mimeType = res.headers.get('content-type')?.split(';')[0] ?? 'image/jpeg';
    const data = Buffer.from(await res.arrayBuffer()).toString('base64');
    return { content: [{ type: 'image' as const, data, mimeType }, { type: 'text' as const, text: 'This is the reference picture attached to the project.' }] };
  } catch {
    return text(`The VoiceCAD app could not be reached at ${BASE}.`, true);
  }
});

server.registerTool('voicecad_status', {
  description: 'Health check: confirms the VoiceCAD app is running and reports scene revision, object count, mode and any pending operation.',
  inputSchema: z.strictObject({}),
}, async () => {
  try {
    const { state } = (await call('voicecad_status', 'GET', '/api/scene')) as { state: SceneState };
    return text([
      `VoiceCAD is running at ${BASE}.`,
      `Scene revision ${state.revision}, ${state.objects.length} object(s), ${state.precisionMode ? 'Precision Mode' : 'Rapid Mode'}.`,
      state.pending ? `Pending operation ${state.pending.id}: ${state.pending.interpreted} (awaiting confirmation).` : 'No pending operation.',
      referenceLine(state),
    ].join('\n'));
  } catch (e) {
    return text((e as Error).message, true);
  }
});

server.registerTool('create_shape', {
  description:
    `Propose ONE primitive: ${CREATABLE_SHAPES.join(', ')}. Use this only when the user literally asks for that primitive. `
    + 'For a real-world object (desk, table, chair, shelf, bracket, ...) use create_table or create_assembly instead — never substitute a plain box. Box needs width (X), height (Y, vertical) and depth (Z). '
    + 'Cylinder needs diameter or radius, plus height. Sphere needs diameter or radius. Monkey (Blender\'s Suzanne head) needs height. Only pass dimensions the user stated; '
    + 'missing ones are rejected, never guessed. The shape rests on the ground unless a position is given. Creates a pending preview that needs confirmation.',
  inputSchema: z.strictObject({
    shape: z.enum(CREATABLE_SHAPES as [string, ...string[]]).describe(CREATABLE_SHAPES.map((k) => `${k}: ${SHAPE_DEFS[k].hint}`).join('; ')),
    name: z.string().min(1).max(60).optional().describe('Unique object name, e.g. "base plate".'),
    width: len('Box width along X.'),
    height: len('Box or cylinder height along Y (vertical). "tall"/"thick" mean height.'),
    depth: len('Box depth along Z. "deep"/"long" mean depth.'),
    diameter: len('Cylinder or sphere diameter.'),
    radius: len('Cylinder or sphere radius (alternative to diameter).'),
    unit,
    x: len('Optional centre X position.'),
    y: len('Optional centre Y position. Omit to rest the shape on the ground.'),
    z: len('Optional centre Z position.'),
    color: z.string().optional().describe('Optional colour name or #rrggbb.'),
    spoken_request: spoken,
  }),
}, ({ spoken_request, x, y, z: zPos, ...rest }) =>
  run('create_shape', { type: 'create', ...rest, position: { x, y, z: zPos } }, spoken_request));

server.registerTool('modify_dimensions', {
  description:
    'Propose new values for one or more dimensions of an existing object. Dimensions you do not pass stay exactly as they are. '
    + 'Also use this to correct a pending proposal (e.g. "actually, make it 90 millimetres"): call it again with the corrected value and it replaces the pending proposal. '
    + 'Pass negative or zero values through unchanged — the app validates and rejects them.',
  inputSchema: z.strictObject({
    target,
    width: len('New width (X).'),
    height: len('New height (Y).'),
    depth: len('New depth (Z).'),
    diameter: len('New diameter.'),
    radius: len('New radius.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('modify_dimensions', { type: 'modify', ...rest }, spoken_request));

server.registerTool('select_object', {
  description: 'Select an object by its unique name or ID, a whole design by its name, or everything with target "all" ("select all objects"). '
    + 'Set add to true to add to (or remove from) the current selection instead of replacing it. Later commands that omit a target act on the selection. Takes effect immediately.',
  inputSchema: z.strictObject({
    target: z.string().min(1).describe('Object name or ID, a design name, or "all".'),
    add: z.boolean().optional().describe('true = toggle this object in the current selection.'),
  }),
}, ({ target: t, add }) => run('select_object', { type: 'select', target: t, add }));

server.registerTool('group_objects', {
  description:
    'Put objects into a named group so they can be moved, rotated, resized, duplicated or deleted together ("group these", "group the case and the fan as computer", '
    + '"add the fan to the computer group"). Nothing moves and every part stays individually editable. Omit targets to group the current selection. '
    + 'Using the name of an existing group adds the objects to it. Takes effect immediately and can be undone.',
  inputSchema: z.strictObject({
    name: z.string().min(1).max(60).optional().describe('Name for the group, e.g. "computer". Omit to get an automatic name.'),
    targets: z.array(z.string().min(1)).max(60).optional().describe('Object names or IDs to group. Omit to use the current selection.'),
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('group_objects', { type: 'group', ...rest }, spoken_request));

server.registerTool('ungroup', {
  description:
    'Dissolve a group or design by its name ("ungroup the desk"), or take one object out of its group by giving that object\'s name ("remove the board from the group"). '
    + 'The parts stay exactly where they are as separate objects. Omit target to ungroup the group that is currently selected. Takes effect immediately and can be undone.',
  inputSchema: z.strictObject({
    target: z.string().min(1).optional().describe('Group name to dissolve, or one object name to remove from its group.'),
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('ungroup', { type: 'ungroup', ...rest }, spoken_request));

server.registerTool('scale_object', {
  description:
    'Propose resizing an object, or a whole design by its name, keeping its proportions ("make the desk bigger", "scale it by 20 percent", "resize the desk to 1400 mm wide"). '
    + 'Every part and dimension is multiplied by the same factor; the base stays where it is. Give EITHER factor (1.2 = 20% bigger, 0.5 = half size) '
    + 'OR exactly one overall size to reach. If the user did not say how much, ask them — do not pick a factor. Needs confirmation.',
  inputSchema: z.strictObject({
    target,
    factor: z.number().optional().describe('Uniform scale factor, e.g. 1.2 for 20% bigger, 0.8 for 20% smaller.'),
    width: len('Overall width (X) to reach, instead of a factor.'),
    height: len('Overall height (Y) to reach, instead of a factor.'),
    depth: len('Overall depth (Z) to reach, instead of a factor.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('scale_object', { type: 'scale', ...rest }, spoken_request));

server.registerTool('move_object', {
  description:
    'Propose moving an object, or a whole design by its name. Coordinates are the object centre. By default the given axes are set to absolute positions; '
    + 'set relative=true to offset from the current position. Axes you omit are unchanged. Needs confirmation.',
  inputSchema: z.strictObject({
    target,
    x: len('X coordinate or offset.'),
    y: len('Y (vertical) coordinate or offset.'),
    z: len('Z coordinate or offset.'),
    relative: z.boolean().optional().describe('true = offset from current position; false/omitted = absolute.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('move_object', { type: 'move', ...rest }, spoken_request));

server.registerTool('rotate_object', {
  description: 'Propose rotating an object about the X, Y or Z axis by an angle in degrees. Relative to the current rotation unless relative=false. Needs confirmation.',
  inputSchema: z.strictObject({
    target,
    axis: z.enum(['x', 'y', 'z']),
    angle: z.number().describe('Angle in degrees.'),
    relative: z.boolean().optional().describe('true/omitted = add to current rotation; false = set absolute angle.'),
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('rotate_object', { type: 'rotate', ...rest }, spoken_request));

server.registerTool('set_color', {
  description: 'Change the colour of an object, a whole design (by its name) or everything selected (omit target). Common colour name or #rrggbb. '
    + 'An object that has a material keeps it; the colour becomes that material\'s base colour. Applied immediately; can be undone.',
  inputSchema: z.strictObject({ target, targets, color: z.string().min(1), spoken_request: spoken }),
}, ({ spoken_request, ...rest }) => run('set_color', { type: 'color', ...rest }, spoken_request));

server.registerTool('set_material', {
  description: 'Change how a surface LOOKS: pick a material preset and/or adjust it. Works on one object, a whole design by its name, several targets, '
    + 'or everything selected (omit target) — e.g. "make the selected objects brushed aluminum", "change the desk surface to walnut", "make the window transparent" (opacity 0.35), '
    + '"set the roughness to 0.3", "restore the default material" (material "default"). '
    + `Presets: ${MATERIAL_PRESETS.map((p) => p.label.toLowerCase()).join(', ')}. `
    + 'Pass only what the user asked for; a material keeps the colour the object already has (a red part made metal stays red; an uncoloured part takes the material\'s own colour), and "matte black" is material "matte paint" with color "black". '
    + 'These are visual finishes only (no weight or strength data). Geometry never changes. Applied immediately; can be undone.',
  inputSchema: z.strictObject({
    target: z.string().min(1).optional().describe('Object name or ID, or a design name for all its parts. Omit to use the selection.'),
    targets,
    material: z.string().min(1).max(40).optional().describe('Preset name, or "default" to remove the material.'),
    color: z.string().min(1).optional().describe('Base colour: common colour name or #rrggbb.'),
    roughness: z.number().min(0).max(1).optional().describe('0 = mirror smooth, 1 = fully matte.'),
    metalness: z.number().min(0).max(1).optional().describe('0 = non-metal, 1 = metal.'),
    opacity: z.number().min(0.05).max(1).optional().describe('1 = solid; lower lets what is behind show through.'),
    texture: z.enum(['none', ...TEXTURES]).optional().describe('Surface pattern. Presets such as walnut or brick already include theirs.'),
    texture_scale: z.number().min(0.1).max(20).optional().describe('Pattern size multiplier; 2 = twice as large.'),
    texture_rotation: z.number().optional().describe('Pattern rotation in degrees.'),
    reset: z.boolean().optional().describe('true = drop every adjustment and return to the preset as it comes.'),
    spoken_request: spoken,
  }),
}, ({ spoken_request, texture_scale, texture_rotation, ...rest }) => run('set_material', {
  type: 'material', ...rest,
  ...(texture_scale === undefined ? {} : { textureScale: texture_scale }),
  ...(texture_rotation === undefined ? {} : { textureRotation: texture_rotation }),
}, spoken_request));

server.registerTool('round_edges_and_smooth', {
  description: 'Round an object\'s edges (bevel, a width in mm) and/or smooth it (Blender subdivision level 1–3; 0 removes it). '
    + 'Blender builds the result and sends the finished shape back to the website. Pass only what the user asked for. '
    + 'Use bevel 0 to make edges sharp again. Creates a preview that needs confirmation.',
  inputSchema: z.strictObject({
    target,
    bevel: len('Edge rounding width, e.g. 3 (mm by default). 0 = sharp edges.'),
    smooth: z.number().int().min(0).max(3).optional().describe('Smoothing level 0–3. Only if the user asked for smoothing.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('round_edges_and_smooth', { type: 'finish', ...rest }, spoken_request));

server.registerTool('blend_into_smooth_mesh', {
  description: 'Organic modelling: have Blender merge a multi-part design (or one object) into ONE smooth, continuous mesh with no seams '
    + 'between parts (voxel remesh + smoothing). Each area keeps the colour of the part it came from. Use for "blend these into one mesh", '
    + '"make it smooth / less blocky", "merge the torso and arms into one continuous surface". Needs Blender connected. '
    + 'The result arrives as a preview a few seconds later and replaces the parts only after the user confirms. Exact dimensions of the parts are not preserved.',
  inputSchema: z.strictObject({
    target: z.string().min(1).optional().describe('Design (group) name or object name. Omit to use the current selection.'),
    detail: z.number().min(0.5).max(2).optional().describe('1 = normal. Higher keeps finer features; lower is smoother and rounder.'),
    spoken_request: spoken,
  }),
}, async ({ target: t, detail }) => {
  try {
    const r = (await call('blend_into_smooth_mesh', 'POST', '/api/blend/request', { target: t, detail })) as { ok: boolean; message?: string };
    return text(r.ok ? `${r.message} Tell the user to look at the preview, then say "confirm".` : `Not blended: ${r.message ?? 'unknown error'}`, !r.ok);
  } catch (e) {
    return text((e as Error).message, true);
  }
});

server.registerTool('export_file', {
  description: 'Have Blender export the whole design as a GLB, FBX or OBJ file. It appears under Export on the website to download. Needs Blender connected.',
  inputSchema: z.strictObject({ format: z.enum(['glb', 'fbx', 'obj']) }),
}, async ({ format }) => {
  try {
    const r = (await call('export_file', 'POST', '/api/export/request', { format })) as { ok: boolean; message?: string };
    return r.ok
      ? text(`Blender is exporting a ${format.toUpperCase()} file. It will appear under Export on the website in a few seconds.`)
      : text(`Not exported: ${r.message ?? 'unknown error'}`, true);
  } catch (e) {
    return text((e as Error).message, true);
  }
});

server.registerTool('delete_object', {
  description: 'Propose deleting an object, a whole design by its name (e.g. "desk"), several targets, or everything selected (omit target: "delete the selected objects"). '
    + 'Several objects are ONE proposal. They are only highlighted in red; nothing is removed until the user confirms — in Rapid Mode too.',
  inputSchema: z.strictObject({ target, targets, spoken_request: spoken }),
}, ({ spoken_request, ...rest }) => run('delete_object', { type: 'delete', ...rest }, spoken_request));

server.registerTool('confirm_operation', {
  description: 'Commit the pending operation. Call ONLY when the user explicitly says "confirm" (or clearly approves the preview). Never call it automatically after proposing.',
  inputSchema: z.strictObject({
    operation_id: z.string().optional().describe('ID of the operation being confirmed, if known. Guards against confirming a replaced proposal.'),
  }),
}, ({ operation_id }) => post('confirm_operation', '/api/confirm', { operationId: operation_id, relayedText: 'Confirm' }));

server.registerTool('cancel_operation', {
  description: 'Discard the pending operation without changing the model. Call when the user says "cancel".',
  inputSchema: z.strictObject({ operation_id: z.string().optional() }),
}, ({ operation_id }) => post('cancel_operation', '/api/cancel', { operationId: operation_id, relayedText: 'Cancel' }));

server.registerTool('undo', {
  description: 'Undo the last committed change, restoring the exact previous model.',
  inputSchema: z.strictObject({}),
}, () => post('undo', '/api/undo', { relayedText: 'Undo' }));

server.registerTool('redo', {
  description: 'Redo the change that was last undone.',
  inputSchema: z.strictObject({}),
}, () => post('redo', '/api/redo', { relayedText: 'Redo' }));

server.registerTool('describe_scene', {
  description: 'List every object with its exact dimensions (mm), position, rotation and colour, plus any pending operation.',
  inputSchema: z.strictObject({}),
}, async () => {
  try {
    const { state, description } = (await call('describe_scene', 'GET', '/api/scene')) as { state: SceneState; description: string };
    const pending = state.pending ? `\nPending (not applied): ${state.pending.interpreted} [${state.pending.id}]` : '';
    return text(`${description}${pending}\n${referenceLine(state)}`);
  } catch (e) {
    return text((e as Error).message, true);
  }
});

server.registerTool('place_on_top', {
  description: 'Propose moving an object so it sits centred on top of another object. Needs confirmation.',
  inputSchema: z.strictObject({
    target,
    base: z.string().min(1).describe('Name or ID of the object to sit on.'),
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('place_on_top', { type: 'place_on_top', ...rest }, spoken_request));

server.registerTool('design_object', {
  description:
    'Hand a plain-language request for a real-world object to VoiceCAD\'s built-in AI designer (Claude), which drafts it as parts sized and placed in context of the current scene '
    + '("make me a chair about 90 cm tall", "a bookshelf 2 m high with four shelves", "put a lamp on the desk"). Pass the user\'s request in full, including every size they said. '
    + 'REFERENCE PICTURE: if the user uploaded a reference picture to the project (voicecad_status says so), the AI designer SEES it. '
    + 'For "design this / that", "make what is in the picture", "build it like the reference" call this tool and pass their words as they said them - do not describe the picture yourself or ask what "that" means. '
    + 'This is the preferred tool for anything that is not a single primitive. It can take up to a minute. If it answers that the AI designer is off, use create_table or create_assembly instead. Needs confirmation.',
  inputSchema: z.strictObject({ request: z.string().min(3).max(1000).describe('The user\'s request in their own words, complete with all stated sizes and units.') }),
}, async ({ request }) => {
  try {
    return reply((await call('design_object', 'POST', '/api/design', { text: request, relayedText: request }, 120000)) as CommandResult);
  } catch (e) {
    return text((e as Error).message, true);
  }
});

server.registerTool('draw_path', {
  description:
    'Propose a drawn line, wall, frame or outline on the ground: a list of points joined in order by straight segments that all share one line width and height. '
    + 'Use it for "draw a line 500 mm long", "draw an L-shaped wall", "draw a rectangular frame". X is left-right, Z is front-back; a point further away has a smaller Z. '
    + 'Work the points out from the lengths and angles the user gave. Set closed=true to join the last point back to the first. '
    + 'Width and height are required and never guessed. It becomes one design made of ordinary parts, so it can be moved, resized or edited afterwards. Needs confirmation.',
  inputSchema: z.strictObject({
    name: z.string().min(1).max(60).optional().describe('Name for the whole line or path.'),
    points: z.array(z.strictObject({ x: z.number(), z: z.number() })).min(2).max(21).describe('Points on the ground in order, in the given unit.'),
    width: len('Line width (how thick the line is, seen from above).'),
    height: len('Height of the line above the ground.'),
    closed: z.boolean().optional().describe('true = also join the last point to the first.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('draw_path', { type: 'path', ...rest }, spoken_request));

server.registerTool('create_table', {
  description:
    'Propose a desk or table: a top on four legs, sized to the overall width (X), height (Y) and depth (Z) the user gave. '
    + 'Use this whenever the user asks for a desk or table. Top and leg thickness are optional; if omitted the app picks sensible values and flags them for the user to verify. Needs confirmation.',
  inputSchema: z.strictObject({
    kind: z.enum(['desk', 'table']).optional(),
    name: z.string().min(1).max(60).optional().describe('Name for the design, e.g. "desk".'),
    width: len('Overall width (X).'),
    height: len('Overall height (Y), floor to top surface.'),
    depth: len('Overall depth (Z).'),
    top_thickness: len('Optional thickness of the top.'),
    leg_thickness: len('Optional thickness of the square legs.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('create_table', { type: 'table', ...rest }, spoken_request));

const part = z.strictObject({
  name: z.string().min(1).max(60).describe('Part name, e.g. "seat", "back leg left".'),
  shape: z.enum(['box', 'cylinder', 'sphere', 'monkey']),
  width: len('Box width (X).'),
  height: len('Box/cylinder/monkey height (Y).'),
  depth: len('Box depth (Z).'),
  diameter: len('Cylinder or sphere diameter.'),
  x: len('Centre X of the part. Default 0.'),
  y: len('Centre Y of the part (Y is up, floor is Y = 0). Omit to rest the part on the floor.'),
  z: len('Centre Z of the part. Default 0.'),
  rotation: z.strictObject({ x: z.number().optional(), y: z.number().optional(), z: z.number().optional() }).optional()
    .describe('Optional rotation in degrees, e.g. {"z": 90} to lay a cylinder along X.'),
  color: z.string().optional(),
});

server.registerTool('create_assembly', {
  description:
    'Propose a real-world object built from several primitive parts as ONE design (chair, shelf, bench, stool, bracket, simple house...). '
    + 'Work out the parts yourself from the user\'s request and common sense: sizes and centre positions so the parts touch and the whole thing matches the overall size the user gave. '
    + 'X = width, Y = up (floor at 0), Z = depth; positions are part centres. Put the overall sizes the user stated in "overall" (the app rejects the design if the parts do not add up to them), '
    + 'and list in "assumptions" every size you chose that the user did not state — the user verifies them in the preview before anything is applied. '
    + 'For a plain desk or table prefer create_table. Needs confirmation.',
  inputSchema: z.strictObject({
    name: z.string().min(1).max(60).describe('Name of the design, e.g. "chair".'),
    parts: z.array(part).min(1).max(40),
    overall: z.strictObject({ width: len('Stated overall width (X).'), height: len('Stated overall height (Y).'), depth: len('Stated overall depth (Z).') }).optional(),
    assumptions: z.array(z.string().max(200)).max(20).optional().describe('Sizes or choices you made that the user did not state, e.g. "leg thickness 40 mm".'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('create_assembly', { type: 'assembly', ...rest }, spoken_request));

server.registerTool('add_hole', {
  description:
    'Propose drilling a round hole straight through a box or cylinder ("make a hole in it", "drill a 10 mm hole"). '
    + 'Needs the hole diameter (or radius) — never guess it. The hole is centred unless offsets are given. Needs confirmation.',
  inputSchema: z.strictObject({
    target,
    diameter: len('Hole diameter.'),
    radius: len('Hole radius (alternative to diameter).'),
    axis: z.enum(['x', 'y', 'z']).optional().describe('Direction the hole runs along. Default y = vertical, top to bottom.'),
    x: len('Offset of the hole from the object centre along X.'),
    y: len('Offset from the object centre along Y (only for holes along X or Z).'),
    z: len('Offset of the hole from the object centre along Z.'),
    unit,
    spoken_request: spoken,
  }),
}, ({ spoken_request, ...rest }) => run('add_hole', { type: 'hole', ...rest }, spoken_request));

server.registerTool('remove_holes', {
  description: 'Propose removing all holes from an object, making it solid again. Needs confirmation.',
  inputSchema: z.strictObject({ target, spoken_request: spoken }),
}, ({ spoken_request, ...rest }) => run('remove_holes', { type: 'remove_holes', ...rest }, spoken_request));

server.registerTool('duplicate_object', {
  description: 'Propose a copy of an object, a whole design, several targets or everything selected (omit target), placed beside the original with the same sizes and materials. Needs confirmation.',
  inputSchema: z.strictObject({ target, targets, name: z.string().min(1).max(60).optional(), spoken_request: spoken }),
}, ({ spoken_request, ...rest }) => run('duplicate_object', { type: 'duplicate', ...rest }, spoken_request));

server.registerTool('rename_object', {
  description: 'Rename an object. Names must be unique. Applied immediately; can be undone.',
  inputSchema: z.strictObject({ target, name: z.string().min(1).max(60), spoken_request: spoken }),
}, ({ spoken_request, ...rest }) => run('rename_object', { type: 'rename', ...rest }, spoken_request));

server.registerTool('reset_scene', {
  description: 'Propose deleting every object. Always requires the user to confirm.',
  inputSchema: z.strictObject({ spoken_request: spoken }),
}, ({ spoken_request }) => run('reset_scene', { type: 'reset' }, spoken_request));

return server;
}
