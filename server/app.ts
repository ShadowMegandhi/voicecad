// Express API over the scene store. All state lives in the single SceneStore instance.
import express, { type Request } from 'express';
import type { Command, CommandMeta, CommandResult, CommandSource, ReferenceInfo } from '../shared/types';
import { SHAPES } from '../shared/types';
import { AI_MODEL, type Complete, type RefImage, aiConfigured, claudeComplete, design, explainAiError } from './designer';
import { toMm } from '../shared/units';
import { normalize, parseCommand, stripPolite } from './parser';
import { CadError, SceneStore, type StoreEvent } from './store';
import { type ImportedMeshWire, MESH_ID_RE, decodeMesh } from '../shared/imported';
import { MAX_EXPORT_BYTES, MAX_MESH_TRIANGLES, meshKey } from '../shared/finish';

const SOURCES: CommandSource[] = ['mcp', 'text', 'manual'];

/** Typical overall sizes (mm) offered — as listed assumptions — when a typed desk/table request omits them. */
const TYPICAL = {
  desk: { width: 1200, height: 750, depth: 600 },
  table: { width: 1600, height: 750, depth: 900 },
} as const;
/** A millimetre value expressed in the command's own unit, so it converts back to exactly that many mm. */
const fromMm = (mm: number, unit: string | undefined) => mm / toMm(1, unit);

/** Storage for large Blender results (meshes, exported files), kept outside the scene JSON. */
export interface BlobStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export function memoryBlobs(): BlobStore {
  const m = new Map<string, { v: string; until: number }>();
  return {
    get: async (k) => {
      const e = m.get(k);
      if (!e || e.until < Date.now()) { m.delete(k); return null; }
      return e.v;
    },
    set: async (k, v, ttl) => { m.set(k, { v, until: Date.now() + ttl * 1000 }); },
  };
}

const MESH_TTL_S = 60 * 60 * 24 * 365;
/** Reference pictures are downscaled in the browser first; this only stops oversized uploads. */
const MAX_REFERENCE_BYTES = 3_000_000;
const EXPORT_TTL_S = 60 * 60 * 24;
const EXPORT_TYPES: Record<string, string> = { glb: 'model/gltf-binary', fbx: 'application/octet-stream', obj: 'text/plain' };

/**
 * The Blender add-on, pre-configured for download: its default backend becomes `base`, and with a link code it
 * connects by itself and follows whichever project that browser has open (see LINK_CODE in the add-on).
 */
export function bakeAddon(source: string, base: string, code?: string): string {
  const out = source.replaceAll('"http://127.0.0.1:8787"', JSON.stringify(base));
  return code && /^[a-z0-9]{12,32}$/.test(code) ? out.replace('LINK_CODE = ""', `LINK_CODE = ${JSON.stringify(code)}`) : out;
}

export interface ConnectOptions {
  /** Source of blender/voicecad_bridge.py, served pre-configured for this scene. */
  blenderAddon?: string;
  /** Local mode: the VoiceOS launch command for this machine. */
  mcpCommand?: string;
  /** Hosted mode: VoiceOS can connect to <scene>/mcp by URL. */
  mcpOverUrl?: boolean;
}

export function createApp(store = new SceneStore(), opts: { complete?: Complete; tick?: boolean; connect?: ConnectOptions; blobs?: BlobStore } = {}) {
  const app = express();
  const blobs = opts.blobs ?? memoryBlobs();
  /** The project's reference picture, if one is attached. */
  const referenceImage = async (): Promise<RefImage | undefined> => {
    if (!store.getState().reference) return undefined;
    const raw = await blobs.get('reference');
    return raw ? (JSON.parse(raw) as RefImage) : undefined;
  };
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
      const result = await design(text, store.describe(), (c) => store.check(c), complete, undefined, await referenceImage());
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
  // Blender uploads (finished meshes, exported files) and reference pictures are larger than any normal request.
  const smallJson = express.json({ limit: '100kb' });
  const largeJson = express.json({ limit: '6mb' });
  const isLarge = (req: Request) => req.method === 'POST'
    && (req.path.startsWith('/api/blender/') || req.path.startsWith('/api/import/') || req.path === '/api/reference');
  app.use((req, res, next) => (isLarge(req) ? largeJson : smallJson)(req, res, next));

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
    // "blend the robot" / "blend these into one smooth mesh" / "make the robot less blocky" → Blender's blend job.
    const blend = /^(?:please )?(?:blend|fuse)\s+(?:the\s+)?(.+?)(?:\s+(?:together|into (?:one|a single)(?: smooth| continuous)*(?: mesh| surface| piece| model)?))?$/i.exec(text)
      ?? /^(?:please )?make\s+(?:the\s+)?(.+?)\s+(?:less blocky|organic|one (?:smooth |continuous )*(?:mesh|surface|piece))$/i.exec(text);
    if (blend) {
      const target = /^(these|those|this|that|it|them|everything selected|the selection|selection|selected)$/i.test(blend[1].trim()) ? undefined : blend[1].trim();
      try {
        const job = store.requestBlend(target);
        return res.json({ ok: true, outcome: 'none', message: `Blender is blending "${job.target}" into one smooth mesh. The preview will appear to confirm.`, state: store.getState() });
      } catch (e) {
        return send(res, store.reject(meta, text, e instanceof Error ? e.message : 'Blend failed'));
      }
    }
    const parsed = parseCommand(text, store.getState().pending);
    // Anything the deterministic parser cannot handle (or a "create <thing>" that is not a primitive)
    // goes to the AI designer when it is enabled.
    const unknownShape = parsed.kind === 'command' && parsed.command.type === 'create'
      && !SHAPES.includes(String(parsed.command.shape).toLowerCase() as (typeof SHAPES)[number]);
    // "make me a tall lamp ..." can also parse as an edit of an object that does not exist.
    const noSuchObject = parsed.kind === 'command' && parsed.command.type === 'modify'
      && /^(please )?(create|make|build|design|add|i want|i need|give me)\b/i.test(stripPolite(normalize(text)))
      && /^(No object named|The scene is empty)/.test(store.check(parsed.command) ?? '');
    // With a reference picture attached, "make a desk like this" / "build what's in the picture" is a job for the
    // AI designer (which sees the picture), not the deterministic desk/table template. A bare "make it" /
    // "design this" counts only as the whole sentence: "make it red" and "make it 90 mm" stay ordinary edits.
    const fromPicture = store.getState().reference !== null
      && /\b(like (this|that|it|the (picture|photo|image|reference))|in the (picture|photo|image|reference)|from the (picture|photo|image|reference)|based on the (picture|photo|image|reference)|this (picture|photo|image)|the reference)\b|^(please )?(design|make|build|create|model|draw|generate)( me)? (this|that|it)( for me)?( please)?[.!]?$/i.test(text.trim());
    if (complete && text && (fromPicture || (parsed.kind === 'error' && parsed.unknown) || unknownShape || noSuchObject)) {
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
    const body = (req.body ?? {}) as { target?: string | null; add?: unknown; targets?: unknown };
    const targets = Array.isArray(body.targets) ? body.targets.filter((t): t is string => typeof t === 'string').slice(0, 1000) : undefined;
    send(res, store.execute({ type: 'select', target: body.target ?? null, add: body.add === true, targets }, metaOf(req)));
  });
  app.post('/api/undo', (req, res) => send(res, store.undo(metaOf(req))));
  app.post('/api/redo', (req, res) => send(res, store.redo(metaOf(req))));
  app.post('/api/mode', (req, res) => {
    store.setPrecisionMode((req.body as { precision?: unknown } | undefined)?.precision !== false);
    res.json({ ok: true, state: store.getState() });
  });

  // Project JSON. Imported models' meshes travel inside the file, so it opens anywhere as a complete project.
  app.get('/api/export/json', async (_req, res) => {
    const project = store.exportProject();
    const meshes: Record<string, ImportedMeshWire> = {};
    for (const o of project.objects) {
      if (!o.meshId || meshes[o.meshId]) continue;
      const raw = await blobs.get(`import:${o.meshId}`);
      if (raw) meshes[o.meshId] = JSON.parse(raw) as ImportedMeshWire;
    }
    res.setHeader('Content-Disposition', 'attachment; filename="voicecad-project.json"');
    res.json(Object.keys(meshes).length ? { ...project, meshes } : project);
  });

  // ---------- importing files: 3D models (into this project) and project files (into an empty project) ----------

  const newMeshId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  // A model file, already read and normalised in the browser (src/importModel.ts). It becomes a normal proposal.
  app.post('/api/import/model', async (req, res) => {
    const b = (req.body ?? {}) as { name?: unknown; mesh?: unknown; width?: unknown; height?: unknown; depth?: unknown };
    const mesh = decodeMesh(b.mesh);
    if (typeof mesh === 'string') return res.status(400).json({ ok: false, message: mesh });
    const meshId = newMeshId();
    await blobs.set(`import:${meshId}`, JSON.stringify(b.mesh), MESH_TTL_S);
    const base = String(b.name ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w .()-]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || 'model';
    const taken = new Set(store.getState().objects.map((o) => o.name.toLowerCase()));
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    send(res, store.execute(
      { type: 'create', shape: 'import', name, meshId, width: b.width as number, height: b.height as number, depth: b.depth as number },
      { source: 'manual', typedText: `import ${String(b.name ?? 'model').slice(0, 80)}` },
    ));
  });

  app.get('/api/import/model/:meshId', async (req, res) => {
    const raw = MESH_ID_RE.test(req.params.meshId) ? await blobs.get(`import:${req.params.meshId}`) : null;
    if (!raw) return res.status(404).json({ ok: false, message: 'That model is not stored with this project.' });
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('application/json').send(raw);
  });

  // A "Project JSON" export, opened as this (empty) project. Used by the home page's "Open a file".
  app.post('/api/import/project', async (req, res) => {
    const data = (req.body as { project?: unknown } | undefined)?.project as { meshes?: unknown } | undefined;
    try {
      const meshes = (data?.meshes && typeof data.meshes === 'object' ? data.meshes : {}) as Record<string, unknown>;
      for (const [id, wire] of Object.entries(meshes)) {
        if (!MESH_ID_RE.test(id)) throw new CadError('The project file has a damaged model.');
        const mesh = decodeMesh(wire);
        if (typeof mesh === 'string') throw new CadError(`A model in the project file could not be read: ${mesh}`);
      }
      const objects = ((data as { objects?: { shape?: unknown; meshId?: unknown }[] } | undefined)?.objects ?? []);
      if (Array.isArray(objects) && objects.some((o) => o?.shape === 'import' && !(String(o.meshId) in meshes))) {
        throw new CadError('The project file is missing the data for one of its imported models.');
      }
      const result = store.importProject(data);
      for (const [id, wire] of Object.entries(meshes)) await blobs.set(`import:${id}`, JSON.stringify(wire), MESH_TTL_S);
      res.json({ ok: true, ...result });
    } catch (e) {
      res.status(422).json({ ok: false, message: e instanceof CadError ? e.message : 'That project file could not be opened.' });
    }
  });

  // Polled by the VoiceCAD Blender add-on (blender/voicecad_bridge.py). Each poll doubles as its heartbeat.
  app.get('/api/blender/scene', (req, res) => {
    const applied = Number(req.query.applied);
    const scene = store.blenderScene(req.get('x-blender-version') ?? null, Number.isInteger(applied) ? applied : null);
    res.json(req.query.key === scene.key ? { key: scene.key, unchanged: true } : scene);
  });

  // Heartbeat from the stdio MCP server process, so the UI can show its real status.
  // ---------- reference picture (sent to the AI designer with every design request) ----------

  app.post('/api/reference', async (req, res) => {
    const b = (req.body ?? {}) as { name?: unknown; dataUrl?: unknown; width?: unknown; height?: unknown };
    const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(b.dataUrl ?? ''));
    if (!m) return res.status(400).json({ ok: false, message: 'Upload a JPEG, PNG or WebP image.' });
    const bytes = Buffer.byteLength(m[2], 'base64');
    if (bytes > MAX_REFERENCE_BYTES) return res.status(413).json({ ok: false, message: `That image is too large (${(bytes / 1e6).toFixed(1)} MB; max ${MAX_REFERENCE_BYTES / 1e6} MB).` });
    const dim = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 10000 ? (v as number) : 0);
    const info: ReferenceInfo = {
      name: String(b.name ?? 'reference').replace(/[^\w .()-]+/g, '').slice(0, 80) || 'reference',
      mediaType: m[1] as ReferenceInfo['mediaType'],
      width: dim(b.width),
      height: dim(b.height),
      addedAt: Date.now(),
    };
    await blobs.set('reference', JSON.stringify({ mediaType: info.mediaType, data: m[2] }), MESH_TTL_S);
    store.setReference(info);
    res.json({ ok: true, reference: info });
  });

  app.post('/api/reference/clear', (_req, res) => {
    store.setReference(null);
    res.json({ ok: true });
  });

  app.get('/api/reference', async (_req, res) => {
    const img = store.getState().reference ? await referenceImage() : undefined;
    if (!img) return res.status(404).json({ ok: false, message: 'No reference picture.' });
    res.setHeader('Content-Type', img.mediaType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(Buffer.from(img.data, 'base64'));
  });

  // ---------- project ----------

  app.post('/api/project', (req, res) => {
    try {
      store.setProjectName(String((req.body as { name?: unknown } | undefined)?.name ?? ''));
      res.json({ ok: true, name: store.getState().projectName });
    } catch (e) {
      res.status(422).json({ ok: false, message: e instanceof Error ? e.message : 'Invalid name' });
    }
  });

  /** Small summary for the home page's project list. */
  app.get('/api/summary', (_req, res) => {
    const s = store.getState();
    res.json({ name: s.projectName, objects: s.objects.length, revision: s.revision });
  });

  // ---------- Blender results: finished meshes and exported files ----------

  // The add-on uploads the mesh it built (bevel / smoothing) in the object's local VoiceCAD frame (mm, Y up).
  app.post('/api/blender/mesh', async (req, res) => {
    const b = (req.body ?? {}) as { id?: unknown; key?: unknown; positions?: unknown; indices?: unknown };
    const id = String(b.id ?? '');
    const key = String(b.key ?? '');
    const positions = b.positions;
    const indices = b.indices;
    const finite = (a: unknown): a is number[] => Array.isArray(a) && a.every((v) => typeof v === 'number' && Number.isFinite(v));
    if (!/^[\w-]{1,40}$/.test(id) || !/^[a-z0-9]{1,16}$/.test(key) || !finite(positions) || !finite(indices)
      || positions.length % 3 !== 0 || indices.length % 3 !== 0 || indices.length / 3 > MAX_MESH_TRIANGLES
      || indices.some((i) => i < 0 || i >= positions.length / 3 || !Number.isInteger(i))) {
      return res.status(400).json({ ok: false, message: 'Bad mesh upload.' });
    }
    const obj = store.getState().objects.find((o) => o.id === id);
    if (!obj || meshKey(obj) !== key) return res.json({ ok: false, stale: true });
    await blobs.set(`mesh:${id}:${key}`, JSON.stringify({ positions, indices }), MESH_TTL_S);
    res.json({ ok: store.blenderMeshUploaded(id, key) });
  });

  app.get('/api/blender/mesh/:id', async (req, res) => {
    const key = store.getState().blenderMeshes[req.params.id];
    const data = key ? await blobs.get(`mesh:${req.params.id}:${key}`) : null;
    if (!data) return res.status(404).json({ ok: false, message: 'No Blender mesh for this object yet.' });
    res.type('application/json').send(data);
  });

  app.post('/api/export/request', (req, res) => {
    try {
      const job = store.requestExport(String((req.body as { format?: unknown } | undefined)?.format ?? ''));
      res.json({ ok: true, job });
    } catch (e) {
      res.status(422).json({ ok: false, message: e instanceof Error ? e.message : 'Export failed' });
    }
  });

  // The add-on uploads the exported file (base64) or the reason it failed.
  app.post('/api/blender/export/:id', async (req, res) => {
    const b = (req.body ?? {}) as { data?: unknown; error?: unknown };
    const id = req.params.id;
    if (typeof b.error === 'string') return res.json({ ok: store.finishExport(id, { error: b.error }) });
    if (typeof b.data !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(b.data)) return res.status(400).json({ ok: false, message: 'Bad export upload.' });
    const size = Buffer.byteLength(b.data, 'base64'); // exact decoded size (accounts for padding)
    if (size > MAX_EXPORT_BYTES) return res.json({ ok: store.finishExport(id, { error: `The file is ${(size / 1e6).toFixed(1)} MB; the limit is ${MAX_EXPORT_BYTES / 1e6} MB.` }) });
    if (!store.getState().exports.some((j) => j.id === id && j.status === 'waiting')) return res.json({ ok: false });
    await blobs.set(`export:${id}`, b.data, EXPORT_TTL_S);
    res.json({ ok: store.finishExport(id, { size }) });
  });

  app.get('/api/export/file/:id', async (req, res) => {
    const job = store.getState().exports.find((j) => j.id === req.params.id && j.status === 'ready');
    const data = job ? await blobs.get(`export:${job.id}`) : null;
    if (!job || !data) return res.status(404).json({ ok: false, message: 'That export is not available (it may have expired).' });
    const slug = store.getState().projectName.replace(/[^\w-]+/g, '-').toLowerCase().replace(/^-+|-+$/g, '') || 'voicecad';
    res.setHeader('Content-Type', EXPORT_TYPES[job.format] ?? 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${slug}.${job.format}"`);
    res.send(Buffer.from(data, 'base64'));
  });

  // ---------- Blend: Blender merges parts into one smooth, continuous mesh and sends it back ----------

  app.post('/api/blend/request', (req, res) => {
    const b = (req.body ?? {}) as { target?: unknown; detail?: unknown };
    metaOf(req);
    try {
      const job = store.requestBlend(typeof b.target === 'string' ? b.target : undefined, typeof b.detail === 'number' ? b.detail : 1);
      res.json({ ok: true, job, message: `Blender is blending "${job.target}" into one smooth mesh. A preview will appear to confirm in a few seconds.` });
    } catch (e) {
      res.status(422).json({ ok: false, message: e instanceof Error ? e.message : 'Blend failed' });
    }
  });

  // The add-on uploads the blended mesh (import wire format with per-vertex colours), or the reason it failed.
  app.post('/api/blender/blend/:id', async (req, res) => {
    const b = (req.body ?? {}) as { error?: unknown; mesh?: unknown; width?: unknown; height?: unknown; depth?: unknown; centre?: { x?: unknown; y?: unknown; z?: unknown } };
    const job = store.blendJob(req.params.id);
    if (!job) return res.json({ ok: false, message: 'That blend is no longer wanted.' });
    if (typeof b.error === 'string') { store.finishBlend(job.id, b.error); return res.json({ ok: true }); }
    const mesh = decodeMesh(b.mesh);
    if (typeof mesh === 'string') { store.finishBlend(job.id, mesh); return res.status(400).json({ ok: false, message: mesh }); }
    const meshId = newMeshId();
    await blobs.set(`import:${meshId}`, JSON.stringify(b.mesh), MESH_TTL_S);
    const taken = new Set(store.getState().objects.filter((o) => !job.objectIds.includes(o.id)).map((o) => o.name.toLowerCase()));
    const base = `${job.target} smooth`.slice(0, 50);
    let name = base;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
    const c = b.centre ?? {};
    const r = store.execute({
      type: 'create', shape: 'import', name, meshId, replaces: job.objectIds,
      width: b.width as number, height: b.height as number, depth: b.depth as number,
      position: { x: c.x as number, y: c.y as number, z: c.z as number },
    }, { source: 'manual', typedText: `blend ${job.target} into one smooth mesh (built by Blender)` });
    store.finishBlend(job.id, r.ok ? undefined : r.message);
    res.json({ ok: r.ok, message: r.message });
  });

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
    res.send(bakeAddon(source, base, typeof req.query.code === 'string' ? req.query.code : undefined));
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
