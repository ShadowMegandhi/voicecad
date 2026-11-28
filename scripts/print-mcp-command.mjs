// Prints the line to paste into VoiceOS (App Store → "Build anything" box).
// VoiceOS only connects a pasted command directly if it starts with a bare `node`, so this uses
// `node` plus the absolute path to this copy's launcher (forward slashes work on Windows too).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const launcher = path.join(root, 'mcp', 'voicecad.mjs').split(path.sep).join('/');
const q = (s) => (/\s/.test(s) ? `"${s}"` : s);
console.log(`node ${q(launcher)}`);
