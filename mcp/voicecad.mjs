// Plain-Node launcher for the VoiceCAD MCP server, for VoiceOS's "Build anything" box.
// VoiceOS auto-detects a pasted command only if it starts with a bare `node`, and names the
// app after the first file path, so this file is called voicecad.mjs.
// Paste into VoiceOS:  node C:/voicecad/mcp/voicecad.mjs
// To drive a scene on the website instead of localhost, add its link:
//   node C:/voicecad/mcp/voicecad.mjs https://voicecad.vercel.app/s/abc123def456
import { register } from 'tsx/esm/api';

const target = process.argv[2];
if (target && /^https?:\/\//i.test(target)) process.env.VOICECAD_URL = target.replace(/\/+$/, '');

register();
await import('./server.ts');
