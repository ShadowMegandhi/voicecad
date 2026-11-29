import { describe, expect, it } from 'vitest';
import { surfaceArea, volume } from '../shared/geometry';
import { toMm } from '../shared/units';
import { SceneStore } from '../server/store';
import type { CommandMeta } from '../shared/types';

const M: CommandMeta = { source: 'manual' };
const basePlate = { type: 'create', shape: 'box', name: 'base plate', width: 80, depth: 50, height: 10 } as const;

function withPlate() {
  const s = new SceneStore();
  s.execute(basePlate, M);
  s.confirm(M);
  return s;
}

describe('unit conversion', () => {
  it('converts to millimetres', () => {
    expect(toMm(5, 'mm')).toBe(5);
    expect(toMm(2.5, 'cm')).toBe(25);
    expect(toMm(1.2, 'm')).toBe(1200);
    expect(toMm(2, 'inches')).toBe(50.8);
    expect(toMm(1, 'in')).toBe(25.4);
    expect(toMm(3, undefined)).toBe(3);
  });
  it('rejects unsupported units', () => {
    expect(() => toMm(1, 'furlongs')).toThrow(/Unsupported unit/);
    const s = new SceneStore();
    const r = s.execute({ ...basePlate, unit: 'feet' }, M);
    expect(r.ok).toBe(false);
    expect(s.getState().pending).toBeNull();
  });
  it('stores created dimensions in mm', () => {
    const s = new SceneStore();
    const r = s.execute({ type: 'create', shape: 'box', width: 2, height: 1, depth: 3, unit: 'in' }, M);
    expect(r.operation!.after!.dimensions).toEqual({ width: 50.8, height: 25.4, depth: 76.2 });
  });
});

describe('shape dimensions, volume and area', () => {
  it('box', () => {
    const d = { width: 80, height: 10, depth: 50 };
    expect(volume({ shape: 'box', dimensions: d })).toBe(40000);
    expect(surfaceArea({ shape: 'box', dimensions: d })).toBe(2 * (800 + 4000 + 500));
  });
  it('cylinder', () => {
    const d = { diameter: 20, height: 30 };
    expect(volume({ shape: 'cylinder', dimensions: d })).toBeCloseTo(Math.PI * 100 * 30, 9);
    expect(surfaceArea({ shape: 'cylinder', dimensions: d })).toBeCloseTo(2 * Math.PI * 10 * 40, 9);
  });
  it('sphere', () => {
    expect(volume({ shape: 'sphere', dimensions: { diameter: 20 } })).toBeCloseTo((4 / 3) * Math.PI * 1000, 9);
    expect(surfaceArea({ shape: 'sphere', dimensions: { diameter: 20 } })).toBeCloseTo(400 * Math.PI, 9);
  });
  it('radius becomes diameter; new objects rest on the ground', () => {
    const s = new SceneStore();
    const r = s.execute({ type: 'create', shape: 'cylinder', radius: 10, height: 30 }, M);
    expect(r.operation!.after!.dimensions).toEqual({ diameter: 20, height: 30 });
    expect(r.operation!.after!.position).toEqual({ x: 0, y: 15, z: 0 });
  });
});

describe('validation', () => {
  const bad = (cmd: Parameters<SceneStore['execute']>[0], pattern: RegExp, s = withPlate()) => {
    const before = JSON.stringify(s.getState().objects);
    const r = s.execute(cmd, M);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(pattern);
    expect(JSON.stringify(s.getState().objects)).toBe(before);
    expect(s.getState().pending).toBeNull();
    expect(s.getState().canUndo).toBe(true); // only the original create
    return s;
  };
  it('rejects negative, zero and non-finite dimensions', () => {
    bad({ type: 'modify', target: 'base plate', height: -5 }, /Height must be greater than 0 mm/);
    bad({ type: 'modify', target: 'base plate', width: 0 }, /Width must be greater than 0 mm/);
    bad({ type: 'modify', target: 'base plate', depth: Infinity }, /finite/);
    bad({ type: 'modify', target: 'base plate', depth: NaN }, /finite/);
  });
  it('rejects unsupported shapes', () => {
    // The example here has to be a shape nobody builds: cones and then toruses became registered shapes.
    bad({ type: 'create', shape: 'tesseract', diameter: 5, height: 5 }, /Unsupported shape/);
  });
  it('rejects conflicting radius and diameter, accepts consistent ones', () => {
    bad({ type: 'create', shape: 'sphere', diameter: 20, radius: 15 }, /Diameter and radius are inconsistent/);
    const s = new SceneStore();
    expect(s.execute({ type: 'create', shape: 'sphere', diameter: 20, radius: 10 }, M).ok).toBe(true);
  });
  it('rejects missing measurements instead of guessing', () => {
    bad({ type: 'create', shape: 'box', name: 'b', width: 10 }, /Please specify the height and depth/);
    bad({ type: 'create', shape: 'cylinder', height: 10 }, /Please specify the diameter/);
  });
  it('rejects dimensions that do not apply to the shape', () => {
    bad({ type: 'modify', target: 'base plate', diameter: 10 }, /box has no diameter/);
  });
  it('rejects unspecified modification values', () => {
    bad({ type: 'modify', target: 'base plate' }, /Please specify the new width, height or depth/);
  });
  it('rejects unknown objects and duplicate names', () => {
    bad({ type: 'modify', target: 'flange', width: 5 }, /No object named "flange"/);
    bad({ ...basePlate }, /already exists/);
  });
  it('rejects ambiguous references', () => {
    const s = withPlate();
    s.execute({ type: 'create', shape: 'box', name: 'top plate', width: 10, height: 10, depth: 10, position: { x: 200 } }, M);
    s.confirm(M);
    const r = s.execute({ type: 'modify', target: 'plate', width: 5 }, M);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^Two objects match that name \(base plate, top plate\)\. Select an object\.$/);
    expect(s.execute({ type: 'modify', target: 'top plate', width: 5 }, M).ok).toBe(true);
  });
  it('rejected commands are logged but never enter undo history', () => {
    const s = new SceneStore();
    s.execute({ type: 'create', shape: 'box', width: -1, height: 1, depth: 1 }, M);
    expect(s.getState().canUndo).toBe(false);
    expect(s.getState().history.at(-1)!.status).toBe('rejected');
  });
});

describe('PrecisionGuard', () => {
  it('a proposal does not mutate committed geometry', () => {
    const s = withPlate();
    const before = s.getState();
    const r = s.execute({ type: 'modify', target: 'base plate', width: 100 }, M);
    expect(r.outcome).toBe('pending');
    const after = s.getState();
    expect(after.objects).toEqual(before.objects);
    expect(after.revision).toBe(before.revision);
    expect(after.pending!.before!.dimensions.width).toBe(80);
    expect(after.pending!.after!.dimensions.width).toBe(100);
  });
  it('editing one dimension preserves the others', () => {
    const s = withPlate();
    s.execute({ type: 'modify', target: 'base plate', width: 100 }, M);
    s.confirm(M);
    const o = s.getState().objects[0];
    expect(o.dimensions).toEqual({ width: 100, height: 10, depth: 50 });
    expect(o.position).toEqual({ x: 0, y: 5, z: 0 });
  });
  it('confirm applies exactly once; duplicate confirmation is rejected', () => {
    const s = withPlate();
    const op = s.execute({ type: 'move', target: 'base plate', x: 10, relative: true }, M).operation!;
    expect(s.confirm(M, op.id).ok).toBe(true);
    expect(s.getState().objects[0].position.x).toBe(10);
    const rev = s.getState().revision;
    const dup = s.confirm(M, op.id);
    expect(dup.ok).toBe(false);
    expect(dup.message).toMatch(/already confirmed/);
    expect(s.getState().objects[0].position.x).toBe(10);
    expect(s.getState().revision).toBe(rev);
  });
  it('cancel preserves the original geometry and adds no undo step', () => {
    const s = withPlate();
    const before = s.getState().objects;
    s.execute({ type: 'modify', target: 'base plate', width: 100 }, M);
    expect(s.cancel(M).ok).toBe(true);
    expect(s.getState().objects).toEqual(before);
    expect(s.getState().pending).toBeNull();
    expect(s.undo(M).ok).toBe(true); // undoes the create — the only committed step
    expect(s.getState().objects).toEqual([]);
    expect(s.getState().canUndo).toBe(false);
  });
  it('a correction replaces the pending proposal; the stale one cannot be confirmed', () => {
    const s = withPlate();
    const first = s.execute({ type: 'modify', target: 'base plate', width: 100 }, M).operation!;
    const second = s.execute({ type: 'modify', target: 'base plate', width: 90 }, M).operation!;
    expect(s.getState().objects[0].dimensions.width).toBe(80);
    const stale = s.confirm(M, first.id);
    expect(stale.ok).toBe(false);
    expect(stale.message).toMatch(/Stale confirmation/);
    expect(s.getState().objects[0].dimensions.width).toBe(80);
    expect(s.confirm(M, second.id).ok).toBe(true);
    expect(s.getState().objects[0].dimensions.width).toBe(90);
  });
  it('rejects a confirmation made against an outdated scene revision', () => {
    const s = withPlate();
    const op = s.execute({ type: 'modify', target: 'base plate', width: 100 }, M).operation!;
    const r = s.confirm(M, op.id, op.baseRevision - 1);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Stale confirmation/);
    expect(s.getState().objects[0].dimensions.width).toBe(80);
  });
  it('an invalid command leaves an existing pending proposal untouched', () => {
    const s = withPlate();
    const op = s.execute({ type: 'modify', target: 'base plate', width: 100 }, M).operation!;
    expect(s.execute({ type: 'modify', target: 'base plate', height: -5 }, M).ok).toBe(false);
    expect(s.getState().pending!.id).toBe(op.id);
  });
  it('deletion needs confirmation, even in Rapid Mode', () => {
    const s = withPlate();
    s.setPrecisionMode(false);
    expect(s.execute({ type: 'modify', target: 'base plate', width: 100 }, M).outcome).toBe('committed');
    const r = s.execute({ type: 'delete', target: 'base plate' }, M);
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(1);
    s.confirm(M);
    expect(s.getState().objects).toHaveLength(0);
  });
  it('place_on_top centres the boss on the plate at Y = 25', () => {
    const s = withPlate();
    s.execute({ type: 'create', shape: 'cylinder', name: 'mounting boss', diameter: 20, height: 30, position: { x: 40 } }, M);
    s.confirm(M);
    s.execute({ type: 'place_on_top', target: 'mounting boss', base: 'base plate' }, M);
    s.confirm(M);
    expect(s.getState().objects[1].position).toEqual({ x: 0, y: 25, z: 0 });
  });
});

describe('undo / redo', () => {
  it('restore exact state; new commits clear redo', () => {
    const s = withPlate();
    const v1 = s.getState().objects;
    s.execute({ type: 'modify', target: 'base plate', width: 90, height: 12.5 }, M);
    s.confirm(M);
    const v2 = s.getState().objects;
    expect(s.undo(M).ok).toBe(true);
    expect(s.getState().objects).toEqual(v1);
    expect(s.redo(M).ok).toBe(true);
    expect(s.getState().objects).toEqual(v2);
    s.undo(M);
    s.execute({ type: 'color', target: 'base plate', color: 'red' }, M);
    expect(s.getState().canRedo).toBe(false);
    expect(s.redo(M).ok).toBe(false);
  });
  it('export contains committed parametric state only', () => {
    const s = withPlate();
    s.execute({ type: 'create', shape: 'sphere', name: 'ghost', diameter: 5 }, M);
    const project = s.exportProject();
    expect(project.units.length).toBe('mm');
    expect(project.objects.map((o) => o.name)).toEqual(['base plate']);
    expect(JSON.stringify(project)).not.toContain('ghost');
  });
});
