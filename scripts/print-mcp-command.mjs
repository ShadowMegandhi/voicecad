// Prints the exact launch command to paste into VoiceOS → Settings → Integrations → Custom Integrations.
// Absolute paths are used so it works no matter which folder or PATH VoiceOS launches it with.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
console.log([process.execPath, path.join(root, 'node_modules/tsx/dist/cli.mjs'), path.join(root, 'mcp/server.ts')].map(q).join(' '));
