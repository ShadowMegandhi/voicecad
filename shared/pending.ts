// Helpers for reading a pending operation, shared by the web UI and the Blender payload.
import type { CadObject, PendingOperation } from './types';

/** Proposed geometry to preview (one object, or every part of a multi-object operation). */
export function ghostsOf(p: PendingOperation | null): CadObject[] {
  if (!p || p.kind === 'delete' || p.kind === 'reset') return [];
  if (p.items) return p.items.flatMap((i) => (i.after ? [i.after] : []));
  return p.after ? [p.after] : [];
}

/** IDs of committed objects the pending operation would remove. */
export function deletingIdsOf(p: PendingOperation | null, objects: CadObject[]): Set<string> {
  if (p?.kind === 'reset') return new Set(objects.map((o) => o.id));
  if (p?.kind !== 'delete') return new Set();
  if (p.items) return new Set(p.items.flatMap((i) => (i.before ? [i.before.id] : [])));
  return new Set(p.targetId ? [p.targetId] : []);
}
