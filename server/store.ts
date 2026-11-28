// Authoritative scene store + command engine.
// Every mutation — voice (MCP), typed text or manual UI — goes through execute()/confirm().
import { shapeDef } from '../shared/shapes';
import { DEFAULT_COLOR, parseColor } from '../shared/colors';
import { DIM_KEYS, aabbHalf, boxesOverlap, extents, holeLength, holeProblem, volume } from '../shared/geometry';
import type {
  Axis, BlenderStatus, CadObject, Change, Command, CommandMeta, CommandResult, DimKey, Dimensions, HistoryEntry, Hole,
  LengthInput, McpStatus, PendingOperation, SceneState, Shape, Vec3,
} from '../shared/types';
import { SHAPES } from '../shared/types';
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
const BLENDER_ALIVE_MS = 4000;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const COUNT_WORDS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
const list = (items: string[]) =>
  items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
const dimsText = (shape: Shape, d: Dimensions) =>
  DIM_KEYS[shape].map((k) => `${k} ${fmtMm(d[k]!)}`).join(', ');
const posText = (p: Vec3) => `X ${fmt(p.x)}, Y ${fmt(p.y)}, Z ${fmt(p.z)} mm`;

export class SceneStore {
  private objects: CadObject[] = [];
  private selectedId: string | null = null;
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
  private listeners = new Set<(e: StoreEvent) => void>();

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

  getState(): SceneState {
    return structuredClone({
      revision: this.revision,
      objects: this.objects,
      selectedId: this.selectedId,
      pending: this.pending,
      precisionMode: this.precisionMode,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack.at(-1)?.label ?? null,
      redoLabel: this.redoStack.at(-1)?.label ?? null,
      history: this.history,
      mcp: this.mcpStatus(),
      blender: this.blenderStatus(),
    });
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
    const deleting = (id: string) => p?.kind === 'reset' || (p?.kind === 'delete' && p.targetId === id);
    return structuredClone({
      key: `${this.revision}:${p?.id ?? '-'}`,
      revision: this.revision,
      units: 'mm',
      objects: this.objects.map((o) => ({ ...o, pendingDelete: deleting(o.id) })),
      preview: p && p.kind !== 'delete' && p.kind !== 'reset' ? p.after : null,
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
    return this.makeOp('create', meta, `${verb} ${obj.shape}`,
      `${verb} ${obj.shape} "${obj.name}": ${dimsText(obj.shape, obj.dimensions)}`, null, obj, changes);
  }

  private build(cmd: Command, meta: CommandMeta): PendingOperation {
    switch (cmd.type) {
      case 'create': {
        const shape = String(cmd.shape ?? '').trim().toLowerCase() as Shape;
        if (!SHAPES.includes(shape)) {
          throw new CadError(`Unsupported shape "${cmd.shape}". Supported shapes: ${SHAPES.join(', ')}.`);
        }
        const dimensions = this.resolveDims(shape, cmd);
        const name = cmd.name?.trim() || this.uniqueName(`${cap(shape)} ${this.nextObject}`);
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
        };
        return this.newObjectOp(meta, obj, 'Create');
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

      case 'move':
      case 'place_on_top': {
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

      case 'remove_holes': {
        const before = this.resolve(cmd.target);
        if (before.holes.length === 0) throw new CadError(`"${before.name}" has no holes.`);
        return this.makeOp('modify', meta, 'Remove holes', `Remove ${before.holes.length} hole(s) from "${before.name}"`,
          before, { ...before, holes: [] }, [{ label: 'Holes', from: String(before.holes.length), to: '0' }]);
      }

      case 'rotate': {
        const before = this.resolve(cmd.target);
        const axis = String(cmd.axis ?? '').trim().toLowerCase();
        if (axis !== 'x' && axis !== 'y' && axis !== 'z') throw new CadError('Rotation axis must be X, Y or Z.');
        const angle = this.finite(cmd.angle, 'Angle');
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
    } else if (op.kind === 'delete') {
      this.objects = this.objects.filter((o) => o.id !== op.targetId);
      if (this.selectedId === op.targetId) this.selectedId = null;
    } else if (op.kind === 'create') {
      this.objects = [...this.objects, structuredClone(op.after!)];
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
        const target = cmd.target === null ? null : this.resolve(cmd.target);
        this.selectedId = target?.id ?? null;
        this.publish();
        return this.result(true, 'none', target ? `Selected "${target.name}".` : 'Selection cleared.');
      }

      if (cmd.type === 'color' || cmd.type === 'rename') {
        if (this.pending) throw new CadError('Confirm or cancel the pending operation first.');
        const obj = this.resolve(cmd.target);
        let next: CadObject;
        let label: string;
        if (cmd.type === 'color') {
          const color = parseColor(String(cmd.color ?? ''));
          if (!color) throw new CadError(`Unsupported colour "${cmd.color}". Use a common colour name or #rrggbb.`);
          if (color === obj.color) throw new CadError(`"${obj.name}" is already that colour.`);
          next = { ...obj, color };
          label = `Set colour of "${obj.name}" to ${color}`;
        } else {
          const name = String(cmd.name ?? '').trim();
          if (!name) throw new CadError('Please specify the new name.');
          this.assertNameFree(name, obj.id);
          if (name === obj.name) throw new CadError(`The object is already named "${name}".`);
          next = { ...obj, name };
          label = `Rename "${obj.name}" to "${name}"`;
        }
        this.pushUndo(label);
        this.objects = this.objects.map((o) => (o.id === obj.id ? next : o));
        this.revision++;
        this.log(meta, meta.typedText ?? meta.relayedText ?? label, 'committed', label);
        this.publish();
        return this.result(true, 'committed', `${label}.`);
      }

      const op = this.build(cmd, meta);
      if (cmd.type === 'create' || cmd.type === 'duplicate') this.nextObject++;

      const immediate = !this.precisionMode && op.kind !== 'delete' && op.kind !== 'reset';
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
      .map((o) => `• ${o.name} [${o.id}] — ${o.shape}, ${dimsText(o.shape, o.dimensions)}; centre ${posText(o.position)}; `
        + `rotation X ${fmt(o.rotation.x)}° Y ${fmt(o.rotation.y)}° Z ${fmt(o.rotation.z)}°; colour ${o.color}`
        + (o.holes.length ? `; ${o.holes.length} through-hole(s): ${o.holes.map((h) => `⌀${fmt(h.diameter)} mm along ${h.axis.toUpperCase()}`).join(', ')}` : '')
        + (o.id === this.selectedId ? ' (selected)' : ''))
      .join('\n');
  }
}
