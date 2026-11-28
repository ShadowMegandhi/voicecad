import {
  AlertTriangle, Box, ChevronDown, CornerDownLeft, Download, Group, Info, Pencil, Plus, Redo2, Ruler, ShieldCheck, TerminalSquare, Trash2, Undo2, Ungroup, X, Zap,
} from 'lucide-react';
import { PenLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { exportStl } from '../shared/stl';
import type { BlenderStatus, McpStatus, SceneState, Shape } from '../shared/types';
import { BLENDER_EXPORT_FORMATS } from '../shared/types';
import { API_BASE, api, apiUrl, download, useScene } from './api';
import { currentProjectId, renameProject, upsertProject } from './projects';
import { ConnectPanel } from './ConnectPanel';
import { ReferenceImage } from './ReferenceImage';
import { LeaveDialog } from './LeaveDialog';
import { GuardPanel, History, Inspector, ObjectTree } from './Panels';
import { DrawPanel, type DrawState, addPoint, drawPoints, newDraw } from './Draw';
import { ShapeLibrary } from './ShapeLibrary';
import { Viewport, type ViewName, type ViewRequest } from './Viewport';

/** Is the keyboard focus somewhere that types text (so Delete/Backspace must not delete objects)? */
const typingIn = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
};

/** What the current selection is, for the toolbar and the Delete key. */
function selectionInfo(state: SceneState) {
  const ids = state.selectedIds ?? (state.selectedId ? [state.selectedId] : []);
  const sel = state.objects.filter((o) => ids.includes(o.id));
  const groups = [...new Set(sel.map((o) => o.group).filter((g): g is string => !!g))];
  const wholeGroup = groups.length === 1 && sel.length === state.objects.filter((o) => o.group === groups[0]).length && sel.every((o) => o.group === groups[0])
    ? groups[0] : null;
  return { sel, groups, wholeGroup };
}

/** Propose deleting the selection (PrecisionGuard still asks for confirmation). */
function deleteSelection(state: SceneState, notify: (level: 'error' | 'warn' | 'info', m: string) => void) {
  const { sel, wholeGroup } = selectionInfo(state);
  if (state.pending) return notify('warn', 'Confirm or cancel the pending change first.');
  if (sel.length === 0) return notify('info', 'Select something to delete first.');
  if (wholeGroup) return void api.command({ type: 'delete', target: wholeGroup });
  if (sel.length === 1) return void api.command({ type: 'delete', target: sel[0].id });
  void api.command({ type: 'delete', targets: sel.map((o) => o.id) });
}

const VIEWS: { name: ViewName; label: string }[] = [
  { name: 'iso', label: 'Iso' }, { name: 'front', label: 'Front' }, { name: 'top', label: 'Top' }, { name: 'right', label: 'Right' },
];

export default function App() {
  const { state, live, toasts, dismiss, notify } = useScene();
  const [showDims, setShowDims] = useState(true);
  const [view, setView] = useState<ViewRequest>({ name: 'iso', nonce: 0 });
  const [project, setProject] = useState('Untitled project');
  const [menu, setMenu] = useState<'add' | 'export' | null>(null);
  const [adding, setAdding] = useState<Shape | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [draw, setDraw] = useState<DrawState | null>(null);
  const [cmdText, setCmdText] = useState('');
  const cmdInput = useRef<HTMLInputElement>(null);
  const useExample = (text: string) => { setCmdText(text); cmdInput.current?.focus(); };
  const editingName = useRef(false);
  const skipNameCommit = useRef(false);
  const recordedOpen = useRef(false);
  const serverName = state?.projectName;

  // The header shows the server's project name; it is only overridden while the user is typing a new one.
  useEffect(() => {
    if (serverName !== undefined && !editingName.current) setProject(serverName);
  }, [serverName]);

  // Hosted projects are remembered in this browser so the home page can list them.
  useEffect(() => {
    const id = currentProjectId();
    if (!id || serverName === undefined) return;
    upsertProject(recordedOpen.current ? { id, name: serverName } : { id, name: serverName, openedAt: Date.now() });
    recordedOpen.current = true;
  }, [serverName]);

  const commitName = async () => {
    editingName.current = false;
    const current = state?.projectName ?? project;
    const next = project.replace(/\s+/g, ' ').trim();
    if (skipNameCommit.current || !next || next === current) {
      skipNameCommit.current = false;
      setProject(current);
      return;
    }
    try {
      setProject(await renameProject(API_BASE, next));
    } catch (err) {
      setProject(current);
      notify('error', err instanceof Error ? err.message : 'Could not rename the project.');
    }
  };

  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setMenu(null); setDraw(null); }
      // Ctrl/Cmd+G groups the selection; with Shift it ungroups the selected group. Refusals arrive as pop-ups.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        void api.command(e.shiftKey ? { type: 'ungroup' } : { type: 'group' });
      }
      if (typingIn(e.target)) return;
      // Delete, and Backspace — the key labelled "delete" on Mac and many laptop keyboards.
      if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        if (stateRef.current) deleteSelection(stateRef.current, notify);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void (e.shiftKey ? api.redo() : api.undo());
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!state) return <div className="boot">Connecting to the VoiceCAD backend…</div>;

  const sel = selectionInfo(state);
  const slug = project.trim().replace(/[^\w-]+/g, '-').toLowerCase() || 'voicecad';
  const exportJson = async () => {
    const data = await (await fetch(apiUrl('/api/export/json'))).json();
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
        {API_BASE ? (
          <button type="button" className="brand brand-home" onClick={() => setLeaving(true)} title="Back to your projects">
            <div className="logo"><Box size={16} /></div>
            <div>
              <strong>VoiceCAD</strong>
              <small>Speak. Verify. Build.</small>
            </div>
          </button>
        ) : (
          <div className="brand">
            <div className="logo"><Box size={16} /></div>
            <div>
              <strong>VoiceCAD</strong>
              <small>Speak. Verify. Build.</small>
            </div>
          </div>
        )}
        {API_BASE && (
          <button type="button" className="tb" onClick={() => setLeaving(true)} title="All your projects" style={{ color: 'var(--muted)' }}>← Projects</button>
        )}
        <label className="project-wrap" title="Project name — saved with the project and used for export file names">
          <input
            className="project"
            value={project}
            maxLength={80}
            onFocus={() => { editingName.current = true; }}
            onChange={(e) => setProject(e.target.value)}
            onBlur={() => void commitName()}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') { skipNameCommit.current = true; e.currentTarget.blur(); }
            }}
            aria-label="Project name"
          />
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

        <button className="tb" onClick={() => setAdding('box')} title="Open the shape library">
          <Plus size={15} /> <span className="lbl2">Add shape</span>
        </button>
        <button
          className={`tb toggle${draw ? ' on' : ''}`} title="Draw lines on the ground: click points or type lengths and angles"
          onClick={() => { if (draw) return setDraw(null); setDraw(newDraw()); setView({ name: 'top', nonce: view.nonce + 1 }); }}
        >
          <PenLine size={15} /> <span className="lbl">Draw</span>
        </button>
        <div className="sep" />

        <button
          className="tb" disabled={sel.sel.length < 2 || !!state.pending} onClick={() => void api.command({ type: 'group' })}
          title={sel.sel.length < 2 ? 'Group: select two or more objects first (shift-click, or hold L and drag a box)' : `Group the ${sel.sel.length} selected objects (Ctrl/Cmd+G)`}
        >
          <Group size={15} /> <span className="lbl">Group</span>
        </button>
        <button
          className="tb" disabled={sel.groups.length !== 1 || !!state.pending}
          onClick={() => void api.command({ type: 'ungroup', target: sel.groups[0] })}
          title={sel.groups.length === 1 ? `Ungroup "${sel.groups[0]}": keep every part where it is (Ctrl/Cmd+Shift+G)` : sel.groups.length > 1 ? 'Ungroup: the selection spans several groups — select parts of one group' : 'Ungroup: select a grouped object or design first'}
        >
          <Ungroup size={15} /> <span className="lbl">Ungroup</span>
        </button>
        <button
          className="tb" disabled={sel.sel.length === 0 || !!state.pending} onClick={() => deleteSelection(state, notify)}
          title={sel.sel.length ? 'Delete the selection (Delete / Backspace) — asks for confirmation' : 'Delete: select something first'}
        >
          <Trash2 size={15} /> <span className="lbl">Delete</span>
        </button>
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
              <div className="menu-sep">Via Blender {state.blender.connected ? '' : '· connect Blender first'}</div>
              {BLENDER_EXPORT_FORMATS.map((f) => (
                <button key={f} disabled={!state.blender.connected || state.objects.length === 0} onClick={() => void api.exportViaBlender(f)}>
                  {f.toUpperCase()} <small>{f === 'glb' ? 'web / AR, with materials' : f === 'fbx' ? 'Unity, Unreal, other 3D apps' : 'universal mesh'}</small>
                </button>
              ))}
              {state.exports.slice().reverse().map((j) => (
                <div key={j.id} className="export-job">
                  {j.status === 'ready'
                    ? <a href={apiUrl(`/api/export/file/${j.id}`)} download>⬇ {j.format.toUpperCase()} ready ({j.size ? `${Math.max(1, Math.round(j.size / 1024))} KB` : ''})</a>
                    : j.status === 'waiting'
                      ? <span>{j.format.toUpperCase()}: Blender is exporting…</span>
                      : <span className="error-text">{j.format.toUpperCase()} failed: {j.message}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      </header>

      <aside className="left">
        <ObjectTree state={state} onAdd={setAdding} onExample={useExample} />
        <History history={state.history} />
      </aside>

      <main className="viewport">
        <Viewport
          state={state} showDims={showDims} view={view}
          draw={draw ? { points: drawPoints(draw), closed: draw.closed } : null}
          onDrawPoint={(x, z) => setDraw((d) => (d ? addPoint(d, x, z) : d))}
        />
        {draw && <DrawPanel draw={draw} setDraw={setDraw} onClose={() => setDraw(null)} />}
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
          <ReferenceImage reference={state.reference ?? null} aiEnabled={state.ai.enabled} />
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
        <IntegrationStatus mcp={state.mcp} blender={state.blender} ai={state.ai} revision={state.revision} live={live} onConnect={() => setConnecting(true)} />
      </footer>

      {state.ai.busy && <div className="hud pending-hud ai-hud">Claude is drafting a design… nothing is applied until you confirm</div>}
      {adding && <ShapeLibrary initial={adding} ai={state.ai} onClose={() => setAdding(null)} />}
      {connecting && <ConnectPanel mcp={state.mcp} blender={state.blender} onClose={() => setConnecting(false)} />}
      {leaving && <LeaveDialog state={state} onClose={() => setLeaving(false)} />}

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
function IntegrationStatus({ mcp, blender, ai, revision, live, onConnect }: { mcp: McpStatus; blender: BlenderStatus; ai: { enabled: boolean; model: string | null; busy: boolean }; revision: number; live: boolean; onConnect: () => void }) {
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
    : mcp.processAlive ? 'no tool calls yet' : 'click to connect';
  const allLinked = mcp.processAlive && blender.connected;
  return (
    <div className="status-bar" title={`${headline} · ${detail} · Backend ${live ? 'live' : 'reconnecting…'}`}>
      {!allLinked && <button className="btn primary connect-btn" type="button" onClick={onConnect}>Connect</button>}
      <button type="button" className="status-link" onClick={onConnect} title="How to connect VoiceOS to this scene">
        <span className={`dot ${tone}`} />
        <span className="status-text"><b>{headline}</b><span className="detail"> · {detail}</span></span>
      </button>
      <span className="divider" />
      <button type="button" className="status-link" onClick={onConnect} title="Driven by the VoiceCAD add-on polling from inside Blender. Click to connect.">
        <span className={`dot ${blender.connected ? 'ok' : blender.lastSeenAt ? 'warn' : 'off'}`} />
        <span className="status-text">
          {blender.connected
            ? <><b>Blender {blender.version ?? ''} linked</b> · {blender.appliedRevision === revision ? 'in sync' : 'syncing…'}</>
            : blender.lastSeenAt ? 'Blender link lost' : 'Blender not linked'}
        </span>
      </button>
      <span className="divider" />
      <span className={`dot ${ai.busy ? 'warn' : ai.enabled ? 'ok' : 'off'}`} />
      <span title={ai.enabled ? `Free-form requests are drafted by ${ai.model} and always need confirmation` : 'Off: the server has no OPENROUTER_API_KEY / ANTHROPIC_API_KEY (locally: put it in .env and restart)'}>
        {ai.busy ? <b>AI designing…</b> : ai.enabled ? 'AI designer on' : 'AI designer off'}
      </span>
      <span className="divider" />
      <span className={`dot ${live ? 'ok' : 'warn'}`} />
      <span className="status-text">Backend {live ? 'live' : 'reconnecting…'}</span>
    </div>
  );
}
