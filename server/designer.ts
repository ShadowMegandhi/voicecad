// Optional AI designer: turns a plain-language request ("make me a chair about 90 cm tall")
// into a multi-part design using the Claude API. Claude only DRAFTS: its output is a structured
// list of parts that goes through the same backend validation and PrecisionGuard confirmation
// as every other command. It cannot change the model on its own and never produces code.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { SHAPE_DEFS, SHAPES } from '../shared/shapes';
import type { Command } from '../shared/types';

// Every registered solid the designer may use as a part (the free-form monkey mesh is not a building block).
const PART_SHAPES = SHAPES.filter((k) => k !== 'monkey' && k !== 'import');
const PART_SHAPE_LIST = PART_SHAPES.map((k) => `${k} — ${SHAPE_DEFS[k].description} Needs: ${SHAPE_DEFS[k].hint}.`).join('\n  ');

// An OpenRouter key (sk-or-...) is also accepted: OpenRouter serves an Anthropic-compatible
// Messages API at https://openrouter.ai/api, used here through the same Anthropic SDK.
/**
 * A key as pasted into .env or a hosting dashboard often arrives with stray spaces or wrapped in quotes.
 * OpenRouter answers those with a misleading 401 "Missing Authentication header", so tidy the value first.
 */
export const cleanKey = (v: string | undefined): string | undefined =>
  v?.trim().replace(/^(['"`])(.*)\1$/s, '$2').trim() || undefined;
const ANTHROPIC_KEY = cleanKey(process.env.ANTHROPIC_API_KEY);
const OPENROUTER_KEY = cleanKey(process.env.OPENROUTER_API_KEY) || (ANTHROPIC_KEY?.startsWith('sk-or-') ? ANTHROPIC_KEY : undefined);

/** Turn a provider authentication failure into something the person who set the key can act on. */
export function explainAiError(e: unknown): string {
  const raw = e instanceof Error ? e.message : 'request failed';
  if (!/\b401\b|authentication_error/i.test(raw)) return raw;
  const variable = OPENROUTER_KEY ? 'OPENROUTER_API_KEY' : 'ANTHROPIC_API_KEY';
  const shape = OPENROUTER_KEY && !OPENROUTER_KEY.startsWith('sk-or-')
    ? ' The value set does not start with "sk-or-", so it is not an OpenRouter key.'
    : '';
  return `${AI_PROVIDER} rejected the API key (401).${shape} Check ${variable} in .env or your hosting settings — `
    + 'the exact key, no quotes or spaces — then restart or redeploy.';
}
export const AI_PROVIDER = OPENROUTER_KEY ? 'OpenRouter' : 'Anthropic';
export const AI_MODEL = process.env.VOICECAD_AI_MODEL ?? (OPENROUTER_KEY ? 'anthropic/claude-opus-5.5' : 'claude-opus-5-5');
const EFFORT = (process.env.VOICECAD_AI_EFFORT ?? 'medium') as 'low' | 'medium' | 'high';
const MAX_ATTEMPTS = 3;
// Time allowed for one design request, all attempts included. On the hosted site the platform ends the
// function at 300 s (scripts/build-vercel.mjs), so stop before that and explain, instead of the user getting
// a bare timeout page. Override with VOICECAD_AI_BUDGET_MS.
const BUDGET_MS = Number(process.env.VOICECAD_AI_BUDGET_MS) || (process.env.VERCEL ? 240_000 : 180_000);
/** Do not start another attempt with less than this left. */
const RETRY_NEEDS_MS = 20_000;

const outOfTime = (ms: number, detail = '') => new Error(
  `The AI designer ran out of time after ${Math.round(ms / 1000)} seconds${detail}. `
  + 'Ask for less in one go — the main parts first, details in a second request — or state the sizes yourself.',
);
function within<T>(work: Promise<T>, ms: number, budget: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  work.catch(() => undefined); // a late failure after the deadline must not crash the process
  return Promise.race([
    work,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(outOfTime(budget)), Math.max(0, ms)); }),
  ]).finally(() => clearTimeout(timer));
}

const num = z.number().nullable();
const DesignSchema = z.object({
  reference_seen: z.string().describe('ONLY when a reference picture is attached: 1–3 sentences saying exactly what the picture shows — the subject, its main parts, its pose, and the colour of each area (e.g. "A standing figure in a red and blue suit: red head, chest, forearms and boots; blue legs, upper arms and sides; black web lines; large white eye patches"). Write this BEFORE designing and build from it. Empty string when no picture is attached.'),
  status: z.enum(['design', 'clarify']).describe('"clarify" only if the request cannot be built from boxes, cylinders and spheres, or is not a physical object.'),
  clarification: z.string().describe('If status is "clarify": one short sentence telling the user what you need. Otherwise empty.'),
  name: z.string().describe('Short lowercase name for the whole design, e.g. "chair".'),
  parts: z.array(z.object({
    name: z.string().describe('Short part name, e.g. "seat", "front left leg".'),
    shape: z.enum(PART_SHAPES as [string, ...string[]]).describe('One of the part shapes listed in the instructions. Give exactly the sizes that shape needs and null for the others.'),
    width: num.describe('Size along X, mm — only for shapes that need a width.'),
    height: num.describe('Size along Y (up), mm — only for shapes that need a height.'),
    depth: num.describe('Size along Z, mm — only for shapes that need a depth.'),
    diameter: num.describe('Diameter, mm — only for shapes that need a diameter.'),
    x: z.number().describe('Centre X, mm.'),
    y: z.number().describe('Centre Y, mm. The floor is Y = 0.'),
    z: z.number().describe('Centre Z, mm.'),
    rotation_x: z.number().describe('Degrees. 0 unless the part must be tilted or laid down.'),
    rotation_y: z.number(),
    rotation_z: z.number(),
    color: z.string().nullable().describe('#rrggbb. With a reference picture: REQUIRED for every part — the colour of that area in the picture. Without a picture: the natural colour of the part if the user named one or it matters, else null.'),
    material: z.enum(['plastic', 'metal', 'wood', 'glass', 'rubber', 'concrete']).nullable().optional()
      .describe('What the part is made of, when the user names it or the object is plainly made of it (a wooden desk top, a glass window pane, a rubber tyre). Blender renders it with a real textured material. null when unknown or when you are only guessing, for costumes, skin or fabric, and for anything PAINTED or brightly coloured (a red and blue shield, a yellow toy, a car body): metal and glass change how a colour is drawn, so a part whose colour matters gets its colour and no material. Still give the colour: the material keeps it.'),
  })),
  overall: z.object({ width: num, height: num, depth: num })
    .describe('Overall sizes the USER explicitly stated, converted to mm. null for any they did not state.'),
  assumptions: z.array(z.string()).describe('Every size or choice you made that the user did not state, e.g. "leg thickness 40 mm".'),
});
// reference_seen is optional here so hand-written drafts (tests, older callers) stay valid; the model always returns it.
export type Design = Omit<z.infer<typeof DesignSchema>, 'reference_seen'> & { reference_seen?: string };

const SYSTEM = `You are the design assistant inside VoiceCAD, a voice-controlled CAD tool. The user describes an object in plain words; you turn it into a small assembly of primitive parts. Your draft is shown to the user as a preview with every dimension listed, and nothing is built until they confirm, so be precise and be honest about what you assumed.

Coordinate system and units
- All numbers are millimetres. Convert whatever units the user used (1 cm = 10 mm, 1 m = 1000 mm, 1 inch = 25.4 mm).
- X is width (left-right), Y is height (up), Z is depth (front-back). The floor is the plane Y = 0.
- A part's x, y, z is its geometric centre. A box of height 40 resting on the floor has y = 20.
- Parts are boxes (width, height, depth), cylinders (diameter, height; the axis runs along Y unless rotated) and spheres (diameter). More part shapes are available when they fit better; each needs exactly the sizes listed and no others:
  ${PART_SHAPE_LIST}
- Choose the ONE shape that is closest to each part before reaching for several: a ring is a torus or tube, a five-point emblem is a star, the curved face of a shield or button is a cap, a handle is a halftorus, a wheel is a cylinder or torus, a roof is a roof. Do not assemble a star, heart, gear, ring or arch out of boxes and pyramids when the shape exists.
- Flat shapes (star, heart, shield, gear, polygons…) lie flat on the floor with their thickness along Y; set rotation_x = 90 to stand one upright facing the front.
- Rotation is in degrees about X, Y, Z; rotation_z = 90 lays a cylinder along X, rotation_x = 90 lays it along Z.

How to design
- Build the object the way it is really made: a desk is a top on legs, a chair is a seat, legs and a backrest, a shelf is side panels with boards between them. Never answer with a single box for a real-world object.
- Dimensions the user states are requirements. The outer bounding box of all parts must match each stated overall size exactly, and you report those stated sizes in "overall". The backend rejects the design if the parts do not add up, so do the arithmetic carefully: for each axis, lowest face and highest face of the whole assembly.
- For anything the user did not state, choose realistic proportions for that kind of object and list each choice in "assumptions". If the user gave no sizes at all, use typical real-world sizes and say so.
- The design must rest on the floor (lowest point at Y = 0) unless the user asks to place it on or relative to an existing object, in which case use the positions given in the current scene.
- Parts must touch or slightly overlap their neighbours so the object is connected; nothing floats.
- Keep it simple: use the fewest parts that make the object recognisable, normally under 15, never more than 40.
- Give the design and its parts short, distinct, lowercase names. Do not reuse a name that already exists in the scene.
- Centre the design at X = 0, Z = 0 unless that spot is occupied in the current scene; then place it beside what is there with a clear gap.

If the request is not a physical object, or cannot reasonably be approximated with boxes, cylinders and spheres, set status to "clarify" and say in one short sentence what you need. Holes, cut-outs and curved free-form surfaces are not available to you; approximate or leave them out and mention it in the assumptions.`;

/** A reference picture the user uploaded for the project, sent to Claude alongside the request. */
export interface RefImage {
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  /** base64, no data: prefix */
  data: string;
}

/** Low-level call to the model. Injected so tests can run without the network or an API key. */
export type Complete = (user: string, image?: RefImage) => Promise<Design>;

/** The user turn: the reference picture first (Claude reads images best before the question), then the text. */
const userContent = (user: string, image?: RefImage) => (image
  ? [
    { type: 'image' as const, source: { type: 'base64' as const, media_type: image.mediaType, data: image.data } },
    { type: 'text' as const, text: user },
  ]
  : user);

export function claudeComplete(): Complete {
  const finish = (r: { stop_reason: string | null; parsed_output: Design | null }): Design => {
    if (r.stop_reason === 'refusal') throw new Error('Claude declined this request.');
    if (r.stop_reason === 'max_tokens' || !r.parsed_output) throw new Error('Claude did not return a complete design.');
    return r.parsed_output;
  };
  if (OPENROUTER_KEY) {
    const client = new Anthropic({ baseURL: 'https://openrouter.ai/api', authToken: OPENROUTER_KEY, apiKey: null });
    return async (user, image) => finish(await client.messages.parse({
      model: AI_MODEL,
      max_tokens: 16000,
      output_config: { effort: EFFORT, format: zodOutputFormat(DesignSchema) },
      system: SYSTEM,
      messages: [{ role: 'user', content: userContent(user, image) }],
    }));
  }
  // The tidied key if one is set; otherwise the SDK's own environment lookup (e.g. ANTHROPIC_AUTH_TOKEN).
  const client = ANTHROPIC_KEY ? new Anthropic({ apiKey: ANTHROPIC_KEY }) : new Anthropic();
  return async (user, image) => finish(await client.beta.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: EFFORT, format: betaZodOutputFormat(DesignSchema) },
    system: SYSTEM,
    messages: [{ role: 'user', content: userContent(user, image) }],
  }));
}

export function aiConfigured(): boolean {
  return Boolean(OPENROUTER_KEY || ANTHROPIC_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

/** Words in the user's request that mean they asked for that material themselves. */
const NAMED: Record<string, RegExp> = {
  metal: /\b(metal|metallic|steel|alumini?um|chrome|iron|brass|copper|titanium|vibranium)\b/i,
  glass: /\b(glass|transparent|see[- ]through|clear)\b/i,
};
/** A colour with a clear hue (not white, grey or black): the kind of colour a metal or glass surface distorts. */
function vivid(hex: string | null | undefined): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex?.trim() ?? '');
  if (!m) return false;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  return Math.max(r, g, b) - Math.min(r, g, b) > 60;
}
/**
 * The model likes to call a whole painted object "metal" (a red, white and blue shield), which draws its
 * colours as tinted chrome on the website and in Blender. Unless the user asked for metal or glass in their own
 * words, a design that has vividly coloured parts in that material loses it, so every colour is shown exactly.
 * A grey steel desk frame, or anything the user named, keeps its material.
 */
function materialsToDrop(d: Design, request: string): Set<string> {
  const drop = new Set<string>();
  for (const name of Object.keys(NAMED)) {
    if (!NAMED[name].test(request) && d.parts.some((p) => p.material === name && vivid(p.color))) drop.add(name);
  }
  return drop;
}

export function toCommand(d: Design, request = ''): Command {
  const opt = (v: number | null) => (v === null ? undefined : v);
  const drop = materialsToDrop(d, request);
  return {
    type: 'assembly',
    name: d.name,
    unit: 'mm',
    parts: d.parts.map((p) => ({
      name: p.name, shape: p.shape,
      width: opt(p.width), height: opt(p.height), depth: opt(p.depth), diameter: opt(p.diameter),
      x: p.x, y: p.y, z: p.z,
      rotation: { x: p.rotation_x, y: p.rotation_y, z: p.rotation_z },
      color: p.color ?? undefined,
      material: p.material && !drop.has(p.material) ? p.material : undefined,
    })),
    overall: { width: opt(d.overall.width), height: opt(d.overall.height), depth: opt(d.overall.depth) },
    // Lead with what Claude saw in the picture, so the user can tell at a glance whether it read it correctly.
    assumptions: [...(d.reference_seen?.trim() ? [`from your reference picture I see: ${d.reference_seen.trim().slice(0, 400)}`] : []), ...d.assumptions],
  };
}

export type DesignResult = { kind: 'command'; command: Command; attempts: number } | { kind: 'clarify'; message: string };

/**
 * Ask the model for a design and check it against the engine's own validation (`check`).
 * If validation fails, the exact error goes back to the model for another try.
 */
export async function design(
  request: string, sceneDescription: string, check: (c: Command) => string | null, complete: Complete, budgetMs = BUDGET_MS,
  image?: RefImage,
): Promise<DesignResult> {
  const deadline = Date.now() + budgetMs;
  const refNote = image
    ? '\n\nREFERENCE PICTURE — the user attached the image above and expects the design to look like it. '
      + 'Words like "this", "that", "it", "the picture" in the request mean the subject of the picture.\n'
      + '1. Look first. Fill reference_seen with what the picture actually shows: subject, main parts, pose, and the colour of each area.\n'
      + '2. Build THAT subject, not a generic object. Match its silhouette and proportions: measure parts against each other in the picture '
      + '(e.g. head about 1/7 of the height, legs about half) and keep those ratios.\n'
      + '3. Colours come from the picture. Give EVERY part the #rrggbb colour of that area in the picture. Never leave parts grey or default '
      + 'when the picture shows a colour. Where an area has two colours (a red chest with blue sides), split it into separate parts so both colours appear. '
      + 'Leave material null unless the user names a material, so the picture\'s colours are shown unchanged.\n'
      + '4. For this, detail beats simplicity: use more parts than usual where the likeness needs them (typically 12–25 for a character, vehicle or detailed product; '
      + 'the engine rejects more than 40, and a few well-proportioned parts read better than many small overlapping ones). '
      + 'Use spheres, ellipsoids, capsules, cones and rotated parts for rounded or organic forms rather than only boxes. Add the features that make '
      + 'it recognisable (eyes, emblem, belt, wheels, handles…) as small coloured parts placed on the surface.\n'
      + '5. Sizes the user states always win. If they gave no size, choose a sensible overall size for that kind of thing and say so. '
      + 'List every size estimated from the picture in assumptions.\n'
      + '6. Be honest about limits in assumptions: you can only place solid primitive parts, so fine patterns, faces, logos, fabric and '
      + 'free-form curves are approximated or left out — say which.\n'
      + 'Only if the request is clearly about something unrelated to the picture, ignore the picture and leave reference_seen empty.'
    : '';
  let prompt = `Current scene:\n${sceneDescription}\n\nUser request:\n${request}${refNote}`;
  let lastError = '';
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const left = deadline - Date.now();
    if (attempt > 1 && left < Math.min(RETRY_NEEDS_MS, budgetMs / 2)) throw outOfTime(budgetMs, ` (the last draft failed validation: ${lastError})`);
    const draft = await within(complete(prompt, image), left, budgetMs);
    if (draft.status === 'clarify') {
      return { kind: 'clarify', message: draft.clarification.trim() || 'Please describe the object and its size.' };
    }
    const command = toCommand(draft, request);
    const error = check(command);
    if (!error) return { kind: 'command', command, attempts: attempt };
    lastError = error;
    prompt = `Current scene:\n${sceneDescription}\n\nUser request:\n${request}${refNote}\n\n`
      + `Your previous draft was rejected by the CAD engine's validation:\n${error}\n\n`
      + `Previous draft:\n${JSON.stringify(draft)}\n\nReturn a corrected design.`;
  }
  throw new Error(`The AI draft failed validation ${MAX_ATTEMPTS} times (${lastError}). Try stating the sizes more explicitly.`);
}
