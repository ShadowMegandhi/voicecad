// Plain-Node launcher for the VoiceCAD MCP server, for VoiceOS's "Build anything" box.
// VoiceOS auto-detects a pasted command only if it starts with a bare `node`, and names the
// app after the first file path, so this file is called voicecad.mjs.
// Paste into VoiceOS:  node C:/voicecad/mcp/voicecad.mjs
import { register } from 'tsx/esm/api';

register();
await import('./server.ts');
