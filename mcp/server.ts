#!/usr/bin/env node
// VoiceCAD MCP server (stdio). VoiceOS launches this process and calls its tools by voice.
// It holds no state: the tools (mcp/tools.ts) forward to the VoiceCAD backend.
// stdout is reserved for MCP — logs go to stderr.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createVoicecadMcp } from './tools';

const BASE = process.env.VOICECAD_URL ?? `http://127.0.0.1:${process.env.VOICECAD_PORT ?? 8787}`;
const log = (...args: unknown[]) => console.error('[voicecad-mcp]', ...args);
const server = createVoicecadMcp(BASE, log);
const clientName = () => server.server.getClientVersion()?.name ?? '';

// ---------- lifecycle ----------

const heartbeat = () =>
  fetch(`${BASE}/api/mcp/heartbeat`, {
    method: 'POST',
    headers: { 'x-voicecad-mcp-client': clientName() },
    signal: AbortSignal.timeout(2000),
  }).catch(() => undefined);

await server.connect(new StdioServerTransport());
log(`ready on stdio; backend ${BASE}`);
void heartbeat();
setInterval(heartbeat, 3000).unref();
process.stdin.on('close', () => process.exit(0));
