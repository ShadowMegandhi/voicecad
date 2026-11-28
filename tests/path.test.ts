// Drawn lines and paths: built as ordinary parts (a box per segment, a round joint per corner), one design.
import { describe, expect, it } from 'vitest';
import { parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import type { Command, CommandMeta } from '../shared/types';

const M: CommandMeta = { source: 'manual' };
const propose = (s: SceneStore, c: Command) => s.execute(c, M);
const names = (s: SceneStore) => s.getState().objects.map((o) => o.name);

describe('draw lines', () => {
  it('a straight line is one box with the stated length, width and height', () => {
    const s = new SceneStore();
    const r = propose(s, { type: 'path', points: [{ x: 0, z: 0 }, { x: 500, z: 0 }], width: 20, height: 10 });
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(0); // nothing before confirm
    s.confirm(M);
    const [seg] = s.getState().objects;
    expect(seg).toMatchObject({ shape: 'box', group: 'line', dimensions: { width: 500, height: 10, depth: 20 }, position: { x: 250, y: 5, z: 0 } });
    expect(seg.rotation.y).toBeCloseTo(0, 6);
  });

  it('an L-shaped path has two segments, the right angles and a round joint at the corner', () => {
    const s = new SceneStore();
    // 300 mm to the right, then 200 mm away from the viewer (−Z)
    propose(s, { type: 'path', name: 'wall', points: [{ x: 0, z: 0 }, { x: 300, z: 0 }, { x: 300, z: -200 }], width: 10, height: 50 });
    s.confirm(M);
    expect(names(s)).toEqual(['wall segment 1', 'wall segment 2', 'wall joint 1']);
    const [a, b, joint] = s.getState().objects;
    expect(a.dimensions.width).toBe(300);
    expect(b.dimensions.width).toBe(200);
    expect(b.rotation.y).toBeCloseTo(90, 6); // 90° = pointing away
    expect(b.position).toEqual({ x: 300, y: 25, z: -100 });
    expect(joint).toMatchObject({ shape: 'cylinder', dimensions: { diameter: 10, height: 50 }, position: { x: 300, y: 25, z: -200 + 200 } });
    s.undo(M); // one step removes the whole path
    expect(s.getState().objects).toHaveLength(0);
  });

  it('a closed outline joins back to the start with a joint at every corner', () => {
    const s = new SceneStore();
    const sq = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: -100 }, { x: 0, z: -100 }];
    const r = propose(s, { type: 'path', points: sq, width: 5, height: 20, closed: true });
    expect(r.operation!.items).toHaveLength(8); // 4 segments + 4 joints
    expect(JSON.stringify(r.operation!.changes)).toContain('4 segments, 400 mm along the centre line');
  });

  it('never guesses and rejects impossible paths', () => {
    const s = new SceneStore();
    const two = [{ x: 0, z: 0 }, { x: 100, z: 0 }];
    expect(propose(s, { type: 'path', points: two }).message).toBe('Please specify the line width and height.');
    expect(propose(s, { type: 'path', points: two, width: 10 }).message).toBe('Please specify the line height.');
    expect(propose(s, { type: 'path', points: two, width: 0, height: 10 }).ok).toBe(false);
    expect(propose(s, { type: 'path', points: [{ x: 0, z: 0 }], width: 5, height: 5 }).message).toMatch(/at least two points/);
    expect(propose(s, { type: 'path', points: [{ x: 5, z: 5 }, { x: 5, z: 5 }], width: 5, height: 5 }).message).toMatch(/no length/);
    expect(propose(s, { type: 'path', points: two, width: 5, height: 5, closed: true }).message).toMatch(/three points/);
    expect(propose(s, { type: 'path', points: Array.from({ length: 22 }, (_, i) => ({ x: i * 10, z: 0 })), width: 5, height: 5 }).message).toMatch(/at most 20 segments/);
    expect(s.getState().pending).toBeNull();
  });

  it('a drawn path can then be moved, resized and edited like any design', () => {
    const s = new SceneStore();
    propose(s, { type: 'path', name: 'frame', points: [{ x: 0, z: 0 }, { x: 200, z: 0 }, { x: 200, z: -100 }], width: 10, height: 10 });
    s.confirm(M);
    expect(propose(s, { type: 'scale', target: 'frame', factor: 2 }).outcome).toBe('pending');
    s.confirm(M);
    expect(s.getState().objects[0].dimensions).toEqual({ width: 400, height: 20, depth: 20 });
    expect(propose(s, { type: 'move', target: 'frame', x: 1000 }).outcome).toBe('pending');
    s.confirm(M);
    expect(propose(s, { type: 'modify', target: s.getState().objects[0].id, height: 30 }).outcome).toBe('pending');
  });

  it('typed: "draw a line 500 mm long, 20 mm wide and 10 mm tall at 90 degrees"', () => {
    const p = parseCommand('Draw a line 500 mm long, 20 mm wide and 10 mm tall at 90 degrees', null);
    expect(p.kind).toBe('command');
    if (p.kind !== 'command' || p.command.type !== 'path') throw new Error('expected a path command');
    expect(p.command).toMatchObject({ width: 20, height: 10 });
    expect(p.command.points[1].x).toBeCloseTo(0, 6);
    expect(p.command.points[1].z).toBeCloseTo(-500, 6);
    const missing = parseCommand('draw a line 500 mm long', null);
    expect(missing.kind === 'error' && missing.message).toMatch(/Please specify the width and height of the line/);
    const named = parseCommand('can you draw a wall named north wall 2 m long, 10 cm wide and 1 m tall', null);
    expect(named.kind === 'command' && named.command.type === 'path' && named.command.name).toBe('north wall');
  });
});
