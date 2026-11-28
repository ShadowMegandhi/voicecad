// Express API over the scene store. All state lives in the single SceneStore instance.
import express, { type Request } from 'express';
import type { Command, CommandMeta, CommandResult, CommandSource } from '../shared/types';
import { SHAPES } from '../shared/types';
import { AI_MODEL, type Complete, aiConfigured, claudeComplete, design } from './designer';
import { parseCommand } from './parser';
import { SceneStore, type StoreEvent } from './store';

const SOURCES: CommandSource[] = ['mcp', 'text', 'manual'];

export function createApp(store = new SceneStore(), opts: { complete?: Complete; tick?: boolean } = {}) {
  const app = express();
  // The AI designer is on only when a model backend is available (an API key, or one injected by tests).
  const complete = opts.complete ?? (aiConfigured() ? claudeComplete() : null);
  store.setAi({ enabled: complete !== null, model: complete ? AI_MODEL : null });

  /** Ask Claude to draft a multi-part design, then put it through the normal proposal pipeline. */
  const designWithAi = async (text: string, meta: CommandMeta): Promise<CommandResult> => {
    if (!complete) {
      return store.reject(meta, text, 'The AI designer is off. Set ANTHROPIC_API_KEY and restart VoiceCAD, or describe the parts yourself.');
    }
    store.setAi({ busy: true });
    try {
      const result = await design(text, store.describe(), (c) => store.check(c), complete);
      if (result.kind === 'clarify') return store.reject(meta, text, result.message);
      const command = result.command as Extract<Command, { type: 'assembly' }>;
      command.assumptions = [`this design was drafted by AI (${AI_MODEL}) from your request — check every size`, ...(command.assumptions ?? [])];
      return store.execute(command, meta);
    } catch (e) {
      return store.reject(meta, text, `AI designer: ${e instanceof Error ? e.message : 'request failed'}`);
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
      && /^(please )?(create|make|build|design|add|i want|i need|give me)\b/i.test(text)
      && /^(No object named|The scene is empty)/.test(store.check(parsed.command) ?? '');
    if (complete && text && ((parsed.kind === 'error' && parsed.unknown) || unknownShape || noSuchObject)) {
      return send(res, await designWithAi(text, meta));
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
