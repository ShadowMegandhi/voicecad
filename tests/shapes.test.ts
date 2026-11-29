// Registry-driven: every shape in shared/shapes.ts must create, validate, edit repeatedly, transform,
// undo/redo and export — and its mesh must agree with its declared extents and exact volume.
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import { DIM_KEYS, extents, volume } from '../shared/geometry';
import { CREATABLE_SHAPES, SHAPE_DEFS, SHAPES } from '../shared/shapes';
import { exportStl, makeGeometry } from '../shared/stl';
import type { Command, CommandMeta, Dimensions } from '../shared/types';

const meta: CommandMeta = { source: 'manual' };
const VALID: Required<Dimensions> = { width: 40, height: 30, depth: 20, diameter: 20 };
const dimsFor = (shape: (typeof SHAPES)[number]) => Object.fromEntries(DIM_KEYS[shape].map((k) => [k, VALID[k]])) as Dimensions;

/** Volume enclosed by a triangle mesh (signed tetrahedra). Positive only if faces wind outward. */
function meshVolume(g: THREE.BufferGeometry): number {
  const p = g.getAttribute('position');
  const idx = g.getIndex();
  const n = idx ? idx.count : p.count;
  const v = (i: number) => new THREE.Vector3().fromBufferAttribute(p, idx ? idx.getX(i) : i);
  let sum = 0;
  for (let i = 0; i < n; i += 3) sum += v(i).dot(v(i + 1).cross(v(i + 2))) / 6;
  return sum;
}

describe.each(CREATABLE_SHAPES)('shape: %s', (shape) => {
  const create = (): Command => ({ type: 'create', shape, name: 'part', ...dimsFor(shape) });
  const made = () => {
    const s = new SceneStore();
    expect(s.execute(create(), meta).outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(0);
    expect(s.confirm(meta).outcome).toBe('committed');
    const id = s.getState().objects[0].id;
    return { s, id, get: () => s.getState().objects.find((o) => o.id === id)! };
  };

  it('creates with exactly its registered parameters', () => {
    expect(made().get().dimensions).toEqual(dimsFor(shape));
  });

  it('rejects a missing or non-positive parameter and guesses nothing', () => {
    for (const k of DIM_KEYS[shape]) {
      const s = new SceneStore();
      const { [k]: _omit, ...rest } = dimsFor(shape);
      expect(s.execute({ type: 'create', shape, ...rest }, meta).ok).toBe(false);
      expect(s.execute({ type: 'create', shape, ...dimsFor(shape), [k]: 0 }, meta).ok).toBe(false);
      expect(s.execute({ type: 'create', shape, ...dimsFor(shape), [k]: -3 }, meta).ok).toBe(false);
      expect(s.getState().pending).toBeNull();
      expect(s.getState().objects).toHaveLength(0);
    }
  });

  it('edits every parameter twice in a row', () => {
    const { s, id, get } = made();
    for (const k of DIM_KEYS[shape]) {
      // Shrinking a diameter keeps shape rules (capsule: height ≥ diameter) satisfied.
      for (const factor of k === 'diameter' ? [0.9, 0.8] : [1.5, 2]) {
        const value = VALID[k] * factor;
        expect(s.execute({ type: 'modify', target: id, [k]: value }, meta).outcome).toBe('pending');
        expect(s.confirm(meta).outcome).toBe('committed');
        expect(get().dimensions[k]).toBeCloseTo(value, 9);
      }
    }
  });

  it('moves, rotates, duplicates, renames, deletes, undoes and redoes', () => {
    const { s, id, get } = made();
    // Geometry changes are proposed first; non-geometry ones (rename) commit directly.
    const run = (c: Command) => {
      const r = s.execute(c, meta);
      expect(r.ok).toBe(true);
      if (r.outcome === 'pending') expect(s.confirm(meta).outcome).toBe('committed');
    };
    run({ type: 'move', target: id, x: 12 });
    expect(get().position.x).toBe(12);
    run({ type: 'rotate', target: id, axis: 'y', angle: 45 });
    expect(get().rotation.y).toBe(45);
    run({ type: 'rename', target: id, name: 'renamed' });
    run({ type: 'duplicate', target: id });
    expect(s.getState().objects).toHaveLength(2);
    expect(s.getState().objects[1].shape).toBe(shape);
    run({ type: 'delete', target: id });
    expect(s.getState().objects).toHaveLength(1);
    expect(s.undo(meta).ok).toBe(true);
    expect(s.getState().objects).toHaveLength(2);
    expect(s.redo(meta).ok).toBe(true);
    expect(s.getState().objects).toHaveLength(1);
  });

  it('mesh bounding box equals the declared extents, centred on the origin', () => {
    const g = makeGeometry({ shape, dimensions: dimsFor(shape) });
    g.computeBoundingBox();
    const e = extents(shape, dimsFor(shape));
    for (const k of ['x', 'y', 'z'] as const) {
      expect(g.boundingBox!.max[k] - g.boundingBox!.min[k]).toBeCloseTo(e[k], 3);
      expect(g.boundingBox!.max[k] + g.boundingBox!.min[k]).toBeCloseTo(0, 3);
    }
  });

  it('mesh volume matches the exact formula (and faces wind outward)', () => {
    const exact = volume({ shape, dimensions: dimsFor(shape) });
    const mesh = meshVolume(makeGeometry({ shape, dimensions: dimsFor(shape) }));
    expect(mesh).toBeGreaterThan(0);
    if (exact === null) return; // no closed form declared — nothing is claimed
    expect(Math.abs(mesh - exact) / exact).toBeLessThan(0.01); // tessellation of curved faces
  });

  it('exports to STL and is created by a typed command', () => {
    const { s } = made();
    expect(exportStl(s.getState().objects)).toMatch(/facet normal/);
    const text = `create a ${shape} named typed ${DIM_KEYS[shape].map((k) => `${k} ${VALID[k]} mm`).join(' ')}`;
    const p = parseCommand(text, null);
    expect(p.kind).toBe('command');
    if (p.kind !== 'command') return;
    expect(s.execute(p.command, meta).outcome).toBe('pending');
    s.confirm(meta);
    expect(s.getState().objects.at(-1)!.dimensions).toEqual(dimsFor(shape));
  });
});

describe('shape registry', () => {
  it('understands spoken aliases', () => {
    const p = parseCommand('create a hex prism 20 mm diameter and 30 mm tall', null);
    expect(p.kind === 'command' && p.command.type === 'create' && p.command.shape).toBe('prism');
    const q = parseCommand('make a dome 40 mm in diameter', null);
    expect(q.kind === 'command' && q.command.type === 'create' && q.command.shape).toBe('hemisphere');
  });

  it('keeps aliases out of object names and targets, and reads A by B by C for box-like shapes', () => {
    const p = parseCommand('create a hex prism named ramp pill, 30 mm diameter and 40 mm tall', null);
    expect(p.kind === 'command' && p.command.type === 'create' && [p.command.shape, p.command.name]).toEqual(['prism', 'ramp pill']);
    const mv = parseCommand('move the ramp to x 10 y 0 z 0', null);
    expect(mv.kind === 'command' && mv.command.type === 'move' && mv.command.target).toBe('ramp');
    const py = parseCommand('create a pyramid 40 by 40 by 30 mm', null);
    expect(py.kind === 'command' && py.command.type === 'create' && py.command).toMatchObject({ shape: 'pyramid', width: 40, depth: 40, height: 30 });
  });

  it('enforces rules between parameters', () => {
    const s = new SceneStore();
    const r = s.execute({ type: 'create', shape: 'capsule', diameter: 40, height: 30 }, meta);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/at least as tall/);
  });

  it('the Blender add-on builds exactly the shapes flagged blender: true', () => {
    const py = readFileSync(new URL('../blender/voicecad_bridge.py', import.meta.url), 'utf8');
    const listed = /BLENDER_SHAPES = \(([^)]*)\)/.exec(py)![1].match(/"(\w+)"/g)!.map((x) => x.replace(/"/g, '')).sort();
    // Catalogue shapes (shared/kitShapes.ts) need no entry: the add-on builds them from the description it is sent.
    expect(listed).toEqual(SHAPES.filter((k) => SHAPE_DEFS[k].blender && !('build' in SHAPE_DEFS[k])).sort());
    expect(py).toMatch(/def build_kit\(/);
  });
});

describe('star', () => {
  it('is a five-point star whose mesh matches the stated extents, centred, with a tip along -Z', async () => {
    const { makeGeometry } = await import('../shared/stl');
    const d = { diameter: 100, height: 4 };
    const g = makeGeometry({ shape: 'star', dimensions: d });
    g.computeBoundingBox();
    const b = g.boundingBox!;
    const e = SHAPE_DEFS.star.extents(d);
    expect(b.max.x - b.min.x).toBeCloseTo(e.x, 3);
    expect(b.max.y - b.min.y).toBeCloseTo(e.y, 3);
    expect(b.max.z - b.min.z).toBeCloseTo(e.z, 3);
    expect((b.max.x + b.min.x) / 2).toBeCloseTo(0, 3);
    expect((b.max.y + b.min.y) / 2).toBeCloseTo(0, 3);
    expect((b.max.z + b.min.z) / 2).toBeCloseTo(0, 3);
    // The lowest-Z point of the outline is a single tip on the centre line (x = 0).
    const pos = g.getAttribute('position');
    let tipX = NaN;
    for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i) - b.min.z) < 1e-3) tipX = pos.getX(i);
    expect(tipX).toBeCloseTo(0, 3);
  });
  it('is understood when typed', () => {
    const p = parseCommand('create a star 80 mm in diameter and 5 mm tall', null);
    expect(p.kind === 'command' && p.command.type === 'create' && p.command.shape).toBe('star');
  });
});
