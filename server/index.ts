// VoiceCAD backend entry point. One process serves the API, SSE stream and the web UI.
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app';

const PORT = Number(process.env.VOICECAD_PORT ?? 8787);
const HOST = '127.0.0.1'; // localhost only
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { app } = createApp();

if (process.env.NODE_ENV === 'production' || process.argv.includes('--prod')) {
  const dist = path.join(root, 'dist');
  app.use(express.static(dist));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}

app.listen(PORT, HOST, () => {
  console.log(`VoiceCAD running at http://localhost:${PORT}`);
});
