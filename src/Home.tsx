// Home page of the hosted site ("/"): start a new project, reopen ones saved in this browser, or open a shared link.
import { ArrowRight, Box, Download, FileUp, Link2, Mic, Palette, Pencil, Plus, ShieldCheck, Trash2, Wand2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MODEL_ACCEPT, fileKind, parseModel, uploadModel, uploadProjectFile } from './importModel';
import {
  DEFAULT_PROJECT_NAME, loadProjects, newProjectId, parseProjectRef, removeProject, renameProject, upsertProject,
  type SavedProject,
} from './projects';
import { addonLink, voiceOsLink } from './toolsLink';
import { ToolsStatus } from './ToolsStatus';
import { HomeModel } from './HomeModel';
import './home.css';

interface Summary {
  name: string;
  objects: number;
}

type SummaryState = { status: 'loading' } | { status: 'ok'; summary: Summary } | { status: 'error' };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function timeAgo(ts: number, now = Date.now()): string {
  const d = Math.max(0, now - ts);
  if (d < MINUTE) return 'just now';
  if (d < HOUR) return `${Math.floor(d / MINUTE)}m ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)}h ago`;
  if (d < 30 * DAY) return `${Math.floor(d / DAY)}d ago`;
  return new Date(ts).toLocaleDateString();
}

const projectBase = (id: string) => `/s/${id}`;

async function fetchSummary(id: string): Promise<Summary> {
  const res = await fetch(`${projectBase(id)}/api/summary`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as Partial<Summary>;
  if (typeof data.name !== 'string' || typeof data.objects !== 'number') throw new Error('Bad summary');
  return { name: data.name, objects: data.objects };
}

export default function Home() {
  const [projects, setProjects] = useState<SavedProject[]>(() => loadProjects());

  return (
    <div className="home">
      <main className="home-inner">
        <Hero onCreated={setProjects} />
        <ProjectList projects={projects} setProjects={setProjects} />
        <OpenShared />
        <OpenFile onCreated={setProjects} />
        <ConnectInfo />
        <HowItWorks />
      </main>
    </div>
  );
}

function Hero({ onCreated }: { onCreated: (p: SavedProject[]) => void }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(DEFAULT_PROJECT_NAME);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const id = newProjectId();
    const wanted = name.trim() || DEFAULT_PROJECT_NAME;
    try {
      const saved = await renameProject(projectBase(id), wanted);
      onCreated(upsertProject({ id, name: saved, openedAt: Date.now() }));
      window.location.assign(projectBase(id));
    } catch (err) {
      setBusy(false);
      setError(err instanceof Error ? err.message : 'Could not create the project. Try again.');
    }
  };

  return (
    <section className="home-hero">
      <div className="home-copy">
      <div className="home-brand">
        <div className="logo"><Box size={18} /></div>
        <span className="home-wordmark">VoiceCAD</span>
        <span className="home-tagline">Speak. Verify. Build.</span>
      </div>
      <span className="home-eyebrow">Voice-controlled parametric CAD</span>
      <h1 className="home-headline">
        <span className="hl-wire">Thought</span> <span className="hl-dim">becomes</span> <span className="hl-solid">geometry.</span>
      </h1>
      <p className="home-pitch">
        Describe a part out loud, check every change before it lands, and come away with a model you can print or render.
      </p>
      {naming ? (
        <form className="home-new" onSubmit={create}>
          <input
            autoFocus
            value={name}
            maxLength={80}
            onChange={(e) => setName(e.target.value)}
            onFocus={(e) => e.target.select()}
            aria-label="Name for the new project"
            disabled={busy}
          />
          <button type="submit" className="btn primary home-big" disabled={busy}>
            {busy ? 'Creating…' : <>Create <ArrowRight size={15} /></>}
          </button>
          <button type="button" className="btn" onClick={() => setNaming(false)} disabled={busy}>Cancel</button>
        </form>
      ) : (
        <button className="btn primary home-big" onClick={() => setNaming(true)}>
          <Plus size={16} /> New project
        </button>
      )}
      {error && <p className="home-error" role="alert">{error}</p>}
      </div>
      <HomeModel />
    </section>
  );
}

function ProjectList({ projects, setProjects }: { projects: SavedProject[]; setProjects: (p: SavedProject[]) => void }) {
  const [summaries, setSummaries] = useState<Record<string, SummaryState>>({});
  const ids = projects.map((p) => p.id).join(',');

  useEffect(() => {
    let cancelled = false;
    const list = ids ? ids.split(',') : [];
    setSummaries(Object.fromEntries(list.map((id) => [id, { status: 'loading' } as SummaryState])));
    // All summaries load in parallel; each row updates as soon as its own answer arrives.
    for (const id of list) {
      fetchSummary(id)
        .then((summary) => { if (!cancelled) setSummaries((s) => ({ ...s, [id]: { status: 'ok', summary } })); })
        .catch(() => { if (!cancelled) setSummaries((s) => ({ ...s, [id]: { status: 'error' } })); });
    }
    return () => { cancelled = true; };
  }, [ids]);

  const onRenamed = (id: string, name: string) => {
    setProjects(upsertProject({ id, name }));
    setSummaries((s) => {
      const cur = s[id];
      return cur?.status === 'ok' ? { ...s, [id]: { status: 'ok', summary: { ...cur.summary, name } } } : s;
    });
  };

  return (
    <section className="home-section">
      <h2>Your projects</h2>
      {projects.length === 0 ? (
        <p className="home-empty">
          No projects yet. Projects you create or open in this browser will show up here, so you can come back to them.
        </p>
      ) : (
        <>
          <ul className="home-projects">
            {projects.map((p) => (
              <ProjectRow
                key={p.id}
                project={p}
                summary={summaries[p.id] ?? { status: 'loading' }}
                onRenamed={(name) => onRenamed(p.id, name)}
                onRemove={() => setProjects(removeProject(p.id))}
              />
            ))}
          </ul>
          <p className="home-note">This list is saved in this browser only. Removing a project here does not delete it — its link still works.</p>
        </>
      )}
    </section>
  );
}

function ProjectRow({ project, summary, onRenamed, onRemove }: {
  project: SavedProject;
  summary: SummaryState;
  onRenamed: (name: string) => void;
  onRemove: () => void;
}) {
  const name = summary.status === 'ok' ? summary.summary.name : project.name;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEdit = () => { setDraft(name); setError(null); setEditing(true); };
  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    const next = draft.trim();
    if (!next || next === name) { setEditing(false); return; }
    setSaving(true);
    try {
      onRenamed(await renameProject(projectBase(project.id), next));
      setEditing(false);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rename the project.');
    } finally {
      setSaving(false);
    }
  };

  const detail = summary.status === 'loading' ? 'Loading…'
    : summary.status === 'error' ? 'Could not load details'
      : `${summary.summary.objects} ${summary.summary.objects === 1 ? 'object' : 'objects'}`;

  return (
    <li className="home-project">
      {editing ? (
        <form className="home-rename" onSubmit={save}>
          <input
            autoFocus
            value={draft}
            maxLength={80}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}
            aria-label="New project name"
            disabled={saving}
          />
          <button type="submit" className="btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          <button type="button" className="btn" onClick={() => setEditing(false)} disabled={saving}>Cancel</button>
        </form>
      ) : (
        <a className="home-open" href={projectBase(project.id)}>
          <span className="home-project-name">{name}</span>
          <span className="home-project-meta">
            {detail} · opened {timeAgo(project.openedAt)} · <span className="mono">{project.id}</span>
          </span>
        </a>
      )}
      {!editing && (
        <div className="home-actions">
          <button className="btn" onClick={startEdit} title="Rename"><Pencil size={13} /> Rename</button>
          <button className="btn danger" onClick={onRemove} title="Remove from this browser's list (the project is not deleted)">
            <Trash2 size={13} /> Remove from list
          </button>
        </div>
      )}
      {error && <p className="home-error" role="alert">{error}</p>}
    </li>
  );
}

function OpenShared() {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);

  const open = (e: FormEvent) => {
    e.preventDefault();
    const id = parseProjectRef(value);
    if (!id) {
      setError('That does not look like a VoiceCAD project link. Paste something like voicecad.vercel.app/s/abc123 or just abc123.');
      return;
    }
    window.location.assign(projectBase(id));
  };

  return (
    <section className="home-section">
      <h2>Open a shared project</h2>
      <form className="home-open-link" onSubmit={open}>
        <input
          value={value}
          onChange={(e) => { setValue(e.target.value); setError(null); }}
          placeholder="Paste a project link or id"
          aria-label="Project link or id"
        />
        <button type="submit" className="btn"><Link2 size={14} /> Open</button>
      </form>
      {error && <p className="home-error" role="alert">{error}</p>}
    </section>
  );
}

/** Open a file from this computer as a NEW project: a VoiceCAD project file, or a 3D model (STL, OBJ, GLB, PLY). */
function OpenFile({ onCreated }: { onCreated: (p: SavedProject[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async (file: File | undefined) => {
    if (!file || busy) return;
    setError(null);
    const kind = fileKind(file);
    if (!kind) { setError('Choose a VoiceCAD project (.json) or a 3D model: STL, OBJ, GLB or PLY.'); return; }
    const id = newProjectId();
    const base = projectBase(id);
    const title = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 80) || DEFAULT_PROJECT_NAME;
    try {
      let name = title;
      if (kind === 'project') {
        setBusy('Opening the project…');
        const r = await uploadProjectFile(base, file);
        if (!r.ok) throw new Error(r.message ?? 'That project file could not be opened.');
        name = r.name && r.name !== DEFAULT_PROJECT_NAME ? r.name : await renameProject(base, title);
      } else {
        setBusy('Reading the model…');
        const model = await parseModel(file);
        setBusy('Uploading the model…');
        name = await renameProject(base, title);
        const r = await uploadModel(base, model);
        if (!r.ok) throw new Error(r.message ?? 'That model could not be imported.');
      }
      onCreated(upsertProject({ id, name, openedAt: Date.now() }));
      window.location.assign(base);
    } catch (e) {
      setBusy(null);
      setError(e instanceof Error ? e.message : 'That file could not be opened.');
    } finally {
      if (input.current) input.current.value = '';
    }
  };

  return (
    <section className="home-section">
      <h2>Open a file</h2>
      <input ref={input} type="file" accept={`.json,${MODEL_ACCEPT}`} hidden onChange={(e) => void open(e.target.files?.[0])} />
      <div className="home-open-file">
        <button type="button" className="btn" onClick={() => input.current?.click()} disabled={Boolean(busy)}>
          <FileUp size={14} /> {busy ?? 'Choose a file'}
        </button>
        <span className="home-hint">
          A VoiceCAD project (.json from Export → Project JSON) or a 3D model: STL, OBJ, GLB, PLY. It opens as a new project; a model waits for you to confirm it.
        </span>
      </div>
      {error && <p className="home-error" role="alert">{error}</p>}
    </section>
  );
}

function ConnectInfo() {
  const [copied, setCopied] = useState(false);
  return (
    <section className="home-section">
      <h2>Connect your tools</h2>
      <div className="home-tools">
        <div className="home-tool">
          <div className="home-tool-icon"><Mic size={16} /></div>
          <div>
            <strong>VoiceOS</strong>
            <p>Talk to your project. Say what you want — "add a 40 mm cube", "round the top edges" — and watch it appear for you to approve.</p>
          </div>
        </div>
        <div className="home-tool">
          <div className="home-tool-icon"><Wand2 size={16} /></div>
          <div>
            <strong>Blender <span className="home-optional">optional</span></strong>
            <p>Only if you want your model inside Blender too. While it is open it mirrors your project and adds rounded edges, smoothing and GLB / FBX / OBJ export.</p>
          </div>
        </div>
      </div>
      <div className="home-setup">
        <div>
          <strong>Set up once — works for every project</strong>
          <ToolsStatus relaxed />
          <p>VoiceOS: open <b>App Store</b>, paste this link into <b>Build anything</b> and click Generate.</p>
          <div className="home-open-link">
            <input readOnly value={voiceOsLink()} aria-label="Your VoiceOS link" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn" onClick={() => { void navigator.clipboard?.writeText(voiceOsLink()).then(() => setCopied(true)).catch(() => undefined); }}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          <p>Blender (optional): download the add-on, then in Blender choose <b>Edit → Preferences → Add-ons → Install from Disk</b> and tick it. It connects by itself.</p>
          <a className="btn" href={addonLink()} download="voicecad_bridge.py">Download Blender add-on</a>
        </div>
      </div>
      <p className="home-note">Both follow whichever project you have open in this browser. Inside a project, <strong>Connect</strong> shows the same links and whether each tool is linked.</p>
    </section>
  );
}

const STEPS = [
  {
    icon: Mic,
    title: 'Say it',
    body: 'Talk instead of typing. With VoiceOS set up, hold your Agent Mode keys and say what you want: "add a 40 mm cube", "make me a desk lamp". No microphone handy? Type the same words into the command box.',
  },
  {
    icon: ShieldCheck,
    title: 'Check it',
    body: 'Nothing changes behind your back. Every request appears as a preview with its sizes. Press Confirm to keep it, or Cancel to drop it.',
  },
  {
    icon: Palette,
    title: 'Finish it',
    body: 'Give each part a colour and a material: wood, metal, glass and more. This happens right here on the website, with nothing else open.',
  },
  {
    icon: Download,
    title: 'Take it with you',
    body: 'Download the model for 3D printing, or save the project file. Your project also stays saved online, so its link opens it on any computer.',
  },
] as const;

const PIECES = [
  {
    name: 'This website',
    role: 'Where your project lives.',
    body: 'It is saved online as you work. Everything else on this list is a helper that talks to it.',
  },
  {
    name: 'VoiceOS',
    role: 'Your voice.',
    body: 'You paste one link into it, once. After that it sends what you say to whichever project you have open. It only makes contact when you speak, so there is no live connection to drop.',
  },
  {
    name: 'AI designer',
    role: 'Built in.',
    body: 'Ask for a whole object ("make me a chair about 90 cm tall") and it drafts the parts for you to confirm. Nothing to set up.',
  },
  {
    name: 'Blender',
    role: 'Optional.',
    body: 'A free 3D program on your own computer. With the add-on installed it shows a live copy of your project, and adds rounded edges, smoothing and extra export formats. It only helps while it is open, and you can leave it closed.',
  },
] as const;

/** The tutorial at the bottom of the home page: what you do, and how the pieces fit together. */
function HowItWorks() {
  return (
    <section className="home-section">
      <h2>How it works</h2>
      <ol className="home-steps">
        {STEPS.map(({ icon: Icon, title, body }, i) => (
          <li key={title} className="home-step">
            <div className="home-step-head">
              <span className="home-step-num">{i + 1}</span>
              <Icon size={16} aria-hidden="true" />
              <strong>{title}</strong>
            </div>
            <p>{body}</p>
          </li>
        ))}
      </ol>
      <h3 className="home-subhead">How the pieces connect</h3>
      <ul className="home-pieces">
        {PIECES.map((p) => (
          <li key={p.name} className="home-piece">
            <strong>{p.name} <span>{p.role}</span></strong>
            <p>{p.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
