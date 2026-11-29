// "Set up once" links for VoiceOS and Blender on the hosted site.
// This browser has one private code. VoiceOS connects to /mcp/<code> and the Blender add-on is downloaded with
// the code inside it; the website tells the server which project this browser has open, and both tools follow it.
import { useEffect } from 'react';

const KEY = 'voicecad.toolsCode';
const ACTIVE = 'voicecad.toolsActive';
let memory: string | null = null; // used when localStorage is unavailable (private window, blocked storage)

function newCode(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** This browser's code (created on first use). */
export function toolsCode(): string {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved && /^[a-z0-9]{12,32}$/.test(saved)) return saved;
    const fresh = newCode();
    localStorage.setItem(KEY, fresh);
    return fresh;
  } catch {
    memory ??= newCode();
    return memory;
  }
}

/** Paste into VoiceOS once; it then controls whichever project this browser has open. */
export const voiceOsLink = () => `${window.location.origin}/mcp/${toolsCode()}`;
/** Download once; Blender then connects by itself and follows the project this browser has open. */
export const addonLink = () => `/addon/${toolsCode()}`;

function announce(projectId: string) {
  void fetch(`/api/link/${toolsCode()}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sid: projectId }), keepalive: true,
  }).catch(() => undefined);
}

/** While a project is open (and its tab is in front), keep telling the server "this is my current project". */
export function useAnnounceProject(projectId: string | null) {
  useEffect(() => {
    if (!projectId) return;
    // The tab the user last worked in owns the link. A second project that is merely visible (another window,
    // a second monitor) must not keep stealing it back, or Blender rebuilds and VoiceOS edits the wrong project.
    const claim = () => {
      if (document.visibilityState !== 'visible') return;
      try { localStorage.setItem(ACTIVE, projectId); } catch { /* storage blocked: focus alone decides */ }
      announce(projectId);
    };
    const keepAlive = () => {
      if (document.visibilityState !== 'visible') return;
      let active: string | null = null;
      try { active = localStorage.getItem(ACTIVE); } catch { /* ignore */ }
      if (document.hasFocus() || active === projectId) announce(projectId);
    };
    claim();
    const timer = setInterval(keepAlive, 45_000);
    document.addEventListener('visibilitychange', claim);
    window.addEventListener('focus', claim);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', claim); window.removeEventListener('focus', claim); };
  }, [projectId]);
}
