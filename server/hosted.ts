// Hosted (Vercel) entry point. Serverless instances come and go, so nothing can live in memory:
// every scene is a session id (from the /s/<id> URL) whose SceneStore is saved as JSON in Redis.
// Each request loads the scene, runs the normal Express app on it, and saves it back if it changed.
// A per-session lock keeps two requests (e.g. a Blender poll and a "confirm") from overwriting each other.
// Local `npm run dev` does not use this file.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import blenderAddon from '../blender/voicecad_bridge.py'; // bundled as text (scripts/build-vercel.mjs)
import { createVoicecadMcp } from '../mcp/tools';
import { bakeAddon, createApp } from './app';
import { LockBusy, createLock, memoryKv, redisKv, type Kv } from './kv';
import { SceneStore, type StoreEvent } from './store';

const URL_CLIENT = 'voiceos (url)';
/** A URL-connected VoiceOS has no long-lived process to heartbeat; count it as linked for this long after its last call. */
const URL_LINK_MS = 30 * 60_000;

const SESSION_RE = /^[a-z0-9]{6,32}$/;
const SCENE_TTL_S = 60 * 60 * 24 * 365; // projects are kept for a year after their last change
const LOCK_MS = 30_000;
const LOCK_REFRESH_MS = 10_000;
const LOCK_WAIT_MS = 28_000;
/** Blender asks about once a second; it must never queue behind a long job, or it shows up as "link lost". */
const BLENDER_POLL_WAIT_MS = 1500;
/** Recording "VoiceOS made contact" is a nicety; a spoken command must not fail because it could not be saved. */
const HEARTBEAT_WAIT_MS = 1500;
const EVENTS_POLL_MS = 700;
const EVENTS_MAX_MS = 55_000; // close before the function limit; EventSource reconnects by itself

// ---------- storage: Upstash Redis over REST when configured, else this instance's memory (server/kv.ts) ----------

const REDIS_URL = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
const kv: Kv = REDIS_URL && REDIS_TOKEN ? redisKv(REDIS_URL, REDIS_TOKEN) : memoryKv();
if (!kv.persistent) console.warn('[voicecad] No Redis configured: scenes live in instance memory and can reset.');

const LINK_RE = /^[a-z0-9]{12,32}$/;
const LINK_TTL_S = 60 * 60 * 24 * 90;
const linkKey = (code: string) => `voicecad:link:${code}`;
// When VoiceOS / Blender last made contact through a tools code - so the website can show a real check mark.
interface ToolsSeen { voiceosAt?: number; blenderAt?: number; blenderVersion?: string }
const toolsKey = (code: string) => `voicecad:tools:${code}`;
const toolsSeen = async (code: string): Promise<ToolsSeen> => JSON.parse((await kv.get(toolsKey(code))) ?? '{}') as ToolsSeen;
async function seenTool(code: string, tool: 'voiceos' | 'blender', version?: string) {
  const seen = await toolsSeen(code);
  const last = tool === 'voiceos' ? seen.voiceosAt : seen.blenderAt;
  if (last && Date.now() - last < 5000 && (tool === 'voiceos' || seen.blenderVersion === version)) return; // spare the database
  const next: ToolsSeen = tool === 'voiceos' ? { ...seen, voiceosAt: Date.now() } : { ...seen, blenderAt: Date.now(), blenderVersion: version };
  await kv.set(toolsKey(code), JSON.stringify(next), LINK_TTL_S);
}
const sceneKey = (sid: string) => `voicecad:scene:${sid}`;
const noticeKey = (sid: string) => `voicecad:notices:${sid}`;
const NOTICE_TTL_S = 60;
type SavedNotice = { at: number; n: StoreEvent };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The holder renews its lock while it works, so a long AI design keeps the project to itself until it has saved.
const withLock = createLock(kv, { ttlMs: LOCK_MS, refreshMs: LOCK_REFRESH_MS, pollMs: 80 });

// Blender's poll is also its "I am running" signal. While a long job holds the project it is answered without
// the lock (see the handler), and its sign of life is kept here because the project itself cannot be saved then.
const blenderSeenKey = (sid: string) => `voicecad:blenderseen:${sid}`;
const BLENDER_SEEN_TTL_S = 60;
const BLENDER_SEEN_FRESH_MS = 20_000; // same as BLENDER_ALIVE_MS in server/store.ts

async function loadStore(sid: string): Promise<{ store: SceneStore; raw: string | null }> {
  const raw = await kv.get(sceneKey(sid));
  const store = new SceneStore();
  if (raw) store.load(raw);
  return { store, raw };
}

// ---------- request handling ----------

const newSessionId = () => randomBytes(6).toString('hex');

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Run the regular Express app on one loaded scene and wait until the response is finished. */
function runApp(sid: string, store: SceneStore, req: IncomingMessage, res: ServerResponse): Promise<StoreEvent[]> {
  // Blender's meshes and exported files are kept beside the scene, not inside its JSON.
  const blobs = {
    get: (k: string) => kv.get(`voicecad:blob:${sid}:${k}`),
    set: (k: string, v: string, ttl: number) => kv.set(`voicecad:blob:${sid}:${k}`, v, ttl),
  };
  const { app } = createApp(store, { tick: false, blobs, connect: { blenderAddon, mcpOverUrl: true } });
  // Error/warning pop-ups normally travel over the live stream; collect them so streamEvents can deliver them.
  const notices: StoreEvent[] = [];
  const unsubscribe = store.subscribe((e) => { if (e.type === 'notice') notices.push(e); });
  return new Promise((resolve) => {
    const done = () => { unsubscribe(); resolve(notices); };
    res.on('finish', done);
    res.on('close', done);
    app(req as never, res as never);
  });
}

/** Server-sent events without shared memory: poll the saved scene and push it when it changes. */
async function streamEvents(sid: string, req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
  let closed = false;
  req.on('close', () => { closed = true; });
  const aiState = new SceneStore();
  createApp(aiState, { tick: false }); // sets the AI-designer status exactly as the API does
  const ai = aiState.getState().ai;
  let last: string | null | undefined;
  let lastTick = 0;
  const start = Date.now();
  let noticesSeen = start; // only pop up notices raised after this stream opened
  while (!closed && Date.now() - start < EVENTS_MAX_MS) {
    const { store, raw } = await loadStore(sid);
    for (const { at, n } of JSON.parse((await kv.get(noticeKey(sid))) ?? '[]') as SavedNotice[]) {
      if (at <= noticesSeen) continue;
      noticesSeen = at;
      res.write(`data: ${JSON.stringify(n)}\n\n`);
    }
    // Status lights (VoiceOS / Blender "connected") age out over time, so re-send every few seconds.
    if (raw !== last || Date.now() - lastTick > 3000) {
      last = raw;
      lastTick = Date.now();
      const state = store.getState();
      const seen = state.mcp.lastHeartbeatAt;
      if (state.mcp.clientName === URL_CLIENT && seen && Date.now() - seen < URL_LINK_MS) state.mcp.processAlive = true;
      // Blender has been here but looks gone: it may only be waiting out a long job (see blenderSeenKey).
      if (!state.blender.connected && state.blender.lastSeenAt) {
        const at = Number(await kv.get(blenderSeenKey(sid)));
        if (at && Date.now() - at < BLENDER_SEEN_FRESH_MS) state.blender = { ...state.blender, connected: true, lastSeenAt: at };
      }
      res.write(`data: ${JSON.stringify({ type: 'state', state: { ...state, ai } })}\n\n`);
    }
    await sleep(EVENTS_POLL_MS);
  }
  res.end();
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > 1_000_000) reject(new Error('Request too large'));
      else chunks.push(c);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      try { resolve(text ? JSON.parse(text) : undefined); } catch { reject(new Error('Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

/** VoiceOS by URL: a stateless MCP endpoint per scene. Its tools call this scene's own API. */
async function handleMcp(sid: string, base: string, req: IncomingMessage, res: ServerResponse) {
  // This endpoint answers each request on its own and has nothing to push later. A GET here asks for a stream
  // that would stay open and silent until the platform killed it minutes later; VoiceOS saw that as its
  // connection dying, again and again. The protocol's answer for "no stream offered" is 405.
  if (req.method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null }));
  }
  try {
    await withLock(sid, async () => {
      const { store, raw } = await loadStore(sid);
      store.mcpHeartbeat(URL_CLIENT);
      const next = store.serialize();
      if (next !== raw) await kv.set(sceneKey(sid), next, SCENE_TTL_S);
    }, HEARTBEAT_WAIT_MS);
  } catch (e) {
    if (!(e instanceof LockBusy)) throw e; // busy project: skip the status update, still answer VoiceOS
  }
  const body = await readBody(req);
  const server = createVoicecadMcp(base, (...a) => console.log('[voicecad-mcp]', ...a));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req as never, res, body);
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const url = new URL(req.url ?? '/', 'http://local');
    // "/" → a brand-new scene. Share the /s/<id> link to work in the same scene together.
    if (url.searchParams.has('__new')) {
      res.writeHead(302, { Location: `/s/${newSessionId()}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    let sid = url.searchParams.get('__sid') ?? '';
    const path = url.searchParams.get('__path') ?? '';
    const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
    const proto = String(req.headers['x-forwarded-proto'] ?? (host.startsWith('127.0.0.1') || host.startsWith('localhost') ? 'http' : 'https')).split(',')[0].trim();
    const origin = `${proto}://${host}`;

    // ---- "My tools" link: one private code per browser. VoiceOS (/mcp/<code>) and the Blender add-on use it to
    // reach whichever project that browser has open, so they are set up once and work for every project. ----
    const link = url.searchParams.get('__link');
    if (link !== null) {
      if (!LINK_RE.test(link)) return json(res, 400, { ok: false, message: 'Bad link code.' });
      const rec = JSON.parse((await kv.get(linkKey(link))) ?? 'null') as { sid: string; at: number } | null;
      if (path === '') {
        if (req.method === 'POST') {
          const body = (await readBody(req)) as { sid?: unknown } | undefined;
          const open = String(body?.sid ?? '');
          if (!SESSION_RE.test(open)) return json(res, 400, { ok: false, message: 'Bad project id.' });
          await kv.set(linkKey(link), JSON.stringify({ sid: open, at: Date.now() }), LINK_TTL_S);
          return json(res, 200, { ok: true });
        }
        // The Blender add-on identifies itself when it asks; that is how the website knows Blender really is running.
        const blenderVersion = req.headers['x-blender-version'];
        if (typeof blenderVersion === 'string') await seenTool(link, 'blender', blenderVersion.slice(0, 20));
        const seen = await toolsSeen(link);
        const ageOf = (at?: number) => (typeof at === 'number' ? Math.round((Date.now() - at) / 1000) : null);
        return json(res, 200, {
          ...(rec ? { sid: rec.sid, age: Math.round((Date.now() - rec.at) / 1000) } : { sid: null }),
          // Seconds since each tool last made contact (null = never). Shown as check marks on the website.
          tools: { voiceosAge: ageOf(seen.voiceosAt), blenderAge: ageOf(seen.blenderAt), blenderVersion: seen.blenderVersion ?? null },
        });
      }
      if (path === 'addon') {
        res.writeHead(200, { 'Content-Type': 'text/x-python; charset=utf-8', 'Content-Disposition': 'attachment; filename="voicecad_bridge.py"', 'Cache-Control': 'no-store' });
        return res.end(bakeAddon(blenderAddon, `${origin}/s/${rec?.sid ?? 'setup0000000'}`, link));
      }
      if (path !== 'mcp') return json(res, 404, { ok: false, message: 'Not found.' });
      // VoiceOS talks to the project this browser opened last. Before any project has been opened (the link was
      // copied on the home page) it gets a private empty scene, so adding the link in VoiceOS still succeeds.
      sid = rec?.sid ?? `p${link}`.slice(0, 12);
      await seenTool(link, 'voiceos');
    }

    if (!SESSION_RE.test(sid)) return json(res, 400, { ok: false, message: 'Open a scene link like /s/abc123.' });
    url.searchParams.delete('__sid');
    url.searchParams.delete('__path');
    url.searchParams.delete('__link');
    const query = url.searchParams.toString();
    const base = `${origin}/s/${sid}`;
    req.headers['x-voicecad-base'] = base; // used by /api/connect and the Blender add-on download

    if (path === 'mcp') return await handleMcp(sid, base, req, res);
    req.url = `/api/${path}${query ? `?${query}` : ''}`;

    if (path === 'events') return await streamEvents(sid, req, res);

    const blenderPoll = path === 'blender/scene' && req.method === 'GET';
    const work = async () => {
      const { store, raw } = await loadStore(sid);
      const notices = await runApp(sid, store, req, res);
      const next = store.serialize();
      if (next !== raw) await kv.set(sceneKey(sid), next, SCENE_TTL_S);
      if (notices.length) {
        // Keep a short rolling list (we hold the lock), so quick successive requests don't drop pop-ups.
        const now = Date.now();
        const prior = JSON.parse((await kv.get(noticeKey(sid))) ?? '[]') as SavedNotice[];
        const list = [...prior.filter((p) => now - p.at < NOTICE_TTL_S * 1000), ...notices.map((n, i) => ({ at: now + i / 1000, n }))];
        await kv.set(noticeKey(sid), JSON.stringify(list.slice(-20)), NOTICE_TTL_S);
      }
    };
    try {
      await withLock(sid, work, blenderPoll ? BLENDER_POLL_WAIT_MS : LOCK_WAIT_MS);
    } catch (e) {
      if (!(blenderPoll && e instanceof LockBusy)) throw e;
      // A long job has the project. Give Blender the last saved scene (nothing is written) and note that it is alive.
      // The note is written first: once the answer has gone out the platform may pause this function.
      await kv.set(blenderSeenKey(sid), String(Date.now()), BLENDER_SEEN_TTL_S);
      const { store } = await loadStore(sid);
      await runApp(sid, store, req, res);
    }
  } catch (e) {
    console.error('[voicecad] hosted request failed', e);
    if (!res.headersSent) json(res, 503, { ok: false, message: e instanceof Error ? e.message : 'Request failed' });
    else res.end();
  }
}
