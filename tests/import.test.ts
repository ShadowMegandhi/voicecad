// Importing 3D model files (STL / OBJ) into a project, and opening exported project files.
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { SceneStore } from '../server/store';
import { decodeMesh, encodeMesh } from '../shared/imported';
import { makeGeometry } from '../shared/stl';
import { registerImportedMesh } from '../shared/imported';
import { fileKind, parseModel } from '../src/importModel';

// A 20 x 10 x 40 mm box (Z up, as STL usually is) written as an ASCII STL: 12 triangles.
function boxStl(w: number, d: number, h: number): string {
  const v = [[0, 0, 0], [w, 0, 0], [w, d, 0], [0, d, 0], [0, 0, h], [w, 0, h], [w, d, h], [0, d, h]];
  const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const tri = (a: number[], b: number[], c: number[]) =>
    `facet normal 0 0 0\nouter loop\nvertex ${a.join(' ')}\nvertex ${b.join(' ')}\nvertex ${c.join(' ')}\nendloop\nendfacet\n`;
  return `solid box\n${quads.map(([a, b, c, e]) => tri(v[a], v[b], v[c]) + tri(v[a], v[c], v[e])).join('')}endsolid box\n`;
}
const OBJ = 'v 0 0 0\nv 30 0 0\nv 0 60 0\nv 0 0 90\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\n';

const setup = async () => {
  const store = new SceneStore();
  const { app } = createApp(store, { tick: false, complete: async () => { throw new Error('no AI in tests'); } });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { store, base, post, close: () => server.close() };
};

describe('reading model files', () => {
  it('reads an STL as millimetres with Z up and normalises it', async () => {
    const m = await parseModel(new File([boxStl(20, 10, 40)], 'Bracket v2.stl'));
    // STL Z (40) becomes VoiceCAD height (Y); STL Y (10) becomes depth.
    expect([m.width, m.height, m.depth]).toEqual([20, 40, 10]);
    expect(m.triangles).toBe(12);
    const mesh = decodeMesh(m.mesh);
    if (typeof mesh === 'string') throw new Error(mesh);
    expect(mesh.positions.length / 3).toBe(8); // shared corners were merged
    expect(Math.min(...mesh.positions)).toBeCloseTo(-0.5);
    expect(Math.max(...mesh.positions)).toBeCloseTo(0.5);
  });

  it('reads an OBJ with Y up', async () => {
    const m = await parseModel(new File([OBJ], 'tetra.obj'));
    expect([m.width, m.height, m.depth]).toEqual([30, 60, 90]);
    expect(m.triangles).toBe(4);
  });

  it('rejects files it cannot use, with a readable reason', async () => {
    await expect(parseModel(new File(['hello'], 'notes.txt'))).rejects.toThrow(/STL, OBJ, GLB, PLY/);
    await expect(parseModel(new File(['v 0 0 0\nv 1 0 0\n'], 'points.obj'))).rejects.toThrow(/no 3D surfaces/);
    expect(fileKind(new File([''], 'a.GLB'))).toBe('model');
    expect(fileKind(new File([''], 'desk.json'))).toBe('project');
    expect(fileKind(new File([''], 'a.png'))).toBeNull();
  });

  it('rejects damaged mesh data', () => {
    expect(decodeMesh(null)).toMatch(/missing/);
    expect(decodeMesh({ positions: 'AAAA', indices: 'AAAA' })).toMatch(/damaged/);
    const bad = encodeMesh({ positions: new Float32Array([0, 0, 0, 0.5, 0, 0, 0, 0.5, 0]), indices: new Uint32Array([0, 1, 7]) });
    expect(decodeMesh(bad)).toMatch(/bad triangle/);
    const far = encodeMesh({ positions: new Float32Array([0, 0, 0, 9, 0, 0, 0, 0.5, 0]), indices: new Uint32Array([0, 1, 2]) });
    expect(decodeMesh(far)).toMatch(/outside/);
  });
});

describe('importing a model into a project', () => {
  it('proposes it, builds it at its size, resizes it, and refuses one without a file', async () => {
    const { store, base, post, close } = await setup();
    try {
      const m = await parseModel(new File([boxStl(20, 10, 40)], 'Bracket v2.stl'));
      const r = await (await post('/api/import/model', m)).json();
      expect(r).toMatchObject({ ok: true, outcome: 'pending' });
      expect(store.getState().objects).toHaveLength(0); // nothing applied before confirm
      store.confirm({ source: 'manual' });
      const obj = store.getState().objects[0];
      expect(obj).toMatchObject({ name: 'Bracket v2', shape: 'import', dimensions: { width: 20, height: 40, depth: 10 }, position: { x: 0, y: 20, z: 0 } });

      // The stored mesh is served back and draws at the object's real size.
      const wire = await (await fetch(`${base}/api/import/model/${obj.meshId}`)).json();
      const mesh = decodeMesh(wire);
      if (typeof mesh === 'string') throw new Error(mesh);
      registerImportedMesh(obj.meshId!, mesh);
      const g = makeGeometry(obj);
      g.computeBoundingBox();
      expect(g.boundingBox!.max.toArray().map((n) => Math.round(n * 2))).toEqual([20, 40, 10]);

      // It resizes like any shape, and a second copy of the same file gets its own name.
      store.execute({ type: 'modify', target: 'Bracket v2', height: 80 }, { source: 'text' });
      store.confirm({ source: 'text' });
      expect(store.getState().objects[0].dimensions.height).toBe(80);
      await post('/api/import/model', m);
      expect(store.getState().pending?.interpreted).toMatch(/Bracket v2 2/);
      store.cancel({ source: 'manual' });

      expect(store.execute({ type: 'create', shape: 'import', width: 1, height: 1, depth: 1 }, { source: 'text' })).toMatchObject({ ok: false });
      expect((await post('/api/import/model', { ...m, mesh: { positions: 'AAAA', indices: 'AAAA' } })).status).toBe(400);
      expect((await fetch(`${base}/api/import/model/nope`)).status).toBe(404);
    } finally { close(); }
  });
});

describe('opening a project file', () => {
  it('round-trips a project, including an imported model, into a new project', async () => {
    const a = await setup();
    const b = await setup();
    try {
      a.store.setProjectName('Shelf bracket');
      a.store.execute({ type: 'create', shape: 'box', name: 'plate', width: 80, height: 10, depth: 50 }, { source: 'text' });
      a.store.confirm({ source: 'text' });
      a.store.execute({ type: 'material', target: 'plate', material: 'wood' }, { source: 'text' });
      a.store.execute({ type: 'hole', target: 'plate', diameter: 8 }, { source: 'text' });
      a.store.confirm({ source: 'text' });
      await a.post('/api/import/model', await parseModel(new File([OBJ], 'tetra.obj')));
      a.store.confirm({ source: 'manual' });

      const file = { project: 'Shelf bracket', ...(await (await fetch(`${a.base}/api/export/json`)).json()) };
      expect(Object.keys(file.meshes)).toHaveLength(1);

      const r = await (await b.post('/api/import/project', { project: file })).json();
      expect(r).toEqual({ ok: true, objects: 2, name: 'Shelf bracket' });
      const [plate, tetra] = b.store.getState().objects;
      expect(plate).toMatchObject({ name: 'plate', material: 'wood', dimensions: { width: 80, height: 10, depth: 50 } });
      expect(plate.holes).toHaveLength(1);
      expect(tetra).toMatchObject({ shape: 'import', dimensions: { width: 30, height: 60, depth: 90 } });
      expect((await fetch(`${b.base}/api/import/model/${tetra.meshId}`)).status).toBe(200);
      expect(b.store.getState().canUndo).toBe(false);

      // Only into an empty project.
      expect((await b.post('/api/import/project', { project: file })).status).toBe(422);
    } finally { a.close(); b.close(); }
  });

  it('refuses files that are not usable projects', async () => {
    const { store, post, close } = await setup();
    try {
      const bad = async (project: unknown) => (await (await post('/api/import/project', { project })).json()).message as string;
      expect(await bad({ hello: 1 })).toMatch(/not a VoiceCAD project/);
      expect(await bad({ app: 'VoiceCAD', objects: [{ shape: 'dragon' }] })).toMatch(/unknown shape/);
      expect(await bad({ app: 'VoiceCAD', objects: [{ shape: 'box', dimensions: { width: 1, height: -2, depth: 1 }, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }] })).toMatch(/not above 0/);
      expect(await bad({ app: 'VoiceCAD', objects: [{ shape: 'box', dimensions: { width: 1, height: 2, depth: 1 }, position: { x: 'a' }, rotation: {} }] })).toMatch(/bad number/);
      expect(await bad({ app: 'VoiceCAD', objects: [{ shape: 'import', meshId: 'abcdefgh1234', dimensions: { width: 1, height: 2, depth: 1 }, position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }] })).toMatch(/missing the data/);
      expect(store.getState().objects).toHaveLength(0);
    } finally { close(); }
  });
});
