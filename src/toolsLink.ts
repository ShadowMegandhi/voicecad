// "Set up once" links for VoiceOS and Blender on the hosted site.
// This browser has one private code. VoiceOS connects to /mcp/<code> and the Blender add-on is downloaded with
// the code inside it; the website tells the server which project this browser has open, and both tools follow it.
import { useEffect } from 'react';

const KEY = 'voicecad.toolsCode';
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
    const ping = () => { if (document.visibilityState === 'visible') announce(projectId); };
    ping();
    const timer = setInterval(ping, 45_000);
    document.addEventListener('visibilitychange', ping);
    window.addEventListener('focus', ping);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', ping); window.removeEventListener('focus', ping); };
  }, [projectId]);
}
