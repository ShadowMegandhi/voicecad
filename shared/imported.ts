// Imported 3D models (STL / OBJ / GLB / PLY files). The file is read in the browser, merged into ONE mesh and
// normalised to a unit box centred on the origin (every axis runs -0.5 … 0.5, Y up). The object then has ordinary
// width / height / depth dimensions in mm, and the mesh is stretched to fit them — so an imported model can be
// moved, resized, coloured, given a material and exported like any other shape.
// Wire format (JSON-safe): little-endian Float32 positions and Uint32 triangle indices, each base64-encoded.

/** Largest model accepted. Keeps uploads under hosting request limits (~3 MB). */
export const MAX_IMPORT_TRIANGLES = 80_000;
export const IMPORT_FORMATS = ['stl', 'obj', 'glb', 'ply'] as const;
export const MESH_ID_RE = /^[a-z0-9]{8,24}$/;

export interface ImportedMeshWire {
  positions: string;
  indices: string;
  /** Optional per-vertex colour: base64 of 3 bytes (sRGB r, g, b) per vertex. Blended models use it. */
  colors?: string;
}

export interface ImportedMesh {
  positions: Float32Array;
  indices: Uint32Array;
  colors?: Uint8Array;
}

const toBytes = (b64: string): Uint8Array => {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(b64, 'base64'));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const toBase64 = (bytes: Uint8Array): string => {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};

export function encodeMesh(m: ImportedMesh): ImportedMeshWire {
  return {
    positions: toBase64(new Uint8Array(m.positions.buffer, m.positions.byteOffset, m.positions.byteLength)),
    indices: toBase64(new Uint8Array(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength)),
  };
}

/** Decode and fully validate a mesh. Returns an error message instead of a mesh when anything is off. */
export function decodeMesh(wire: unknown): ImportedMesh | string {
  const w = wire as Partial<ImportedMeshWire> | null;
  if (!w || typeof w.positions !== 'string' || typeof w.indices !== 'string'
    || !/^[A-Za-z0-9+/=]+$/.test(w.positions) || !/^[A-Za-z0-9+/=]+$/.test(w.indices)) return 'The model data is missing or damaged.';
  const pb = toBytes(w.positions);
  const ib = toBytes(w.indices);
  if (pb.length === 0 || pb.length % 12 !== 0 || ib.length === 0 || ib.length % 12 !== 0) return 'The model data is damaged.';
  // Copy into aligned buffers (a Buffer slice may sit at an odd offset).
  const positions = new Float32Array(pb.slice().buffer);
  const indices = new Uint32Array(ib.slice().buffer);
  if (indices.length / 3 > MAX_IMPORT_TRIANGLES) return `The model has more than ${MAX_IMPORT_TRIANGLES.toLocaleString('en')} triangles.`;
  const count = positions.length / 3;
  for (let i = 0; i < positions.length; i++) {
    const v = positions[i];
    if (!(v >= -0.501 && v <= 0.501)) return 'The model data is damaged (points outside the model\'s own box).';
  }
  for (let i = 0; i < indices.length; i++) if (indices[i] >= count) return 'The model data is damaged (bad triangle).';
  if (w.colors === undefined) return { positions, indices };
  if (typeof w.colors !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(w.colors)) return 'The model colours are damaged.';
  const colors = toBytes(w.colors).slice();
  if (colors.length !== count * 3) return 'The model colours do not match its points.';
  return { positions, indices, colors };
}

// Meshes already loaded in this process (browser tab), by mesh id. shared/stl.ts reads it when building geometry.
const loaded = new Map<string, ImportedMesh>();
export const registerImportedMesh = (id: string, mesh: ImportedMesh) => { loaded.set(id, mesh); };
export const getImportedMesh = (id: string | undefined): ImportedMesh | undefined => (id ? loaded.get(id) : undefined);
