// End-to-end: real MCP client → stdio MCP server process → Express backend → SSE stream
// (the same stream the React viewport renders from).
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import type { SceneState } from '../shared/types';

let http: Server;
let base: string;
let client: Client;
const sseStates: SceneState[] = [];
const sseNotices: string[] = [];
let sseAbort: AbortController;

async function listenSse() {
  sseAbort = new AbortController();
  const res = await fetch(`${base}/api/events`, { signal: sseAbort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += value;
      let i: number;
      while ((i = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (!chunk.startsWith('data: ')) continue;
        const e = JSON.parse(chunk.slice(6));
        if (e.type === 'state') sseStates.push(e.state);
        else sseNotices.push(e.message);
      }
    }
  })().catch(() => undefined);
}

const latest = () => sseStates[sseStates.length - 1];
async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  expect(check()).toBe(true);
}
const tool = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { isError: r.isError === true, text: (r.content as { text: string }[])[0].text };
};

beforeAll(async () => {
  const { app } = createApp();
  http = app.listen(0, '127.0.0.1');
  await new Promise((r) => http.once('listening', r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  await listenSse();
  client = new Client({ name: 'vitest-mcp-client', version: '1.0.0' });
  await client.connect(new StdioClientTransport({
    command: 'npx',
    args: ['tsx', 'mcp/server.ts'],
    env: { ...process.env, VOICECAD_URL: base } as Record<string, string>,
    stderr: 'ignore',
  }));
}, 30000);

afterAll(async () => {
  await client?.close();
  sseAbort?.abort();
  http?.close();
});

describe('MCP → backend → SSE', () => {
  it('exposes the required tools', async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ['voicecad_status', 'create_shape', 'modify_dimensions', 'select_object', 'move_object',
      'rotate_object', 'set_color', 'delete_object', 'confirm_operation', 'cancel_operation', 'undo', 'redo',
      'describe_scene']) expect(names).toContain(n);
  });

  it('health check reports the live backend and marks the MCP process as active', async () => {
    const r = await tool('voicecad_status');
    expect(r.isError).toBe(false);
    expect(r.text).toContain('VoiceCAD is running');
    await until(() => latest().mcp.processAlive && latest().mcp.lastTool === 'voicecad_status');
    expect(latest().mcp.clientName).toBe('vitest-mcp-client');
  });

  it('a voice proposal reaches the viewport stream as pending, then commits on confirm', async () => {
    const r = await tool('create_shape', {
      shape: 'box', name: 'base plate', width: 8, depth: 5, height: 1, unit: 'cm',
      spoken_request: 'Create a box named base plate, 8 centimetres wide, 5 deep and 1 tall',
    });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('NOT yet applied');
    await until(() => latest().pending?.kind === 'create');
    expect(latest().objects).toHaveLength(0);
    expect(latest().pending!.source).toBe('mcp');
    expect(latest().pending!.after!.dimensions).toEqual({ width: 80, height: 10, depth: 50 });

    expect((await tool('confirm_operation')).text).toContain('Confirmed and applied');
    await until(() => latest().objects.length === 1 && latest().pending === null);
    expect((await tool('confirm_operation')).isError).toBe(true); // duplicate
    expect(latest().objects).toHaveLength(1);
  });

  it('correction replaces the proposal; invalid values are rejected with a UI notice', async () => {
    await tool('modify_dimensions', { target: 'base plate', width: 100 });
    await until(() => latest().pending?.after?.dimensions.width === 100);
    await tool('modify_dimensions', { target: 'base plate', width: 90 });
    await until(() => latest().pending?.after?.dimensions.width === 90);
    expect(latest().objects[0].dimensions.width).toBe(80);
    await tool('confirm_operation');
    await until(() => latest().objects[0].dimensions.width === 90);

    const bad = await tool('modify_dimensions', { target: 'base plate', height: -5 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain('Height must be greater than 0 mm.');
    await until(() => sseNotices.includes('Height must be greater than 0 mm.'));
    expect(latest().objects[0].dimensions).toEqual({ width: 90, height: 10, depth: 50 });

    expect((await tool('undo')).isError).toBe(false);
    await until(() => latest().objects[0].dimensions.width === 80);
    expect((await tool('describe_scene')).text).toContain('width 80 mm, height 10 mm, depth 50 mm');
  });

  it('voice can drill a hole and create a monkey (proposal first)', async () => {
    const hole = await tool('add_hole', { target: 'base plate', diameter: 1, unit: 'cm', spoken_request: 'make a one centimetre hole in the base plate' });
    expect(hole.isError).toBe(false);
    await until(() => latest().pending?.after?.holes.length === 1);
    expect(latest().objects[0].holes).toHaveLength(0);
    await tool('confirm_operation');
    await until(() => latest().objects[0].holes[0]?.diameter === 10);
    expect((await tool('add_hole', { target: 'base plate' })).text).toContain('Please specify the hole diameter.');
    expect((await tool('create_shape', { shape: 'monkey', name: 'suzanne' })).text).toContain('Please specify the height.');
    expect((await tool('create_shape', { shape: 'monkey', name: 'suzanne', height: 40, x: 200 })).isError).toBe(false);
    await until(() => latest().pending?.after?.shape === 'monkey');
    await tool('cancel_operation');
    await until(() => latest().pending === null);
  });

  it('strict schemas reject unknown arguments and unsupported units', async () => {
    const a = await tool('create_shape', { shape: 'box', width: 1, height: 1, depth: 1, exec: 'rm -rf /' });
    expect(a.isError).toBe(true);
    const b = await tool('create_shape', { shape: 'box', width: 1, height: 1, depth: 1, unit: 'furlong' });
    expect(b.isError).toBe(true);
    expect(latest().pending).toBeNull();
  });
});
