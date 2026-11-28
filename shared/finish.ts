// Finishes that Blender builds (materials, rounded edges, smoothing) and the bookkeeping that lets the
// website show Blender's own result: Blender uploads the finished mesh for an object together with a
// "mesh key" (a fingerprint of everything that shapes it). The web uses that mesh only while the key
// still matches the object, so a stale Blender result is never shown after the object changes.
import { MATERIAL_PRESETS } from './materials';
import type { CadObject, MaterialName } from './types';

/** True when the object's final shape needs Blender (bevel or smoothing); otherwise the web builds it itself. */
export const needsBlenderMesh = (o: Pick<CadObject, 'bevel' | 'smooth'>): boolean => (o.bevel ?? 0) > 0 || (o.smooth ?? 0) > 0;

/** Fingerprint of the object's local shape (not its position/rotation/colour). */
export function meshKey(o: Pick<CadObject, 'shape' | 'dimensions' | 'holes' | 'bevel' | 'smooth' | 'meshId'>): string {
  const text = JSON.stringify([o.shape, o.dimensions, o.holes, o.bevel ?? 0, o.smooth ?? 0, ...(o.meshId ? [o.meshId] : [])]);
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** How each material looks on the website. Kept for older callers; new code uses resolveLook() in shared/materials.ts. */
export const MATERIAL_LOOK = Object.fromEntries(MATERIAL_PRESETS.map((p) => [p.id, {
  label: p.label, color: p.color, roughness: p.roughness, metalness: p.metalness, ...(p.opacity === undefined ? {} : { opacity: p.opacity }),
}])) as Record<MaterialName, { label: string; color: string; roughness: number; metalness: number; opacity?: number }>;

/** Largest Blender mesh the website accepts (triangles). */
export const MAX_MESH_TRIANGLES = 150_000;
/** Largest exported file Blender may upload, bytes (keeps uploads under hosting request limits). */
export const MAX_EXPORT_BYTES = 3_000_000;
