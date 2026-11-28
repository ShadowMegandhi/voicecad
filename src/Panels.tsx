import {
  AlertTriangle, ArrowRight, Ban, Box, Check, ChevronDown, ChevronRight, Circle, CircleDot, Clock, Cone, Copy, Cylinder, Egg, Folder, Group, Hexagon, Info, Package, Pill, Plus, Pyramid, Replace, ShieldCheck, Smile, Sparkles, Sunrise, Trash2, TriangleRight, Ungroup, X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { DIM_KEYS, aabbHalf, surfaceArea, volume } from '../shared/geometry';
import { deletingIdsOf, ghostsOf } from '../shared/pending';
import type { CadObject, Change, Command, CommandSource, HistoryEntry, SceneState, Shape } from '../shared/types';
import { SHAPE_DEFS } from '../shared/shapes';
import { MATERIALS, SHAPES } from '../shared/types';
import { MATERIAL_LOOK, needsBlenderMesh } from '../shared/finish';
import { fmt } from '../shared/units';
import { api } from './api';

export const SHAPE_ICON: Record<Shape, typeof Box> = {
  box: Box, cylinder: Cylinder, sphere: Circle, cone: Cone, pyramid: Pyramid, wedge: TriangleRight, ellipsoid: Egg,
  hemisphere: Sunrise, capsule: Pill, prism: Hexagon, monkey: Smile, import: Package,
};
const STATUS_ICON: Record<HistoryEntry['status'], typeof Box> = {
  committed: Check, pending: Clock, cancelled: Ban, replaced: Replace, rejected: AlertTriangle, info: Info,
};
/** Real commands from DEMO.md, in the typed grammar the parser accepts. */
const EXAMPLES = [
  'create a box named base plate, 80 mm wide, 50 mm deep and 10 mm tall',
  'create a cylinder named mounting boss, 20 mm in diameter and 30 mm tall',
  'create a box 100 by 50 by 20 mm',
];
const SOURCE_LABEL: Record<CommandSource, string> = { mcp: 'VoiceOS · MCP', text: 'Typed text', manual: 'Manual' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- Left sidebar ----------

export function ObjectTree({ state, onAdd, onExample }: { state: SceneState; onAdd: (s: Shape) => void; onExample: (text: string) => void }) {
  const { objects, selectedId, pending } = state;
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [menu]);
  const deletingIds = deletingIdsOf(pending, objects);
  const creating = pending?.kind === 'create' ? ghostsOf(pending) : [];
  const selected = new Set(state.selectedIds ?? (selectedId ? [selectedId] : []));
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [naming, setNaming] = useState<string | null>(null);
  // Shift / Cmd / Ctrl-click adds to (or removes from) the selection.
  const pick = (e: React.MouseEvent, target: string) => void api.select(target, e.shiftKey || e.metaKey || e.ctrlKey);
  const toggle = (g: string) => setCollapsed((c) => { const n = new Set(c); if (!n.delete(g)) n.add(g); return n; });
  const makeGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api.command({ type: 'group', name: naming?.trim() || undefined });
    if (r.ok) setNaming(null);
  };
  const row = (o: CadObject, child: boolean) => {
    const Icon = SHAPE_ICON[o.shape];
    const deleting = deletingIds.has(o.id);
    return (
      <button
        key={o.id}
        className={`row${child ? ' child' : ''}${selected.has(o.id) ? ' selected' : ''}${deleting ? ' deleting' : ''}`}
        onClick={(e) => pick(e, o.id)}
        aria-pressed={selected.has(o.id)}
      >
        <Icon size={14} style={{ color: o.color }} />
        <span className="name">{o.name}</span>
        <span className="meta">{deleting ? 'delete?' : o.shape}</span>
      </button>
    );
  };
  const seenGroups = new Set<string>();
  return (
    <section className="panel grow">
      <h2>
        Objects <span className="count">{objects.length}</span>
        <button
          className="icon-btn" disabled={selected.size < 2} aria-label="Group the selected objects"
          title={selected.size < 2 ? 'Select two or more objects to group them (shift-click adds to the selection)' : 'Group the selected objects (Ctrl/Cmd+G)'}
          onClick={() => setNaming('')}
        >
          <Group size={14} />
        </button>
        <span className="menu-wrap" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" aria-label="Add shape" title="Add shape" onClick={() => setMenu(!menu)}><Plus size={14} /></button>
          {menu && (
            <div className="menu">
              {SHAPES.filter((sh) => sh !== 'import').map((sh) => {
                const Icon = SHAPE_ICON[sh];
                return <button key={sh} onClick={() => { onAdd(sh); setMenu(false); }}><Icon size={14} /> {cap(sh)}</button>;
              })}
            </div>
          )}
        </span>
      </h2>
      <div className="list">
        {objects.length === 0 && !pending && (
          <>
            <p className="empty">No objects yet. Speak a create command through VoiceOS, type one below the model, or use Add.</p>
            <div className="examples">
              <span>Try typing</span>
              {EXAMPLES.map((ex) => <button key={ex} className="example" onClick={() => onExample(ex)}>{ex}</button>)}
            </div>
          </>
        )}
        {naming !== null && (
          <form className="group-form" onSubmit={makeGroup}>
            <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} placeholder={`Name for ${selected.size} objects`} aria-label="Group name" />
            <button className="btn" type="submit">Group</button>
            <button className="icon-btn" type="button" aria-label="Cancel grouping" onClick={() => setNaming(null)}><X size={13} /></button>
          </form>
        )}
        {objects.map((o) => {
          if (!o.group) return row(o, false);
          if (seenGroups.has(o.group)) return null;
          seenGroups.add(o.group);
          const g = o.group;
          const members = objects.filter((m) => m.group === g);
          const open = !collapsed.has(g);
          const whole = members.every((m) => selected.has(m.id));
          return (
            <div className="group" key={`group:${g}`}>
              <div className={`row group-row${whole ? ' selected' : ''}`}>
                <button className="icon-btn" type="button" aria-label={`${open ? 'Collapse' : 'Expand'} ${g}`} aria-expanded={open} onClick={() => toggle(g)}>
                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button className="group-name" type="button" onClick={(e) => pick(e, g)} title="Select the whole group">
                  <Folder size={14} /> <span className="name">{g}</span>
                </button>
                <span className="meta">{members.length} part{members.length === 1 ? '' : 's'}</span>
                <button className="icon-btn" type="button" aria-label={`Ungroup ${g}`} title="Ungroup: keep the parts where they are, remove the group" onClick={() => void api.command({ type: 'ungroup', target: g })}>
                  <Ungroup size={13} />
                </button>
              </div>
              {open && members.map((m) => row(m, true))}
            </div>
          );
        })}
        {creating.map((g) => {
          const Icon = SHAPE_ICON[g.shape];
          return (
            <div key={g.id} className="row ghost">
              <Icon size={14} />
              <span className="name">{g.name}</span>
              <span className="meta">pending</span>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export function History({ history }: { history: HistoryEntry[] }) {
  return (
    <section className="panel grow">
      <h2>Command history</h2>
      <div className="list">
        {history.length === 0 && <p className="empty">Commands appear here with their source and outcome.</p>}
        {[...history].reverse().map((h) => {
          const Icon = STATUS_ICON[h.status];
          return (
            <div key={h.id} className={`hist ${h.status}`} title={h.detail ?? ''}>
              <Icon size={13} aria-hidden />
              <div>
                <div className="hist-text">{h.text}</div>
                <div className="hist-meta">
                  {SOURCE_LABEL[h.source]} · <b>{h.status}</b>
                  {h.status === 'rejected' && h.detail ? ` — ${h.detail.split(' Try:')[0]}` : ''}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// ---------- PrecisionGuard ----------

export function GuardPanel({ state }: { state: SceneState }) {
  const { pending, history, precisionMode, revision } = state;
  const last = history.at(-1);
  const rejected = !pending && last?.status === 'rejected' ? last : null;

  return (
    <section className={`panel guard${pending ? ' active' : ''}${rejected ? ' rejected' : ''}`}>
      <h2>
        <ShieldCheck size={14} /> PrecisionGuard
        <span className={`pill ${precisionMode ? 'cyan' : 'amber'}`}>{precisionMode ? 'Precision Mode' : 'Rapid Mode'}</span>
      </h2>

      {!pending && !rejected && (
        <div
          className="guard-idle"
          title={precisionMode
            ? 'Every geometry change is previewed here and in the viewport before it is applied.'
            : 'Rapid Mode: valid non-destructive changes apply immediately (undo available). Deletions still need confirmation.'}
        >
          <Check size={13} />
          <span>No pending change</span>
          <span className="rev">rev {revision}</span>
        </div>
      )}

      {rejected && (
        <div className="guard-body">
          <div className="status bad"><AlertTriangle size={13} /> Rejected — model unchanged</div>
          <Field quote label={rejected.source === 'text' ? 'Typed command' : 'Received command'}>“{rejected.text}”</Field>
          <Field label="Reason">{rejected.detail}</Field>
          <p className="muted">Scene revision {revision} · nothing was applied</p>
        </div>
      )}

      {pending && (
        <div className="guard-body" key={pending.id}>
          <div className="status wait"><span className="pulse" /> Awaiting confirmation</div>
          <p className="muted">Proposed only. Nothing below has been applied to the model.</p>

          <div className="stage">1 · Command received</div>
          {pending.typedText && <Field quote label="Typed command (verbatim)">“{pending.typedText}”</Field>}
          {pending.relayedText && (
            <Field quote label="Received via VoiceOS (agent wording, not a verbatim transcript)">“{pending.relayedText}”</Field>
          )}
          <Field label="Interpreted as">{pending.interpreted}</Field>
          <p className="muted facts">
            {pending.action} · target “{pending.targetName}” · {SOURCE_LABEL[pending.source]} · units mm, degrees
          </p>

          <div className="stage">2 · Proposed change</div>
          <div className="chgs">
            {pending.changes.map((c) => <ChangeRow key={c.label} c={c} />)}
          </div>
          {pending.before && pending.kind !== 'delete' && (
            <p className="muted">Unlisted dimensions of “{pending.targetName}” are unchanged.</p>
          )}
          {pending.warnings.map((w) => (
            <div key={w} className="warn"><AlertTriangle size={12} /> {w}</div>
          ))}
          <p className="muted">
            {pending.kind === 'delete' || pending.kind === 'reset'
              ? 'Highlighted in red in the viewport. Nothing is removed until you confirm.'
              : 'Shown as a cyan ghost in the viewport. The committed model is untouched.'}
          </p>

          <p className="muted mono">{pending.id} · validated against revision {pending.baseRevision}</p>
          <div className="actions sticky">
            {/* preventDefault on mousedown: clicking here must not blur an inspector field, which would
                submit a new proposal and make this click confirm a stale id. */}
            <button className="btn primary" onMouseDown={(e) => e.preventDefault()} onClick={() => api.confirm(pending.id, pending.baseRevision)}>
              <Check size={14} /> Confirm
            </button>
            <button className="btn" onMouseDown={(e) => e.preventDefault()} onClick={() => api.cancel(pending.id)}>
              <X size={14} /> Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** "80 mm" → { n: 80, unit: "mm" }; anything else (lists, text) → null, and no delta is shown. */
const measure = (v: string | null) => {
  const m = v === null ? null : /^(-?\d+(?:\.\d+)?)\s*(mm³|mm²|mm|°)$/.exec(v.trim());
  return m ? { n: Number(m[1]), unit: m[2] } : null;
};

/** One proposed change: current → proposed, plus the difference when both are plain measurements. Display only. */
function ChangeRow({ c }: { c: Change }) {
  const from = measure(c.from);
  const to = measure(c.to);
  const delta = from && to && from.unit === to.unit ? to.n - from.n : null;
  return (
    <div className="chg">
      <span className="chg-label">{c.label}</span>
      <span className="chg-vals">
        {c.from !== null && <><span className="from">{c.from}</span><ArrowRight className="arrow" size={12} aria-label="changes to" /></>}
        <span className={`to${c.to === null ? ' removed' : ''}`}>{c.to ?? 'removed'}</span>
        {c.from === null && c.to !== null && <span className="tag">new</span>}
      </span>
      {delta !== null && delta !== 0 && (
        <span className="chg-delta">change: {delta > 0 ? '+' : '−'}{fmt(Math.abs(delta))} {to!.unit}</span>
      )}
    </div>
  );
}

function Field({ label, children, quote }: { label: string; children: React.ReactNode; quote?: boolean }) {
  return (
    <div className={`field${quote ? ' quote' : ''}`}>
      <label>{label}</label>
      <div>{children}</div>
    </div>
  );
}

// ---------- Inspector ----------

/**
 * Numeric input that submits through the validated command pipeline on Enter / blur.
 * `value` is the committed number; `proposed` is the number in the pending proposal, if this field is part
 * of one. The field shows the proposed number (marked pending) rather than snapping back to the committed one.
 */
function Num({ label, value, proposed, suffix, onCommit, rev }: {
  label: string; value: number; proposed?: number; suffix: string; rev?: number; onCommit: (v: number) => Promise<unknown> | void;
}) {
  const shown = proposed ?? value;
  const [text, setText] = useState(fmt(shown));
  // Also re-sync when the scene revision changes, so an unsent draft never outlives a commit or undo.
  useEffect(() => setText(fmt(shown)), [shown, rev]);
  const commit = () => {
    const v = Number(text);
    if (text.trim() === '' || v === shown) return setText(fmt(shown));
    // NaN / invalid values are rejected by the backend, which raises a pop-up; then restore the field.
    void Promise.resolve(onCommit(v)).then((r) => {
      if (r && typeof r === 'object' && 'ok' in r && !(r as { ok: boolean }).ok) setText(fmt(shown));
    });
  };
  return (
    <label className={`num${proposed !== undefined ? ' pending' : ''}`} title={proposed !== undefined ? `Proposed — committed value is ${fmt(value)}` : undefined}>
      <span>{label}</span>
      <input
        value={text}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setText(fmt(shown));
        }}
      />
      <i>{proposed !== undefined ? 'pending' : suffix}</i>
    </label>
  );
}

export function Inspector({ state }: { state: SceneState }) {
  const o = state.objects.find((x) => x.id === state.selectedId);
  const many = state.objects.filter((x) => (state.selectedIds ?? []).includes(x.id));
  if (many.length > 1) {
    return (
      <section className="panel grow inspector">
        <h2>Inspector</h2>
        <SelectionSpecs selected={many} all={state.objects} />
      </section>
    );
  }
  return (
    <section className="panel grow inspector">
      <h2>Inspector</h2>
      {!o ? <p className="empty">Select an object in the viewport or the object list to inspect and edit it.</p> : <ObjectSpecs o={o} pending={state.pending} rev={state.revision} blenderConnected={state.blender.connected} hasBlenderMesh={Boolean(state.blenderMeshes?.[o.id])} />}
    </section>
  );
}

/** Inspector for several selected objects: a whole group (rename, ungroup, duplicate, delete) or a loose selection (group). */
function SelectionSpecs({ selected, all }: { selected: CadObject[]; all: CadObject[] }) {
  const groups = [...new Set(selected.map((o) => o.group))];
  const group = groups.length === 1 && groups[0] && all.filter((o) => o.group === groups[0]).length === selected.length ? groups[0] : null;
  const [name, setName] = useState(group ?? '');
  useEffect(() => setName(group ?? ''), [group]);
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const o of selected) {
    const h = aabbHalf(o);
    for (const k of ['x', 'y', 'z'] as const) { min[k] = Math.min(min[k], o.position[k] - h[k]); max[k] = Math.max(max[k], o.position[k] + h[k]); }
  }
  const send = (command: Command) => void api.command(command);
  return (
    <div className="specs">
      <div className="spec-head">
        <Folder size={16} />
        {group ? (
          <input
            className="name-input" value={name} aria-label="Group name" onChange={(e) => setName(e.target.value)}
            onBlur={() => (name.trim() && name !== group ? send({ type: 'rename', target: group, name }) : setName(group))}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
        ) : <strong className="name-input">{selected.length} objects selected</strong>}
        <span className="meta">{group ? 'group' : 'selection'}</span>
      </div>
      <h3>Contents</h3>
      <p className="muted">{selected.map((o) => o.name).join(', ')}</p>
      <h3>Calculated</h3>
      <dl>
        <dt>Parts</dt><dd>{selected.length}</dd>
        <dt>Overall size</dt><dd>{fmt(max.x - min.x)} × {fmt(max.y - min.y)} × {fmt(max.z - min.z)} mm</dd>
        <dt>Centre</dt><dd>X {fmt((min.x + max.x) / 2)}, Y {fmt((min.y + max.y) / 2)}, Z {fmt((min.z + max.z) / 2)} mm</dd>
      </dl>
      {group ? (
        <>
          <div className="actions">
            <button className="btn" onClick={() => void api.blend(group)} title="Blender merges every part into one smooth, continuous mesh (needs Blender connected). You confirm the preview."><Sparkles size={13} /> Blend smooth</button>
            <button className="btn" onClick={() => send({ type: 'ungroup', target: group })}><Ungroup size={13} /> Ungroup</button>
            <button className="btn" onClick={() => send({ type: 'duplicate', target: group })}><Copy size={13} /> Duplicate</button>
            <button className="btn danger" onClick={() => send({ type: 'delete', target: group })}><Trash2 size={13} /> Delete</button>
          </div>
          <p className="muted">Moving, turning or resizing “{group}” changes every part together: try “move {group} to x 200”, “rotate {group} 90 degrees about y” or “make {group} 20% bigger”. Click a part in the list to edit it alone.</p>
        </>
      ) : (
        <>
          <form className="group-form" onSubmit={(e) => { e.preventDefault(); send({ type: 'group', name: name.trim() || undefined }); }}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Group name" aria-label="Group name" />
            <button className="btn" type="submit"><Group size={13} /> Group</button>
          </form>
          <p className="muted">Grouping keeps every object where it is and lets you move, turn, resize, duplicate or delete them together. It can be undone, and ungrouped at any time.</p>
        </>
      )}
    </div>
  );
}

function ObjectSpecs({ o, pending, rev, blenderConnected, hasBlenderMesh }: {
  o: CadObject; pending: SceneState['pending']; rev: number; blenderConnected: boolean; hasBlenderMesh: boolean;
}) {
  const [name, setName] = useState(o.name);
  useEffect(() => setName(o.name), [o.name]);
  const send = (command: Command) => api.command(command);

  // A proposal that targets this object. Further edits build on it instead of silently replacing it,
  // so changing width and then height before confirming proposes BOTH (the server still holds one proposal).
  const mine = pending && pending.targetId === o.id && pending.after ? pending : null;
  const dimProp = mine?.kind === 'modify' ? mine.after!.dimensions : null;
  const posProp = mine?.kind === 'move' ? mine.after!.position : null;
  const editDim = (k: (typeof DIM_KEYS)[Shape][number], val: number) => {
    const next: Record<string, number> = {};
    for (const kk of DIM_KEYS[o.shape]) if (dimProp && dimProp[kk] !== o.dimensions[kk]) next[kk] = dimProp[kk]!;
    next[k] = val;
    for (const kk of Object.keys(next)) if (next[kk] === o.dimensions[kk as typeof k]) delete next[kk];
    // Everything typed back to the committed values: that is a cancel, not an empty modify.
    if (Object.keys(next).length === 0) return mine ? api.cancel(mine.id) : undefined;
    return send({ type: 'modify', target: o.id, ...next });
  };
  const editPos = (k: 'x' | 'y' | 'z', val: number) => {
    const next = { ...(posProp ?? o.position), [k]: val };
    if (next.x === o.position.x && next.y === o.position.y && next.z === o.position.z) return mine ? api.cancel(mine.id) : undefined;
    return send({ type: 'move', target: o.id, ...next });
  };
  const Icon = SHAPE_ICON[o.shape];
  const v = volume(o);
  const area = surfaceArea(o);
  const [holeDia, setHoleDia] = useState('');
  const canDrill = o.shape === 'box' || o.shape === 'cylinder';

  return (
    <div className="specs">
      <div className="spec-head">
        <Icon size={16} style={{ color: o.color }} />
        <input
          className="name-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => (name.trim() && name !== o.name ? void send({ type: 'rename', target: o.id, name }) : setName(o.name))}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <span className="meta">{SHAPE_DEFS[o.shape].label} · {o.id}</span>
      </div>
      {o.group && (
        <div className="group-banner">
          <Folder size={13} /> <span>Part of <b>{o.group}</b></span>
          <button className="btn" onClick={() => void api.select(o.group!)} title="Select every part of this group">Select group</button>
          <button className="btn" onClick={() => void send({ type: 'ungroup', target: o.id })} title="Take only this part out of the group; nothing moves">Remove from group</button>
          <button className="btn" onClick={() => void send({ type: 'ungroup', target: o.group! })} title="Dissolve the whole group; nothing moves"><Ungroup size={13} /> Ungroup all</button>
        </div>
      )}
      {!SHAPE_DEFS[o.shape].blender && (
        <p className="muted note"><Info size={12} /> Web only: this shape is not mirrored in Blender yet.</p>
      )}

      <h3>Geometry</h3>
      <div className="nums">
        {DIM_KEYS[o.shape].map((k) => (
          <Num
            key={k} label={cap(k)} value={o.dimensions[k]!} suffix="mm" rev={rev}
            proposed={dimProp && dimProp[k] !== o.dimensions[k] ? dimProp[k] : undefined}
            onCommit={(val) => editDim(k, val)}
          />
        ))}
      </div>

      <h3>Transform · position of centre</h3>
      <div className="nums three">
        {(['x', 'y', 'z'] as const).map((k) => (
          <Num
            key={k} label={k.toUpperCase()} value={o.position[k]} suffix="mm" rev={rev}
            proposed={posProp && posProp[k] !== o.position[k] ? posProp[k] : undefined}
            onCommit={(val) => editPos(k, val)}
          />
        ))}
      </div>

      <h3>Transform · rotation</h3>
      <div className="nums three">
        {(['x', 'y', 'z'] as const).map((k) => (
          <Num key={k} label={k.toUpperCase()} value={o.rotation[k]} suffix="°" rev={rev} onCommit={(val) => send({ type: 'rotate', target: o.id, axis: k, angle: val, relative: false })} />
        ))}
      </div>

      <h3>Appearance</h3>
      <dl>
        <dt>Colour</dt>
        <dd>
          <input
            type="color"
            defaultValue={o.color}
            key={o.color}
            onBlur={(e) => e.target.value !== o.color && void send({ type: 'color', target: o.id, color: e.target.value })}
          />
          <span className="mono">{o.color}</span>
        </dd>
        <dt>Material</dt>
        <dd>
          <select
            value={o.material ?? ''}
            onChange={(e) => e.target.value && void send({ type: 'material', target: o.id, material: e.target.value })}
            title="Blender applies a real material; the website shows a matching look"
          >
            {!o.material && <option value="">None (colour)</option>}
            {MATERIALS.map((m) => <option key={m} value={m}>{MATERIAL_LOOK[m].label}</option>)}
          </select>
        </dd>
        <dt>Smooth</dt>
        <dd>
          <select value={o.smooth ?? 0} onChange={(e) => void send({ type: 'finish', target: o.id, smooth: Number(e.target.value) })} title="Built by Blender (Subdivision Surface)">
            <option value={0}>Off</option><option value={1}>Level 1</option><option value={2}>Level 2</option><option value={3}>Level 3</option>
          </select>
        </dd>
      </dl>
      <div className="nums">
        <Num label="Round edges" value={o.bevel ?? 0} suffix="mm" rev={rev} onCommit={(val) => send({ type: 'finish', target: o.id, bevel: val })} />
      </div>
      {needsBlenderMesh(o) && !hasBlenderMesh && (
        <p className="muted note">
          {blenderConnected
            ? 'Blender is building the finished shape…'
            : 'Rounded edges and smoothing are built by Blender. Connect Blender to see the finished shape; until then you see the base shape.'}
        </p>
      )}

      {canDrill && (
        <>
          <h3>Holes · through <span className="count">{o.holes.length}</span></h3>
          {o.holes.map((h, i) => (
            <div key={i} className="hole-row">
              <CircleDot size={12} /> ⌀ {fmt(h.diameter)} mm along {h.axis.toUpperCase()}
              <span className="muted">
                offset {(['x', 'y', 'z'] as const).filter((k) => k !== h.axis).map((k) => `${k.toUpperCase()} ${fmt(h.offset[k])}`).join(', ')}
              </span>
            </div>
          ))}
          <form
            className="hole-form"
            onSubmit={(e) => {
              e.preventDefault();
              // An empty field is sent as missing, so the backend asks for it rather than guessing.
              send({ type: 'hole', target: o.id, diameter: holeDia.trim() ? Number(holeDia) : undefined });
              setHoleDia('');
            }}
          >
            <label className="num"><span>⌀</span><input inputMode="decimal" value={holeDia} onChange={(e) => setHoleDia(e.target.value)} placeholder="diameter" /><i>mm</i></label>
            <button className="btn" type="submit">Drill</button>
            {o.holes.length > 0 && <button className="btn" type="button" onClick={() => send({ type: 'remove_holes', target: o.id })}>Clear</button>}
          </form>
        </>
      )}

      <h3>Calculated</h3>
      <dl>
        <dt>Volume</dt>
        <dd>{v === null ? <span className="muted">no exact formula</span> : <>{fmt(v)} mm³ <span className="muted">({fmt(v / 1000)} cm³)</span></>}</dd>
        <dt>Surface area</dt>
        <dd>{area === null ? <span className="muted">no exact formula</span> : `${fmt(area)} mm²`}</dd>
      </dl>

      <div className="actions">
        <button className="btn" onClick={() => send({ type: 'duplicate', target: o.id })}><Copy size={13} /> Duplicate</button>
        <button className="btn danger" onClick={() => send({ type: 'delete', target: o.id })}><Trash2 size={13} /> Delete</button>
      </div>
      <p className="muted">Edits here use the same validated pipeline as voice commands.</p>
    </div>
  );
}
