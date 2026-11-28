// Projects this browser has opened, kept in localStorage so the home page can list them.
// Storage can be missing, full, blocked or hold junk, so every access is wrapped and falls back to "no projects".

export interface SavedProject {
  id: string;
  name: string;
  openedAt: number;
}

const STORAGE_KEY = 'voicecad.projects';
const MAX_PROJECTS = 100;
export const PROJECT_ID_RE = /^[a-z0-9]{6,32}$/;
export const DEFAULT_PROJECT_NAME = 'Untitled project';

function isSavedProject(v: unknown): v is SavedProject {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return typeof p.id === 'string' && PROJECT_ID_RE.test(p.id)
    && typeof p.name === 'string' && typeof p.openedAt === 'number' && Number.isFinite(p.openedAt);
}

/** Saved projects, most recently opened first. Never throws. */
export function loadProjects(): SavedProject[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isSavedProject).sort((a, b) => b.openedAt - a.openedAt);
  } catch {
    return [];
  }
}

/** Writes the list; returns false if the browser refused (private mode, quota, blocked storage). */
export function saveProjects(projects: readonly SavedProject[]): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(projects.slice(0, MAX_PROJECTS)));
    return true;
  } catch {
    return false;
  }
}

/** Adds or updates one project (merging fields) and returns the new list. */
export function upsertProject(entry: { id: string } & Partial<Omit<SavedProject, 'id'>>): SavedProject[] {
  if (!PROJECT_ID_RE.test(entry.id)) return loadProjects();
  const current = loadProjects();
  const existing = current.find((p) => p.id === entry.id);
  const merged: SavedProject = {
    id: entry.id,
    name: entry.name ?? existing?.name ?? DEFAULT_PROJECT_NAME,
    openedAt: entry.openedAt ?? existing?.openedAt ?? Date.now(),
  };
  const next = [merged, ...current.filter((p) => p.id !== entry.id)].sort((a, b) => b.openedAt - a.openedAt);
  saveProjects(next);
  return next;
}

/** Forgets a project in this browser only (the project itself stays on the server). */
export function removeProject(id: string): SavedProject[] {
  const next = loadProjects().filter((p) => p.id !== id);
  saveProjects(next);
  return next;
}

/** Accepts a bare id or any link containing /s/<id>; returns the id or null. */
export function parseProjectRef(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  const fromPath = text.match(/\/s\/([a-z0-9]{6,32})(?:[/?#]|$)/i)?.[1];
  const id = (fromPath ?? text).toLowerCase();
  return PROJECT_ID_RE.test(id) ? id : null;
}

/** The project id of the current hosted page (/s/<id>), or null locally / on the home page. */
export function currentProjectId(): string | null {
  return window.location.pathname.match(/^\/s\/([a-z0-9]{6,32})/)?.[1] ?? null;
}

/** A fresh 12-character hex project id. */
export function newProjectId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** POSTs a new name to a project's API. Resolves to the saved name, or throws with a readable message. */
export async function renameProject(base: string, name: string): Promise<string> {
  const res = await fetch(`${base}/api/project`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const data = await res.json().catch(() => null) as { ok?: boolean; name?: string; message?: string } | null;
  if (res.ok && data?.ok && typeof data.name === 'string') return data.name;
  throw new Error(data?.message ?? `Could not rename the project (HTTP ${res.status}).`);
}
