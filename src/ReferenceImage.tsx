// "Upload image (reference)" under the command box. The picture is attached to the project and the AI designer
// (Claude) sees it with every design request — typed or spoken through VoiceOS — e.g. "make a chair like this".
// Images are downscaled in the browser first so uploads stay small and fast.
import { Box, ImagePlus, X } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReferenceInfo } from '../shared/types';
import { API_BASE, apiUrl } from './api';
import { MODEL_ACCEPT, parseModel, uploadModel } from './importModel';

const MAX_SIDE = 1280; // plenty for Claude to read shapes and proportions
const notice = (detail: string) => window.dispatchEvent(new CustomEvent('voicecad-notice', { detail }));

/** Decode any browser-readable image and re-encode it as a JPEG no larger than MAX_SIDE on its longest side. */
async function shrink(file: File): Promise<{ dataUrl: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff'; // transparent PNGs get a white background instead of black
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return { dataUrl: canvas.toDataURL('image/jpeg', 0.86), width, height };
}

export function ReferenceImage({ reference, aiEnabled }: { reference: ReferenceInfo | null; aiEnabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return notice('Choose an image file (JPEG, PNG, WebP…).');
    setBusy(true);
    try {
      const img = await shrink(file);
      const res = await fetch(apiUrl('/api/reference'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, ...img }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!data?.ok) notice(data?.message ?? `Could not upload the picture (HTTP ${res.status}).`);
    } catch {
      notice('That image could not be read. Try a JPEG or PNG.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const remove = () => void fetch(apiUrl('/api/reference/clear'), { method: 'POST' }).catch(() => notice('Could not remove the picture.'));

  // A 3D model file becomes an object in the project: it arrives as a normal proposal to confirm.
  const importModel = async (file: File | undefined) => {
    if (!file) return;
    setImporting(true);
    try {
      const model = await parseModel(file);
      const r = await uploadModel(API_BASE, model);
      if (!r.ok) notice(r.message ?? 'That model could not be imported.');
      else window.dispatchEvent(new CustomEvent('voicecad-info', { detail: `${model.name}: ${model.triangles.toLocaleString('en')} triangles. ${model.notes.join('. ')}. Check the size, then confirm.` }));
    } catch (e) {
      notice(e instanceof Error ? e.message : 'That file could not be read.');
    } finally {
      setImporting(false);
      if (modelInput.current) modelInput.current.value = '';
    }
  };

  return (
    <div className="ref-bar">
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => void upload(e.target.files?.[0])} />
      <input ref={modelInput} type="file" accept={MODEL_ACCEPT} hidden onChange={(e) => void importModel(e.target.files?.[0])} />
      <button type="button" className="btn ref-btn" onClick={() => modelInput.current?.click()} disabled={importing} title="Add a model file to this project: STL, OBJ, GLB or PLY">
        <Box size={14} /> {importing ? 'Importing…' : 'Import 3D model'}
      </button>
      {reference ? (
        <div className="ref-chip">
          <img src={`${apiUrl('/api/reference')}?v=${reference.addedAt}`} alt="Reference" />
          <span className="ref-name" title={reference.name}>{reference.name}</span>
          <span className="ref-hint">
            {aiEnabled ? 'Claude uses this picture — try "make a chair like this"' : 'Saved. The AI designer is off, so it is not used yet.'}
          </span>
          <button type="button" className="btn ref-btn" onClick={() => input.current?.click()} disabled={busy}>Replace</button>
          <button type="button" className="btn ref-btn" onClick={remove} aria-label="Remove reference picture"><X size={13} /></button>
        </div>
      ) : (
        <button type="button" className="btn ref-btn" onClick={() => input.current?.click()} disabled={busy}>
          <ImagePlus size={14} /> {busy ? 'Uploading…' : 'Upload image (reference)'}
        </button>
      )}
    </div>
  );
}
