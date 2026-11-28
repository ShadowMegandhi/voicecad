// Blender finishes (materials, rounded edges, smoothing), Blender results (meshes, exports) and project names.
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import { meshKey } from '../shared/finish';

const meta = { source: 'text' as const };
const plate = (s: SceneStore) => {
  s.execute({ type: 'create', shape: 'box', name: 'plate', width: 80, height: 10, depth: 50 }, meta);
  s.confirm(meta);
  return s.getState().objects[0];
};

describe('parser: Blender finishes', () => {
  const p = (t: string) => parseCommand(t, null);
  it.each([
    ['make the desk top wood', { type: 'material', target: 'desk top', material: 'wood' }],
    ['use metal for the legs', { type: 'material', target: 'legs', material: 'metal' }],
    ['make the plate wooden', { type: 'material', target: 'plate', material: 'wood' }],
    ['round the edges of the plate 3 mm', { type: 'finish', target: 'plate', bevel: 3, unit: 'mm' }],
    ['round the plate edges by 0.5 cm', { type: 'finish', target: 'plate', bevel: 0.5, unit: 'cm' }],
    ['smooth the knob', { type: 'finish', target: 'knob', smooth: 2 }],
    ['smooth the knob to level 3', { type: 'finish', target: 'knob', smooth: 3 }],
    ['make the edges of the plate sharp', { type: 'finish', target: 'plate', bevel: 0 }],
    ['remove smoothing from the knob', { type: 'finish', target: 'knob', smooth: 0 }],
  ])('%s', (text, command) => {
    expect(p(text)).toMatchObject({ kind: 'command', command });
  });
  it('still parses colours', () => {
    expect(p('make the base plate blue')).toMatchObject({ kind: 'command', command: { type: 'color', color: 'blue' } });
  });
});

describe('store: materials and finishes', () => {
  it('sets a material immediately and undo restores it', () => {
    const s = new SceneStore();
    plate(s);
    const r = s.execute({ type: 'material', target: 'plate', material: 'Wood' }, meta);
    expect(r).toMatchObject({ ok: true, outcome: 'committed' });
    expect(s.getState().objects[0].material).toBe('wood');
    s.undo(meta);
    expect(s.getState().objects[0].material).toBeUndefined();
  });

  it('rejects unknown materials', () => {
    const s = new SceneStore();
    plate(s);
    expect(s.execute({ type: 'material', target: 'plate', material: 'cheese' }, meta).ok).toBe(false);
  });

  it('proposes rounded edges and needs confirmation', () => {
    const s = new SceneStore();
    plate(s);
    const r = s.execute({ type: 'finish', target: 'plate', bevel: 3 }, meta);
    expect(r).toMatchObject({ ok: true, outcome: 'pending' });
    expect(s.getState().objects[0].bevel).toBeUndefined();
    s.confirm(meta);
    expect(s.getState().objects[0].bevel).toBe(3);
  });

  it('converts bevel units and rejects impossible rounding', () => {
    const s = new SceneStore();
    plate(s);
    s.execute({ type: 'finish', target: 'plate', bevel: 0.2, unit: 'cm' }, meta);
    s.confirm(meta);
    expect(s.getState().objects[0].bevel).toBe(2);
    expect(s.execute({ type: 'finish', target: 'plate', bevel: 6 }, meta).ok).toBe(false); // ≥ half of 10 mm height
    expect(s.execute({ type: 'finish', target: 'plate', bevel: -1 }, meta).ok).toBe(false);
    expect(s.execute({ type: 'finish', target: 'plate', smooth: 4 }, meta).ok).toBe(false);
    expect(s.execute({ type: 'finish', target: 'plate' }, meta).ok).toBe(false);
  });

  it('asks Blender for the finished mesh, and accepts it only while it matches', () => {
    const s = new SceneStore();
    const obj = plate(s);
    expect(s.blenderScene('5.3', null).objects[0]).toMatchObject({ wantMesh: false });
    s.execute({ type: 'finish', target: 'plate', smooth: 2 }, meta);
    s.confirm(meta);
    const sent = s.blenderScene('5.3', null).objects[0];
    expect(sent.wantMesh).toBe(true);
    expect(s.blenderMeshUploaded(obj.id, 'stale')).toBe(false);
    expect(s.blenderMeshUploaded(obj.id, sent.meshKey)).toBe(true);
    expect(s.getState().blenderMeshes).toEqual({ [obj.id]: sent.meshKey });
    expect(s.blenderScene('5.3', null).objects[0].wantMesh).toBe(false);
    // Changing the shape makes the uploaded mesh stale.
    s.execute({ type: 'modify', target: 'plate', width: 90 }, meta);
    s.confirm(meta);
    expect(s.getState().blenderMeshes).toEqual({});
    expect(s.blenderScene('5.3', null).objects[0].wantMesh).toBe(true);
  });

  it('describes materials and finishes to the AI designer', () => {
    const s = new SceneStore();
    plate(s);
    s.execute({ type: 'material', target: 'plate', material: 'metal' }, meta);
    s.execute({ type: 'finish', target: 'plate', bevel: 2, smooth: 1 }, meta);
    s.confirm(meta);
    expect(s.describe()).toMatch(/material metal; edges rounded 2 mm; smoothing level 1/);
  });
});

describe('store: exports and project name', () => {
  it('needs Blender connected to export, then tracks the job', () => {
    const s = new SceneStore();
    plate(s);
    expect(() => s.requestExport('fbx')).toThrow(/Connect Blender/);
    s.blenderScene('5.3', 1);
    expect(() => s.requestExport('stl')).toThrow(/glb, fbx, obj/);
    const job = s.requestExport('fbx');
    expect(s.blenderScene('5.3', 1).exports).toEqual([job]);
    expect(s.finishExport(job.id, { size: 1234 })).toBe(true);
    expect(s.getState().exports[0]).toMatchObject({ status: 'ready', size: 1234 });
    expect(s.blenderScene('5.3', 1).exports).toEqual([]);
  });

  it('renames the project', () => {
    const s = new SceneStore();
    expect(s.getState().projectName).toBe('Untitled project');
    s.setProjectName('  Garage   shelf ');
    expect(s.getState().projectName).toBe('Garage shelf');
    expect(() => s.setProjectName('   ')).toThrow();
  });

  it('keeps everything across serialize/load (hosted mode)', () => {
    const s = new SceneStore();
    const obj = plate(s);
    s.setProjectName('Desk');
    s.execute({ type: 'finish', target: 'plate', smooth: 1 }, meta);
    s.confirm(meta);
    s.blenderMeshUploaded(obj.id, meshKey(s.getState().objects[0]));
    const copy = new SceneStore().load(s.serialize());
    expect(copy.getState()).toMatchObject({ projectName: 'Desk', blenderMeshes: s.getState().blenderMeshes });
  });
});

describe('HTTP: Blender results', () => {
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

  it('accepts a matching mesh upload and serves it back', async () => {
    const { store, base, post, close } = await setup();
    try {
      const obj = plate(store);
      store.execute({ type: 'finish', target: 'plate', bevel: 2 }, meta);
      store.confirm(meta);
      const key = meshKey(store.getState().objects[0]);
      const mesh = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };
      expect(await (await post('/api/blender/mesh', { id: obj.id, key: 'zzz', ...mesh })).json()).toMatchObject({ ok: false, stale: true });
      expect((await post('/api/blender/mesh', { id: obj.id, key, positions: [0, 0], indices: [0] })).status).toBe(400);
      expect((await post('/api/blender/mesh', { id: obj.id, key, positions: mesh.positions, indices: [0, 1, 9] })).status).toBe(400);
      expect(await (await post('/api/blender/mesh', { id: obj.id, key, ...mesh })).json()).toEqual({ ok: true });
      expect(await (await fetch(`${base}/api/blender/mesh/${obj.id}`)).json()).toEqual(mesh);
    } finally { close(); }
  });

  it('runs an export round trip', async () => {
    const { store, base, post, close } = await setup();
    try {
      plate(store);
      expect((await post('/api/export/request', { format: 'glb' })).status).toBe(422); // Blender not connected
      store.blenderScene('5.3', 1);
      const { job } = await (await post('/api/export/request', { format: 'glb' })).json();
      const data = Buffer.from('glTF-binary-test').toString('base64');
      expect(await (await post(`/api/blender/export/${job.id}`, { data })).json()).toEqual({ ok: true });
      const file = await fetch(`${base}/api/export/file/${job.id}`);
      expect(file.headers.get('content-disposition')).toMatch(/untitled-project\.glb/);
      expect(Buffer.from(await file.arrayBuffer()).toString()).toBe('glTF-binary-test');
    } finally { close(); }
  });

  it('reports an export failure from Blender', async () => {
    const { store, post, close } = await setup();
    try {
      plate(store);
      store.blenderScene('5.3', 1);
      const { job } = await (await post('/api/export/request', { format: 'obj' })).json();
      await post(`/api/blender/export/${job.id}`, { error: 'exporter missing' });
      expect(store.getState().exports[0]).toMatchObject({ status: 'failed', message: 'exporter missing' });
    } finally { close(); }
  });

  it('renames the project and summarises it', async () => {
    const { base, post, close } = await setup();
    try {
      expect(await (await post('/api/project', { name: 'Shelf' })).json()).toEqual({ ok: true, name: 'Shelf' });
      expect((await post('/api/project', { name: ' ' })).status).toBe(422);
      expect(await (await fetch(`${base}/api/summary`)).json()).toEqual({ name: 'Shelf', objects: 0, revision: 0 });
    } finally { close(); }
  });
});
