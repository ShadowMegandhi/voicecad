// "Go to your projects?" — shown when you click the VoiceCAD logo (or ← Projects) inside a hosted project.
// Every change is already saved on the server as it happens, so this only lets you name the project and warns
// about a change that is still waiting for confirmation before going back to the home page.
import { FolderOpen, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SceneState } from '../shared/types';
import { apiUrl } from './api';

export function LeaveDialog({ state, onClose }: { state: SceneState; onClose: () => void }) {
  const [name, setName] = useState(state.projectName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.select(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const leave = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = name.replace(/\s+/g, ' ').trim();
    if (!clean) return setError('Give the project a name first.');
    setBusy(true);
    setError(null);
    try {
      if (clean !== state.projectName) {
        const res = await fetch(apiUrl('/api/project'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: clean }),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
        if (!data?.ok) throw new Error(data?.message ?? `HTTP ${res.status}`);
      }
      window.location.assign('/');
    } catch (err) {
      setBusy(false);
      setError(`Could not save the name (${err instanceof Error ? err.message : 'network error'}). Your work itself is already saved.`);
    }
  };

  return (
    <div className="scrim" onClick={onClose}>
      <form className="dialog leave" onClick={(e) => e.stopPropagation()} onSubmit={leave} aria-label="Go to your projects">
        <h2><FolderOpen size={15} /> Go to your projects?</h2>
        <p className="muted">Every change is saved to this project automatically. Check the name, then head back to the home page.</p>
        <label className="leave-name">
          <span>Project name</span>
          <input ref={field} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        {state.pending && (
          <p className="leave-warn">
            <ShieldAlert size={14} /> One change is still waiting for confirmation (“{state.pending.interpreted}”). It stays pending — you can confirm or cancel it when you come back.
          </p>
        )}
        {error && <p className="error-text">{error}</p>}
        <div className="actions">
          <button className="btn primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save & go to projects'}</button>
          <button className="btn" type="button" onClick={onClose}>Stay here</button>
        </div>
      </form>
    </div>
  );
}
