// Box selection (hold L + drag) selects an explicit id list; Delete on a multi-selection is one confirmable proposal.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SceneStore } from '../server/store';
import type { CadObject, Command, CommandMeta } from '../shared/types';
import { screenBounds } from '../src/boxSelect';

const M: CommandMeta = { source: 'manual' };
const run = (s: SceneStore, c: Command) => {
  const r = s.execute(c, M);
  return r.outcome === 'pending' ? s.confirm(M) : r;
};
const named = (s: SceneStore, name: string) => s.getState().objects.find((o) => o.name === name) as CadObject;

function scene() {
  const s = new SceneStore();
  run(s, { type: 'create', shape: 'box', name: 'a', width: 10, height: 10, depth: 10 });
  run(s, { type: 'create', shape: 'box', name: 'b', width: 10, height: 10, depth: 10, position: { x: 50, y: 5, z: 0 } });
  run(s, { type: 'create', shape: 'box', name: 'c', width: 10, height: 10, depth: 10, position: { x: 100, y: 5, z: 0 } });
  return s;
}

describe('box selection', () => {
  it('replaces the selection with exactly the given ids, ignoring unknown ones', () => {
    const s = scene();
    s.execute({ type: 'select', target: null, targets: [named(s, 'a').id, named(s, 'c').id, 'nope'] }, M);
    expect(s.getState().selectedIds).toEqual([named(s, 'a').id, named(s, 'c').id]);
  });
  it('adds to the selection with add', () => {
    const s = scene();
    s.execute({ type: 'select', target: 'b' }, M);
    s.execute({ type: 'select', target: null, targets: [named(s, 'c').id], add: true }, M);
    expect(s.getState().selectedIds).toEqual([named(s, 'b').id, named(s, 'c').id]);
  });
  it('an empty box clears the selection and changes no geometry', () => {
    const s = scene();
    const rev = s.getState().revision;
    s.execute({ type: 'select', target: 'b' }, M);
    s.execute({ type: 'select', target: null, targets: [] }, M);
    expect(s.getState().selectedIds).toEqual([]);
    expect(s.getState().revision).toBe(rev);
  });
  it('projects an object in front of the camera onto the screen', () => {
    const cam = new THREE.PerspectiveCamera(38, 1, 1, 5000);
    cam.position.set(0, 0, 200); cam.lookAt(0, 0, 0); cam.updateMatrixWorld(); cam.updateProjectionMatrix();
    const s = scene();
    const b = screenBounds({ ...named(s, 'a'), position: { x: 0, y: 0, z: 0 } }, cam, 800, 800)!;
    expect(b.minX).toBeLessThan(400); expect(b.maxX).toBeGreaterThan(400);
    expect(b.minY).toBeLessThan(400); expect(b.maxY).toBeGreaterThan(400);
    cam.position.set(0, 0, -200); cam.lookAt(0, 0, -1000); cam.updateMatrixWorld();
    expect(screenBounds({ ...named(s, 'a'), position: { x: 0, y: 0, z: 0 } }, cam, 800, 800)).toBeNull(); // behind
  });
});

describe('deleting several objects', () => {
  it('is one pending proposal; nothing is removed until confirmed', () => {
    const s = scene();
    const r = s.execute({ type: 'delete', targets: [named(s, 'a').id, named(s, 'b').id] }, M);
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(3);
    s.confirm(M);
    expect(s.getState().objects.map((o) => o.name)).toEqual(['c']);
    s.undo(M);
    expect(s.getState().objects).toHaveLength(3);
  });
  it('cancel leaves everything in place', () => {
    const s = scene();
    s.execute({ type: 'delete', targets: [named(s, 'a').id, named(s, 'b').id] }, M);
    s.cancel(M);
    expect(s.getState().objects).toHaveLength(3);
  });
  it('a single target behaves like a normal delete; unknown targets are rejected', () => {
    const s = scene();
    expect(s.execute({ type: 'delete', targets: [named(s, 'a').id] }, M).outcome).toBe('pending');
    s.cancel(M);
    const bad = s.execute({ type: 'delete', targets: ['missing object'] }, M);
    expect(bad.ok).toBe(false);
    expect(s.getState().objects).toHaveLength(3);
  });
});
