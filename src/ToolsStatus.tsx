// Real connection status for the set-up-once tools: a check mark only when VoiceOS / Blender have actually
// contacted the website through this browser's tools code (see server/hosted.ts, /api/link/<code>).
import { CheckCircle2, Circle, CircleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toolsCode } from './toolsLink';

interface ToolsSeen {
  voiceosAge: number | null;
  blenderAge: number | null;
  blenderVersion: string | null;
}

/** Blender checks in every few seconds while it runs; older than this means it is closed or disconnected. */
const BLENDER_LIVE_S = 25;

const ago = (s: number) => (s < 60 ? `${Math.max(1, s)} s ago` : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`);

export function useToolsSeen(relaxed: boolean, enabled = true): ToolsSeen | 'loading' | 'offline' {
  const [seen, setSeen] = useState<ToolsSeen | 'loading' | 'offline'>('loading');
  useEffect(() => {
    if (!enabled) return; // the local app has no tools link to ask about
    let live = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      fetch(`/api/link/${toolsCode()}`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((d: { tools?: ToolsSeen }) => { if (live) setSeen(d.tools ?? { voiceosAge: null, blenderAge: null, blenderVersion: null }); })
        .catch(() => { if (live) setSeen((s) => (s === 'loading' ? 'offline' : s)); });
    };
    load();
    // The home page only needs the quick check while someone is setting the tools up; after a minute it slows down.
    let timer = setInterval(load, 4000);
    const slow = relaxed ? setTimeout(() => { clearInterval(timer); timer = setInterval(load, 30_000); }, 60_000) : undefined;
    document.addEventListener('visibilitychange', load);
    return () => { live = false; clearInterval(timer); clearTimeout(slow); document.removeEventListener('visibilitychange', load); };
  }, [relaxed, enabled]);
  return seen;
}

function Row({ state, title, detail }: { state: 'ok' | 'was' | 'no'; title: string; detail: string }) {
  const Icon = state === 'ok' ? CheckCircle2 : state === 'was' ? CircleAlert : Circle;
  return (
    <div className={`tool-status ${state}`}>
      <Icon size={16} aria-hidden="true" />
      <span><b>{title}</b> — {detail}</span>
    </div>
  );
}

export function ToolsStatus({ relaxed = false }: { relaxed?: boolean }) {
  const seen = useToolsSeen(relaxed);
  if (seen === 'loading') return <div className="tool-status-list"><Row state="no" title="Checking" detail="looking for VoiceOS and Blender…" /></div>;
  if (seen === 'offline') return <div className="tool-status-list"><Row state="was" title="Status unavailable" detail="could not reach the server. Check your internet connection." /></div>;
  const { voiceosAge: v, blenderAge: b, blenderVersion } = seen;
  return (
    <div className="tool-status-list" role="status" aria-live="polite">
      {v === null
        ? <Row state="no" title="VoiceOS: not set up yet" detail="paste the link into VoiceOS (step below). This turns into a check mark as soon as VoiceOS reaches VoiceCAD." />
        // VoiceOS is a saved link, not a live line: it stays set up while idle and only makes contact when you speak.
        : <Row state="ok" title="VoiceOS: set up" detail={`it last reached VoiceCAD ${ago(v)}. It only makes contact when you speak a command, so a long gap here is normal.`} />}
      {b === null
        ? <Row state="no" title="Blender (optional): not set up" detail="only needed if you want your model inside Blender too. Install the add-on (step below) and this turns into a check mark." />
        : b <= BLENDER_LIVE_S
          ? <Row state="ok" title={`Blender ${blenderVersion ?? ''}: connected`.replace('  ', ' ')} detail="it is running and follows the project you open." />
          : <Row state="no" title="Blender (optional): closed" detail={`the add-on is installed (last seen ${ago(b)}). Nothing is wrong: start Blender whenever you want it and it reconnects by itself.`} />}
    </div>
  );
}
