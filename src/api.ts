// Client for the VoiceCAD backend: live scene state over SSE plus command helpers.
import { useEffect, useRef, useState } from 'react';
import type { Command, CommandResult, SceneState } from '../shared/types';
import { selectionTracker } from './selectionSync';

export interface Toast {
  id: number;
  level: 'error' | 'warn' | 'info';
  message: string;
}

// On the hosted site every scene lives at /s/<id>, and its API at /s/<id>/api/…; locally this is "".
export const API_BASE = window.location.pathname.match(/^\/s\/[a-z0-9]+/)?.[0] ?? '';
export const apiUrl = (path: string) => API_BASE + path;

async function post(path: string, body: unknown = {}): Promise<CommandResult> {
  const res = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  // A normal answer is always JSON with `ok`. Anything else (a platform timeout page, a proxy error) is turned
  // into a rejection the user can read, and raised as a pop-up because no server notice will arrive for it.
  const data = await res.json().catch(() => null) as CommandResult | null;
  if (data && typeof data === 'object' && 'ok' in data) return data;
  const message = res.status === 504
    ? 'The server ran out of time on that request. Ask for less in one go — main parts first, details after.'
    : `The server could not answer that request (HTTP ${res.status}). Nothing was changed.`;
  window.dispatchEvent(new CustomEvent('voicecad-notice', { detail: message }));
  return { ok: false, outcome: 'none', message } as CommandResult;
}

const selecting = selectionTracker<CommandResult, SceneState>();

// Rejections come back over SSE as notices, so callers do not need to handle errors themselves.
export const api = {
  command: (command: Command) => post('/api/command', { command, source: 'manual' }),
  text: (text: string) => post('/api/text', { text }),
  confirm: (operationId: string, revision: number) => post('/api/confirm', { operationId, revision, source: 'manual' }),
  cancel: (operationId: string) => post('/api/cancel', { operationId, source: 'manual' }),
  select: (target: string | null, add = false) => selecting.track(post('/api/select', { target, add })),
  /** Replace (or, with add, extend) the selection with exactly these object ids — used by box selection. */
  selectMany: (targets: string[], add = false) => selecting.track(post('/api/select', { target: null, targets, add })),
  /** Waits for any selection still on its way to the backend; gives the state it returned, or null if none was. */
  selectionSettled: () => selecting.settled(),
  undo: () => post('/api/undo', { source: 'manual' }),
  redo: () => post('/api/redo', { source: 'manual' }),
  setPrecision: (precision: boolean) => post('/api/mode', { precision }),
  /** Ask Blender to export the design; the job shows up in state.exports, then as a download. */
  /** Ask Blender to blend a design / object / the selection into one smooth mesh; the preview arrives as a proposal. */
  blend: async (target?: string, detail?: number) => {
    const res = await fetch(apiUrl('/api/blend/request'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ target, detail }),
    });
    const data = await res.json().catch(() => null) as { ok?: boolean; message?: string } | null;
    window.dispatchEvent(new CustomEvent(data?.ok ? 'voicecad-info' : 'voicecad-notice', { detail: data?.message ?? `Blend failed (HTTP ${res.status}).` }));
    return data;
  },
  exportViaBlender: async (format: string) => {
    const res = await fetch(apiUrl('/api/export/request'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ format }),
    });
    const data = await res.json().catch(() => null) as { ok?: boolean; message?: string } | null;
    if (!data?.ok) window.dispatchEvent(new CustomEvent('voicecad-notice', { detail: data?.message ?? `Export failed (HTTP ${res.status}).` }));
    return data;
  },
};

export function useScene() {
  const [state, setState] = useState<SceneState | null>(null);
  const [live, setLive] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = (id: number) => setToasts((t) => t.filter((x) => x.id !== id));
  const notify = (level: Toast['level'], message: string) => {
    const id = nextId.current++;
    setToasts((t) => [...t.slice(-3), { id, level, message }]);
    setTimeout(() => dismiss(id), 7000);
  };

  useEffect(() => {
    const es = new EventSource(apiUrl('/api/events'));
    es.onopen = () => setLive(true);
    es.onerror = () => setLive(false);
    es.onmessage = (ev) => {
      const e = JSON.parse(ev.data);
      if (e.type === 'state') setState(e.state);
      else if (e.type === 'notice') notify(e.level, e.message);
    };
    const onNotice = (e: Event) => notify('error', String((e as CustomEvent).detail));
    const onInfo = (e: Event) => notify('info', String((e as CustomEvent).detail));
    window.addEventListener('voicecad-notice', onNotice);
    window.addEventListener('voicecad-info', onInfo);
    return () => { es.close(); window.removeEventListener('voicecad-notice', onNotice); window.removeEventListener('voicecad-info', onInfo); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { state, live, toasts, dismiss, notify };
}

export function download(filename: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
