// "Connect" dialog: the exact, copy-ready steps to link VoiceOS and Blender to THIS scene.
// The links come from the backend (/api/connect), so they are right for the website and for local use.
import { Check, Copy, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { BlenderStatus, McpStatus } from '../shared/types';
import { apiUrl } from './api';
import { addonLink, voiceOsLink } from './toolsLink';
import { ToolsStatus } from './ToolsStatus';

interface ConnectInfo {
  backendUrl: string;
  mcpUrl: string | null;
  mcpCommand: string | null;
  blenderAddonUrl: string | null;
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt('Copy this:', value); // clipboard blocked (e.g. insecure context)
    }
  };
  return (
    <div className="copy-field">
      <code>{value}</code>
      <button className="btn" type="button" onClick={copy}>{copied ? <><Check size={13} /> Copied</> : <><Copy size={13} /> Copy</>}</button>
    </div>
  );
}

export function ConnectPanel({ mcp, blender, onClose }: { mcp: McpStatus; blender: BlenderStatus; onClose: () => void }) {
  const [info, setInfo] = useState<ConnectInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(apiUrl('/api/connect'))
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(setInfo)
      .catch((e: Error) => setError(`Could not load connection details (${e.message}).`));
  }, []);
  // On the website both tools are set up ONCE: the links carry this browser's code and follow whichever project is open.
  const hosted = Boolean(info?.mcpUrl);
  const voiceLink = hosted ? voiceOsLink() : info?.mcpCommand ?? null;

  return (
    <div className="scrim" onClick={onClose}>
      <div className="dialog connect" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Connect VoiceOS and Blender">
        <h2>Connect VoiceOS and Blender</h2>
        {error && <p className="error-text">{error}</p>}
        {!info && !error && <p className="muted">Loading…</p>}
        {info && (
          <>
            {hosted && <ToolsStatus />}
            <section>
              <h3><span className={`dot ${mcp.processAlive ? 'ok' : 'off'}`} /> VoiceOS {mcp.processAlive ? '— connected' : ''}</h3>
              {voiceLink && (
                <ol>
                  <li>In VoiceOS, open <b>App Store</b> and click into the <b>Build anything</b> box.</li>
                  <li>Paste this {hosted ? 'link' : 'command'}, and nothing else:<CopyField value={voiceLink} /></li>
                  <li>VoiceOS shows <i>"Looks like an MCP server…"</i>. Click <b>Generate</b>; it says <b>Voicecad connected</b>.</li>
                  <li>Hold your Agent Mode keys (Windows: Left Ctrl + Left Alt) and say <i>"Check VoiceCAD status."</i></li>
                </ol>
              )}
              {hosted && <p className="muted"><b>Do this once.</b> This link is yours for every project: VoiceOS always talks to the project you have open in this browser. If you added an older VoiceCAD app in VoiceOS, remove it in <b>My Apps</b> first.</p>}
            </section>
            <section>
              <h3><span className={`dot ${blender.connected ? 'ok' : 'off'}`} /> Blender {blender.connected ? '— linked' : ''}</h3>
              <ol>
                {info.blenderAddonUrl && (
                  <li>
                    Download the add-on{hosted ? '' : ' for this scene'}:{' '}
                    <a className="btn" href={hosted ? addonLink() : info.blenderAddonUrl} download="voicecad_bridge.py"><Download size={13} /> voicecad_bridge.py</a>
                  </li>
                )}
                <li>In Blender: <b>Edit → Preferences → Add-ons</b>, then the arrow at the top right → <b>Install from Disk…</b>, pick the file and tick <b>VoiceCAD Bridge</b>. (Remove an older copy first.)</li>
                {hosted
                  ? <li>That's it. Blender connects by itself within a few seconds and shows whichever project you have open here — also after you restart Blender or open a different project. (Its panel is in the 3D view: press <b>N</b> → <b>VoiceCAD</b>.)</li>
                  : <li>In the 3D view press <b>N</b>, open the <b>VoiceCAD</b> tab and click <b>Connect to VoiceCAD</b>. The add-on is already set to this scene:<CopyField value={info.backendUrl} /></li>}
              </ol>
              {hosted && <p className="muted"><b>Do this once</b> — no new download for new projects. Only re-download when VoiceCAD says the add-on has new features.</p>}
            </section>
          </>
        )}
        <div className="actions">
          <button className="btn primary" type="button" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}
