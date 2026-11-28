import {
  AlertTriangle, Box, ChevronDown, CornerDownLeft, Download, Info, Pencil, Plus, Redo2, Ruler, ShieldCheck, TerminalSquare, Undo2, X, Zap,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { DIM_KEYS } from '../shared/geometry';
import { exportStl } from '../shared/stl';
import type { BlenderStatus, McpStatus, Shape } from '../shared/types';
import { SHAPES } from '../shared/types';
import { api, download, useScene } from './api';
import { GuardPanel, History, Inspector, ObjectTree, SHAPE_ICON } from './Panels';
import { Viewport, type ViewName, type ViewRequest } from './Viewport';

const VIEWS: { name: ViewName; label: string }[] = [
  { name: 'iso', label: 'Iso' }, { name: 'front', label: 'Front' }, { name: 'top', label: 'Top' }, { name: 'right', label: 'Right' },
];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default function App() {
  const { state, live, toasts, dismiss } = useScene();
  const [showDims, setShowDims] = useState(true);
  const [view, setView] = useState<ViewRequest>({ name: 'iso', nonce: 0 });
  const [project, setProject] = useState('Untitled project');
  const [menu, setMenu] = useState<'add' | 'export' | null>(null);
  const [adding, setAdding] = useState<Shape | null>(null);
  const [cmdText, setCmdText] = useState('');
  const cmdInput = useRef<HTMLInputElement>(null);
  const useExample = (text: string) => { setCmdText(text); cmdInput.current?.focus(); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
      if ((e.target as HTMLElement).tagName === 'INPUT') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void (e.shiftKey ? api.redo() : api.undo());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!state) return <div className="boot">Connecting to the VoiceCAD backend…</div>;

  const slug = project.trim().replace(/[^\w-]+/g, '-').toLowerCase() || 'voicecad';
  const exportJson = async () => {
    const data = await (await fetch('/api/export/json')).json();
    download(`${slug}.json`, JSON.stringify({ project, ...data }, null, 2), 'application/json');
    setMenu(null);
  };
  const exportStlFile = () => {
    download(`${slug}.stl`, exportStl(state.objects), 'model/stl'); // committed objects only
    setMenu(null);
  };

  return (
    <>
    <div className="too-narrow">
      <div className="logo"><Box size={16} /></div>
      <strong>VoiceCAD needs a wider screen</strong>
      <p>The 3D workspace needs at least 480 px of width. Open it on a laptop or tablet, or widen this window.</p>
    </div>
    <div className="app" onClick={() => menu && setMenu(null)}>
      <header className="toolbar">
        <div className="brand">
          <div className="logo"><Box size={16} /></div>
          <div>
            <strong>VoiceCAD</strong>
            <small>Speak. Verify. Build.</small>
          </div>
        </div>
        <label className="project-wrap" title="Project name — used for export file names">
          <input className="project" value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project name" />
          <Pencil size={11} />
        </label>
        <div className="sep" />

        <button className="tb" disabled={!state.canUndo || !!state.pending} onClick={() => api.undo()} title={state.undoLabel ? `Undo: ${state.undoLabel}` : 'Nothing to undo'}>
          <Undo2 size={15} /> <span className="lbl">Undo</span>
        </button>
        <button className="tb" disabled={!state.canRedo || !!state.pending} onClick={() => api.redo()} title={state.redoLabel ? `Redo: ${state.redoLabel}` : 'Nothing to redo'}>
          <Redo2 size={15} /> <span className="lbl">Redo</span>
        </button>
        <div className="sep" />

        <div className="menu-wrap" onClick={(e) => e.stopPropagation()}>
          <button className="tb" onClick={() => setMenu(menu === 'add' ? null : 'add')}><Plus size={15} /> <span className="lbl2">Add shape</span> <ChevronDown size={12} /></button>
          {menu === 'add' && (
            <div className="menu">
              {SHAPES.map((s) => {
                const Icon = SHAPE_ICON[s];
                return (
                  <button key={s} onClick={() => { setAdding(s); setMenu(null); }}><Icon size={14} /> {cap(s)}</button>
                );
              })}
            </div>
          )}
        </div>
        <div className="sep" />

        <div className="seg" title="Camera views">
          {VIEWS.map((v) => (
            <button key={v.name} onClick={() => setView({ name: v.name, nonce: view.nonce + 1 })}>{v.label}</button>
          ))}
        </div>
        <button className={`tb toggle${showDims ? ' on' : ''}`} onClick={() => setShowDims(!showDims)} title="Show dimension annotations">
          <Ruler size={15} /> <span className="lbl">Dimensions</span>
        </button>
        <button
          className={`tb toggle${state.precisionMode ? ' guard-on' : ' amber'}`}
          onClick={() => api.setPrecision(!state.precisionMode)}
          title="Precision Mode previews every geometry change before applying it. Off = Rapid Mode."
        >
          {state.precisionMode ? <ShieldCheck size={15} /> : <Zap size={15} />}
          <span className="lbl">{state.precisionMode ? 'Precision Mode' : 'Rapid Mode'}</span>
        </button>

        <div className="spacer" />
        <div className="menu-wrap" onClick={(e) => e.stopPropagation()}>
          <button className="tb outline" onClick={() => setMenu(menu === 'export' ? null : 'export')}><Download size={15} /> <span className="lbl2">Export</span> <ChevronDown size={12} /></button>
          {menu === 'export' && (
            <div className="menu right">
              <button onClick={exportJson}>Project JSON <small>exact parametric state</small></button>
              <button onClick={exportStlFile} disabled={state.objects.length === 0}>STL mesh <small>units: millimetres</small></button>
            </div>
          )}
        </div>
      </header>

      <aside className="left">
        <ObjectTree state={state} onAdd={setAdding} onExample={useExample} />
        <History history={state.history} />
      </aside>

      <main className="viewport">
        <Viewport state={state} showDims={showDims} view={view} />
        {state.pending && (
          <div className={`hud pending-hud${state.pending.kind === 'delete' || state.pending.kind === 'reset' ? ' danger' : ''}`}>
            <ShieldCheck size={13} />
            {state.pending.kind === 'delete' || state.pending.kind === 'reset'
              ? 'Proposed deletion (red) — not applied until you confirm'
              : 'Proposed change (cyan ghost) — not applied until you confirm'}
          </div>
        )}
        <div className="dock">
          <CommandBar text={cmdText} setText={setCmdText} inputRef={cmdInput} />
        </div>
      </main>

      <aside className="right">
        <GuardPanel state={state} />
        <Inspector state={state} />
      </aside>

      <footer className="bottom">
        <div className="scene-info">
          <span>mm</span>
          <span className="opt">grid 10 / 50 mm</span>
          <span className="opt"><span className="ax x">X</span> width · <span className="ax y">Y</span> height · <span className="ax z">Z</span> depth</span>
          <span>{state.objects.length} object{state.objects.length === 1 ? '' : 's'}</span>
          <span>rev {state.revision}</span>
          {state.pending
            ? <span className="pending-note">1 change awaiting confirmation</span>
            : <span className="ready-note">Ready</span>}
        </div>
        <IntegrationStatus mcp={state.mcp} blender={state.blender} revision={state.revision} live={live} />
      </footer>

      {adding && <AddShapeDialog shape={adding} onClose={() => setAdding(null)} />}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.level}`} onClick={() => dismiss(t.id)}>
            {t.level === 'info' ? <Info size={15} /> : <AlertTriangle size={15} />}
            <span>{t.message.split(' Try:')[0]}</span>
            <X size={13} />
          </div>
        ))}
      </div>
    </div>
    </>
  );
}

function CommandBar({ text, setText, inputRef }: { text: string; setText: (t: string) => void; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    void api.text(text);
    setText('');
  };
  return (
    <form className="cmd" onSubmit={submit}>
      <span className="cmd-label" title="Typed commands use a small deterministic parser. Spoken commands arrive from VoiceOS as MCP tool calls.">
        <TerminalSquare size={15} />
      </span>
      <input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder='Type a command — e.g. "create a box 80 by 50 by 10 mm", then "confirm"'
        aria-label="Text command"
        spellCheck={false}
      />
      <span className="kbd" aria-hidden="true">Enter</span>
      <button className="btn" type="submit" aria-label="Send command"><CornerDownLeft size={14} /> <span className="lbl">Send</span></button>
    </form>
  );
}

const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : `${Math.floor(s / 3600)}h ago`;
};

/** Real integration status, derived from heartbeats and tool calls sent by the MCP server process. */
function IntegrationStatus({ mcp, blender, revision, live }: { mcp: McpStatus; blender: BlenderStatus; revision: number; live: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const tone = mcp.processAlive ? 'ok' : mcp.toolCalls > 0 || mcp.lastHeartbeatAt ? 'warn' : 'off';
  const headline = mcp.processAlive
    ? `VoiceOS MCP connected${mcp.clientName ? ` (${mcp.clientName})` : ''}`
    : mcp.lastHeartbeatAt
      ? 'MCP server process stopped'
      : 'VoiceOS MCP not detected';
  const detail = mcp.lastToolAt
    ? `${mcp.toolCalls} tool call${mcp.toolCalls === 1 ? '' : 's'} · last: ${mcp.lastTool} ${ago(mcp.lastToolAt, now)}`
    : mcp.processAlive ? 'no tool calls yet' : 'see README';
  return (
    <div className="status-bar" title={`${headline} · ${detail} · Backend ${live ? 'live' : 'reconnecting…'}`}>
      <span className={`dot ${tone}`} />
      <span className="status-text"><b>{headline}</b><span className="detail"> · {detail}</span></span>
      <span className="divider" />
      <span className={`dot ${blender.connected ? 'ok' : blender.lastSeenAt ? 'warn' : 'off'}`} />
      <span className="status-text" title="Driven by the VoiceCAD add-on polling from inside Blender">
        {blender.connected
          ? <><b>Blender {blender.version ?? ''} linked</b> · {blender.appliedRevision === revision ? 'in sync' : 'syncing…'}</>
          : blender.lastSeenAt ? 'Blender link lost' : 'Blender not linked'}
      </span>
      <span className="divider" />
      <span className={`dot ${live ? 'ok' : 'warn'}`} />
      <span className="status-text">Backend {live ? 'live' : 'reconnecting…'}</span>
    </div>
  );
}

function AddShapeDialog({ shape, onClose }: { shape: Shape; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('mm');
  const first = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Nothing is guessed: an empty or non-numeric field stops here, next to the field.
    // Anything that is sent is still validated by the backend (sign, range, units).
    const missing = DIM_KEYS[shape].filter((k) => !values[k]?.trim() || Number.isNaN(Number(values[k])));
    if (missing.length) return setError(`Enter a ${missing.join(' and ')} as a number.`);
    setError('');
    const dims: Record<string, number> = {};
    for (const k of DIM_KEYS[shape]) dims[k] = Number(values[k]);
    const r = await api.command({ type: 'create', shape, name: name.trim() || undefined, unit, ...dims });
    if (r.ok) onClose();
    else setError(r.message ?? 'That shape was rejected.');
  };

  return (
    <div className="scrim">
      <form className="dialog" role="dialog" aria-modal="true" aria-labelledby="add-shape-title" onSubmit={submit} noValidate>
        <h2 id="add-shape-title">Add {shape}</h2>
        <label className="num wide"><span>Name</span><input ref={first} value={name} onChange={(e) => setName(e.target.value)} placeholder="optional" /></label>
        {DIM_KEYS[shape].map((k) => (
          <label className="num wide" key={k}>
            <span>{cap(k)}</span>
            <input inputMode="decimal" value={values[k] ?? ''} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />
            <i>{unit}</i>
          </label>
        ))}
        <label className="num wide">
          <span>Unit</span>
          <select value={unit} onChange={(e) => setUnit(e.target.value)}>
            <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option><option value="in">inches</option>
          </select>
        </label>
        {error && <p className="form-error" role="alert"><AlertTriangle size={13} /> {error}</p>}
        <p className="muted">Creates a proposal in PrecisionGuard. Stored internally in millimetres.</p>
        <div className="actions">
          <button className="btn primary" type="submit">Propose</button>
          <button className="btn" type="button" onClick={onClose}>Close</button>
        </div>
      </form>
    </div>
  );
}
