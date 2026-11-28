// Through-holes and the monkey primitive.
import { describe, expect, it } from 'vitest';
import { parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import { extents, surfaceArea, volume } from '../shared/geometry';
import { exportStl } from '../shared/stl';
import type { CommandMeta } from '../shared/types';

const M: CommandMeta = { source: 'manual' };
function say(s: SceneStore, text: string) {
  const meta: CommandMeta = { source: 'text', typedText: text };
  const p = parseCommand(text, s.getState().pending);
  switch (p.kind) {
    case 'confirm': return s.confirm(meta);
    case 'cancel': return s.cancel(meta);
    case 'undo': return s.undo(meta);
    case 'redo': return s.redo(meta);
    case 'error': return s.reject(meta, text, p.message);
    case 'command': return s.execute(p.command, meta);
  }
}
function plate() {
  const s = new SceneStore();
  s.execute({ type: 'create', shape: 'box', name: 'base plate', width: 80, depth: 50, height: 10 }, M);
  s.confirm(M);
  return s;
}
/** Volume of a closed triangle mesh from its STL text (divergence theorem). */
function stlVolume(stl: string) {
  const v = [...stl.matchAll(/vertex (\S+) (\S+) (\S+)/g)].map((m) => m.slice(1, 4).map(Number));
  let sum = 0;
  for (let i = 0; i < v.length; i += 3) {
    const [a, b, c] = [v[i], v[i + 1], v[i + 2]];
    sum += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  return sum / 6;
}

describe('through-holes', () => {
  it('a hole is proposed first, then applied with exact volume and area', () => {
    const s = plate();
    const r = say(s, 'Drill a 10 millimetre hole through the base plate');
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects[0].holes).toEqual([]);
    say(s, 'confirm');
    const o = s.getState().objects[0];
    expect(o.holes).toEqual([{ diameter: 10, axis: 'y', offset: { x: 0, y: 0, z: 0 } }]);
    expect(volume(o)).toBeCloseTo(40000 - Math.PI * 25 * 10, 9);
    expect(surfaceArea(o)).toBeCloseTo(10600 + 2 * Math.PI * 5 * 10 - 2 * Math.PI * 25, 9);
    s.undo(M);
    expect(s.getState().objects[0].holes).toEqual([]);
  });

  it('the generated mesh really has the hole (mesh volume matches the formula)', () => {
    const s = plate();
    expect(stlVolume(exportStl(s.getState().objects))).toBeCloseTo(40000, 6);
    say(s, 'add a 12 mm hole in the base plate at x 20 z 10');
    say(s, 'confirm');
    say(s, 'drill a hole with radius 4 mm in the base plate at x -20');
    say(s, 'confirm');
    const o = s.getState().objects[0];
    expect(o.holes.map((h) => [h.diameter, h.offset.x, h.offset.z])).toEqual([[12, 20, 10], [8, -20, 0]]);
    const meshVolume = stlVolume(exportStl([o]));
    // 48-segment circles under-estimate the bore slightly; must agree within 0.5 %.
    expect(Math.abs(meshVolume - volume(o)!) / volume(o)!).toBeLessThan(0.005);
    expect(meshVolume).toBeLessThan(40000 - 1500);
  });

  it('holes along other axes and in cylinders', () => {
    const s = plate();
    expect(say(s, 'drill a 4 mm hole through the base plate along x').operation!.after!.holes[0].axis).toBe('x');
    say(s, 'cancel');
    s.execute({ type: 'create', shape: 'cylinder', name: 'boss', diameter: 20, height: 30, position: { x: 100 } }, M);
    s.confirm(M);
    expect(s.execute({ type: 'hole', target: 'boss', diameter: 8 }, M).ok).toBe(true);
    s.confirm(M);
    const boss = s.getState().objects[1];
    expect(volume(boss)).toBeCloseTo(Math.PI * (100 - 16) * 30, 9);
    expect(Math.abs(stlVolume(exportStl([{ ...boss, position: { x: 0, y: 0, z: 0 } }])) - volume(boss)!) / volume(boss)!).toBeLessThan(0.005);
  });

  it('rejects invalid holes without changing the model', () => {
    const s = plate();
    const bad = (cmd: Parameters<SceneStore['execute']>[0], pattern: RegExp) => {
      const r = s.execute(cmd, M);
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(pattern);
      expect(s.getState().pending).toBeNull();
    };
    bad({ type: 'hole', target: 'base plate' }, /Please specify the hole diameter/);
    bad({ type: 'hole', target: 'base plate', diameter: -3 }, /greater than 0 mm/);
    bad({ type: 'hole', target: 'base plate', diameter: 60 }, /does not fit/);
    bad({ type: 'hole', target: 'base plate', diameter: 10, x: 38 }, /does not fit/);
    bad({ type: 'hole', target: 'base plate', diameter: 10, radius: 7 }, /inconsistent/);
    bad({ type: 'remove_holes', target: 'base plate' }, /has no holes/);
    s.execute({ type: 'hole', target: 'base plate', diameter: 10 }, M);
    s.confirm(M);
    bad({ type: 'hole', target: 'base plate', diameter: 10, x: 5 }, /overlap/);
    bad({ type: 'hole', target: 'base plate', diameter: 4, axis: 'x' }, /same axis/);
    bad({ type: 'modify', target: 'base plate', depth: 9 }, /no longer be valid/);
    s.execute({ type: 'create', shape: 'sphere', name: 'ball', diameter: 30, position: { x: 200 } }, M);
    s.confirm(M);
    bad({ type: 'hole', target: 'ball', diameter: 5 }, /boxes and cylinders only/);
    expect(s.getState().objects[0].holes).toHaveLength(1);
    expect(say(s, 'remove the holes from the base plate').ok).toBe(true);
    s.confirm(M);
    expect(s.getState().objects[0].holes).toEqual([]);
  });
});

describe('monkey', () => {
  it('needs a height, rests on the ground and exports as a mesh', () => {
    const s = new SceneStore();
    expect(say(s, 'create a monkey named suzanne').message).toBe('Please specify the height.');
    expect(say(s, 'Create a monkey named suzanne 60 millimetres tall').outcome).toBe('pending');
    say(s, 'confirm');
    const o = s.getState().objects[0];
    expect(o.shape).toBe('monkey');
    expect(o.position.y).toBe(30);
    expect(volume(o)).toBeNull();
    const e = extents(o.shape, o.dimensions);
    const stl = exportStl([o]);
    expect(stl.match(/facet normal/g)).toHaveLength(968);
    const ys = [...stl.matchAll(/vertex \S+ (\S+) \S+/g)].map((m) => Number(m[1]));
    const xs = [...stl.matchAll(/vertex (\S+) \S+ \S+/g)].map((m) => Number(m[1]));
    expect(Math.min(...ys)).toBeCloseTo(0, 2);
    expect(Math.max(...ys)).toBeCloseTo(60, 2);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(e.x, 2);
  });
});

describe('Blender sync payload', () => {
  it('mirrors committed objects, exposes the proposal as a preview, and changes key on every edit', () => {
    const s = plate();
    const a = s.blenderScene('5.3.0', null);
    expect(a.objects).toHaveLength(1);
    expect(a.preview).toBeNull();
    s.execute({ type: 'modify', target: 'base plate', width: 100 }, M);
    const b = s.blenderScene('5.3.0', a.revision);
    expect(b.key).not.toBe(a.key);
    expect(b.objects[0].dimensions.width).toBe(80);
    expect(b.preview!.dimensions.width).toBe(100);
    s.cancel(M);
    s.execute({ type: 'delete', target: 'base plate' }, M);
    const c = s.blenderScene('5.3.0', null);
    expect(c.objects[0].pendingDelete).toBe(true);
    expect(c.preview).toBeNull();
    expect(s.getState().blender).toMatchObject({ connected: true, version: '5.3.0', appliedRevision: a.revision });
  });
});
