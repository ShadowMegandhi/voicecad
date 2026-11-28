// Grouping is a label on ordinary objects: grouping and ungrouping never move or change geometry.
import { describe, expect, it } from 'vitest';
import { SceneStore } from '../server/store';
import { exportStl } from '../shared/stl';
import type { CadObject, Command, CommandMeta } from '../shared/types';

const M: CommandMeta = { source: 'manual' };
const run = (s: SceneStore, c: Command) => {
  const r = s.execute(c, M);
  if (r.outcome === 'pending') return s.confirm(M);
  return r;
};
const geometry = (s: SceneStore) => s.getState().objects.map(({ id, dimensions, position, rotation }) => ({ id, dimensions, position, rotation }));
const named = (s: SceneStore, name: string) => s.getState().objects.find((o) => o.name === name) as CadObject;

function computer() {
  const s = new SceneStore();
  run(s, { type: 'create', shape: 'box', name: 'case', width: 200, height: 400, depth: 400 });
  run(s, { type: 'create', shape: 'box', name: 'board', width: 10, height: 300, depth: 300, position: { x: 50, y: 200, z: 0 } });
  run(s, { type: 'create', shape: 'cylinder', name: 'fan', diameter: 80, height: 20, position: { x: 0, y: 300, z: 100 } });
  run(s, { type: 'create', shape: 'sphere', name: 'loose ball', diameter: 30, position: { x: 500, y: 15, z: 0 } });
  return s;
}

describe('multi-selection', () => {
  it('adds, toggles and clears; selectedId stays the most recent', () => {
    const s = computer();
    s.execute({ type: 'select', target: 'case' }, M);
    s.execute({ type: 'select', target: 'fan', add: true }, M);
    expect(s.getState().selectedIds).toEqual([named(s, 'case').id, named(s, 'fan').id]);
    expect(s.getState().selectedId).toBe(named(s, 'fan').id);
    s.execute({ type: 'select', target: 'fan', add: true }, M); // toggle off
    expect(s.getState().selectedIds).toEqual([named(s, 'case').id]);
    s.execute({ type: 'select', target: null }, M);
    expect(s.getState().selectedIds).toEqual([]);
    expect(s.getState().selectedId).toBeNull();
  });
});

describe('group and ungroup', () => {
  it('groups the selection under a name without moving anything, and one undo restores it', () => {
    const s = computer();
    const before = geometry(s);
    s.execute({ type: 'select', target: 'case' }, M);
    s.execute({ type: 'select', target: 'board', add: true }, M);
    s.execute({ type: 'select', target: 'fan', add: true }, M);
    const r = s.execute({ type: 'group', name: 'computer' }, M);
    expect(r.outcome).toBe('committed');
    expect(s.getState().objects.filter((o) => o.group === 'computer').map((o) => o.name)).toEqual(['case', 'board', 'fan']);
    expect(named(s, 'loose ball').group).toBeUndefined();
    expect(geometry(s)).toEqual(before);
    s.undo(M);
    expect(s.getState().objects.every((o) => !o.group)).toBe(true);
    s.redo(M);
    expect(named(s, 'fan').group).toBe('computer');
  });

  it('needs two objects, refuses a name that is taken, and can add to an existing group', () => {
    const s = computer();
    s.execute({ type: 'select', target: 'case' }, M);
    expect(s.execute({ type: 'group', name: 'computer' }, M).ok).toBe(false);
    expect(s.execute({ type: 'group', name: 'fan', targets: ['case', 'board'] }, M).ok).toBe(false); // "fan" is an object
    expect(s.execute({ type: 'group', name: 'computer', targets: ['case', 'board'] }, M).ok).toBe(true);
    expect(s.execute({ type: 'group', name: 'computer', targets: ['fan'] }, M).message).toMatch(/Add 1 object to "computer"/);
    expect(named(s, 'fan').group).toBe('computer');
  });

  it('moves, rotates and resizes the group as one; relative positions are kept', () => {
    const s = computer();
    run(s, { type: 'group', name: 'computer', targets: ['case', 'board', 'fan'] });
    const offset = () => named(s, 'fan').position.x - named(s, 'case').position.x;
    const ball = structuredClone(named(s, 'loose ball'));

    run(s, { type: 'move', target: 'computer', x: 100, relative: true });
    expect(named(s, 'case').position.x).toBe(100);
    expect(named(s, 'fan').position.x).toBe(100);

    // quarter turn about Y around the group's centre: distances between parts are unchanged
    const dist = (a: CadObject, b: CadObject) => Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y, a.position.z - b.position.z);
    const d0 = dist(named(s, 'fan'), named(s, 'board'));
    const r = s.execute({ type: 'rotate', target: 'computer', axis: 'y', angle: 90 }, M);
    expect(r.operation!.items).toHaveLength(3);
    expect(named(s, 'fan').rotation.y).toBe(0); // not applied before confirm
    s.confirm(M);
    expect(dist(named(s, 'fan'), named(s, 'board'))).toBeCloseTo(d0, 3);
    expect(named(s, 'case').rotation.y).toBeCloseTo(90, 3);
    expect(named(s, 'board').position.y).toBe(200); // turning about Y keeps heights
    s.undo(M);
    expect(named(s, 'case').rotation.y).toBe(0);
    expect(offset()).toBe(0);

    run(s, { type: 'scale', target: 'computer', factor: 2 });
    expect(named(s, 'case').dimensions.width).toBe(400);
    expect(named(s, 'loose ball')).toEqual(ball); // not part of the group: untouched throughout
  });

  it('a part stays independently editable, and editing keeps working after each confirm', () => {
    const s = computer();
    run(s, { type: 'group', name: 'computer', targets: ['case', 'board', 'fan'] });
    const others = () => [named(s, 'case'), named(s, 'board')].map((o) => structuredClone(o));
    const before = others();
    expect(run(s, { type: 'modify', target: 'fan', diameter: 120 }).outcome).toBe('committed');
    expect(run(s, { type: 'modify', target: 'fan', diameter: 100 }).outcome).toBe('committed');
    expect(run(s, { type: 'move', target: 'fan', z: 150 }).outcome).toBe('committed');
    expect(named(s, 'fan').dimensions.diameter).toBe(100);
    expect(named(s, 'fan').group).toBe('computer');
    expect(others()).toEqual(before);
  });

  it('duplicates the group with new ids and names', () => {
    const s = computer();
    run(s, { type: 'group', name: 'computer', targets: ['case', 'board', 'fan'] });
    const r = s.execute({ type: 'duplicate', target: 'computer' }, M);
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(4);
    s.confirm(M);
    const copy = s.getState().objects.filter((o) => o.group === 'computer copy');
    expect(copy.map((o) => o.name)).toEqual(['computer copy case', 'computer copy board', 'computer copy fan']);
    expect(new Set(s.getState().objects.map((o) => o.id)).size).toBe(7);
    expect(copy[0].position.x).toBeGreaterThan(named(s, 'case').position.x);
    // ids keep advancing correctly: a new object does not collide
    run(s, { type: 'create', shape: 'sphere', name: 'extra', diameter: 10 });
    expect(new Set(s.getState().objects.map((o) => o.id)).size).toBe(8);
    s.undo(M); s.undo(M);
    expect(s.getState().objects).toHaveLength(4);
  });

  it('renames a group and its prefixed parts', () => {
    const s = new SceneStore();
    run(s, { type: 'table', kind: 'desk', width: 1200, height: 750, depth: 600 });
    expect(s.execute({ type: 'rename', target: 'desk', name: 'workstation' }, M).outcome).toBe('committed');
    expect(s.getState().objects.map((o) => o.name)).toContain('workstation top');
    expect(s.getState().objects.every((o) => o.group === 'workstation')).toBe(true);
  });

  it('ungroups a desk: parts become free objects exactly where they were', () => {
    const s = new SceneStore();
    run(s, { type: 'table', kind: 'desk', width: 1200, height: 750, depth: 600 });
    const before = geometry(s);
    const r = s.execute({ type: 'ungroup', target: 'desk' }, M);
    expect(r.outcome).toBe('committed');
    expect(r.message).toMatch(/Ungroup "desk" \(5 parts\)/);
    expect(s.getState().objects.every((o) => !o.group)).toBe(true);
    expect(geometry(s)).toEqual(before);
    expect(s.execute({ type: 'move', target: 'desk', x: 10 }, M).ok).toBe(false); // no longer a design
    expect(run(s, { type: 'modify', target: 'desk top', width: 1300 }).outcome).toBe('committed'); // parts still editable
    s.undo(M); s.undo(M);
    expect(s.getState().objects.every((o) => o.group === 'desk')).toBe(true);
  });

  it('removes one object from its group, ungroups by selection, and explains bad requests', () => {
    const s = computer();
    run(s, { type: 'group', name: 'computer', targets: ['case', 'board', 'fan'] });
    expect(s.execute({ type: 'ungroup', target: 'board' }, M).message).toMatch(/Remove "board" from "computer"/);
    expect(named(s, 'board').group).toBeUndefined();
    expect(named(s, 'case').group).toBe('computer');
    expect(s.execute({ type: 'ungroup', target: 'loose ball' }, M).message).toMatch(/is not in a group/);
    s.execute({ type: 'select', target: 'computer' }, M); // selects both remaining parts
    expect(s.getState().selectedIds).toHaveLength(2);
    expect(s.execute({ type: 'ungroup' }, M).outcome).toBe('committed');
    expect(s.getState().objects.every((o) => !o.group)).toBe(true);
    s.execute({ type: 'select', target: null }, M);
    expect(s.execute({ type: 'ungroup' }, M).message).toMatch(/which group/);
  });

  it('grouped parts export, and grouping is refused while a proposal is pending', () => {
    const s = computer();
    run(s, { type: 'group', name: 'computer', targets: ['case', 'board', 'fan'] });
    expect(exportStl(s.getState().objects)).toMatch(/facet normal/);
    s.execute({ type: 'modify', target: 'fan', diameter: 90 }, M);
    expect(s.execute({ type: 'ungroup', target: 'computer' }, M).message).toMatch(/Confirm or cancel/);
    expect(named(s, 'fan').group).toBe('computer');
  });
});

describe('grouping by typed command', () => {
  it('parses the common phrasings', async () => {
    const { parseCommand } = await import('../server/parser');
    const c = (t: string) => { const p = parseCommand(t, null); return p.kind === 'command' ? p.command : p; };
    expect(c('group these as computer')).toEqual({ type: 'group', name: 'computer' });
    expect(c('Can you group the selected objects?')).toEqual({ type: 'group', name: undefined });
    expect(c('group the case and the fan as computer')).toEqual({ type: 'group', name: 'computer', targets: ['case', 'fan'] });
    expect(c('add the fan to the computer group')).toEqual({ type: 'group', name: 'computer', targets: ['fan'] });
    expect(c('ungroup the desk')).toEqual({ type: 'ungroup', target: 'desk' });
    expect(c('ungroup')).toEqual({ type: 'ungroup', target: undefined });
    expect(c('remove the board from the group')).toEqual({ type: 'ungroup', target: 'board' });
    expect(c('select all parts of the computer')).toEqual({ type: 'select', target: 'computer' });
    expect(c('delete the fan')).toMatchObject({ type: 'delete', target: 'fan' }); // unchanged
  });
});
