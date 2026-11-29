import {
  AlertTriangle, Box, ChevronDown, CornerDownLeft, Download, Group, Info, Keyboard, Pencil, Plus, Redo2, Ruler, ShieldCheck, TerminalSquare, Trash2, Undo2, Ungroup, X, Zap,
} from 'lucide-react';
import { PenLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { exportStl } from '../shared/stl';
import type { BlenderStatus, McpStatus, SceneState, Shape } from '../shared/types';
import { BLENDER_EXPORT_FORMATS } from '../shared/types';
import { API_BASE, api, apiUrl, download, useScene } from './api';
import { currentProjectId, renameProject, upsertProject } from './projects';
import { ConnectPanel } from './ConnectPanel';
import { useToolsSeen } from './ToolsStatus';
import { useAnnounceProject } from './toolsLink';
import { ReferenceImage } from './ReferenceImage';
import { commandStatus, type SentCommand } from './commandStatus';
import { LeaveDialog } from './LeaveDialog';
import { GuardPanel, History, Inspector, ObjectTree } from './Panels';
import { DrawPanel, type DrawState, addPoint, drawPoints, newDraw } from './Draw';
import { ShapeLibrary } from './ShapeLibrary';
import { Viewport, type ViewName, type ViewRequest } from './Viewport';
import { ShortcutsPanel } from './ShortcutsPanel';
import { inControl, isTyping, keyLabel } from './shortcuts';

/** What the current selection is, for the toolbar and the Delete key. */
function selectionInfo(state: SceneState) {
  const ids = state.selectedIds ?? (state.selectedId ? [state.selectedId] : []);
  const sel = state.objects.filter((o) => ids.includes(o.id));
  const groups = [...new Set(sel.map((o) => o.group).filter((g): g is string => !!g))];
  const wholeGroup = groups.length === 1 && sel.length === state.objects.filter((o) => o.group === groups[0]).length && sel.every((o) => o.group === groups[0])
    ? groups[0] : null;
  return { sel, groups, wholeGroup };
}

type Notify = (level: 'error' | 'warn' | 'info', m: string) => void;

/**
 * Propose deleting the selection. Always a proposal: PrecisionGuard asks for confirmation, in Rapid Mode too.
 * Several objects are one proposal. With nothing selected it does nothing, and it never replaces a different
 * proposal that is still waiting.
 */
function deleteSelection(state: SceneState, notify: Notify) {
  const { sel, wholeGroup } = selectionInfo(state);
  if (sel.length === 0) return;
  if (state.pending) {
    // Pressing Delete again on the same proposal is harmless; anything else must be settled first.
    if (state.pending.kind !== 'delete') notify('warn', 'Confirm or cancel the pending change first.');
    return;
  }
  if (wholeGroup) return void api.command({ type: 'delete', target: wholeGroup });
  if (sel.length === 1) return void api.command({ type: 'delete', target: sel[0].id });
  void api.command({ type: 'delete', targets: sel.map((o) => o.id) });
}

/** Propose a copy of the selection (one object, one whole group, or several loose objects). */
function duplicateSelection(state: SceneState, notify: Notify) {
  const { sel, wholeGroup } = selectionInfo(state);
  if (sel.length === 0) return;
  if (state.pending) return notify('warn', 'Confirm or cancel the pending change first.');
  if (wholeGroup) return void api.command({ type: 'duplicate', target: wholeGroup });
  if (sel.length === 1) return void api.command({ type: 'duplicate', target: sel[0].id });
  void api.command({ type: 'duplicate', targets: sel.map((o) => o.id) });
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
  // Tell VoiceOS and Blender (set up once, for all projects) that this is the project open right now.
  useAnnounceProject(API_BASE ? currentProjectId() : null);
  const [leaving, setLeaving] = useState(false);
  const [shortcuts, setShortcuts] = useState(false);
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

  // One keyboard handler for the whole workspace. It reads the latest state through refs, so it is registered
  // once and never acts on a stale selection.
  const stateRef = useRef(state);
  stateRef.current = state;
  const openRef = useRef({ menu, draw });
  openRef.current = { menu, draw };
  useEffect(() => {
    // Enter in a size or name field commits it and leaves the field. A Backspace straight after that is the
    // user still correcting their typing, not a request to delete the object (the Delete key still deletes).
    let leftField = false;
    const onFocusOut = (e: FocusEvent) => { if (isTyping(e.target)) leftField = true; };
    const onPointer = () => { leftField = false; };
    const onKey = (e: KeyboardEvent) => {
      const st = stateRef.current;
      const typing = isTyping(e.target);
      if (e.key !== 'Backspace') leftField = false;
      const modal = document.querySelector('.scrim') !== null;
      if (e.key === 'Escape') {
        // Escape backs out of one thing at a time: an open menu or drawing first, then the selection.
        const { menu: openMenu, draw: drawing } = openRef.current;
        setMenu(null);
        setDraw(null);
        if (!openMenu && !drawing && !typing && !modal && st?.selectedIds?.length) void api.select(null);
        return;
      }
      // Everything below is a modelling shortcut: never while typing in a field or with a dialog open, so
      // Z, Backspace, Ctrl/Cmd+A and Ctrl/Cmd+Z keep their normal meaning there.
      if (typing || modal || !st) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const once = (run: () => void) => { e.preventDefault(); if (!e.repeat) run(); }; // holding a key acts once
      // Act on the selection the user just made, even if its round trip to the backend has not come back yet
      // (click an object, press Delete at once). Without this the key saw the old, empty selection and did nothing.
      const onSelection = (run: (fresh: SceneState) => void) => once(() => void api.selectionSettled().then((fresh) => run(fresh ?? stateRef.current ?? st)));
      if (mod && key === 'g') return once(() => void api.command(e.shiftKey ? { type: 'ungroup' } : { type: 'group' }));
      if (mod && key === 'z') { e.preventDefault(); return void (e.shiftKey ? api.redo() : api.undo()); }
      if (e.ctrlKey && !e.metaKey && key === 'y') { e.preventDefault(); return void api.redo(); }
      if (mod && key === 'a') return once(() => void api.selectMany(st.objects.map((o) => o.id)));
      if (mod && key === 'd') return onSelection((fresh) => duplicateSelection(fresh, notify));
      if (mod || e.altKey) return;
      // Delete, and Backspace — the key labelled "delete" on Mac and many laptop keyboards.
      if (e.key === 'Backspace' && leftField) return;
      if (e.key === 'Delete' || e.key === 'Backspace') return onSelection((fresh) => deleteSelection(fresh, notify));
      if (e.key === 'F2') {
        return once(() => {
          const field = document.querySelector<HTMLInputElement>('.inspector input.name-input');
          field?.focus();
          field?.select();
        });
      }
      if (key === 'f') return once(() => setView((v) => ({ name: 'focus', nonce: v.nonce + 1 })));
      if (e.key === 'Home' && !inControl(e.target)) return once(() => setView((v) => ({ name: 'fit', nonce: v.nonce + 1 })));
      if (e.key === '?') return once(() => setShortcuts(true));
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('focusout', onFocusOut);
    window.addEventListener('pointerdown', onPointer, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('pointerdown', onPointer, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

        <button className="tb" disabled={!state.canUndo || !!state.pending} onClick={() => api.undo()} title={`${state.undoLabel ? `Undo: ${state.undoLabel}` : 'Nothing to undo'} (${keyLabel('mod+z')})`}>
          <Undo2 size={15} /> <span className="lbl">Undo</span>
        </button>
        <button className="tb" disabled={!state.canRedo || !!state.pending} onClick={() => api.redo()} title={`${state.redoLabel ? `Redo: ${state.redoLabel}` : 'Nothing to redo'} (${keyLabel('mod+shift+z')})`}>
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
          className="tb act" disabled={sel.sel.length < 2 || !!state.pending} onClick={() => void api.command({ type: 'group' })}
          title={sel.sel.length < 2 ? 'Group: select two or more objects first (shift-click, or hold Z and drag a box)' : `Group the ${sel.sel.length} selected objects (${keyLabel('mod+g')})`}
        >
          <Group size={15} /> <span className="lbl">Group</span>
        </button>
        <button
          className="tb act" disabled={sel.groups.length !== 1 || !!state.pending}
          onClick={() => void api.command({ type: 'ungroup', target: sel.groups[0] })}
          title={sel.groups.length === 1 ? `Ungroup "${sel.groups[0]}": keep every part where it is (${keyLabel('mod+shift+g')})` : sel.groups.length > 1 ? 'Ungroup: the selection spans several groups — select parts of one group' : 'Ungroup: select a grouped object or design first'}
        >
          <Ungroup size={15} /> <span className="lbl">Ungroup</span>
        </button>
        <button
          className="tb act" disabled={sel.sel.length === 0 || !!state.pending} onClick={() => deleteSelection(state, notify)}
          title={sel.sel.length ? `Delete the selection (${keyLabel('delete')}) — asks for confirmation` : 'Delete: select something first'}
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
        <button className="tb" onClick={() => setShortcuts(true)} title="Keyboard shortcuts (?) — box select: hold Z and drag" aria-label="Keyboard shortcuts">
          <Keyboard size={15} />
        </button>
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
      {shortcuts && <ShortcutsPanel onClose={() => setShortcuts(false)} />}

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
  // What was last sent and what came of it, shown above the box so it is always clear whether a request went through.
  const [sent, setSent] = useState<SentCommand | null>(null);
  const [now, setNow] = useState(Date.now());
  const waiting = sent !== null && !sent.done;
  const status = commandStatus(sent, now);
  const showing = status !== null;
  useEffect(() => {
    if (!showing) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [showing]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const wanted = text.trim();
    if (!wanted || waiting) return;
    const at = Date.now();
    setNow(at);
    setSent({ text: wanted, at });
    setText('');
    void api.text(wanted)
      .catch((err: unknown) => ({ ok: false, outcome: 'none' as const, message: err instanceof Error ? `Could not reach the server (${err.message}). Check your internet connection.` : 'Could not reach the server.' }))
      .then((r) => {
        setSent((cur) => (cur?.at === at ? { ...cur, done: { ok: r.ok, outcome: r.outcome, message: r.message, at: Date.now() } } : cur));
        setNow(Date.now());
        // A refused request goes back into the box (unless something new was typed) so it can be fixed, not retyped.
        if (!r.ok && !inputRef.current?.value) setText(wanted);
      });
  };
  return (
    <>
    {status && (
      <div className={`cmd-status ${status.tone}`} role="status" aria-live="polite">
        <span className="cmd-status-dot" aria-hidden="true" />
        <span>{status.text}</span>
      </div>
    )}
    <form className="cmd" onSubmit={submit} aria-busy={waiting}>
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
      <button className="btn" type="submit" aria-label="Send command" disabled={waiting}><CornerDownLeft size={14} /> <span className="lbl">{waiting ? 'Sending…' : 'Send'}</span></button>
    </form>
    </>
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
  // On the website VoiceOS is a saved link (set up once for every project) that only makes contact when a command
  // is spoken. Silence is not a lost connection, so once it has ever reached this browser's link it shows as set up.
  const tools = useToolsSeen(true, Boolean(API_BASE));
  const voiceSetUp = typeof tools === 'object' && tools.voiceosAge !== null;
  const voiceOk = mcp.processAlive || voiceSetUp;
  const tone = voiceOk ? 'ok' : mcp.toolCalls > 0 || mcp.lastHeartbeatAt ? 'warn' : 'off';
  const headline = mcp.processAlive
    ? `VoiceOS connected${mcp.clientName ? ` (${mcp.clientName})` : ''}`
    : voiceSetUp
      ? 'VoiceOS set up'
      : mcp.lastHeartbeatAt
        ? 'MCP server process stopped'
        : 'VoiceOS not set up';
  const detail = mcp.lastToolAt
    ? `${mcp.toolCalls} tool call${mcp.toolCalls === 1 ? '' : 's'} · last: ${mcp.lastTool} ${ago(mcp.lastToolAt, now)}`
    : voiceOk ? 'speak a command to use it' : 'click to connect';
  return (
    <div className="status-bar" title={`${headline} · ${detail} · Backend ${live ? 'live' : 'reconnecting…'}`}>
      {!voiceOk && <button className="btn primary connect-btn" type="button" onClick={onConnect}>Connect</button>}
      <button type="button" className="status-link" onClick={onConnect} title="How to connect VoiceOS to this scene">
        <span className={`dot ${tone}`} />
        <span className="status-text"><b>{headline}</b><span className="detail"> · {detail}</span></span>
      </button>
      <span className="divider" />
      <button type="button" className="status-link" onClick={onConnect} title="Driven by the VoiceCAD add-on polling from inside Blender. Click to connect.">
        <span className={`dot ${blender.connected ? 'ok' : 'off'}`} />
        <span className="status-text">
          {blender.connected
            ? <><b>Blender {blender.version ?? ''} linked</b> · {blender.appliedRevision === revision ? 'in sync' : 'syncing…'}</>
            : blender.lastSeenAt ? 'Blender closed (optional)' : 'Blender not linked (optional)'}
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
