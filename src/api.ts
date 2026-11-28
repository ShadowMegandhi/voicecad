// Client for the VoiceCAD backend: live scene state over SSE plus command helpers.
import { useEffect, useRef, useState } from 'react';
import type { Command, CommandResult, SceneState } from '../shared/types';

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
  return res.json();
}

// Rejections come back over SSE as notices, so callers do not need to handle errors themselves.
export const api = {
  command: (command: Command) => post('/api/command', { command, source: 'manual' }),
  text: (text: string) => post('/api/text', { text }),
  confirm: (operationId: string, revision: number) => post('/api/confirm', { operationId, revision, source: 'manual' }),
  cancel: (operationId: string) => post('/api/cancel', { operationId, source: 'manual' }),
  select: (target: string | null) => post('/api/select', { target }),
  undo: () => post('/api/undo', { source: 'manual' }),
  redo: () => post('/api/redo', { source: 'manual' }),
  setPrecision: (precision: boolean) => post('/api/mode', { precision }),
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
    return () => es.close();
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
