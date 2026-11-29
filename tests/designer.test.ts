// The AI designer, exercised through the real HTTP API with a stand-in for the Claude call.
// (No network or API key in tests; the live Claude request itself is not covered here.)
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { type Complete, type Design, toCommand } from '../server/designer';
import { SceneStore } from '../server/store';
import type { CommandResult } from '../shared/types';

const part = (name: string, shape: 'box' | 'cylinder', dims: Partial<Design['parts'][number]>, x: number, y: number, z: number): Design['parts'][number] => ({
  name, shape, width: null, height: null, depth: null, diameter: null, x, y, z, rotation_x: 0, rotation_y: 0, rotation_z: 0, color: null, ...dims,
});
function chair(totalHeight: number): Design {
  const back = totalHeight - 450;
  return {
    status: 'design', clarification: '', name: 'chair',
    parts: [
      part('seat', 'box', { width: 450, height: 40, depth: 450 }, 0, 430, 0),
      ...[[-200, -200], [200, -200], [200, 200], [-200, 200]].map(([x, z], i) => part(`leg ${i + 1}`, 'cylinder', { diameter: 40, height: 410 }, x, 205, z)),
      part('backrest', 'box', { width: 450, height: back, depth: 30 }, 0, 450 + back / 2, -210),
    ],
    overall: { width: null, height: 900, depth: null },
    assumptions: ['seat 450 mm square', 'leg diameter 40 mm'],
  };
}

async function serve(complete?: Complete) {
  const store = new SceneStore();
  const { app } = createApp(store, { complete });
  const http = app.listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown) =>
    (await (await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json()) as CommandResult;
  return { store, post, close: () => http.close() };
}

describe('AI designer', () => {
  it('drafts a multi-part design that is only proposed, and retries when validation rejects the draft', async () => {
    const prompts: string[] = [];
    const s = await serve(async (prompt) => {
      prompts.push(prompt);
      return chair(prompts.length === 1 ? 1000 : 900); // first draft is 100 mm too tall
    });
    const r = await s.post('/api/text', { text: 'make me a chair about 90 cm tall' });
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('The scene is empty.');
    expect(prompts[1]).toContain('parts span 1000 mm in height, but the requested overall height is 900 mm');
    expect(r.outcome).toBe('pending');
    expect(r.operation!.items).toHaveLength(6);
    expect(r.operation!.changes[0].to).toBe('450 × 900 × 450 mm');
    expect(r.operation!.warnings[0]).toMatch(/drafted by AI .* check every size/);
    expect(r.operation!.warnings.join(' ')).toContain('leg diameter 40 mm');
    expect(s.store.getState().objects).toHaveLength(0); // nothing applied without confirmation
    expect(s.store.getState().ai).toEqual({ enabled: true, model: 'claude-opus-5-5', busy: false });
    await s.post('/api/confirm', {});
    expect(s.store.getState().objects.map((o) => o.name)).toContain('chair backrest');
    s.close();
  });

  it('relays a clarification as a rejection and gives up after repeated invalid drafts', async () => {
    let calls = 0;
    const s = await serve(async () => {
      calls++;
      return calls === 1 ? { ...chair(900), status: 'clarify', clarification: 'Please describe a physical object.' } : chair(1000);
    });
    expect((await s.post('/api/design', { text: 'make it nicer' })).message).toBe('Please describe a physical object.');
    const r = await s.post('/api/design', { text: 'a chair 90 cm tall' });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/failed validation 3 times/);
    expect(calls).toBe(4);
    expect(s.store.getState().pending).toBeNull();
    expect(s.store.getState().objects).toHaveLength(0);
    s.close();
  });

  it('is off without an API key: desks still work, other objects are rejected clearly', async () => {
    const s = await serve();
    expect(s.store.getState().ai.enabled).toBe(false);
    expect((await s.post('/api/text', { text: 'make me a desk 1 m high, 3 m wide and 2 m deep' })).outcome).toBe('pending');
    expect((await s.post('/api/design', { text: 'a chair' })).message).toMatch(/AI designer is off/);
    expect((await s.post('/api/text', { text: 'make me a chair' })).message).toMatch(/Unsupported shape "chair"/);
    s.close();
  });
});

describe('assumed materials on painted designs', () => {
  const part = (name: string, color: string, material: 'metal' | 'wood' | null) => ({
    name, shape: 'box', width: 10, height: 10, depth: 10, diameter: null, x: 0, y: 5, z: 0, rotation_x: 0, rotation_y: 0, rotation_z: 0, color, material,
  });
  const draft = (parts: ReturnType<typeof part>[]) => ({
    status: 'design' as const, clarification: '', name: 'thing', parts, overall: { width: null, height: null, depth: null }, assumptions: [],
  });
  const materials = (c: ReturnType<typeof toCommand>) => (c as { parts: { material?: string }[] }).parts.map((p) => p.material);
  it('a red, white and blue shield does not become metal unless the user asked for metal', () => {
    const shield = draft([part('red ring', '#b22234', 'metal'), part('white ring', '#f2f2f2', 'metal'), part('blue centre', '#1c3f94', 'metal')]);
    expect(materials(toCommand(shield, 'design a Captain America shield'))).toEqual([undefined, undefined, undefined]);
    expect(materials(toCommand(shield, 'design a metal Captain America shield'))).toEqual(['metal', 'metal', 'metal']);
  });
  it('metal is kept only when the user names it; wood is left alone', () => {
    const desk = draft([part('top', '#a0703f', 'wood'), part('leg', '#8e949c', 'metal')]);
    expect(materials(toCommand(desk, 'make me a desk'))).toEqual(['wood', undefined]);
    expect(materials(toCommand(desk, 'make me a desk with a wooden top and steel legs'))).toEqual(['wood', 'metal']);
  });
});
