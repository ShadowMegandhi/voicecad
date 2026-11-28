// Express API over the scene store. All state lives in the single SceneStore instance.
import express, { type Request } from 'express';
import type { Command, CommandMeta, CommandResult, CommandSource } from '../shared/types';
import { SHAPES } from '../shared/types';
import { AI_MODEL, type Complete, aiConfigured, claudeComplete, design, explainAiError } from './designer';
import { toMm } from '../shared/units';
import { normalize, parseCommand, stripPolite } from './parser';
import { SceneStore, type StoreEvent } from './store';

const SOURCES: CommandSource[] = ['mcp', 'text', 'manual'];

<<<<<<< Updated upstream
/** Typical overall sizes (mm) offered — as listed assumptions — when a typed desk/table request omits them. */
const TYPICAL = {
  desk: { width: 1200, height: 750, depth: 600 },
  table: { width: 1600, height: 750, depth: 900 },
} as const;
/** A millimetre value expressed in the command's own unit, so it converts back to exactly that many mm. */
const fromMm = (mm: number, unit: string | undefined) => mm / toMm(1, unit);

export function createApp(store = new SceneStore(), opts: { complete?: Complete; tick?: boolean } = {}) {
=======
export interface ConnectOptions {
  /** Source of blender/voicecad_bridge.py, served pre-configured for this scene. */
  blenderAddon?: string;
  /** Local mode: the VoiceOS launch command for this machine. */
  mcpCommand?: string;
  /** Hosted mode: VoiceOS can connect to <scene>/mcp by URL. */
  mcpOverUrl?: boolean;
}

export function createApp(store = new SceneStore(), opts: { complete?: Complete; tick?: boolean; connect?: ConnectOptions } = {}) {
>>>>>>> Stashed changes
  const app = express();
  // The AI designer is on only when a model backend is available (an API key, or one injected by tests).
  const complete = opts.complete ?? (aiConfigured() ? claudeComplete() : null);
  store.setAi({ enabled: complete !== null, model: complete ? AI_MODEL : null });

  /** Ask Claude to draft a multi-part design, then put it through the normal proposal pipeline. */
  const designWithAi = async (text: string, meta: CommandMeta): Promise<CommandResult> => {
    if (!complete) {
      return store.reject(meta, text, 'The AI designer is off, so only desks, tables and the built-in shapes can be made from a description. '
        + 'To turn it on, put OPENROUTER_API_KEY or ANTHROPIC_API_KEY in the .env file and restart VoiceCAD.');
    }
    store.setAi({ busy: true });
    try {
      const result = await design(text, store.describe(), (c) => store.check(c), complete);
      if (result.kind === 'clarify') return store.reject(meta, text, result.message);
      const command = result.command as Extract<Command, { type: 'assembly' }>;
      command.assumptions = [`this design was drafted by AI (${AI_MODEL}) from your request — check every size`, ...(command.assumptions ?? [])];
      return store.execute(command, meta);
    } catch (e) {
      return store.reject(meta, text, `AI designer: ${explainAiError(e)}`);
    } finally {
      store.setAi({ busy: false });
    }
  };
  app.use(express.json({ limit: '100kb' }));

  /** Build command metadata. Tool calls from the MCP server identify themselves with headers. */
  const metaOf = (req: Request, fallback: CommandSource = 'manual'): CommandMeta => {
    const tool = req.get('x-voicecad-mcp-tool');
    if (tool) store.mcpToolCall(tool, req.get('x-voicecad-mcp-client') ?? null);
    const body = (req.body ?? {}) as { source?: CommandSource; relayedText?: unknown };
    const source = tool ? 'mcp' : SOURCES.includes(body.source as CommandSource) && body.source !== 'mcp' ? body.source! : fallback;
    const relayedText = typeof body.relayedText === 'string' && body.relayedText.trim() ? body.relayedText.trim().slice(0, 500) : undefined;
    return { source, relayedText };
  };
  const send = (res: express.Response, r: CommandResult) => res.status(r.ok ? 200 : 422).json(r);

  app.get('/api/health', (_req, res) => {
    const s = store.getState();
    res.json({ ok: true, app: 'VoiceCAD', revision: s.revision, objects: s.objects.length, pending: s.pending?.id ?? null });
  });

  app.get('/api/scene', (req, res) => {
    metaOf(req);
    res.json({ state: store.getState(), description: store.describe() });
  });

  app.get('/api/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const write = (e: StoreEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
    write({ type: 'state', state: store.getState() });
    const unsubscribe = store.subscribe(write);
    const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15000);
    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // Proposal: every structured command (voice, manual) enters here.
  app.post('/api/command', (req, res) => {
    const meta = metaOf(req);
    const command = (req.body as { command?: Command } | undefined)?.command;
    if (!command || typeof command !== 'object' || typeof command.type !== 'string') {
      return res.status(400).json({ ok: false, message: 'Body must be { command: { type, ... } }.' });
    }
    send(res, store.execute(command, meta));
  });

  // Typed-text fallback: deterministic parser → same pipeline.
  app.post('/api/text', async (req, res) => {
    const text = String((req.body as { text?: unknown } | undefined)?.text ?? '').trim().slice(0, 500);
    const meta: CommandMeta = { source: 'text', typedText: text };
    const parsed = parseCommand(text, store.getState().pending);
    // Anything the deterministic parser cannot handle (or a "create <thing>" that is not a primitive)
    // goes to the AI designer when it is enabled.
    const unknownShape = parsed.kind === 'command' && parsed.command.type === 'create'
      && !SHAPES.includes(String(parsed.command.shape).toLowerCase() as (typeof SHAPES)[number]);
    // "make me a tall lamp ..." can also parse as an edit of an object that does not exist.
    const noSuchObject = parsed.kind === 'command' && parsed.command.type === 'modify'
      && /^(please )?(create|make|build|design|add|i want|i need|give me)\b/i.test(stripPolite(normalize(text)))
      && /^(No object named|The scene is empty)/.test(store.check(parsed.command) ?? '');
    if (complete && text && ((parsed.kind === 'error' && parsed.unknown) || unknownShape || noSuchObject)) {
      return send(res, await designWithAi(text, meta));
    }
    // "build me a desk" with sizes left out. The store itself never guesses a size (create_table over MCP
    // and direct commands are still rejected). For a typed, conversational request we either hand the whole
    // thing to the AI designer, or — when it is off — fill the missing overall sizes with typical ones and
    // list every one as an assumption in the proposal, where the user sees it before anything is built.
    if (parsed.kind === 'command' && parsed.command.type === 'table') {
      const c = parsed.command;
      const missing = (['width', 'height', 'depth'] as const).filter((k) => c[k] === undefined || c[k] === null);
      if (missing.length === 3 && complete) return send(res, await designWithAi(text, meta));
      if (missing.length && c.radius === undefined && c.diameter === undefined) {
        const kind = String(c.kind).toLowerCase() === 'desk' ? 'desk' : 'table';
        const fill = Object.fromEntries(missing.map((k) => [k, fromMm(TYPICAL[kind][k], c.unit)]));
        parsed.command = {
          ...c, ...fill,
          assumptions: missing.map((k) => `overall ${k} ${TYPICAL[kind][k]} mm (typical ${kind})`),
        };
      }
    }
    switch (parsed.kind) {
      case 'confirm': return send(res, store.confirm(meta));
      case 'cancel': return send(res, store.cancel(meta));
      case 'undo': return send(res, store.undo(meta));
      case 'redo': return send(res, store.redo(meta));
      case 'command': return send(res, store.execute(parsed.command, meta));
      case 'error': return send(res, store.reject(meta, text, parsed.message));
    }
  });

  // Free-form design request (used by the design_object MCP tool).
  app.post('/api/design', async (req, res) => {
    const meta = metaOf(req);
    const text = String((req.body as { text?: unknown } | undefined)?.text ?? '').trim().slice(0, 1000);
    if (!text) return res.status(400).json({ ok: false, message: 'Body must be { text }.' });
    send(res, await designWithAi(text, { ...meta, relayedText: meta.relayedText ?? text }));
  });

  app.post('/api/confirm', (req, res) => {
    const b = (req.body ?? {}) as { operationId?: string; revision?: number };
    send(res, store.confirm(metaOf(req), b.operationId, b.revision));
  });
  app.post('/api/cancel', (req, res) => {
    send(res, store.cancel(metaOf(req), (req.body as { operationId?: string } | undefined)?.operationId));
  });
  app.post('/api/select', (req, res) => {
    const target = (req.body as { target?: string | null } | undefined)?.target ?? null;
    send(res, store.execute({ type: 'select', target }, metaOf(req)));
  });
  app.post('/api/undo', (req, res) => send(res, store.undo(metaOf(req))));
  app.post('/api/redo', (req, res) => send(res, store.redo(metaOf(req))));
  app.post('/api/mode', (req, res) => {
    store.setPrecisionMode((req.body as { precision?: unknown } | undefined)?.precision !== false);
    res.json({ ok: true, state: store.getState() });
  });

  app.get('/api/export/json', (_req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="voicecad-project.json"');
    res.json(store.exportProject());
  });

  // Polled by the VoiceCAD Blender add-on (blender/voicecad_bridge.py). Each poll doubles as its heartbeat.
  app.get('/api/blender/scene', (req, res) => {
    const applied = Number(req.query.applied);
    const scene = store.blenderScene(req.get('x-blender-version') ?? null, Number.isInteger(applied) ? applied : null);
    res.json(req.query.key === scene.key ? { key: scene.key, unchanged: true } : scene);
  });

  // Heartbeat from the stdio MCP server process, so the UI can show its real status.
  // ---------- "Connect" panel: how to link VoiceOS and Blender to THIS scene ----------

  /** This scene's backend URL as seen from outside (hosted mode passes it in; locally it's the Host). */
  const sceneBase = (req: Request) =>
    (req.get('x-voicecad-base') ?? `${req.protocol}://${req.get('host') ?? '127.0.0.1:8787'}`).replace(/\/+$/, '');

  app.get('/api/connect', (req, res) => {
    const base = sceneBase(req);
    res.json({
      backendUrl: base,
      mcpUrl: opts.connect?.mcpOverUrl ? `${base}/mcp` : null,
      mcpCommand: opts.connect?.mcpCommand ?? null,
      blenderAddonUrl: opts.connect?.blenderAddon ? `${base}/api/blender/addon` : null,
    });
  });

  // The Blender add-on, with this scene's URL baked in as its default backend, so "Connect" just works.
  app.get('/api/blender/addon', (req, res) => {
    const source = opts.connect?.blenderAddon;
    if (!source) return res.status(404).json({ ok: false, message: 'Add-on download is not available here.' });
    const base = sceneBase(req);
    if (!/^https?:\/\/[\w.:\-/]+$/.test(base)) return res.status(400).json({ ok: false, message: 'Bad scene URL.' });
    res.setHeader('Content-Type', 'text/x-python; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="voicecad_bridge.py"');
    res.send(source.replaceAll('"http://127.0.0.1:8787"', JSON.stringify(base)));
  });

  app.post('/api/mcp/heartbeat', (req, res) => {
    store.mcpHeartbeat(req.get('x-voicecad-mcp-client') ?? null);
    res.json({ ok: true });
  });

  // Hosted mode builds one short-lived app per request, so it skips the background status timer.
  if (opts.tick !== false) {
    const timer = setInterval(() => store.tick(), 2000);
    timer.unref();
  }

  return { app, store };
}
