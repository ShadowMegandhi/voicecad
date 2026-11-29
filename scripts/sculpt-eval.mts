// Provider comparison for the Sculpt lane (docs/SCULPT-PLAN.md, Phase 0).
//
// Runs a fixed set of prompts through a picture model and several image-to-3D models on fal.ai, measures each
// result (triangles, loose pieces, watertight or not, seconds, dollars), renders it from four sides and writes
// docs/SCULPT-EVAL.md. Results are remembered in the output folder, so a re-run never pays twice for the same call.
//
//   npm run sculpt:eval -- --dry-run                 list every call and the estimated total; spends nothing
//   npm run sculpt:eval -- --fake                    practise the whole pipeline on made-up meshes; spends nothing
//   npm run sculpt:eval -- --set smoke --max-usd 8   six prompts, one picture each, every model
//   npm run sculpt:eval -- --set full --max-usd 50   all 24 prompts
//
// A real run needs FAL_KEY in .env and an explicit --max-usd; it stops before any call that would pass that total.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MeshError, buildGlb, meshStats, parseGlb, type Mesh, type MeshStats } from '../shared/meshStats';
import { CONCEPT, MESH_MODELS, SMOKE_IDS, conceptPrompt, planCalls, totalUsd, type Call, type PromptCase, type Style, type View, type Views } from './sculpt-eval/config';
import { falRun } from './sculpt-eval/fal';
import { blank, encodePng, renderViews, stack, type Picture } from './sculpt-eval/render';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const list = (name: string) => option(name)?.split(',').map((s) => s.trim()).filter(Boolean);

const FAKE = flag('fake');
const DRY = flag('dry-run');
const set = option('set') ?? 'smoke';
const maxUsd = Number(option('max-usd') ?? NaN);
const out = path.resolve(root, option('out') ?? (FAKE ? '.sculpt-eval-fake' : '.sculpt-eval'));
const reportDir = FAKE ? path.join(out, 'report') : path.join(root, 'docs');
const CELL = 192;

const all = JSON.parse(readFileSync(path.join(root, 'scripts/sculpt-eval/prompts.json'), 'utf8')) as PromptCase[];
const wanted = list('prompts');
const prompts = (wanted ? all.filter((p) => wanted.includes(p.id)) : set === 'full' ? all : all.filter((p) => SMOKE_IDS.includes(p.id)))
  .map((p) => (set === 'smoke' && !wanted ? { ...p, multiview: false } : p)); // the practice pass uses one picture per prompt
const calls = planCalls(prompts, { models: list('models'), styles: list('styles') as Style[] | undefined });

interface Done { ok: boolean; usd: number; seconds?: number; url?: string; file?: string; error?: string; stats?: MeshStats; measured?: string }
const stateFile = path.join(out, 'state.json');
const state: Record<string, Done> = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : {};
const save = () => { mkdirSync(out, { recursive: true }); writeFileSync(stateFile, JSON.stringify(state, null, 1)); };
const spent = () => Object.values(state).reduce((sum, d) => sum + d.usd, 0);
const money = (n: number) => `$${n.toFixed(2)}`;

// ---------------------------------------------------------------- the plan, and the guard on spending

const pending = calls.filter((c) => !state[c.key]?.ok);
console.log(`Set "${set}": ${prompts.length} prompts, ${calls.length} calls (${calls.length - pending.length} already done).`);
const byEndpoint = new Map<string, { n: number; usd: number }>();
for (const c of pending) { const e = byEndpoint.get(c.endpoint) ?? { n: 0, usd: 0 }; e.n++; e.usd += c.usd; byEndpoint.set(c.endpoint, e); }
for (const [endpoint, e] of byEndpoint) console.log(`  ${String(e.n).padStart(3)} × ${endpoint.padEnd(34)} ${money(e.usd)}`);
console.log(`Estimated cost of what is left: ${money(totalUsd(pending))} (list prices read 2026-11-29). Recorded so far in ${path.relative(root, out)}: ${money(spent())}.`);

if (DRY) process.exit(0);
const key = process.env.FAL_KEY?.trim().replace(/^["']|["']$/g, '') ?? '';
if (!FAKE) {
  if (!key) { console.error('No FAL_KEY found. Put FAL_KEY=… in .env (it is git-ignored), or use --dry-run / --fake.'); process.exit(1); }
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) { console.error('A real run needs --max-usd <dollars>. Nothing was spent.'); process.exit(1); }
}

// ---------------------------------------------------------------- running calls

let stopped = false;
/** Run one planned call unless it is already done or would pass the spending limit. */
async function once(call: Call, run: () => Promise<Omit<Done, 'usd' | 'ok'>>): Promise<Done | null> {
  if (state[call.key]?.ok) return state[call.key];
  if (!FAKE && spent() + call.usd > maxUsd) { if (!stopped) console.log(`Stopping: the next call would pass --max-usd ${money(maxUsd)}.`); stopped = true; return null; }
  // Count the cost before the call, so parallel calls cannot overshoot the limit together.
  state[call.key] = { ok: false, usd: FAKE ? 0 : call.usd, error: 'in progress' };
  try {
    state[call.key] = { ok: true, usd: FAKE ? 0 : call.usd, ...(await run()) };
  } catch (e) {
    // A failed call may or may not have been billed; keep its cost on the books so the limit stays safe.
    state[call.key] = { ok: false, usd: FAKE ? 0 : call.usd, error: e instanceof Error ? e.message : String(e) };
  }
  save();
  const d = state[call.key];
  console.log(`${d.ok ? 'ok  ' : 'FAIL'} ${call.key}${d.seconds ? ` ${d.seconds.toFixed(0)} s` : ''}${d.error ? ` — ${d.error}` : ''}`);
  return d;
}

async function download(url: string, file: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  return bytes;
}

/** Made-up meshes for --fake: a clean ball, a ball with a hole, a ball with a loose crumb, a squashed ball. */
function fakeMesh(modelId: string): Mesh {
  const ball = (r: number, cx: number, skipTop = 0, squash = 1): Mesh => {
    const seg = 24, rings = 16, p: number[] = [], ix: number[] = [];
    for (let j = 0; j <= rings; j++) for (let i = 0; i <= seg; i++) {
      const v = (j / rings) * Math.PI, u = (i / seg) * Math.PI * 2;
      p.push(cx + r * Math.sin(v) * Math.cos(u), r * Math.cos(v) * squash, r * Math.sin(v) * Math.sin(u));
    }
    for (let j = skipTop; j < rings; j++) for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i, b = a + seg + 1;
      ix.push(a, b, a + 1, a + 1, b, b + 1);
    }
    return { positions: Float32Array.from(p), indices: Uint32Array.from(ix) };
  };
  if (modelId === 'trellis-2') return ball(1, 0, 3);
  if (modelId === 'tripo-h3.1') return ball(1, 0, 0, 0.6);
  if (modelId === 'rodin') {
    const a = ball(1, 0), b = ball(0.08, 1.6), n = a.positions.length / 3;
    return { positions: Float32Array.from([...a.positions, ...b.positions]), indices: Uint32Array.from([...a.indices, ...Array.from(b.indices, (i) => i + n)]) };
  }
  return ball(1, 0);
}

async function runPrompt(p: PromptCase) {
  const mine = calls.filter((c) => c.promptId === p.id);
  const views: Partial<Record<View, string>> = {};
  const front = mine.find((c) => c.stage === 'concept-front')!;
  const f = await once(front, async () => {
    if (FAKE) return { url: 'fake://front', seconds: 0 };
    const r = await falRun(CONCEPT.front.endpoint, CONCEPT.front.input(conceptPrompt(p.prompt)), { key, timeoutMs: 180_000 });
    const url = CONCEPT.imageUrl(r.result);
    if (!url) throw new Error('no picture in the result');
    const file = path.join(out, 'concepts', `${p.id}-front.jpg`);
    await download(url, file);
    return { url, file, seconds: r.seconds };
  });
  if (!f?.ok || !f.url) return;
  views.front = f.url;
  await Promise.all(mine.filter((c) => c.stage === 'concept-view').map(async (c) => {
    const d = await once(c, async () => {
      if (FAKE) return { url: `fake://${c.view}`, seconds: 0 };
      const r = await falRun(CONCEPT.view.endpoint, CONCEPT.view.input(views.front!, c.view as Exclude<View, 'front'>), { key, timeoutMs: 180_000 });
      const url = CONCEPT.imageUrl(r.result);
      if (!url) throw new Error('no picture in the result');
      const file = path.join(out, 'concepts', `${p.id}-${c.view}.jpg`);
      await download(url, file);
      return { url, file, seconds: r.seconds };
    });
    if (d?.ok && d.url) views[c.view!] = d.url;
  }));
  await Promise.all(mine.filter((c) => c.stage === 'mesh').map((c) => once(c, async () => {
    const model = MESH_MODELS.find((m) => m.id === c.modelId)!;
    const file = path.join(out, 'meshes', `${p.id}--${c.modelId}--${c.style}.glb`);
    let bytes: Uint8Array, seconds = 0, url = 'fake://mesh';
    if (FAKE) {
      bytes = buildGlb(fakeMesh(model.id));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    } else {
      const spec = c.style === 'multiview' ? model.multiview! : model.single!;
      if (c.style === 'multiview' && !(views.back && views.left && views.right)) throw new Error('side pictures missing');
      const r = await falRun(spec.endpoint, spec.input(views as Views), { key });
      const found = model.meshUrl(r.result);
      if (!found) throw new Error(`no mesh link in the result (keys: ${Object.keys(r.result).join(', ')})`);
      url = found; seconds = r.seconds;
      bytes = await download(url, file);
    }
    try {
      return { url, file, seconds, stats: meshStats(parseGlb(bytes)) };
    } catch (e) {
      if (e instanceof MeshError) return { url, file, seconds, measured: e.message }; // saved, but could not be measured
      throw e;
    }
  })));
}

if (!FAKE) console.log(`Spending limit for this folder: ${money(maxUsd)}.`);
const queue = [...prompts];
await Promise.all(Array.from({ length: Number(option('concurrency') ?? 3) }, async () => {
  for (let p = queue.shift(); p && !stopped; p = queue.shift()) await runPrompt(p);
}));
save();

// ---------------------------------------------------------------- the report

const median = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN; };
const num = (n: number, digits = 0) => (Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: digits }) : '–');
const meshCalls = calls.filter((c) => c.stage === 'mesh');
const lines: string[] = [
  '# Sculpt provider comparison', '',
  `Generated by \`scripts/sculpt-eval.mts\` (${FAKE ? 'PRACTICE RUN ON MADE-UP MESHES — not real results' : `set "${set}"`}). `
  + 'Prices are list prices recorded per call; seconds are wall-clock from submit to result. '
  + '"Watertight" means every edge is shared by exactly two triangles, which is what a slicer needs.', '',
  `Recorded spend: **${money(spent())}** over ${Object.keys(state).length} calls.`, '',
  '## By model', '',
  '| Model | Input | Runs OK | Median seconds | $ per run | Watertight | Median triangles | One piece | Main piece share |',
  '|---|---|---|---|---|---|---|---|---|',
];
for (const model of MESH_MODELS) for (const style of ['single', 'multiview'] as Style[]) {
  const mine = meshCalls.filter((c) => c.modelId === model.id && c.style === style);
  if (mine.length === 0) continue;
  const done = mine.map((c) => state[c.key]).filter((d): d is Done => !!d?.ok);
  const stats = done.map((d) => d.stats).filter((s): s is MeshStats => !!s);
  lines.push(`| ${model.label} | ${style === 'single' ? '1 picture' : '4 pictures'} | ${done.length}/${mine.length} | ${num(median(done.map((d) => d.seconds ?? NaN)))} | ${money(mine[0].usd)} | `
    + `${stats.length ? `${stats.filter((s) => s.watertight).length}/${stats.length}` : '–'} | ${num(median(stats.map((s) => s.triangles)))} | `
    + `${stats.length ? `${stats.filter((s) => s.components === 1).length}/${stats.length}` : '–'} | ${stats.length ? `${num(median(stats.map((s) => s.largestShare)) * 100, 1)} %` : '–'} |`);
}
lines.push('', '## By prompt', '', 'Each picture strip shows front, right, back and three-quarter views; rows are in the order of the table beside it. Score each row 1–5.', '');
mkdirSync(path.join(reportDir, 'sculpt-eval'), { recursive: true });
for (const p of prompts) {
  const mine = meshCalls.filter((c) => c.promptId === p.id);
  const strips: Picture[] = [];
  lines.push(`### ${p.id} (${p.kind})`, '', `> ${p.prompt}`, '', `![${p.id}](sculpt-eval/${p.id}.png)`, '', '| Row | Model | Input | Seconds | Triangles | Watertight | Pieces | Score |', '|---|---|---|---|---|---|---|---|');
  mine.forEach((c, row) => {
    const d = state[c.key];
    const label = MESH_MODELS.find((m) => m.id === c.modelId)!.label;
    let strip = blank(CELL * 4, CELL);
    let cells = `${d ? `failed: ${(d.error ?? 'unknown').slice(0, 80)}` : 'not run'} | | | |`;
    if (d?.ok && d.file && existsSync(d.file)) {
      try { strip = renderViews(parseGlb(new Uint8Array(readFileSync(d.file))), CELL); } catch { /* unreadable: the table says why */ }
      const s = d.stats;
      cells = s
        ? `${num(d.seconds ?? NaN)} | ${num(s.triangles)} | ${s.watertight ? 'yes' : `no (${num(s.boundaryEdges)} open, ${num(s.nonManifoldEdges)} over-shared edges)`} | ${s.components} | |`
        : `${num(d.seconds ?? NaN)} | not measured: ${d.measured ?? 'unknown'} | | | |`;
    }
    strips.push(strip);
    lines.push(`| ${row + 1} | ${label} | ${c.style === 'single' ? '1 picture' : '4 pictures'} | ${cells}`);
  });
  if (strips.length) writeFileSync(path.join(reportDir, 'sculpt-eval', `${p.id}.png`), encodePng(stack(strips)));
  lines.push('');
}
const reportFile = path.join(reportDir, 'SCULPT-EVAL.md');
writeFileSync(reportFile, lines.join('\n'));
console.log(`Report: ${path.relative(root, reportFile)}  ·  meshes and concept pictures: ${path.relative(root, out)}/  ·  recorded spend ${money(spent())}`);
