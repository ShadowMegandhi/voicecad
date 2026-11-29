// Reference picture: upload, serve, clear, and delivery to the AI designer with a design request.
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import type { RefImage } from '../server/designer';
import { SceneStore } from '../server/store';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const chair = {
  status: 'design' as const, clarification: '', name: 'stool',
  parts: [{ name: 'seat', shape: 'box', width: 300, height: 30, depth: 300, diameter: null, x: 0, y: 15, z: 0, rotation_x: 0, rotation_y: 0, rotation_z: 0, color: null }],
  overall: { width: null, height: null, depth: null }, assumptions: ['seat 300 mm, estimated from the reference picture'],
};

const setup = async () => {
  const seen: { prompt: string; image?: RefImage }[] = [];
  const store = new SceneStore();
  const { app } = createApp(store, { tick: false, complete: async (prompt, image) => { seen.push({ prompt, image }); return chair; } });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { store, seen, base, post, close: () => server.close() };
};

describe('reference picture', () => {
  it('uploads, serves and clears', async () => {
    const { store, base, post, close } = await setup();
    try {
      expect((await post('/api/reference', { name: 'x.txt', dataUrl: 'data:text/plain;base64,aGk=' })).status).toBe(400);
      const r = await (await post('/api/reference', { name: 'chair photo.png', dataUrl: `data:image/png;base64,${PNG}`, width: 1, height: 1 })).json();
      expect(r).toMatchObject({ ok: true, reference: { name: 'chair photo.png', mediaType: 'image/png', width: 1, height: 1 } });
      expect(store.getState().reference?.name).toBe('chair photo.png');
      const img = await fetch(`${base}/api/reference`);
      expect(img.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await img.arrayBuffer()).toString('base64')).toBe(PNG);
      await post('/api/reference/clear', {});
      expect(store.getState().reference).toBeNull();
      expect((await fetch(`${base}/api/reference`)).status).toBe(404);
    } finally { close(); }
  });

  it('sends the picture to the AI designer and routes "like this" requests to it', async () => {
    const { seen, post, close } = await setup();
    try {
      await post('/api/text', { text: 'make me a stool' });
      expect(seen.at(-1)?.image).toBeUndefined();
      await post('/api/cancel', {});
      await post('/api/reference', { name: 'ref.png', dataUrl: `data:image/png;base64,${PNG}`, width: 1, height: 1 });
      // "make a desk ..." normally uses the built-in desk template; "like this" sends it to Claude with the picture.
      const r = await (await post('/api/text', { text: 'make a desk like this' })).json();
      expect(r).toMatchObject({ ok: true, outcome: 'pending' });
      expect(seen.at(-1)?.image).toEqual({ mediaType: 'image/png', data: PNG });
      expect(seen.at(-1)?.prompt).toMatch(/reference picture/i);
    } finally { close(); }
  });

  it('survives serialize/load (hosted mode)', () => {
    const s = new SceneStore();
    s.setReference({ name: 'a.png', mediaType: 'image/png', width: 2, height: 3, addedAt: 5 });
    expect(new SceneStore().load(s.serialize()).getState().reference).toMatchObject({ name: 'a.png', width: 2 });
  });
});

describe('reference picture does not take over ordinary edits', () => {
  it('"make it red" / "make it 50 mm tall" still edit the selected object; a bare "make it" goes to the designer', async () => {
    const { store, seen, post, close } = await setup();
    try {
      await post('/api/reference', { name: 'p.png', dataUrl: `data:image/png;base64,${PNG}`, width: 1, height: 1 });
      store.execute({ type: 'create', shape: 'box', name: 'plate', width: 80, height: 10, depth: 50 }, { source: 'manual' });
      store.confirm({ source: 'manual' });
      for (const text of ['make it red', 'make it 50 mm tall', 'make it bigger', 'make this green']) {
        await post('/api/text', { text });
        store.cancel({ source: 'manual' });
      }
      expect(seen).toHaveLength(0);
      await post('/api/text', { text: 'make it' });
      await post('/api/text', { text: 'design this please' });
      expect(seen).toHaveLength(2);
    } finally { close(); }
  });
});
