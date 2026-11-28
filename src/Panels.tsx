import {
  AlertTriangle, Box, Check, Circle, CircleDot, Copy, Cylinder, Keyboard, Mic, MousePointer2, ShieldCheck, Smile, Trash2, X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { DIM_KEYS, surfaceArea, volume } from '../shared/geometry';
import { deletingIdsOf, ghostsOf } from '../shared/pending';
import type { CadObject, Command, CommandSource, HistoryEntry, SceneState, Shape } from '../shared/types';
import { fmt } from '../shared/units';
import { api } from './api';

export const SHAPE_ICON: Record<Shape, typeof Box> = { box: Box, cylinder: Cylinder, sphere: Circle, monkey: Smile };
const SOURCE_ICON: Record<CommandSource, typeof Box> = { mcp: Mic, text: Keyboard, manual: MousePointer2 };
const SOURCE_LABEL: Record<CommandSource, string> = { mcp: 'VoiceOS · MCP', text: 'Typed text', manual: 'Manual' };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- Left sidebar ----------

export function ObjectTree({ state }: { state: SceneState }) {
  const { objects, selectedId, pending } = state;
  const deletingIds = deletingIdsOf(pending, objects);
  const creating = pending?.kind === 'create' ? ghostsOf(pending) : [];
  return (
    <section className="panel grow">
      <h2>Objects <span className="count">{objects.length}</span></h2>
      <div className="list">
        {objects.length === 0 && !pending && <p className="empty">No objects yet. Say or type a create command, or use Add.</p>}
        {objects.map((o) => {
          const Icon = SHAPE_ICON[o.shape];
          const deleting = deletingIds.has(o.id);
          return (
            <button
              key={o.id}
              className={`row${o.id === selectedId ? ' selected' : ''}${deleting ? ' deleting' : ''}`}
              onClick={() => api.select(o.id)}
            >
              <Icon size={14} style={{ color: o.color }} />
              <span className="name">{o.name}</span>
              <span className="meta">{deleting ? 'delete?' : o.group ? `${o.group} · ${o.shape}` : o.shape}</span>
            </button>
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
          const Icon = SOURCE_ICON[h.source];
          return (
            <div key={h.id} className={`hist ${h.status}`} title={h.detail ?? ''}>
              <Icon size={12} />
              <div>
                <div className="hist-text">{h.text}</div>
                <div className="hist-meta">
                  {SOURCE_LABEL[h.source]} · <b>{h.status}</b>
                  {h.status === 'rejected' && h.detail ? ` — ${h.detail}` : ''}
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
        <div className="guard-idle">
          <div className="status ok"><Check size={13} /> No pending operation</div>
          <p>
            {precisionMode
              ? 'Every geometry change is previewed here and in the viewport before it is applied.'
              : 'Rapid Mode: valid non-destructive changes apply immediately (undo available). Deletions still need confirmation.'}
          </p>
          <p className="muted">Scene revision {revision}</p>
        </div>
      )}

      {rejected && (
        <div className="guard-body">
          <div className="status bad"><AlertTriangle size={13} /> Rejected — model unchanged</div>
          <Field label={rejected.source === 'text' ? 'Typed command' : 'Received command'}>“{rejected.text}”</Field>
          <Field label="Reason">{rejected.detail}</Field>
          <p className="muted">Scene revision {revision} · nothing was applied</p>
        </div>
      )}

      {pending && (
        <div className="guard-body">
          <div className="status wait"><span className="pulse" /> Awaiting confirmation</div>

          <div className="stage">Stage 1 · Command verification</div>
          {pending.typedText && <Field label="Typed command (verbatim)">“{pending.typedText}”</Field>}
          {pending.relayedText && (
            <Field label="Received via VoiceOS (agent wording, not a verbatim transcript)">“{pending.relayedText}”</Field>
          )}
          <Field label="Interpreted as">{pending.interpreted}</Field>
          <div className="grid2">
            <Field label="Target object">{pending.targetName}</Field>
            <Field label="Requested action">{pending.action}</Field>
            <Field label="Source">{SOURCE_LABEL[pending.source]}</Field>
            <Field label="Units">millimetres (mm), degrees</Field>
          </div>

          <div className="stage">Stage 2 · Proposed change</div>
          <table className="changes">
            <thead><tr><th /><th>Current</th><th>Proposed</th></tr></thead>
            <tbody>
              {pending.changes.map((c) => (
                <tr key={c.label}>
                  <td>{c.label}</td>
                  <td>{c.from ?? '—'}</td>
                  <td className={c.to === null ? 'removed' : 'proposed'}>{c.to ?? 'removed'}</td>
                </tr>
              ))}
            </tbody>
          </table>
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

          <div className="actions">
            <button className="btn primary" onClick={() => api.confirm(pending.id, pending.baseRevision)}>
              <Check size={14} /> Confirm
            </button>
            <button className="btn" onClick={() => api.cancel(pending.id)}>
              <X size={14} /> Cancel
            </button>
          </div>
          <p className="muted mono">{pending.id} · validated against revision {pending.baseRevision}</p>
        </div>
      )}
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <label>{label}</label>
      <div>{children}</div>
    </div>
  );
}

// ---------- Inspector ----------

/** Numeric input that submits through the validated command pipeline on Enter / blur. */
function Num({ label, value, suffix, onCommit }: { label: string; value: number; suffix: string; onCommit: (v: number) => void }) {
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);
  const commit = () => {
    const v = Number(text);
    if (text.trim() === '' || v === value) return setText(fmt(value));
    onCommit(v); // NaN / invalid values are rejected by the backend, which raises a pop-up
    setText(fmt(value));
  };
  return (
    <label className="num">
      <span>{label}</span>
      <input
        value={text}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') setText(fmt(value));
        }}
      />
      <i>{suffix}</i>
    </label>
  );
}

export function Inspector({ state }: { state: SceneState }) {
  const o = state.objects.find((x) => x.id === state.selectedId);
  return (
    <section className="panel grow inspector">
      <h2>Specifications</h2>
      {!o ? <p className="empty">Select an object in the viewport or the object list to inspect and edit it.</p> : <ObjectSpecs o={o} />}
    </section>
  );
}

function ObjectSpecs({ o }: { o: CadObject }) {
  const [name, setName] = useState(o.name);
  useEffect(() => setName(o.name), [o.name]);
  const send = (command: Command) => void api.command(command);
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
          onBlur={() => (name.trim() && name !== o.name ? send({ type: 'rename', target: o.id, name }) : setName(o.name))}
          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        />
        <span className="meta">{o.shape} · {o.id}</span>
      </div>

      <h3>Dimensions</h3>
      <div className="nums">
        {DIM_KEYS[o.shape].map((k) => (
          <Num key={k} label={cap(k)} value={o.dimensions[k]!} suffix="mm" onCommit={(val) => send({ type: 'modify', target: o.id, [k]: val })} />
        ))}
      </div>

      <h3>Position (centre)</h3>
      <div className="nums three">
        {(['x', 'y', 'z'] as const).map((k) => (
          <Num key={k} label={k.toUpperCase()} value={o.position[k]} suffix="mm" onCommit={(val) => send({ type: 'move', target: o.id, [k]: val })} />
        ))}
      </div>

      <h3>Rotation</h3>
      <div className="nums three">
        {(['x', 'y', 'z'] as const).map((k) => (
          <Num key={k} label={k.toUpperCase()} value={o.rotation[k]} suffix="°" onCommit={(val) => send({ type: 'rotate', target: o.id, axis: k, angle: val, relative: false })} />
        ))}
      </div>

      <h3>Properties</h3>
      <dl>
        <dt>Colour</dt>
        <dd>
          <input
            type="color"
            defaultValue={o.color}
            key={o.color}
            onBlur={(e) => e.target.value !== o.color && send({ type: 'color', target: o.id, color: e.target.value })}
          />
          <span className="mono">{o.color}</span>
        </dd>
        <dt>Volume</dt>
        <dd>{v === null ? <span className="muted">free-form mesh — no exact formula</span> : <>{fmt(v)} mm³ <span className="muted">({fmt(v / 1000)} cm³)</span></>}</dd>
        <dt>Surface area</dt>
        <dd>{area === null ? <span className="muted">—</span> : `${fmt(area)} mm²`}</dd>
      </dl>

      {canDrill && (
        <>
          <h3>Through-holes <span className="count">{o.holes.length}</span></h3>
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

      <div className="actions">
        <button className="btn" onClick={() => send({ type: 'duplicate', target: o.id })}><Copy size={13} /> Duplicate</button>
        <button className="btn danger" onClick={() => send({ type: 'delete', target: o.id })}><Trash2 size={13} /> Delete</button>
      </div>
      <p className="muted">Edits here use the same validated pipeline as voice commands.</p>
    </div>
  );
}
