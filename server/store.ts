// Authoritative scene store + command engine.
// Every mutation — voice (MCP), typed text or manual UI — goes through execute()/confirm().
import * as THREE from 'three';
import { CREATABLE_SHAPES, shapeBuild, shapeDef } from '../shared/shapes';
import { DEFAULT_COLOR, parseColor } from '../shared/colors';
import { MATERIAL_PRESETS, cleanAppearance, materialPreset, parseMaterial, resolveLook } from '../shared/materials';
import { deletingIdsOf, ghostsOf } from '../shared/pending';
import { DIM_KEYS, aabbHalf, boxesOverlap, extents, holeLength, holeProblem, volume } from '../shared/geometry';
import type {
  Axis, BlenderExportFormat, BlenderStatus, CadObject, Change, Command, CommandMeta, CommandResult, DimKey, Dimensions,
  BlendJob, ExportJob, HistoryEntry, Hole, LengthInput, McpStatus, PartInput, PendingOperation, ReferenceInfo, SceneState,
  Shape, Vec3,
} from '../shared/types';
import { BLENDER_EXPORT_FORMATS, MAX_BEVEL_MM, MAX_SMOOTH, SHAPES } from '../shared/types';
import { meshKey, needsBlenderMesh } from '../shared/finish';
import { MESH_ID_RE } from '../shared/imported';
import { UnitError, fmt, fmtMm, toMm } from '../shared/units';

/** A validation failure. The message is shown to the user and returned over MCP. */
export class CadError extends Error {}

export type StoreEvent =
  | { type: 'state'; state: SceneState }
  | { type: 'notice'; level: 'error' | 'warn' | 'info'; message: string };

interface Snapshot {
  objects: CadObject[];
  selectedId: string | null;
}

const MCP_ALIVE_MS = 8000;
// Generous on purpose: a slow request (AI design, big upload, a cold start on the hosted site) must not show "link lost".
const BLENDER_ALIVE_MS = 20000;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const COUNT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const list = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const dimsText = (shape: Shape, d: Dimensions) =>
  DIM_KEYS[shape].map((k) => `${k} ${fmtMm(d[k]!)}`).join(', ');
const posText = (p: Vec3) => `X ${fmt(p.x)}, Y ${fmt(p.y)}, Z ${fmt(p.z)} mm`;

/** The drawn surface in the terms Blender's Principled BSDF uses. Visual only. */
function blenderLook(o: CadObject) {
  const l = resolveLook(o);
  return {
    color: l.color, roughness: l.roughness, metallic: l.metalness, opacity: l.opacity, transmissive: l.transmissive,
    clearcoat: l.clearcoat, clearcoatRoughness: l.clearcoatRoughness, emissive: l.emissive,
    texture: l.texture, textureScale: l.textureScale,
  };
}

/** Catalogue shapes are sent to Blender as their kit description, so the add-on needs no builder per shape. */
function kitForBlender(o: Pick<CadObject, 'shape' | 'dimensions'>): { build?: unknown; extents?: Vec3 } {
  const build = shapeBuild(o.shape, o.dimensions);
  return build ? { build, extents: extents(o.shape, o.dimensions) } : {};
}

export class SceneStore {
  private objects: CadObject[] = [];
  private selectedId: string | null = null;
  /** Multi-selection. Read it through selection(): it is pruned and always includes selectedId. */
  private selectedIds: string[] = [];
  private revision = 0;
  private pending: PendingOperation | null = null;
  private pendingHistoryId: number | null = null;
  private undoStack: { snapshot: Snapshot; label: string }[] = [];
  private redoStack: { snapshot: Snapshot; label: string }[] = [];
  private history: HistoryEntry[] = [];
  private precisionMode = true;
  private lastConfirmedOpId: string | null = null;
  private nextObject = 1;
  private nextOp = 1;
  private nextHistory = 1;
  private mcp = {
    clientName: null as string | null,
    lastHeartbeatAt: null as number | null,
    lastToolAt: null as number | null,
    lastTool: null as string | null,
    toolCalls: 0,
  };
  private mcpAliveLast = false;
  private blender = { version: null as string | null, lastSeenAt: null as number | null, appliedRevision: null as number | null };
  private blenderAliveLast = false;
  private ai = { enabled: false, model: null as string | null, busy: false };
  private listeners = new Set<(e: StoreEvent) => void>();
  private projectName = 'Untitled project';
  /** Object id → mesh key of the finished mesh Blender uploaded for it (see shared/finish.ts). */
  private blenderMeshes: Record<string, string> = {};
  private exports: ExportJob[] = [];
  private nextExport = 1;
  private blends: BlendJob[] = [];
  private nextBlend = 1;
  private reference: ReferenceInfo | null = null;

  // ---------- persistence (hosted mode, see server/hosted.ts) ----------

  /** The whole scene as JSON: objects, pending proposal, undo/redo, history, link status. */
  serialize(): string {
    const { listeners: _listeners, ai: _ai, ...data } = this as unknown as Record<string, unknown>;
    return JSON.stringify(data);
  }

  /** Restore a scene saved with serialize(). */
  load(json: string): this {
    Object.assign(this, JSON.parse(json) as Record<string, unknown>);
    return this;
  }

  // ---------- subscriptions ----------

  subscribe(fn: (e: StoreEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: StoreEvent) {
    for (const fn of this.listeners) fn(e);
  }

  private publish() {
    this.emit({ type: 'state', state: this.getState() });
  }

  // ---------- read ----------

  private mcpStatus(): McpStatus {
    const hb = this.mcp.lastHeartbeatAt;
    return { ...this.mcp, processAlive: hb !== null && Date.now() - hb < MCP_ALIVE_MS };
  }

  /** Ids of every selected object that still exists. Anything that sets only `selectedId` collapses it to that one. */
  private selection(): string[] {
    const alive = new Set(this.objects.map((o) => o.id));
    if (!this.selectedId || !alive.has(this.selectedId)) return [];
    const ids = this.selectedIds.filter((id) => alive.has(id));
    return ids.includes(this.selectedId) ? ids : [this.selectedId];
  }

  getState(): SceneState {
    return structuredClone({
      revision: this.revision,
      objects: this.objects,
      selectedId: this.selectedId,
      selectedIds: this.selection(),
      pending: this.pending,
      precisionMode: this.precisionMode,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack.at(-1)?.label ?? null,
      redoLabel: this.redoStack.at(-1)?.label ?? null,
      history: this.history,
      mcp: this.mcpStatus(),
      blender: this.blenderStatus(),
      ai: this.ai,
      projectName: this.projectName ?? 'Untitled project',
      blenderMeshes: this.currentMeshes(),
      exports: this.exports ?? [],
      blends: this.blends ?? [],
      reference: this.reference ?? null,
    });
  }

  // ---------- project, Blender meshes and exports ----------

  /** Uploaded Blender meshes that still match their object (older scenes may lack the field). */
  private currentMeshes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const o of this.objects) {
      const k = this.blenderMeshes?.[o.id];
      if (k && needsBlenderMesh(o) && k === meshKey(o)) out[o.id] = k;
    }
    return out;
  }

  /** Attach (or with null, remove) the project's reference picture. The image bytes live in the blob store. */
  setReference(info: ReferenceInfo | null) {
    this.reference = info;
    this.publish();
  }

  setProjectName(name: string) {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!clean) throw new CadError('A project needs a name.');
    this.projectName = clean;
    this.publish();
  }

  /** Blender finished computing an object's mesh. Returns false if it is stale (the object changed since). */
  blenderMeshUploaded(objectId: string, key: string): boolean {
    const obj = this.objects.find((o) => o.id === objectId);
    if (!obj || !needsBlenderMesh(obj) || meshKey(obj) !== key) return false;
    this.blenderMeshes = { ...(this.blenderMeshes ?? {}), [objectId]: key };
    this.publish();
    return true;
  }

  /**
   * Ask Blender to blend a design (or one object) into ONE smooth, continuous mesh. Blender does the work and
   * sends the result back; it then arrives as a normal proposal that replaces the original parts on confirm.
   */
  requestBlend(target: string | undefined, detail = 1): BlendJob {
    if (this.pending) throw new CadError('Confirm or cancel the pending change first.');
    if (!this.blenderStatus().connected) throw new CadError('Blending is done by Blender. Connect Blender first (Connect in the status bar).');
    const shown = this.selection();
    const members = target?.trim()
      ? this.groupMembers(target) ?? [this.resolve(target)]
      : this.objects.filter((o) => shown.includes(o.id));
    if (members.length === 0) throw new CadError('Say what to blend, e.g. "blend the robot", or select the parts first.');
    if (!Number.isFinite(detail) || detail < 0.5 || detail > 2) throw new CadError('Detail must be between 0.5 and 2.');
    const name = members.length === 1 ? members[0].name : members[0].group && members.every((m) => m.group === members[0].group) ? members[0].group! : `${members.length} parts`;
    const job: BlendJob = { id: `blend_${this.nextBlend = (this.nextBlend ?? 1) + 1}`, target: name, objectIds: members.map((m) => m.id), detail, status: 'waiting', requestedAt: Date.now() };
    this.blends = [...(this.blends ?? []).filter((j) => j.status === 'waiting').slice(-2), job];
    this.publish();
    return job;
  }

  /** The waiting blend job with this id, if any. */
  blendJob(id: string): BlendJob | undefined {
    return (this.blends ?? []).find((j) => j.id === id && j.status === 'waiting');
  }

  /** Close a blend job: remove it on success, or keep it as failed with the reason. */
  finishBlend(id: string, error?: string) {
    this.blends = (this.blends ?? []).flatMap((j) => (j.id !== id ? [j] : error ? [{ ...j, status: 'failed' as const, message: error.slice(0, 200) }] : []));
    this.publish();
    if (error) this.emit({ type: 'notice', level: 'error', message: `Blend failed: ${error}` });
  }

  requestExport(format: string): ExportJob {
    if (!BLENDER_EXPORT_FORMATS.includes(format as BlenderExportFormat)) throw new CadError(`Blender can export ${BLENDER_EXPORT_FORMATS.join(', ')}.`);
    if (!this.blenderStatus().connected) throw new CadError('Connect Blender first: it makes the file. (Use Connect in the status bar.)');
    if (this.objects.length === 0) throw new CadError('The scene is empty — nothing to export.');
    const job: ExportJob = { id: `exp_${this.nextExport++}`, format: format as BlenderExportFormat, status: 'waiting', requestedAt: Date.now() };
    this.exports = [...(this.exports ?? []).slice(-4), job];
    this.publish();
    return job;
  }

  finishExport(id: string, result: { size: number } | { error: string }) {
    const job = (this.exports ?? []).find((j) => j.id === id);
    if (!job || job.status !== 'waiting') return false;
    this.exports = this.exports.map((j) => (j.id !== id ? j : 'error' in result
      ? { ...j, status: 'failed' as const, message: result.error.slice(0, 200) }
      : { ...j, status: 'ready' as const, size: result.size }));
    this.publish();
    return true;
  }

  /**
   * Open a project file (the "Project JSON" export) into this EMPTY project. Every object is re-validated;
   * nothing from the file is trusted. Throws CadError with a readable reason if the file is not usable.
   */
  importProject(data: unknown): { objects: number; name: string } {
    if (this.objects.length > 0 || this.pending) throw new CadError('A project file opens as a new project. Open it from the home page.');
    const d = data as { app?: unknown; objects?: unknown; project?: unknown; projectName?: unknown } | null;
    if (!d || d.app !== 'VoiceCAD' || !Array.isArray(d.objects)) throw new CadError('That is not a VoiceCAD project file (use Export → Project JSON to make one).');
    if (d.objects.length > 500) throw new CadError('That project has too many objects (limit 500).');
    const num = (v: unknown, label: string) => {
      if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > 1e7) throw new CadError(`The project file has a bad number (${label}).`);
      return v;
    };
    const vec = (v: unknown, label: string): Vec3 => {
      const o = (v ?? {}) as Partial<Vec3>;
      return { x: num(o.x, `${label} X`), y: num(o.y, `${label} Y`), z: num(o.z, `${label} Z`) };
    };
    const names = new Set<string>();
    const objects: CadObject[] = d.objects.map((raw, i) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const shape = String(r.shape ?? '') as Shape;
      if (!SHAPES.includes(shape)) throw new CadError(`The project file uses an unknown shape "${String(r.shape)}".`);
      const def = shapeDef(shape);
      const src = (r.dimensions ?? {}) as Dimensions;
      const dimensions: Dimensions = {};
      for (const k of def.dims) {
        const v = num(src[k], `${k} of object ${i + 1}`);
        if (v <= 0) throw new CadError(`The project file has a size that is not above 0 (object ${i + 1}).`);
        dimensions[k] = v;
      }
      const rule = def.check?.(dimensions);
      if (rule) throw new CadError(`Object ${i + 1} in the project file: ${rule}`);
      let name = String(r.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 60) || `${cap(shape)} ${i + 1}`;
      while (names.has(name.toLowerCase())) name = `${name} (${i + 1})`;
      names.add(name.toLowerCase());
      const obj: CadObject = {
        id: `obj_${i + 1}`, name, shape, dimensions,
        position: vec(r.position, 'position'), rotation: vec(r.rotation, 'rotation'),
        color: parseColor(String(r.color ?? '')) ?? DEFAULT_COLOR, holes: [],
      };
      if (shape === 'import') {
        if (!MESH_ID_RE.test(String(r.meshId ?? ''))) throw new CadError(`Object ${i + 1} is an imported model but its mesh is missing from the file.`);
        obj.meshId = String(r.meshId);
      }
      for (const h of Array.isArray(r.holes) ? r.holes.slice(0, 50) : []) {
        const hh = (h ?? {}) as Partial<Hole>;
        const axis = String(hh.axis) as Axis;
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new CadError(`Object ${i + 1} has a hole with a bad axis.`);
        const hole: Hole = { diameter: num(hh.diameter, 'hole diameter'), axis, offset: vec(hh.offset, 'hole offset') };
        const problem = hole.diameter <= 0 ? 'Hole diameter must be above 0.' : holeProblem(obj, hole, obj.holes);
        if (problem) throw new CadError(`Object ${i + 1} in the project file: ${problem}`);
        obj.holes.push(hole);
      }
      if (typeof r.group === 'string' && r.group.trim()) obj.group = r.group.trim().slice(0, 60);
      const material = typeof r.material === 'string' ? parseMaterial(r.material) : null;
      if (material && material !== 'default') obj.material = material;
      // Appearance is cosmetic: a bad value is dropped (the plain preset shows) rather than refusing the whole file.
      const appearance = r.appearance === undefined ? null : cleanAppearance(r.appearance);
      if (appearance && typeof appearance !== 'string') obj.appearance = appearance;
      if (typeof r.bevel === 'number' && r.bevel > 0 && r.bevel <= MAX_BEVEL_MM) obj.bevel = r.bevel;
      if (typeof r.smooth === 'number' && Number.isInteger(r.smooth) && r.smooth > 0 && r.smooth <= MAX_SMOOTH) obj.smooth = r.smooth;
      return obj;
    });
    this.objects = objects;
    this.nextObject = objects.length + 1;
    this.selectedId = null;
    this.undoStack = [];
    this.redoStack = [];
    this.blenderMeshes = {};
    this.revision++;
    const name = String(d.project ?? d.projectName ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (name) this.projectName = name;
    this.log({ source: 'manual' }, `Opened a project file (${objects.length} object${objects.length === 1 ? '' : 's'})`, 'committed');
    this.publish();
    return { objects: objects.length, name: this.projectName };
  }

  /** Exact parametric project state. Pending (unconfirmed) geometry is never exported. */
  exportProject() {
    return {
      app: 'VoiceCAD',
      formatVersion: 1,
      units: { length: 'mm', angle: 'deg' },
      conventions: 'X = width, Y = height (up), Z = depth. position = geometric centre. rotation = XYZ Euler.',
      revision: this.revision,
      exportedAt: new Date().toISOString(),
      objects: structuredClone(this.objects),
    };
  }

  setAi(patch: Partial<SceneStore['ai']>) {
    this.ai = { ...this.ai, ...patch };
    this.publish();
  }

  /** Validate a command without proposing it. Returns the rejection message, or null if it is valid. */
  check(cmd: Command): string | null {
    try {
      this.build(cmd, { source: 'manual' });
      return null;
    } catch (e) {
      if (e instanceof CadError || e instanceof UnitError) return e.message;
      throw e;
    }
  }

  // ---------- MCP liveness (real signals from the MCP server process) ----------

  mcpHeartbeat(clientName: string | null) {
    this.mcp.lastHeartbeatAt = Date.now();
    if (clientName) this.mcp.clientName = clientName;
    this.tick();
  }

  mcpToolCall(tool: string, clientName: string | null) {
    this.mcp.lastToolAt = Date.now();
    this.mcp.lastTool = tool;
    this.mcp.toolCalls++;
    this.mcpHeartbeat(clientName);
    this.publish();
  }

  /** Called periodically so the UI learns when the MCP process or Blender appears or goes away. */
  tick() {
    const alive = this.mcpStatus().processAlive;
    const blender = this.blenderStatus().connected;
    if (alive !== this.mcpAliveLast || blender !== this.blenderAliveLast) {
      this.mcpAliveLast = alive;
      this.blenderAliveLast = blender;
      this.publish();
    }
  }

  // ---------- Blender link (the add-on polls; these are real signals from Blender) ----------

  private blenderStatus(): BlenderStatus {
    const seen = this.blender.lastSeenAt;
    return { ...this.blender, connected: seen !== null && Date.now() - seen < BLENDER_ALIVE_MS };
  }

  /**
   * Scene for the Blender add-on. `key` changes whenever Blender needs to re-sync.
   * Blender mirrors committed objects, plus the pending proposal as a wireframe preview.
   */
  blenderScene(version: string | null, appliedRevision: number | null) {
    const before = this.blender.appliedRevision;
    this.blender = { version: version ?? this.blender.version, lastSeenAt: Date.now(), appliedRevision: appliedRevision ?? before };
    this.tick();
    if (appliedRevision !== null && appliedRevision !== before) this.publish();
    const p = this.pending;
    const deleting = deletingIdsOf(p, this.objects);
    // The add-on only re-reads the scene when this key changes, so it covers export requests and mesh requests too.
    const blending = (this.blends ?? []).filter((j) => j.status === 'waiting');
    const waiting = [...(this.exports ?? []).filter((j) => j.status === 'waiting'), ...blending].map((j) => j.id).join(',');
    const wanted = this.objects.filter((o) => needsBlenderMesh(o) && this.blenderMeshes?.[o.id] !== meshKey(o)).map((o) => o.id).join(',');
    return structuredClone({
      key: `${this.revision}:${p?.id ?? '-'}:${waiting}:${wanted}`,
      revision: this.revision,
      units: 'mm',
      objects: this.objects.map((o) => ({
        ...o,
        ...kitForBlender(o),
        // The resolved surface, so Blender builds the same material without its own preset table.
        ...(o.material || o.appearance ? { look: blenderLook(o) } : {}),
        pendingDelete: deleting.has(o.id),
        meshKey: meshKey(o),
        // Ask Blender to send back the finished mesh when only Blender can build it and we don't have it yet.
        wantMesh: needsBlenderMesh(o) && this.blenderMeshes?.[o.id] !== meshKey(o),
      })),
      previews: ghostsOf(p).map((o) => ({ ...o, ...kitForBlender(o) })),
      exports: (this.exports ?? []).filter((j) => j.status === 'waiting'),
      blends: blending,
    });
  }

  // ---------- helpers ----------

  private snapshot(): Snapshot {
    return structuredClone({ objects: this.objects, selectedId: this.selectedId });
  }

  private log(meta: CommandMeta, text: string, status: HistoryEntry['status'], detail?: string): number {
    const id = this.nextHistory++;
    this.history.push({ id, at: Date.now(), source: meta.source, text, status, detail });
    if (this.history.length > 200) this.history.shift();
    return id;
  }

  private setHistoryStatus(id: number | null, status: HistoryEntry['status'], detail?: string) {
    const entry = this.history.find((h) => h.id === id);
    if (entry) {
      entry.status = status;
      if (detail) entry.detail = detail;
    }
  }

  private result(ok: boolean, outcome: CommandResult['outcome'], message: string, operation?: PendingOperation): CommandResult {
    return { ok, outcome, message, operation: operation && structuredClone(operation), state: this.getState() };
  }

  /** Log a rejected command and notify the UI. Never changes the model. */
  reject(meta: CommandMeta, text: string, message: string): CommandResult {
    this.log(meta, text, 'rejected', message);
    this.publish();
    this.emit({ type: 'notice', level: 'error', message });
    return this.result(false, 'none', message);
  }

  /** Resolve an object reference: ID, exact name, unique shape word, or unique partial name. */
  resolve(ref: string | undefined | null): CadObject {
    if (this.objects.length === 0) throw new CadError('The scene is empty. Create an object first.');
    const raw = (ref ?? '').trim().replace(/^the\s+/i, '').toLowerCase();
    if (!raw || raw === 'it' || raw === 'selected' || raw === 'selection') {
      const implied = this.objects.find((o) => o.id === (this.pending?.targetId ?? this.selectedId))
        ?? this.objects.find((o) => o.id === this.selectedId);
      if (!implied) throw new CadError('Please specify which object.');
      return implied;
    }
    const byId = this.objects.find((o) => o.id.toLowerCase() === raw);
    if (byId) return byId;
    const exact = this.objects.filter((o) => o.name.toLowerCase() === raw);
    if (exact.length === 1) return exact[0];
    let matches = this.objects.filter((o) => o.shape === raw);
    if (matches.length === 0) {
      matches = this.objects.filter((o) => {
        const n = o.name.toLowerCase();
        return n.includes(raw) || raw.includes(n);
      });
    }
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const n = COUNT_WORDS[matches.length] ?? String(matches.length);
      throw new CadError(
        `${n} objects match that name (${matches.map((o) => o.name).join(', ')}). Select an object.`,
      );
    }
    throw new CadError(`No object named "${ref}". Objects in scene: ${this.objects.map((o) => o.name).join(', ')}.`);
  }

  private assertNameFree(name: string, exceptId?: string) {
    if (this.objects.some((o) => o.id !== exceptId && o.name.toLowerCase() === name.toLowerCase())) {
      throw new CadError(`An object named "${name}" already exists. Names must be unique.`);
    }
  }

  private uniqueGroupName(base: string): string {
    const taken = new Set(this.objects.flatMap((o) => [o.name.toLowerCase(), o.group?.toLowerCase() ?? '']));
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
  }

  private uniqueName(base: string): string {
    const taken = new Set(this.objects.map((o) => o.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
  }

  /** Validate and convert dimension input to millimetres. Never guesses a missing value. */
  private resolveDims(shape: Shape, input: LengthInput, base?: Dimensions): Dimensions {
    const allowed = DIM_KEYS[shape];
    const given: Partial<Record<DimKey | 'radius', number>> = {};
    for (const key of ['width', 'height', 'depth', 'diameter', 'radius'] as const) {
      const v = input[key];
      if (v === undefined || v === null) continue;
      const applies = key === 'radius' ? allowed.includes('diameter') : allowed.includes(key);
      if (!applies) throw new CadError(`A ${shape} has no ${key}. Its dimensions are: ${allowed.join(', ')}.`);
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new CadError(`${cap(key)} must be a finite number.`);
      const mm = toMm(v, input.unit);
      if (!Number.isFinite(mm)) throw new CadError(`${cap(key)} must be a finite number.`);
      if (mm <= 0) throw new CadError(`${cap(key)} must be greater than 0 mm.`);
      given[key] = mm;
    }
    if (given.radius !== undefined) {
      if (given.diameter !== undefined && Math.abs(given.diameter - 2 * given.radius) > 1e-6) {
        throw new CadError('Diameter and radius are inconsistent.');
      }
      given.diameter = 2 * given.radius;
      delete given.radius;
    }
    const provided = Object.keys(given) as DimKey[];
    if (base) {
      if (provided.length === 0) {
        throw new CadError(`Please specify the new ${allowed.join(', ').replace(/, ([^,]*)$/, ' or $1')}.`);
      }
      return this.checked(shape, { ...base, ...given });
    }
    const missing = allowed.filter((k) => given[k] === undefined);
    if (missing.length) throw new CadError(`Please specify the ${list(missing)}.`);
    const dims: Dimensions = {};
    for (const k of allowed) dims[k] = given[k];
    return this.checked(shape, dims);
  }

  /** Shape-specific rule between parameters (from the registry), e.g. a capsule's height vs diameter. */
  private checked(shape: Shape, dims: Dimensions): Dimensions {
    const problem = shapeDef(shape).check?.(dims);
    if (problem) throw new CadError(problem);
    return dims;
  }

  private finite(v: unknown, label: string): number {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new CadError(`${label} must be a finite number.`);
    return v;
  }

  private overlapWarnings(after: CadObject): string[] {
    return this.objects
      .filter((o) => o.id !== after.id && boxesOverlap(after, o))
      .map((o) => `Approximate check: bounding box overlaps "${o.name}".`);
  }

  // ---------- proposal building ----------

  private makeOp(
    kind: PendingOperation['kind'], meta: CommandMeta, action: string, interpreted: string,
    before: CadObject | null, after: CadObject | null, changes: Change[],
  ): PendingOperation {
    return {
      id: `op_${this.nextOp++}`,
      kind,
      baseRevision: this.revision,
      source: meta.source,
      typedText: meta.typedText,
      relayedText: meta.relayedText,
      interpreted,
      action,
      targetId: (before ?? after)?.id ?? null,
      targetName: (before ?? after)?.name ?? 'Entire scene',
      before,
      after,
      changes,
      warnings: after && kind !== 'delete' ? this.overlapWarnings(after) : [],
      createdAt: Date.now(),
    };
  }

  private newObjectOp(meta: CommandMeta, obj: CadObject, verb: string): PendingOperation {
    const changes: Change[] = [
      ...DIM_KEYS[obj.shape].map((k) => ({ label: cap(k), from: null, to: fmtMm(obj.dimensions[k]!) })),
      { label: 'Position', from: null, to: posText(obj.position) },
    ];
    const what = obj.shape === 'import' ? 'model' : obj.shape;
    return this.makeOp('create', meta, `${verb} ${what}`,
      `${verb} ${what} "${obj.name}": ${dimsText(obj.shape, obj.dimensions)}`, null, obj, changes);
  }

  /** Members of a multi-part design, when `ref` is exactly a design name (and not an object name). */
  private groupMembers(ref: string | undefined | null): CadObject[] | null {
    const raw = (ref ?? '').trim().replace(/^the\s+/i, '').toLowerCase();
    if (!raw || this.objects.some((o) => o.name.toLowerCase() === raw)) return null;
    const members = this.objects.filter((o) => o.group?.toLowerCase() === raw);
    return members.length ? members : null;
  }

  /** True when a reference means "what is selected" rather than a name. */
  private impliesSelection(ref: string | undefined | null): boolean {
    const raw = (ref ?? '').trim().replace(/^the\s+/i, '').toLowerCase();
    return !raw || /^(it|them|these|those|selected|selection|selected\s+(objects?|parts?|items?|ones?|group|shapes?|models?))$/.test(raw);
  }

  /**
   * Objects a command applies to: the listed targets (a design name stands for all its parts), one named target,
   * or — when nothing is named — everything selected. Each object appears once.
   */
  private targetsOf(cmd: { target?: string; targets?: string[] }): CadObject[] {
    const refs = cmd.targets?.length ? cmd.targets : this.impliesSelection(cmd.target) ? null : [cmd.target!];
    if (refs) {
      const picked = refs.flatMap((t) => this.groupMembers(t) ?? [this.resolve(t)]);
      return [...new Map(picked.map((o) => [o.id, o])).values()];
    }
    const selected = this.selection();
    if (selected.length > 1) return this.objects.filter((o) => selected.includes(o.id));
    return [this.resolve(cmd.target)];
  }

  private bounds(objs: CadObject[]) {
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const o of objs) {
      const h = aabbHalf(o);
      for (const k of ['x', 'y', 'z'] as const) {
        min[k] = Math.min(min[k], o.position[k] - h[k]);
        max[k] = Math.max(max[k], o.position[k] + h[k]);
      }
    }
    return { min, max, size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z } };
  }

  /** One proposal that creates several parts as a named design. */
  private assemblyOp(meta: CommandMeta, kindWord: string, group: string, parts: Omit<CadObject, 'id' | 'group'>[], assumptions: string[]): PendingOperation {
    if (this.objects.some((o) => o.group?.toLowerCase() === group.toLowerCase())) {
      throw new CadError(`A design named "${group}" already exists. Names must be unique.`);
    }
    this.assertNameFree(group);
    const seen = new Set<string>();
    const objs: CadObject[] = parts.map((p, i) => {
      const name = p.name.toLowerCase().startsWith(group.toLowerCase()) ? p.name : `${group} ${p.name}`;
      if (seen.has(name.toLowerCase())) throw new CadError(`Two parts are both named "${p.name}". Part names must be unique.`);
      seen.add(name.toLowerCase());
      this.assertNameFree(name);
      return { ...p, name, id: `obj_${this.nextObject + i}`, group };
    });
    const b = this.bounds(objs);
    const overall = `${fmt(b.size.x)} × ${fmt(b.size.y)} × ${fmt(b.size.z)} mm`;
    const op = this.makeOp('create', meta, `Create ${kindWord} (${objs.length} parts)`,
      `Create ${kindWord} "${group}": ${overall} overall (W × H × D), ${objs.length} parts`, null, null, [
        { label: 'Overall W × H × D', from: null, to: overall },
        ...objs.map((o) => ({
          label: o.name,
          from: null,
          to: `${o.shape}: ${DIM_KEYS[o.shape].map((k) => `${k[0].toUpperCase()} ${fmt(o.dimensions[k]!)}`).join(' × ')} mm · centre ${posText(o.position)}`,
        })),
      ]);
    op.items = objs.map((o) => ({ before: null, after: o }));
    op.targetName = group;
    op.warnings = assumptions.map((a) => `Not stated by you — chosen automatically: ${a}`);
    return op;
  }

  private build(cmd: Command, meta: CommandMeta): PendingOperation {
    switch (cmd.type) {
      case 'create': {
        const shape = String(cmd.shape ?? '').trim().toLowerCase() as Shape;
        if (!SHAPES.includes(shape)) {
          throw new CadError(`Unsupported shape "${cmd.shape}". Supported shapes: ${SHAPES.join(', ')}.`);
        }
        // An imported model can only come from an uploaded file (server/app.ts stores the mesh and passes its id).
        const meshId = shape === 'import' ? String(cmd.meshId ?? '') : undefined;
        if (shape === 'import' && !MESH_ID_RE.test(meshId!)) {
          throw new CadError('An imported model needs a file: use "Import 3D model" under the command box (STL, OBJ, GLB or PLY).');
        }
        const dimensions = this.resolveDims(shape, cmd);
        const name = cmd.name?.trim() || this.uniqueName(`${shape === 'import' ? 'Model' : cap(shape)} ${this.nextObject}`);
        this.assertNameFree(name);
        const color = cmd.color === undefined ? DEFAULT_COLOR : parseColor(cmd.color);
        if (!color) throw new CadError(`Unsupported colour "${cmd.color}". Use a common colour name or #rrggbb.`);
        const p = cmd.position ?? {};
        const coord = (v: number | undefined, label: string, fallback: number) =>
          v === undefined ? fallback : toMm(this.finite(v, label), cmd.unit);
        const position = {
          x: coord(p.x, 'X', 0),
          y: coord(p.y, 'Y', extents(shape, dimensions).y / 2), // rests on the ground plane
          z: coord(p.z, 'Z', 0),
        };
        const obj: CadObject = {
          id: `obj_${this.nextObject}`, name, shape, dimensions, position, rotation: { x: 0, y: 0, z: 0 }, color, holes: [],
          ...(meshId ? { meshId } : {}),
          ...(meshId && Array.isArray(cmd.replaces) && cmd.replaces.length ? { replaces: cmd.replaces.filter((id) => this.objects.some((o) => o.id === id)) } : {}),
        };
        return this.newObjectOp(meta, obj, shape === 'import' ? (obj.replaces?.length ? `Blend ${obj.replaces.length} part${obj.replaces.length === 1 ? '' : 's'} into smooth` : 'Import') : 'Create');
      }

      case 'table': {
        const kindWord = String(cmd.kind ?? 'table').toLowerCase() === 'desk' ? 'desk' : 'table';
        const { width, height, depth } = this.resolveDims('box', cmd) as Required<Pick<Dimensions, 'width' | 'height' | 'depth'>>;
        // Assumptions made upstream (e.g. typical overall sizes for a typed request with none) are shown first.
        const assumptions: string[] = (cmd.assumptions ?? []).filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim().slice(0, 200));
        const optional = (v: number | undefined, label: string, fallback: number, note: string) => {
          if (v === undefined || v === null) {
            assumptions.push(`${note} ${fmtMm(fallback)}`);
            return fallback;
          }
          const mm = toMm(this.finite(v, label), cmd.unit);
          if (mm <= 0) throw new CadError(`${label} must be greater than 0 mm.`);
          return mm;
        };
        const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));
        const top = optional(cmd.top_thickness, 'Top thickness', clamp(height * 0.04, 2, 60), 'top thickness');
        const leg = optional(cmd.leg_thickness, 'Leg thickness', clamp(Math.min(width, depth) * 0.05, 2, 100), 'square leg thickness');
        const inset = leg / 2;
        if (top >= height) throw new CadError('Top thickness must be less than the overall height.');
        if (2 * (leg + inset) >= Math.min(width, depth)) throw new CadError('The legs do not fit under the top. Reduce the leg thickness.');
        assumptions.push(`legs set in ${fmtMm(inset)} from the edges`);
        const base = { rotation: { x: 0, y: 0, z: 0 }, color: DEFAULT_COLOR, holes: [] };
        const legH = height - top;
        const [lx, lz] = [width / 2 - inset - leg / 2, depth / 2 - inset - leg / 2];
        const group = cmd.name?.trim() || this.uniqueGroupName(kindWord);
        return this.assemblyOp(meta, kindWord, group, [
          { ...base, name: 'top', shape: 'box', dimensions: { width, height: top, depth }, position: { x: 0, y: height - top / 2, z: 0 } },
          ...[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz], i) => ({
            ...base, name: `leg ${i + 1}`, shape: 'box' as const, dimensions: { width: leg, height: legH, depth: leg },
            position: { x: sx * lx, y: legH / 2, z: sz * lz },
          })),
        ], assumptions);
      }

      case 'path': {
        // A drawn line / polyline. Angles are measured in the top view: 0° runs along +X, 90° runs away (−Z).
        const raw = Array.isArray(cmd.points) ? cmd.points : [];
        if (raw.length < 2) throw new CadError('A line needs at least two points.');
        if (raw.length > 21) throw new CadError('A path can have at most 20 segments.');
        const pts = raw.map((p, i) => ({
          x: toMm(this.finite(p?.x, `Point ${i + 1} X`), cmd.unit), z: toMm(this.finite(p?.z, `Point ${i + 1} Z`), cmd.unit),
        }));
        const missing = (['width', 'height'] as const).filter((k) => cmd[k] === undefined || cmd[k] === null);
        if (missing.length) throw new CadError(`Please specify the line ${list(missing)}.`);
        const size = (k: 'width' | 'height') => {
          const mm = toMm(this.finite(cmd[k], `Line ${k}`), cmd.unit);
          if (mm <= 0) throw new CadError(`Line ${k} must be greater than 0 mm.`);
          return mm;
        };
        const [lineWidth, height] = [size('width'), size('height')];
        const closed = cmd.closed === true;
        if (closed && pts.length < 3) throw new CadError('A closed shape needs at least three points.');
        const r3 = (v: number) => Math.round(v * 1000) / 1000;
        const ring = closed ? [...pts, pts[0]] : pts;
        const base = { color: DEFAULT_COLOR, holes: [] };
        const parts: Omit<CadObject, 'id' | 'group'>[] = [];
        let total = 0;
        for (let i = 0; i < ring.length - 1; i++) {
          const [a, b] = [ring[i], ring[i + 1]];
          const length = Math.hypot(b.x - a.x, b.z - a.z);
          if (length < 1e-6) throw new CadError(`Segment ${i + 1} has no length: two points are in the same place.`);
          total += length;
          parts.push({
            ...base, name: `segment ${i + 1}`, shape: 'box',
            dimensions: { width: r3(length), height, depth: lineWidth },
            position: { x: r3((a.x + b.x) / 2), y: height / 2, z: r3((a.z + b.z) / 2) },
            rotation: { x: 0, y: r3((Math.atan2(-(b.z - a.z), b.x - a.x) * 180) / Math.PI), z: 0 },
          });
        }
        // A round joint fills each corner so neighbouring segments meet cleanly at any angle.
        const corners = closed ? pts : pts.slice(1, -1);
        corners.forEach((p, i) => parts.push({
          ...base, name: `joint ${i + 1}`, shape: 'cylinder', dimensions: { diameter: lineWidth, height },
          position: { x: r3(p.x), y: height / 2, z: r3(p.z) }, rotation: { x: 0, y: 0, z: 0 },
        }));
        const kindWord = pts.length === 2 ? 'line' : closed ? 'outline' : 'path';
        const op = this.assemblyOp(meta, kindWord, cmd.name?.trim() || this.uniqueGroupName(kindWord), parts, []);
        op.changes.splice(1, 0, {
          label: closed ? 'Outline' : 'Path', from: null,
          to: `${ring.length - 1} segment${ring.length === 2 ? '' : 's'}, ${fmt(r3(total))} mm along the centre line, ${fmt(lineWidth)} mm wide, ${fmt(height)} mm tall`,
        });
        return op;
      }

      case 'assembly': {
        const group = String(cmd.name ?? '').trim();
        if (!group) throw new CadError('Please give the design a name.');
        if (!Array.isArray(cmd.parts) || cmd.parts.length === 0) throw new CadError('A design needs at least one part.');
        if (cmd.parts.length > 40) throw new CadError('A design can have at most 40 parts.');
        const parts = cmd.parts.map((p: PartInput, i) => {
          const label = p.name?.trim() || `part ${i + 1}`;
          try {
            const shape = String(p.shape ?? '').trim().toLowerCase() as Shape;
            if (!(CREATABLE_SHAPES as string[]).includes(shape)) throw new CadError(`Unsupported shape "${p.shape}". Supported shapes: ${CREATABLE_SHAPES.join(', ')}.`);
            const dimensions = this.resolveDims(shape, { ...p, unit: cmd.unit });
            const color = p.color === undefined ? DEFAULT_COLOR : parseColor(p.color);
            if (!color) throw new CadError(`Unsupported colour "${p.color}".`);
            const coord = (v: number | undefined, name: string, fallback: number) =>
              v === undefined || v === null ? fallback : toMm(this.finite(v, name), cmd.unit);
            const rotation = {
              x: p.rotation?.x === undefined ? 0 : this.finite(p.rotation.x, 'Rotation X'),
              y: p.rotation?.y === undefined ? 0 : this.finite(p.rotation.y, 'Rotation Y'),
              z: p.rotation?.z === undefined ? 0 : this.finite(p.rotation.z, 'Rotation Z'),
            };
            const position = { x: coord(p.x, 'X', 0), y: 0, z: coord(p.z, 'Z', 0) };
            position.y = coord(p.y, 'Y', aabbHalf({ shape, dimensions, rotation }).y);
            const named = typeof p.material === 'string' ? parseMaterial(p.material) : null;
            const material = named && named !== 'default' ? named : undefined;
            return { name: label, shape, dimensions, position, rotation, color, holes: [], ...(material ? { material } : {}) };
          } catch (e) {
            if (e instanceof CadError || e instanceof UnitError) throw new CadError(`Part "${label}": ${e.message}`);
            throw e;
          }
        });
        const op = this.assemblyOp(meta, 'design', group, parts,
          (cmd.assumptions ?? []).filter((a) => typeof a === 'string' && a.trim()).map((a) => a.trim().slice(0, 200)));
        // If the user stated overall sizes, the parts must actually add up to them.
        const b = this.bounds(op.items!.map((i) => i.after!));
        for (const [key, axis] of [['width', 'x'], ['height', 'y'], ['depth', 'z']] as const) {
          const stated = cmd.overall?.[key];
          if (stated === undefined || stated === null) continue;
          const mm = toMm(this.finite(stated, `Overall ${key}`), cmd.unit);
          if (Math.abs(b.size[axis] - mm) > Math.max(0.5, mm * 0.005)) {
            throw new CadError(`The parts span ${fmtMm(b.size[axis])} in ${key}, but the requested overall ${key} is ${fmtMm(mm)}. Fix the part sizes or positions.`);
          }
        }
        if (cmd.overall && Math.abs(b.min.y) > 0.5) {
          throw new CadError(`The design should rest on the ground, but its lowest point is at Y = ${fmtMm(b.min.y)}.`);
        }
        return op;
      }

      case 'modify': {
        const before = this.resolve(cmd.target);
        const dimensions = this.resolveDims(before.shape, cmd, before.dimensions);
        const changes: Change[] = DIM_KEYS[before.shape]
          .filter((k) => dimensions[k] !== before.dimensions[k])
          .map((k) => ({ label: cap(k), from: fmtMm(before.dimensions[k]!), to: fmtMm(dimensions[k]!) }));
        if (changes.length === 0) throw new CadError(`"${before.name}" already has those dimensions.`);
        const after: CadObject = { ...before, dimensions, position: { ...before.position } };
        after.holes.forEach((h, i) => {
          const problem = holeProblem(after, h, after.holes.slice(0, i));
          if (problem) throw new CadError(`With those dimensions a hole in "${before.name}" would no longer be valid: ${problem}`);
        });
        // Keep the base where it is when an upright object changes height.
        const dy = extents(after.shape, dimensions).y - extents(before.shape, before.dimensions).y;
        if (dy !== 0 && before.rotation.x === 0 && before.rotation.z === 0) {
          after.position.y = before.position.y + dy / 2;
          changes.push({
            label: 'Centre Y (base stays fixed)', from: fmtMm(before.position.y), to: fmtMm(after.position.y),
          });
        }
        const summary = changes.filter((c) => !c.label.startsWith('Centre')).map((c) => `${c.label.toLowerCase()} ${c.from} → ${c.to}`);
        return this.makeOp('modify', meta, 'Modify dimensions',
          `Modify "${before.name}": ${summary.join(', ')}`, before, after, changes);
      }

      case 'scale': {
        // Uniform resize of one object or a whole design. Every parameter is multiplied by the same factor
        // and the geometry is regenerated from the new parameters (meshes are never stretched). Uniform only,
        // so cylinders stay round and parts stay in contact. The base and footprint centre stay where they are.
        const members = this.groupMembers(cmd.target) ?? [this.resolve(cmd.target)];
        const design = members[0].group && members.length > 1 ? members[0].group : null;
        const label = design ?? members[0].name;
        const b = this.bounds(members);
        const stated = (['width', 'height', 'depth'] as const).filter((k) => cmd[k] !== undefined && cmd[k] !== null);
        let f: number;
        if (cmd.factor !== undefined && cmd.factor !== null) {
          if (stated.length) throw new CadError('Give either a scale factor or one overall size, not both.');
          f = this.finite(cmd.factor, 'Scale factor');
        } else if (stated.length === 1) {
          const axis = ({ width: 'x', height: 'y', depth: 'z' } as const)[stated[0]];
          const mm = toMm(this.finite(cmd[stated[0]], cap(stated[0])), cmd.unit);
          if (mm <= 0) throw new CadError(`${cap(stated[0])} must be greater than 0 mm.`);
          f = mm / b.size[axis];
        } else if (stated.length > 1) {
          throw new CadError('A resize keeps proportions, so give one overall size (width, height or depth), not several.');
        } else {
          throw new CadError('Please say how much: a percentage ("20% bigger"), a factor, or one overall size ("to 1400 mm wide").');
        }
        if (!Number.isFinite(f) || f <= 0) throw new CadError('The scale factor must be greater than 0.');
        if (f < 0.01 || f > 100) throw new CadError('The scale factor must be between 0.01 and 100.');
        if (Math.abs(f - 1) < 1e-9) throw new CadError(`"${label}" is already that size.`);
        const r3 = (v: number) => Math.round(v * 1000) / 1000;
        const pivot = { x: (b.min.x + b.max.x) / 2, y: b.min.y, z: (b.min.z + b.max.z) / 2 };
        const items = members.map((o) => {
          const dimensions: Dimensions = {};
          for (const k of DIM_KEYS[o.shape]) dimensions[k] = r3(o.dimensions[k]! * f);
          const after: CadObject = {
            ...o,
            dimensions: this.checked(o.shape, dimensions),
            position: {
              x: r3(pivot.x + (o.position.x - pivot.x) * f), y: r3(pivot.y + (o.position.y - pivot.y) * f), z: r3(pivot.z + (o.position.z - pivot.z) * f),
            },
            holes: o.holes.map((h) => ({ ...h, diameter: r3(h.diameter * f), offset: { x: r3(h.offset.x * f), y: r3(h.offset.y * f), z: r3(h.offset.z * f) } })),
          };
          return { before: o, after };
        });
        const a = this.bounds(items.map((i) => i.after));
        const size = (s: Vec3) => `${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm`;
        const pct = `${f > 1 ? '+' : '−'}${fmt(Math.abs(f - 1) * 100)}%`;
        const changes: Change[] = [
          { label: 'Overall W × H × D', from: size(b.size), to: size(a.size) },
          { label: 'Scale', from: '100%', to: `${fmt(f * 100)}% (${pct}), every part` },
          ...(design ? [] : DIM_KEYS[members[0].shape].map((k) => ({
            label: cap(k), from: fmtMm(members[0].dimensions[k]!), to: fmtMm(items[0].after.dimensions[k]!),
          }))),
        ];
        const action = design ? `Resize design (${members.length} parts)` : 'Resize';
        const op = this.makeOp('modify', meta, action, `Resize "${label}" to ${fmt(f * 100)}%: ${size(b.size)} → ${size(a.size)} overall`,
          design ? null : members[0], design ? null : items[0].after, changes);
        if (design) {
          op.items = items;
          op.targetName = design;
        }
        if (cmd.assumed) op.warnings.push(`Not stated by you — chosen automatically: ${String(cmd.assumed).slice(0, 200)}`);
        return op;
      }

      case 'move':
      case 'place_on_top': {
        const members = cmd.type === 'move' ? this.groupMembers(cmd.target) : null;
        if (members && cmd.type === 'move') {
          // Move a whole design: absolute coordinates refer to the centre of its bounding box.
          if (cmd.x === undefined && cmd.y === undefined && cmd.z === undefined) throw new CadError('Please specify at least one of X, Y or Z.');
          const b = this.bounds(members);
          const delta = { x: 0, y: 0, z: 0 };
          for (const k of ['x', 'y', 'z'] as const) {
            if (cmd[k] === undefined) continue;
            const mm = toMm(this.finite(cmd[k], k.toUpperCase()), cmd.unit);
            delta[k] = cmd.relative ? mm : mm - (b.min[k] + b.max[k]) / 2;
          }
          if (!delta.x && !delta.y && !delta.z) throw new CadError(`"${members[0].group}" is already at that position.`);
          const op = this.makeOp('move', meta, `Move design (${members.length} parts)`,
            `Move "${members[0].group}" by X ${fmt(delta.x)}, Y ${fmt(delta.y)}, Z ${fmt(delta.z)} mm`, null, null,
            (['x', 'y', 'z'] as const).filter((k) => delta[k]).map((k) => ({
              label: `Centre ${k.toUpperCase()}`, from: fmtMm((b.min[k] + b.max[k]) / 2), to: fmtMm((b.min[k] + b.max[k]) / 2 + delta[k]),
            })));
          op.items = members.map((o) => ({
            before: o, after: { ...o, position: { x: o.position.x + delta.x, y: o.position.y + delta.y, z: o.position.z + delta.z } },
          }));
          op.targetName = members[0].group!;
          return op;
        }
        const before = this.resolve(cmd.target);
        let position: Vec3;
        let action = 'Move';
        if (cmd.type === 'place_on_top') {
          const base = this.resolve(cmd.base);
          if (base.id === before.id) throw new CadError('An object cannot be placed on top of itself.');
          position = {
            x: base.position.x,
            y: base.position.y + aabbHalf(base).y + aabbHalf(before).y,
            z: base.position.z,
          };
          action = `Place on top of "${base.name}"`;
        } else {
          if (cmd.x === undefined && cmd.y === undefined && cmd.z === undefined) {
            throw new CadError('Please specify at least one of X, Y or Z.');
          }
          position = { ...before.position };
          for (const k of ['x', 'y', 'z'] as const) {
            const v = cmd[k];
            if (v === undefined) continue;
            const mm = toMm(this.finite(v, k.toUpperCase()), cmd.unit);
            position[k] = cmd.relative ? before.position[k] + mm : mm;
          }
          if (cmd.relative) action = 'Move (relative)';
        }
        const changes: Change[] = (['x', 'y', 'z'] as const)
          .filter((k) => position[k] !== before.position[k])
          .map((k) => ({ label: `Position ${k.toUpperCase()}`, from: fmtMm(before.position[k]), to: fmtMm(position[k]) }));
        if (changes.length === 0) throw new CadError(`"${before.name}" is already at that position.`);
        return this.makeOp('move', meta, action,
          `${action} "${before.name}" → ${posText(position)}`, before, { ...before, position }, changes);
      }

      case 'hole': {
        const before = this.resolve(cmd.target);
        const axis = String(cmd.axis ?? 'y').trim().toLowerCase() as Axis;
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new CadError('Hole axis must be X, Y or Z.');
        const size: Partial<Record<'diameter' | 'radius', number>> = {};
        for (const key of ['diameter', 'radius'] as const) {
          if (cmd[key] === undefined || cmd[key] === null) continue;
          const mm = toMm(this.finite(cmd[key], `Hole ${key}`), cmd.unit);
          if (mm <= 0) throw new CadError(`Hole ${key} must be greater than 0 mm.`);
          size[key] = mm;
        }
        if (size.diameter !== undefined && size.radius !== undefined && Math.abs(size.diameter - 2 * size.radius) > 1e-6) {
          throw new CadError('Diameter and radius are inconsistent.');
        }
        const diameter = size.diameter ?? (size.radius !== undefined ? size.radius * 2 : undefined);
        if (diameter === undefined) throw new CadError('Please specify the hole diameter.');
        const offset: Vec3 = { x: 0, y: 0, z: 0 };
        for (const k of ['x', 'y', 'z'] as const) {
          if (cmd[k] !== undefined && k !== axis) offset[k] = toMm(this.finite(cmd[k], `Offset ${k.toUpperCase()}`), cmd.unit);
        }
        const hole: Hole = { diameter, axis, offset };
        const problem = holeProblem(before, hole, before.holes);
        if (problem) throw new CadError(problem);
        const after: CadObject = { ...before, holes: [...before.holes, hole] };
        const [u, v] = (['x', 'y', 'z'] as const).filter((k) => k !== axis);
        return this.makeOp('modify', meta, 'Drill through-hole',
          `Drill ⌀${fmt(diameter)} mm hole through "${before.name}" along ${axis.toUpperCase()}`, before, after, [
            { label: 'Hole diameter', from: null, to: fmtMm(diameter) },
            { label: 'Hole direction', from: null, to: `along ${axis.toUpperCase()}, through (${fmtMm(holeLength(before, axis))})` },
            { label: 'Offset from centre', from: null, to: `${u.toUpperCase()} ${fmt(offset[u])}, ${v.toUpperCase()} ${fmt(offset[v])} mm` },
            { label: 'Volume', from: `${fmt(volume(before)!)} mm³`, to: `${fmt(volume(after)!)} mm³` },
          ]);
      }

      case 'finish': {
        const before = this.resolve(cmd.target);
        if (cmd.bevel === undefined && cmd.smooth === undefined) throw new CadError('Say how round the edges should be (e.g. 3 mm) or how smooth (level 1–3).');
        const after: CadObject = { ...before };
        const changes: Change[] = [];
        if (cmd.bevel !== undefined) {
          const bevel = toMm(this.finite(cmd.bevel, 'Edge rounding'), cmd.unit);
          if (bevel < 0) throw new CadError('Edge rounding cannot be negative.');
          if (bevel > MAX_BEVEL_MM) throw new CadError(`Edge rounding is limited to ${MAX_BEVEL_MM} mm.`);
          const smallest = Math.min(...Object.values(before.dimensions).filter((v): v is number => typeof v === 'number'));
          if (bevel > 0 && bevel * 2 >= smallest) throw new CadError(`${fmtMm(bevel)} rounding is too big for "${before.name}" (its smallest size is ${fmtMm(smallest)}).`);
          after.bevel = bevel || undefined;
          changes.push({ label: 'Rounded edges', from: before.bevel ? fmtMm(before.bevel) : 'none', to: bevel ? fmtMm(bevel) : 'none' });
        }
        if (cmd.smooth !== undefined) {
          const smooth = Math.round(this.finite(cmd.smooth, 'Smoothing'));
          if (smooth < 0 || smooth > MAX_SMOOTH) throw new CadError(`Smoothing level must be 0 to ${MAX_SMOOTH}.`);
          after.smooth = smooth || undefined;
          changes.push({ label: 'Smoothing', from: String(before.smooth ?? 0), to: String(smooth) });
        }
        if ((after.bevel ?? 0) === (before.bevel ?? 0) && (after.smooth ?? 0) === (before.smooth ?? 0)) throw new CadError(`"${before.name}" already has that finish.`);
        return this.makeOp('modify', meta, 'Finish', `Finish "${before.name}": ${changes.map((c) => `${c.label.toLowerCase()} ${c.from} → ${c.to}`).join(', ')} (built by Blender)`,
          before, after, changes);
      }

      case 'remove_holes': {
        const before = this.resolve(cmd.target);
        if (before.holes.length === 0) throw new CadError(`"${before.name}" has no holes.`);
        return this.makeOp('modify', meta, 'Remove holes', `Remove ${before.holes.length} hole(s) from "${before.name}"`,
          before, { ...before, holes: [] }, [{ label: 'Holes', from: String(before.holes.length), to: '0' }]);
      }

      case 'rotate': {
        const axis = String(cmd.axis ?? '').trim().toLowerCase();
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new CadError('Rotation axis must be X, Y or Z.');
        const angle = this.finite(cmd.angle, 'Angle');
        const group = this.groupMembers(cmd.target);
        if (group) {
          // Rotate a whole design as one rigid body about the centre of its bounding box.
          if (!(angle % 360)) throw new CadError(`"${group[0].group}" already has that rotation.`);
          const b = this.bounds(group);
          const pivot = new THREE.Vector3((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
          const turn = new THREE.Quaternion().setFromAxisAngle(
            new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0), (angle * Math.PI) / 180);
          const r3 = (v: number) => (Math.round(v * 1000) / 1000) || 0;
          const deg = (rad: number) => r3((rad * 180) / Math.PI);
          const items = group.map((o) => {
            const p = new THREE.Vector3(o.position.x, o.position.y, o.position.z).sub(pivot).applyQuaternion(turn).add(pivot);
            const own = new THREE.Quaternion().setFromEuler(new THREE.Euler(
              (o.rotation.x * Math.PI) / 180, (o.rotation.y * Math.PI) / 180, (o.rotation.z * Math.PI) / 180, 'XYZ'));
            const e = new THREE.Euler().setFromQuaternion(turn.clone().multiply(own), 'XYZ');
            return { before: o, after: { ...o, position: { x: r3(p.x), y: r3(p.y), z: r3(p.z) }, rotation: { x: deg(e.x), y: deg(e.y), z: deg(e.z) } } };
          });
          const op = this.makeOp('rotate', meta, `Rotate design (${group.length} parts)`,
            `Rotate "${group[0].group}" by ${fmt(angle)}° about ${axis.toUpperCase()}, around its centre`, null, null,
            [{ label: `Turn about ${axis.toUpperCase()}`, from: '0°', to: `${fmt(angle)}°, all ${group.length} parts together` }]);
          op.items = items;
          op.targetName = group[0].group!;
          return op;
        }
        const before = this.resolve(cmd.target);
        const relative = cmd.relative ?? true;
        const next = ((relative ? before.rotation[axis] + angle : angle) % 360) || 0; // || 0 normalises -0
        if (next === before.rotation[axis]) throw new CadError(`"${before.name}" already has that rotation.`);
        const rotation = { ...before.rotation, [axis]: next };
        const label = axis.toUpperCase();
        return this.makeOp('rotate', meta, `Rotate about ${label}`,
          `Rotate "${before.name}" about ${label}: ${fmt(before.rotation[axis])}° → ${fmt(next)}°`,
          before, { ...before, rotation },
          [{ label: `Rotation ${label}`, from: `${fmt(before.rotation[axis])}°`, to: `${fmt(next)}°` }]);
      }

      case 'duplicate': {
        if (cmd.targets?.length || (this.impliesSelection(cmd.target) && this.selection().length > 1)) {
          const picked = this.targetsOf(cmd);
          const g = picked[0].group;
          const wholeGroup = g && picked.every((o) => o.group === g) && picked.length === this.objects.filter((o) => o.group === g).length;
          if (wholeGroup) return this.build({ type: 'duplicate', target: g, name: cmd.name }, meta);
          if (picked.length === 1) return this.build({ type: 'duplicate', target: picked[0].id, name: cmd.name }, meta);
          // Loose copies of several objects: same sizes and finishes, placed beside the originals, not grouped.
          const dx = this.bounds(picked).size.x + 10;
          const taken = new Set(this.objects.map((o) => o.name.toLowerCase()));
          const copies: CadObject[] = picked.map((o, i) => {
            let name = `${o.name} copy`;
            for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${o.name} copy ${n}`;
            taken.add(name.toLowerCase());
            const { group: _group, ...rest } = structuredClone(o);
            return { ...rest, id: `obj_${this.nextObject + i}`, name, position: { ...o.position, x: o.position.x + dx } };
          });
          const op = this.makeOp('create', meta, `Duplicate ${copies.length} objects`,
            `Duplicate ${copies.length} objects, ${fmt(dx)} mm to the right`, null, null,
            [{ label: 'Copies', from: null, to: copies.map((o) => o.name).join(', ') }]);
          op.items = copies.map((o) => ({ before: null, after: o }));
          op.targetName = `${copies.length} objects`;
          return op;
        }
        const group = this.groupMembers(cmd.target);
        if (group) {
          // Copy a whole design: new ids, a new unique name, placed beside the original.
          const old = group[0].group!;
          const name = cmd.name?.trim() || this.uniqueGroupName(`${old} copy`);
          if (this.objects.some((o) => o.group?.toLowerCase() === name.toLowerCase())) {
            throw new CadError(`A design named "${name}" already exists. Names must be unique.`);
          }
          this.assertNameFree(name);
          const dx = this.bounds(group).size.x + 10;
          const copies: CadObject[] = group.map((o, i) => {
            const partName = o.name.toLowerCase().startsWith(`${old.toLowerCase()} `) ? `${name}${o.name.slice(old.length)}` : `${name} ${o.name}`;
            this.assertNameFree(partName);
            return { ...structuredClone(o), id: `obj_${this.nextObject + i}`, name: partName, group: name, position: { ...o.position, x: o.position.x + dx } };
          });
          const op = this.makeOp('create', meta, `Duplicate design (${copies.length} parts)`,
            `Duplicate "${old}" as "${name}": ${copies.length} parts, ${fmt(dx)} mm to the right`, null, null,
            [{ label: 'Copy', from: null, to: `"${name}" — ${copies.length} parts, shifted X +${fmt(dx)} mm` }]);
          op.items = copies.map((o) => ({ before: null, after: o }));
          op.targetName = name;
          return op;
        }
        const src = this.resolve(cmd.target);
        const name = cmd.name?.trim() || this.uniqueName(`${src.name} copy`);
        this.assertNameFree(name);
        const copy: CadObject = {
          ...structuredClone(src),
          id: `obj_${this.nextObject}`,
          name,
          position: { ...src.position, x: src.position.x + aabbHalf(src).x * 2 + 10 },
        };
        return this.newObjectOp(meta, copy, 'Duplicate as');
      }

      case 'delete': {
        if (cmd.targets?.length || (this.impliesSelection(cmd.target) && this.selection().length > 1)) {
          const parts = this.targetsOf(cmd);
          if (parts.length > 1) {
            const g = parts[0].group;
            const total = (name: string) => this.objects.filter((o) => o.group === name).length;
            // Exactly one whole design: the same proposal as deleting it by name.
            if (g && parts.every((o) => o.group === g) && parts.length === total(g)) return this.build({ type: 'delete', target: g }, meta);
            const changes: Change[] = [{ label: 'Objects', from: parts.map((o) => o.name).join(', '), to: null }];
            const groups = [...new Set(parts.map((o) => o.group).filter((x): x is string => !!x))];
            if (groups.length) {
              changes.push({
                label: 'Groups affected',
                from: groups.map((name) => `${name} (${parts.filter((o) => o.group === name).length} of ${total(name)} parts)`).join(', '),
                to: null,
              });
            }
            const op = this.makeOp('delete', meta, `Delete ${parts.length} objects`, `Delete ${parts.length} selected objects`, null, null, changes);
            op.items = parts.map((o) => ({ before: o, after: null }));
            op.targetName = `${parts.length} objects`;
            return op;
          }
          return this.build({ type: 'delete', target: parts[0].id }, meta);
        }
        const members = this.groupMembers(cmd.target);
        if (members) {
          const op = this.makeOp('delete', meta, `Delete design (${members.length} parts)`, `Delete "${members[0].group}" (${members.length} parts)`,
            null, null, [{ label: 'Parts', from: members.map((o) => o.name).join(', '), to: null }]);
          op.items = members.map((o) => ({ before: o, after: null }));
          op.targetName = members[0].group!;
          return op;
        }
        const before = this.resolve(cmd.target);
        return this.makeOp('delete', meta, 'Delete object', `Delete "${before.name}"`, before, null,
          [{ label: 'Object', from: `${before.shape} — ${dimsText(before.shape, before.dimensions)}`, to: null }]);
      }

      case 'reset': {
        if (this.objects.length === 0) throw new CadError('The scene is already empty.');
        return this.makeOp('reset', meta, 'Reset scene', `Delete all ${this.objects.length} object(s)`, null, null,
          [{ label: 'Objects', from: this.objects.map((o) => o.name).join(', '), to: null }]);
      }

      default:
        throw new CadError('Unsupported command.');
    }
  }

  // ---------- commit ----------

  private pushUndo(label: string) {
    this.undoStack.push({ snapshot: this.snapshot(), label });
    this.redoStack = [];
  }

  private apply(op: PendingOperation) {
    this.pushUndo(op.interpreted);
    if (op.kind === 'reset') {
      this.objects = [];
      this.selectedId = null;
    } else if (op.items) {
      for (const { before, after } of op.items) {
        if (!after) this.objects = this.objects.filter((o) => o.id !== before!.id);
        else if (!before) this.objects = [...this.objects, structuredClone(after)];
        else this.objects = this.objects.map((o) => (o.id === before.id ? structuredClone(after) : o));
      }
      if (!this.objects.some((o) => o.id === this.selectedId)) this.selectedId = null;
    } else if (op.kind === 'delete') {
      this.objects = this.objects.filter((o) => o.id !== op.targetId);
      if (this.selectedId === op.targetId) this.selectedId = null;
    } else if (op.kind === 'create') {
      // A blended model replaces the parts it was made from (one undo step restores them).
      const { replaces, ...created } = structuredClone(op.after!);
      this.objects = [...this.objects.filter((o) => !replaces?.includes(o.id)), created];
      this.selectedId = op.after!.id;
    } else {
      this.objects = this.objects.map((o) => (o.id === op.targetId ? structuredClone(op.after!) : o));
    }
    this.revision++;
    this.lastConfirmedOpId = op.id;
  }

  // ---------- public command API ----------

  execute(cmd: Command, meta: CommandMeta): CommandResult {
    const text = meta.typedText ?? meta.relayedText ?? `${cmd.type} command`;
    try {
      if (cmd.type === 'select') {
        const current = this.selection();
        const members = cmd.target === null ? null : this.groupMembers(cmd.target);
        let message: string;
        if (cmd.targets) {
          // Box selection: an explicit list of object ids (unknown ids are ignored, not guessed).
          const ids = this.objects.filter((o) => cmd.targets!.includes(o.id)).map((o) => o.id);
          this.selectedIds = cmd.add ? [...current.filter((id) => !ids.includes(id)), ...ids] : ids;
          message = ids.length ? `Selected ${ids.length} object${ids.length === 1 ? '' : 's'}.` : 'Nothing inside the box.';
        } else if (cmd.target === null) {
          this.selectedIds = [];
          message = 'Selection cleared.';
        } else if (!members && /^(all|everything|all\s+(the\s+)?(objects|parts|shapes|models)|every\s+object)$/i.test(cmd.target.trim())
          && !this.objects.some((o) => o.name.toLowerCase() === cmd.target!.trim().toLowerCase())) {
          this.selectedIds = this.objects.map((o) => o.id);
          message = this.selectedIds.length ? `Selected all ${this.selectedIds.length} object${this.selectedIds.length === 1 ? '' : 's'}.` : 'There is nothing to select yet.';
        } else if (members) {
          // A design name selects every part of it.
          const ids = members.map((o) => o.id);
          this.selectedIds = cmd.add ? [...current.filter((id) => !ids.includes(id)), ...ids] : ids;
          message = `Selected "${members[0].group}" (${members.length} parts).`;
        } else {
          const target = this.resolve(cmd.target);
          if (!cmd.add) this.selectedIds = [target.id];
          else if (current.includes(target.id)) this.selectedIds = current.filter((id) => id !== target.id);
          else this.selectedIds = [...current, target.id];
          message = cmd.add && !this.selectedIds.includes(target.id) ? `Removed "${target.name}" from the selection.` : `Selected "${target.name}".`;
        }
        this.selectedId = this.selectedIds.at(-1) ?? null;
        this.publish();
        return this.result(true, 'none', message);
      }

      // Grouping only changes labels, never geometry, so it applies at once (and is undoable), like rename.
      if (cmd.type === 'group' || cmd.type === 'ungroup' || (cmd.type === 'rename' && this.groupMembers(cmd.target))) {
        if (this.pending) throw new CadError('Confirm or cancel the pending operation first.');
        const byId = (ids: string[]) => this.objects.filter((o) => ids.includes(o.id));
        let label: string;
        let apply: (o: CadObject) => CadObject;
        let ids: string[];
        if (cmd.type === 'group') {
          const picked = cmd.targets?.length
            ? cmd.targets.flatMap((t) => this.groupMembers(t) ?? [this.resolve(t)])
            : byId(this.selection());
          const targets = [...new Map(picked.map((o) => [o.id, o])).values()];
          const wanted = String(cmd.name ?? '').trim();
          const existing = wanted ? this.objects.find((o) => o.group?.toLowerCase() === wanted.toLowerCase())?.group : undefined;
          if (targets.length < (existing ? 1 : 2)) {
            throw new CadError('Select at least two objects to group (shift-click adds to the selection), or name the objects.');
          }
          if (wanted && !existing) this.assertNameFree(wanted);
          const name = existing ?? (wanted || this.uniqueGroupName('group'));
          const moved = targets.filter((o) => o.group && o.group !== name).length;
          if (targets.every((o) => o.group === name)) throw new CadError(`Those objects are already in "${name}".`);
          ids = targets.map((o) => o.id);
          apply = (o) => ({ ...o, group: name });
          label = `${existing ? 'Add' : 'Group'} ${targets.length} object${targets.length === 1 ? '' : 's'} ${existing ? 'to' : 'as'} "${name}"`
            + (moved ? ` (${moved} moved out of another group)` : '');
          this.selectedIds = [...new Set([...this.objects.filter((o) => o.group === name).map((o) => o.id), ...ids])];
        } else if (cmd.type === 'ungroup') {
          let members = this.groupMembers(cmd.target);
          if (!members && !String(cmd.target ?? '').trim()) {
            // No name given: the group the current selection belongs to, if that is unambiguous.
            const groups = [...new Set(byId(this.selection()).map((o) => o.group).filter(Boolean))];
            if (groups.length !== 1) throw new CadError('Please say which group to ungroup.');
            members = this.objects.filter((o) => o.group === groups[0]);
          }
          if (members) {
            ids = members.map((o) => o.id);
            label = `Ungroup "${members[0].group}" (${members.length} part${members.length === 1 ? '' : 's'})`;
          } else {
            const obj = this.resolve(cmd.target);
            if (!obj.group) throw new CadError(`"${obj.name}" is not in a group.`);
            ids = [obj.id];
            label = `Remove "${obj.name}" from "${obj.group}"`;
          }
          apply = ({ group: _dropped, ...rest }) => rest;
          this.selectedIds = ids;
        } else {
          const members = this.groupMembers(cmd.target)!;
          const old = members[0].group!;
          const name = String(cmd.name ?? '').trim();
          if (!name) throw new CadError('Please specify the new name.');
          if (name === old) throw new CadError(`The design is already named "${name}".`);
          if (this.objects.some((o) => o.group?.toLowerCase() === name.toLowerCase() && o.group !== old)) {
            throw new CadError(`A design named "${name}" already exists. Names must be unique.`);
          }
          this.assertNameFree(name);
          ids = members.map((o) => o.id);
          // Parts named after the design ("desk top") follow the new name.
          const renamed = (o: CadObject) => (o.name.toLowerCase().startsWith(`${old.toLowerCase()} `) ? `${name}${o.name.slice(old.length)}` : o.name);
          for (const o of members) if (renamed(o) !== o.name) this.assertNameFree(renamed(o), o.id);
          apply = (o) => ({ ...o, group: name, name: renamed(o) });
          label = `Rename design "${old}" to "${name}"`;
          this.selectedIds = ids;
        }
        this.pushUndo(label);
        this.objects = this.objects.map((o) => (ids.includes(o.id) ? apply(o) : o));
        this.selectedId = this.selectedIds.at(-1) ?? null;
        this.revision++;
        this.log(meta, meta.typedText ?? meta.relayedText ?? label, 'committed', label);
        this.publish();
        return this.result(true, 'committed', `${label}. Nothing was moved.`);
      }

      // Appearance never changes geometry, so it applies at once and is undoable (one step for the whole selection).
      if (cmd.type === 'color' || cmd.type === 'material') {
        if (this.pending) throw new CadError('Confirm or cancel the pending operation first.');
        const targets = this.targetsOf(cmd);
        const who = targets.length === 1 ? `"${targets[0].name}"` : `${targets.length} objects`;
        let change: (o: CadObject) => CadObject;
        let label: string;
        let same: string;
        if (cmd.type === 'color') {
          const color = parseColor(String(cmd.color ?? ''));
          if (!color) throw new CadError(`Unsupported colour "${cmd.color}". Use a common colour name or #rrggbb.`);
          // An object with a material keeps it; its colour becomes the material's base colour.
          change = (o) => ({ ...o, color, ...(o.material ? { appearance: o.appearance ?? {} } : {}) });
          label = `Set colour of ${who} to ${color}`;
          same = targets.length === 1 ? `${who} is already that colour.` : 'Those objects are already that colour.';
        } else {
          const picked = cmd.material === undefined ? undefined : parseMaterial(String(cmd.material));
          if (picked === null) {
            throw new CadError(`Unsupported material "${cmd.material}". Try: ${MATERIAL_PRESETS.map((p) => p.label.toLowerCase()).join(', ')}, or default.`);
          }
          const color = cmd.color === undefined ? undefined : parseColor(String(cmd.color));
          if (color === null) throw new CadError(`Unsupported colour "${cmd.color}". Use a common colour name or #rrggbb.`);
          const { type: _t, target: _target, targets: _targets, material: _m, color: _c, reset, ...values } = cmd;
          const overrides = cleanAppearance(values);
          if (typeof overrides === 'string') throw new CadError(overrides);
          const adjusted = Object.keys(overrides);
          if (picked === undefined && color === undefined && !reset && adjusted.length === 0) {
            throw new CadError('Please say which material, or which setting (colour, roughness, metalness, opacity, texture) to change.');
          }
          change = (o) => {
            const next: CadObject = { ...o };
            if (picked === 'default') { delete next.material; delete next.appearance; }
            else if (picked) {
              // A material keeps the object's own colour (red metal stays red). Only an object still wearing the
              // default colour, or the stock colour of its previous material, takes the new material's colour.
              const worn = materialPreset(o.material);
              const own = o.color.toLowerCase();
              const hasOwn = own !== DEFAULT_COLOR.toLowerCase() && !(worn && own === worn.color.toLowerCase());
              next.material = picked;
              if (!hasOwn) next.color = materialPreset(picked)!.color;
              next.appearance = {};
            }
            const preset = materialPreset(next.material);
            if (reset) {
              if (preset) { next.color = preset.color; next.appearance = {}; } else delete next.appearance;
            }
            if (adjusted.length || color) {
              // First adjustment of an older object: its preset colour becomes its own colour, so nothing shifts.
              if (preset && !next.appearance) next.color = resolveLook(o).color;
              next.appearance = { ...(next.appearance ?? {}), ...overrides };
            }
            if (color) next.color = color;
            return next;
          };
          const presetLabel = picked === 'default' ? null : picked ? materialPreset(picked)!.label : null;
          const detail = [...(color ? [`colour ${color}`] : []), ...adjusted.map((k) => `${k.replace(/([A-Z])/g, ' $1').toLowerCase()} ${String(overrides[k as keyof typeof overrides])}`)].join(', ');
          label = picked === 'default' ? `Remove material from ${who}`
            : presetLabel ? `Set material of ${who} to ${presetLabel}${detail ? ` (${detail})` : ''}`
              : reset ? `Reset material of ${who}`
                : `Adjust appearance of ${who}: ${detail}`;
          same = picked === 'default' ? `${who} ${targets.length === 1 ? 'has' : 'have'} no material to remove.`
            : presetLabel && !detail ? `${who} ${targets.length === 1 ? 'is' : 'are'} already ${presetLabel.toLowerCase()}.`
              : `${who} already ${targets.length === 1 ? 'looks' : 'look'} like that.`;
        }
        const next = new Map(targets.map((o) => [o.id, change(o)]));
        if (targets.every((o) => JSON.stringify(o) === JSON.stringify(next.get(o.id)))) throw new CadError(same);
        this.pushUndo(label);
        this.objects = this.objects.map((o) => next.get(o.id) ?? o);
        this.revision++;
        this.log(meta, meta.typedText ?? meta.relayedText ?? label, 'committed', label);
        this.publish();
        return this.result(true, 'committed', `${label}.`);
      }

      if (cmd.type === 'rename') {
        if (this.pending) throw new CadError('Confirm or cancel the pending operation first.');
        const obj = this.resolve(cmd.target);
        const name = String(cmd.name ?? '').trim();
        if (!name) throw new CadError('Please specify the new name.');
        this.assertNameFree(name, obj.id);
        if (name === obj.name) throw new CadError(`The object is already named "${name}".`);
        const label = `Rename "${obj.name}" to "${name}"`;
        this.pushUndo(label);
        this.objects = this.objects.map((o) => (o.id === obj.id ? { ...obj, name } : o));
        this.revision++;
        this.log(meta, meta.typedText ?? meta.relayedText ?? label, 'committed', label);
        this.publish();
        return this.result(true, 'committed', `${label}.`);
      }

      const op = this.build(cmd, meta);
      if (cmd.type === 'duplicate' && op.items) this.nextObject += op.items.length;
      else if (cmd.type === 'create' || cmd.type === 'duplicate') this.nextObject++;
      if (cmd.type === 'table' || cmd.type === 'assembly' || cmd.type === 'path') this.nextObject += op.items!.length;

      // Designs made of parts include sizes the user did not state, so they always need confirmation.
      const immediate = !this.precisionMode && op.kind !== 'delete' && op.kind !== 'reset' && !(op.kind === 'create' && op.items)
        // A blended mesh replaces the original parts, so it waits for confirmation like a delete does.
        && !(op.kind === 'create' && op.after?.replaces?.length);
      if (this.pending) this.setHistoryStatus(this.pendingHistoryId, 'replaced', `Replaced by ${op.id}`);
      const replaced = this.pending !== null;
      const historyText = meta.typedText ?? meta.relayedText ?? op.interpreted;

      if (immediate) {
        this.pending = null;
        this.pendingHistoryId = null;
        this.apply(op);
        this.log(meta, historyText, 'committed', op.interpreted);
        this.publish();
        for (const w of op.warnings) this.emit({ type: 'notice', level: 'warn', message: w });
        return this.result(true, 'committed', `Applied (Rapid Mode): ${op.interpreted}. Say "undo" to revert.`, op);
      }

      this.pending = op;
      this.pendingHistoryId = this.log(meta, historyText, 'pending', op.interpreted);
      this.publish();
      for (const w of op.warnings) this.emit({ type: 'notice', level: 'warn', message: w });
      return this.result(true, 'pending',
        `${replaced ? 'Previous proposal discarded (not applied). ' : ''}Proposed, NOT yet applied: ${op.interpreted}. Awaiting confirmation.`,
        op);
    } catch (e) {
      if (e instanceof CadError || e instanceof UnitError) {
        return this.reject(meta, text, e.message);
      }
      throw e;
    }
  }

  confirm(meta: CommandMeta, operationId?: string, expectedRevision?: number): CommandResult {
    const text = meta.typedText ?? meta.relayedText ?? 'Confirm';
    const op = this.pending;
    if (!op) {
      const dup = operationId && operationId === this.lastConfirmedOpId;
      return this.reject(meta, text, dup
        ? 'That operation was already confirmed. It has not been applied twice.'
        : 'There is no pending operation to confirm.');
    }
    if (operationId && operationId !== op.id) {
      return this.reject(meta, text,
        `Stale confirmation: ${operationId} is no longer pending (current proposal is ${op.id}). Nothing was applied.`);
    }
    if (op.baseRevision !== this.revision || (expectedRevision !== undefined && expectedRevision !== this.revision)) {
      this.setHistoryStatus(this.pendingHistoryId, 'cancelled', 'Stale — scene changed');
      this.pending = null;
      this.pendingHistoryId = null;
      return this.reject(meta, text, 'Stale confirmation: the scene changed since this was proposed. Nothing was applied.');
    }
    this.apply(op);
    this.setHistoryStatus(this.pendingHistoryId, 'committed');
    this.pending = null;
    this.pendingHistoryId = null;
    this.publish();
    return this.result(true, 'committed', `Confirmed and applied: ${op.interpreted}.`, op);
  }

  cancel(meta: CommandMeta, operationId?: string): CommandResult {
    const text = meta.typedText ?? meta.relayedText ?? 'Cancel';
    const op = this.pending;
    if (!op) return this.reject(meta, text, 'There is no pending operation to cancel.');
    if (operationId && operationId !== op.id) {
      return this.reject(meta, text, `Stale cancellation: ${operationId} is no longer pending.`);
    }
    this.setHistoryStatus(this.pendingHistoryId, 'cancelled');
    this.pending = null;
    this.pendingHistoryId = null;
    this.publish();
    return this.result(true, 'none', `Cancelled: ${op.interpreted}. The model is unchanged.`, op);
  }

  undo(meta: CommandMeta): CommandResult {
    return this.timeTravel(meta, 'Undo', this.undoStack, this.redoStack);
  }

  redo(meta: CommandMeta): CommandResult {
    return this.timeTravel(meta, 'Redo', this.redoStack, this.undoStack);
  }

  private timeTravel(
    meta: CommandMeta, verb: 'Undo' | 'Redo',
    from: { snapshot: Snapshot; label: string }[], to: { snapshot: Snapshot; label: string }[],
  ): CommandResult {
    const text = meta.typedText ?? meta.relayedText ?? verb;
    if (this.pending) return this.reject(meta, text, 'Confirm or cancel the pending operation first.');
    const entry = from.pop();
    if (!entry) return this.reject(meta, text, `Nothing to ${verb.toLowerCase()}.`);
    to.push({ snapshot: this.snapshot(), label: entry.label });
    this.objects = entry.snapshot.objects;
    this.selectedId = entry.snapshot.selectedId;
    this.revision++;
    const message = `${verb === 'Undo' ? 'Undid' : 'Redid'}: ${entry.label}.`;
    this.log(meta, text, 'committed', message);
    this.publish();
    return this.result(true, 'committed', message);
  }

  setPrecisionMode(on: boolean) {
    this.precisionMode = on;
    this.publish();
  }

  /** Human-readable scene description (used by describe_scene and voicecad_status). */
  describe(): string {
    if (this.objects.length === 0) return 'The scene is empty.';
    return this.objects
      .map((o) => `• ${o.name} [${o.id}]${o.group ? ` (part of "${o.group}")` : ''} — ${o.shape}, ${dimsText(o.shape, o.dimensions)}; centre ${posText(o.position)}; `
        + `rotation X ${fmt(o.rotation.x)}° Y ${fmt(o.rotation.y)}° Z ${fmt(o.rotation.z)}°; colour ${o.color}`
        + (o.holes.length ? `; ${o.holes.length} through-hole(s): ${o.holes.map((h) => `⌀${fmt(h.diameter)} mm along ${h.axis.toUpperCase()}`).join(', ')}` : '')
        + (o.material ? `; material ${o.material}` : '')
        + (o.bevel ? `; edges rounded ${fmtMm(o.bevel)}` : '')
        + (o.smooth ? `; smoothing level ${o.smooth}` : '')
        + (o.id === this.selectedId ? ' (selected)' : ''))
      .join('\n');
  }
}
