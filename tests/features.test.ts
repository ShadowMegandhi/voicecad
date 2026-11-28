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
    expect(a.previews).toEqual([]);
    s.execute({ type: 'modify', target: 'base plate', width: 100 }, M);
    const b = s.blenderScene('5.3.0', a.revision);
    expect(b.key).not.toBe(a.key);
    expect(b.objects[0].dimensions.width).toBe(80);
    expect(b.previews[0].dimensions.width).toBe(100);
    s.cancel(M);
    s.execute({ type: 'delete', target: 'base plate' }, M);
    const c = s.blenderScene('5.3.0', null);
    expect(c.objects[0].pendingDelete).toBe(true);
    expect(c.previews).toEqual([]);
    expect(s.getState().blender).toMatchObject({ connected: true, version: '5.3.0', appliedRevision: a.revision });
  });
});

describe('multi-part designs', () => {
  it('"make me a desk" builds a top on four legs at the stated overall size (mixed units)', () => {
    const s = new SceneStore();
    const r = say(s, 'make me a desk, of height 1m, width of 300 cm, and depth of 250 cm');
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(0);
    expect(r.operation!.items).toHaveLength(5);
    expect(r.operation!.changes[0]).toEqual({ label: 'Overall W × H × D', from: null, to: '3000 × 1000 × 2500 mm' });
    expect(r.operation!.warnings.join(' ')).toMatch(/top thickness 40 mm/);
    say(s, 'confirm');
    const objs = s.getState().objects;
    expect(objs.map((o) => o.name)).toEqual(['desk top', 'desk leg 1', 'desk leg 2', 'desk leg 3', 'desk leg 4']);
    expect(objs.every((o) => o.group === 'desk')).toBe(true);
    const top = objs[0];
    expect(top.dimensions).toEqual({ width: 3000, height: 40, depth: 2500 });
    expect(top.position.y + 20).toBe(1000); // top surface at the stated height
    for (const leg of objs.slice(1)) {
      expect(leg.position.y - leg.dimensions.height! / 2).toBe(0); // on the floor
      expect(leg.position.y + leg.dimensions.height! / 2).toBe(960); // touches the underside of the top
    }
    // one undo removes the whole desk
    s.undo(M);
    expect(s.getState().objects).toHaveLength(0);
  });

  it('never guesses the overall size; stated thicknesses are used', () => {
    const s = new SceneStore();
    expect(say(s, 'make me a desk').message).toBe('Please specify the width, height and depth.');
    const r = s.execute({ type: 'table', kind: 'table', width: 120, height: 75, depth: 60, unit: 'cm', top_thickness: 3, leg_thickness: 5 }, M);
    expect(r.operation!.items![0].after!.dimensions.height).toBe(30);
    expect(r.operation!.items![1].after!.dimensions).toEqual({ width: 50, height: 720, depth: 50 });
    expect(s.execute({ type: 'table', width: 100, height: 100, depth: 100, leg_thickness: 60 }, M).message).toMatch(/legs do not fit/);
  });

  it('a whole design can be moved and deleted by name, with confirmation', () => {
    const s = new SceneStore();
    say(s, 'create a table 100 cm wide, 75 cm tall and 60 cm deep');
    say(s, 'confirm');
    expect(say(s, 'move table to x 2000').outcome).toBe('pending');
    say(s, 'confirm');
    expect(s.getState().objects.find((o) => o.name === 'table top')!.position.x).toBe(2000);
    expect(say(s, 'delete the table').operation!.items).toHaveLength(5);
    expect(s.getState().objects).toHaveLength(5);
    say(s, 'confirm');
    expect(s.getState().objects).toHaveLength(0);
  });

  it('assistant-composed designs are validated against the stated overall size', () => {
    const s = new SceneStore();
    const chair = {
      type: 'assembly' as const, name: 'chair', unit: 'cm',
      parts: [
        { name: 'seat', shape: 'box', width: 45, height: 4, depth: 45, y: 43 },
        ...[[-20, -20], [20, -20], [20, 20], [-20, 20]].map(([x, z], i) => ({ name: `leg ${i + 1}`, shape: 'cylinder', diameter: 4, height: 41, x, z })),
        { name: 'back', shape: 'box', width: 45, height: 45, depth: 4, y: 67.5, z: -20.5 },
      ],
      assumptions: ['leg diameter 4 cm'],
    };
    const ok = s.execute({ ...chair, overall: { width: 45, height: 90, depth: 45 } }, M);
    expect(ok.outcome).toBe('pending');
    expect(ok.operation!.items).toHaveLength(6);
    expect(ok.operation!.warnings[0]).toContain('leg diameter 4 cm');
    s.cancel(M);
    const wrong = s.execute({ ...chair, overall: { width: 45, height: 100, depth: 45 } }, M);
    expect(wrong.ok).toBe(false);
    expect(wrong.message).toMatch(/parts span 900 mm in height, but the requested overall height is 1000 mm/);
    const bad = s.execute({ ...chair, parts: [{ name: 'seat', shape: 'box', width: 45, height: -4, depth: 45 }] }, M);
    expect(bad.message).toBe('Part "seat": Height must be greater than 0 mm.');
    expect(s.getState().objects).toHaveLength(0);
  });
});
