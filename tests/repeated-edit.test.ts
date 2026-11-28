// Regression: confirming an edit must never prevent the next edit ("dimensions lock after confirm").
import { describe, expect, it } from 'vitest';
import { SceneStore } from '../server/store';
import type { CommandMeta } from '../shared/types';

const meta: CommandMeta = { source: 'manual' };

function plate() {
  const s = new SceneStore();
  s.execute({ type: 'create', shape: 'box', name: 'plate', width: 80, height: 10, depth: 50 }, meta);
  s.confirm(meta);
  const id = s.getState().objects[0].id;
  const dims = () => s.getState().objects.find((o) => o.id === id)!.dimensions;
  return { s, id, dims };
}

describe('repeated editing', () => {
  it('commits ten consecutive edits to the same object, one at a time', () => {
    const { s, id, dims } = plate();
    const expected = { width: 80, height: 10, depth: 50 };
    for (let i = 1; i <= 10; i++) {
      const key = (['width', 'height', 'depth'] as const)[i % 3];
      const value = 100 + i * 7;
      const r = s.execute({ type: 'modify', target: id, [key]: value }, meta);
      expect(r.outcome).toBe('pending');
      expect(dims()).toEqual(expected); // nothing applied before confirm
      expect(s.confirm(meta, r.operation!.id, r.operation!.baseRevision).outcome).toBe('committed');
      expected[key] = value;
      expect(dims()).toEqual(expected);
      expect(s.getState().pending).toBeNull();
      expect(s.getState().selectedId).toBe(id); // still selected, immediately editable again
    }
  });

  it('runs the brief workflow: 80 → 90 → 120, height 10 → 25, undo, 120 → 150', () => {
    const { s, id, dims } = plate();
    const edit = (c: Record<string, number>) => { s.execute({ type: 'modify', target: id, ...c }, meta); return s.confirm(meta); };
    expect(edit({ width: 90 }).outcome).toBe('committed');
    expect(edit({ width: 120 }).outcome).toBe('committed');
    expect(edit({ height: 25 }).outcome).toBe('committed');
    expect(dims()).toEqual({ width: 120, height: 25, depth: 50 });
    expect(s.undo(meta).ok).toBe(true);
    expect(dims().height).toBe(10);
    expect(edit({ width: 150 }).outcome).toBe('committed');
    expect(dims()).toEqual({ width: 150, height: 10, depth: 50 });
  });

  it('proposes several dimensions in one proposal (what the inspector sends for a second field)', () => {
    const { s, id, dims } = plate();
    s.execute({ type: 'modify', target: id, width: 200 }, meta);
    const r = s.execute({ type: 'modify', target: id, width: 200, height: 40 }, meta);
    expect(r.operation!.changes.filter((c) => !c.label.startsWith('Centre')).map((c) => c.label)).toEqual(['Width', 'Height']);
    s.confirm(meta);
    expect(dims()).toEqual({ width: 200, height: 40, depth: 50 });
  });

  it('stays editable after cancel, after a rejection, and after undo / redo', () => {
    const { s, id, dims } = plate();
    const edit = (c: Record<string, number>) => { s.execute({ type: 'modify', target: id, ...c }, meta); return s.confirm(meta); };

    s.execute({ type: 'modify', target: id, width: 300 }, meta);
    s.cancel(meta);
    expect(dims().width).toBe(80);
    expect(edit({ width: 95 }).outcome).toBe('committed');

    expect(s.execute({ type: 'modify', target: id, height: -5 }, meta).ok).toBe(false);
    expect(s.getState().pending).toBeNull();
    expect(edit({ height: 12 }).outcome).toBe('committed');

    s.undo(meta);
    s.redo(meta);
    expect(dims()).toEqual({ width: 95, height: 12, depth: 50 });
    expect(edit({ depth: 60 }).outcome).toBe('committed');
    expect(dims()).toEqual({ width: 95, height: 12, depth: 60 });
  });

  it('still rejects stale and duplicate confirmations, and recovers', () => {
    const { s, id, dims } = plate();
    const first = s.execute({ type: 'modify', target: id, width: 300 }, meta).operation!;
    const second = s.execute({ type: 'modify', target: id, width: 310 }, meta).operation!;
    expect(s.confirm(meta, first.id, first.baseRevision).ok).toBe(false); // stale id
    expect(dims().width).toBe(80);
    expect(s.confirm(meta, second.id, second.baseRevision).outcome).toBe('committed');
    expect(s.confirm(meta, second.id, second.baseRevision).ok).toBe(false); // duplicate: applied once
    expect(dims().width).toBe(310);
    s.execute({ type: 'modify', target: id, width: 320 }, meta);
    expect(s.confirm(meta).outcome).toBe('committed');
    expect(dims().width).toBe(320);
  });
});
