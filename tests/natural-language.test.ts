// Plain-language requests through the real HTTP API. No network: the AI call is a stand-in, as in designer.test.ts.
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import type { Complete, Design } from '../server/designer';
import { parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import type { CommandResult } from '../shared/types';

async function serve(complete?: Complete) {
  const store = new SceneStore();
  const { app } = createApp(store, { complete });
  const http = app.listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  const say = async (text: string) =>
    (await (await fetch(`${base}/api/text`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })).json()) as CommandResult;
  return { store, say, close: () => http.close() };
}
const top = (s: SceneStore) => s.getState().objects.find((o) => o.name.endsWith('top'))!;

describe('plain-language requests, AI designer off', () => {
  it('"Can you build me a desk?" proposes a desk with typical sizes listed as assumptions', async () => {
    const { store, say, close } = await serve();
    const r = await say('Can you build me a desk?');
    expect(r.outcome).toBe('pending');
    expect(r.operation!.items).toHaveLength(5);
    expect(store.getState().objects).toHaveLength(0); // nothing built before confirm
    const text = JSON.stringify(r.operation);
    for (const size of ['overall width 1200 mm', 'overall height 750 mm', 'overall depth 600 mm']) expect(text).toContain(size);
    expect((await say('confirm')).outcome).toBe('committed');
    expect(store.getState().objects).toHaveLength(5);
    expect(top(store).dimensions).toMatchObject({ width: 1200, depth: 600 });
    await say('undo'); // one step removes the whole desk
    expect(store.getState().objects).toHaveLength(0);
    close();
  });

  it('uses stated sizes exactly and only assumes the ones left out', async () => {
    const { store, say, close } = await serve();
    const r = await say('could you make a desk 140 cm wide');
    const text = JSON.stringify(r.operation);
    expect(text).not.toContain('overall width');
    expect(text).toContain('overall height 750 mm');
    expect(text).toContain('overall depth 600 mm');
    await say('confirm');
    expect(top(store).dimensions).toMatchObject({ width: 1400, depth: 600 });
    close();
  });

  it('never guesses sizes for a plain shape, and explains how to enable the designer', async () => {
    const { store, say, close } = await serve();
    const cyl = await say('can you create a cylinder');
    expect(cyl.ok).toBe(false);
    expect(cyl.message).toMatch(/Please specify the diameter and height/);
    expect(store.getState().pending).toBeNull();
    close();
  });

  it('drops courtesy words without changing meaning', () => {
    expect(parseCommand('Could you please undo that?', null).kind).toBe('undo');
    const p = parseCommand("I'd like a box 80 by 50 by 10 mm", null);
    expect(p.kind === 'command' && p.command).toMatchObject({ type: 'create', shape: 'box', width: 80, depth: 50, height: 10 });
    const mv = parseCommand('please move the base plate to x 10 y 0 z 0', null);
    expect(mv.kind === 'command' && mv.command.type).toBe('move');
  });
});

describe('plain-language requests, AI designer on (stand-in model)', () => {
  const part = (name: string, shape: string, dims: Record<string, number>, y: number): Design['parts'][number] => ({
    name, shape, width: null, height: null, depth: null, diameter: null, x: 0, y, z: 0,
    rotation_x: 0, rotation_y: 0, rotation_z: 0, color: null, ...dims,
  } as Design['parts'][number]);
  const rocket = (noseShape: string): Design => ({
    status: 'design', clarification: '', name: 'rocket',
    parts: [part('body', 'capsule', { diameter: 40, height: 120 }, 60), part('nose', noseShape, { diameter: 40, height: 50 }, 145)],
    overall: { width: null, height: null, depth: null }, assumptions: ['body 40 mm across'],
  });

  it('a draft may use registry shapes beyond box, cylinder and sphere', async () => {
    const { store, say, close } = await serve(async () => rocket('cone'));
    const r = await say('build a toy rocket');
    expect(r.outcome).toBe('pending');
    await say('confirm');
    expect(store.getState().objects.map((o) => o.shape).sort()).toEqual(['capsule', 'cone']);
    close();
  });

  it('a draft with a shape that does not exist is rejected and nothing is built', async () => {
    const { store, say, close } = await serve(async () => rocket('tesseract'));
    const r = await say('build a toy rocket');
    expect(r.ok).toBe(false);
    expect(store.getState().objects).toHaveLength(0);
    expect(store.getState().pending).toBeNull();
    close();
  });

  it('"build me a desk" with no sizes goes to the designer rather than the fixed template', async () => {
    let asked = 0;
    const { say, close } = await serve(async () => { asked++; return rocket('cone'); });
    await say('can you build me a desk');
    expect(asked).toBe(1);
    close();
  });
});

describe('AI key handling', () => {
  it('tidies a pasted key and explains an authentication failure', async () => {
    const { cleanKey, explainAiError } = await import('../server/designer');
    expect(cleanKey('  "sk-or-v1-abc"  ')).toBe('sk-or-v1-abc');
    expect(cleanKey("'sk-ant-abc'\n")).toBe('sk-ant-abc');
    expect(cleanKey('   ')).toBeUndefined();
    expect(cleanKey(undefined)).toBeUndefined();
    const msg = explainAiError(new Error('401 {"type":"error","error":{"type":"authentication_error","message":"Missing Authentication header"}}'));
    expect(msg).toMatch(/rejected the API key \(401\)/);
    expect(msg).toMatch(/no quotes or spaces/);
    expect(explainAiError(new Error('Claude did not return a complete design.'))).toBe('Claude did not return a complete design.');
  });

  it('a failing model call is reported and builds nothing', async () => {
    const { store, say, close } = await serve(async () => { throw new Error('401 {"type":"error","error":{"type":"authentication_error"}}'); });
    const r = await say('build a toy rocket');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/AI designer: .*rejected the API key/);
    expect(store.getState().objects).toHaveLength(0);
    close();
  });
});

describe('AI time budget', () => {
  it('gives up with an explanation instead of hanging, and builds nothing', async () => {
    const { design } = await import('../server/designer');
    const never: Complete = () => new Promise(() => undefined);
    await expect(design('a laptop with every key', 'empty', () => null, never, 60)).rejects.toThrow(/ran out of time/);
  });

  it('does not start another attempt when too little time is left', async () => {
    const { design } = await import('../server/designer');
    let calls = 0;
    const slowBad: Complete = async () => { calls++; await new Promise((r) => setTimeout(r, 70)); return { status: 'design', clarification: '', name: 'x', parts: [], overall: { width: null, height: null, depth: null }, assumptions: [] }; };
    await expect(design('x', 'empty', () => 'A design needs at least one part.', slowBad, 100)).rejects.toThrow(/ran out of time.*failed validation/);
    expect(calls).toBe(1);
  });
});
