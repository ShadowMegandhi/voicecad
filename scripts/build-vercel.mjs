// Builds the hosted site in Vercel's Build Output API format (.vercel/output), which Vercel deploys as-is:
//   static/                 the Vite web app (dist/)
//   functions/api.func/     server/hosted.ts bundled into one file (Express + scene engine + AI designer)
//   config.json             routes: "/" → home page, "/new" → new scene, /s/<id> → app, /s/<id>/api/* → the function
// Run by Vercel on every push (vercel.json buildCommand). Locally: `npm run build:vercel`.
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, '.vercel', 'output');
const fn = path.join(out, 'functions', 'api.func');

rmSync(out, { recursive: true, force: true });
// VITE_HOSTED turns on the home page at "/" (local `npm run dev` opens straight into the editor).
execSync('npx vite build', { cwd: root, stdio: 'inherit', env: { ...process.env, VITE_HOSTED: '1' } });

mkdirSync(fn, { recursive: true });
cpSync(path.join(root, 'dist'), path.join(out, 'static'), { recursive: true });

await build({
  entryPoints: [path.join(root, 'server', 'hosted.ts')],
  outfile: path.join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  loader: { '.py': 'text' }, // the Blender add-on, served pre-configured per scene
  // Express and friends are CommonJS and call require() for Node built-ins.
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
});

writeFileSync(path.join(fn, '.vc-config.json'), JSON.stringify({
  runtime: 'nodejs22.x',
  handler: 'index.mjs',
  launcherType: 'Nodejs',
  shouldAddHelpers: false,
  supportsResponseStreaming: true, // needed for the live event stream
  // A multi-part AI draft with validation retries can take a few minutes; 60 s cut detailed requests off.
  maxDuration: 300,
}, null, 2));

writeFileSync(path.join(out, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '^/s/([a-z0-9]+)/api/(.*)$', dest: '/api?__sid=$1&__path=$2' },
    { src: '^/s/([a-z0-9]+)/mcp/?$', dest: '/api?__sid=$1&__path=mcp' }, // VoiceOS connects here by URL
    // One set-up for every project: these follow whichever project the browser with this code has open.
    { src: '^/api/link/([a-z0-9]+)$', dest: '/api?__link=$1' },
    { src: '^/mcp/([a-z0-9]+)/?$', dest: '/api?__link=$1&__path=mcp' },
    { src: '^/addon/([a-z0-9]+)$', dest: '/api?__link=$1&__path=addon' },
    { src: '^/new/?$', dest: '/api?__new=1' }, // straight into a fresh scene (old "/" behaviour, kept for links)
    { handle: 'filesystem' },
    { src: '^/$', dest: '/index.html' }, // home page: saved projects, new project, open a shared link
    { src: '^/s/[a-z0-9]+/?$', dest: '/index.html' },
  ],
}, null, 2));

console.log('Vercel build output ready at .vercel/output');
