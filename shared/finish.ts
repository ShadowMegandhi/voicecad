// Finishes that Blender builds (materials, rounded edges, smoothing) and the bookkeeping that lets the
// website show Blender's own result: Blender uploads the finished mesh for an object together with a
// "mesh key" (a fingerprint of everything that shapes it). The web uses that mesh only while the key
// still matches the object, so a stale Blender result is never shown after the object changes.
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

/** How each material looks on the website (Blender uses its own Principled BSDF presets). */
export const MATERIAL_LOOK: Record<MaterialName, { label: string; color: string; roughness: number; metalness: number; opacity?: number }> = {
  plastic: { label: 'Plastic', color: '#d9dde3', roughness: 0.45, metalness: 0 },
  metal: { label: 'Metal', color: '#b8bec6', roughness: 0.25, metalness: 1 },
  wood: { label: 'Wood', color: '#a0703f', roughness: 0.7, metalness: 0 },
  glass: { label: 'Glass', color: '#cfe8f0', roughness: 0.05, metalness: 0, opacity: 0.35 },
  rubber: { label: 'Rubber', color: '#2b2d31', roughness: 0.95, metalness: 0 },
  concrete: { label: 'Concrete', color: '#9a9a96', roughness: 0.9, metalness: 0 },
};

/** Largest Blender mesh the website accepts (triangles). */
export const MAX_MESH_TRIANGLES = 150_000;
/** Largest exported file Blender may upload, bytes (keeps uploads under hosting request limits). */
export const MAX_EXPORT_BYTES = 3_000_000;
