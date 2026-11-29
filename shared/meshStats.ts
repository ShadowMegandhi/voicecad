// Reading a generated mesh and measuring whether it is fit to print. No DOM, no Node APIs, no dependencies,
// so the same checks run in the provider comparison script, in tests, and later in the sculpt pipeline.
//
// "Watertight" here means what a slicer needs: every edge is shared by exactly two triangles.

export class MeshError extends Error {}

export interface Mesh {
  /** World-space vertex positions, x y z per vertex (glTF units, Y up). */
  positions: Float32Array;
  /** Three vertex numbers per triangle. */
  indices: Uint32Array;
}

type Mat4 = number[]; // column-major, like glTF
const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
function fromTRS(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]): Mat4 {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { children?: number[]; mesh?: number; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { primitives: { attributes: Record<string, number>; indices?: number; mode?: number; extensions?: Record<string, unknown> }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string; normalized?: boolean }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; extensions?: Record<string, unknown> }[];
}

const COMPONENT: Record<number, { size: number; read: (v: DataView, o: number) => number; max: number }> = {
  5120: { size: 1, read: (v, o) => v.getInt8(o), max: 127 },
  5121: { size: 1, read: (v, o) => v.getUint8(o), max: 255 },
  5122: { size: 2, read: (v, o) => v.getInt16(o, true), max: 32767 },
  5123: { size: 2, read: (v, o) => v.getUint16(o, true), max: 65535 },
  5125: { size: 4, read: (v, o) => v.getUint32(o, true), max: 4294967295 },
  5126: { size: 4, read: (v, o) => v.getFloat32(o, true), max: 1 },
};
const WIDTH: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };

/**
 * Read every triangle of a binary glTF (.glb) into one mesh, with each node's placement applied.
 * Throws MeshError with a plain reason when the file is not a readable GLB or its geometry is compressed
 * (Draco / Meshopt), which this reader does not unpack.
 */
export function parseGlb(file: Uint8Array): Mesh {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  if (file.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new MeshError('not a GLB file');
  let json: Gltf | null = null;
  let bin: DataView | null = null;
  for (let at = 12; at + 8 <= file.byteLength;) {
    const length = view.getUint32(at, true), type = view.getUint32(at + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(file.subarray(at + 8, at + 8 + length))) as Gltf;
    else if (type === 0x004e4942 && !bin) bin = new DataView(file.buffer, file.byteOffset + at + 8, length);
    at += 8 + length;
  }
  if (!json) throw new MeshError('GLB has no scene description');
  const g = json;
  const read = (index: number, width: number): { count: number; get: (i: number, c: number) => number } => {
    const a = g.accessors?.[index];
    if (!a || WIDTH[a.type] !== width) throw new MeshError('unexpected mesh data layout');
    const kind = COMPONENT[a.componentType];
    if (!kind) throw new MeshError('unsupported number format in mesh');
    if (a.bufferView === undefined) return { count: a.count, get: () => 0 };
    const bv = g.bufferViews?.[a.bufferView];
    if (!bv || bv.buffer !== 0 || !bin) throw new MeshError('mesh data is stored outside the GLB');
    if (bv.extensions?.EXT_meshopt_compression) throw new MeshError('compressed geometry (Meshopt)');
    const stride = bv.byteStride || kind.size * width;
    const base = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    if (base + stride * (a.count - 1) + kind.size * width > bin.byteLength) throw new MeshError('mesh data is cut short');
    const data = bin;
    return { count: a.count, get: (i, c) => { const v = kind.read(data, base + i * stride + c * kind.size); return a.normalized ? Math.max(v / kind.max, -1) : v; } };
  };

  const positions: number[] = [];
  const indices: number[] = [];
  const visit = (nodeIndex: number, parent: Mat4, depth: number) => {
    const node = g.nodes?.[nodeIndex];
    if (!node || depth > 64) return;
    const world = multiply(parent, node.matrix ?? fromTRS(node.translation, node.rotation, node.scale));
    for (const prim of node.mesh === undefined ? [] : g.meshes?.[node.mesh]?.primitives ?? []) {
      if (prim.extensions?.KHR_draco_mesh_compression) throw new MeshError('compressed geometry (Draco)');
      if ((prim.mode ?? 4) !== 4 || prim.attributes.POSITION === undefined) continue; // triangles only
      const p = read(prim.attributes.POSITION, 3);
      const start = positions.length / 3;
      for (let i = 0; i < p.count; i++) {
        const [x, y, z] = [p.get(i, 0), p.get(i, 1), p.get(i, 2)];
        positions.push(world[0] * x + world[4] * y + world[8] * z + world[12], world[1] * x + world[5] * y + world[9] * z + world[13], world[2] * x + world[6] * y + world[10] * z + world[14]);
      }
      if (prim.indices === undefined) for (let i = 0; i + 2 < p.count; i += 3) indices.push(start + i, start + i + 1, start + i + 2);
      else {
        const ix = read(prim.indices, 1);
        for (let i = 0; i + 2 < ix.count; i += 3) indices.push(start + ix.get(i, 0), start + ix.get(i + 1, 0), start + ix.get(i + 2, 0));
      }
    }
    for (const child of node.children ?? []) visit(child, world, depth + 1);
  };
  const roots = g.scenes?.[g.scene ?? 0]?.nodes ?? (g.nodes ?? []).map((_, i) => i);
  for (const r of roots) visit(r, IDENTITY, 0);
  if (indices.length === 0) throw new MeshError('GLB contains no triangles');
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

/** A minimal GLB holding one mesh. Used for test fixtures and the script's no-cost practice mode. */
export function buildGlb(mesh: Mesh): Uint8Array {
  const { positions, indices } = mesh;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { min[i % 3] = Math.min(min[i % 3], positions[i]); max[i % 3] = Math.max(max[i % 3], positions[i]); }
  const json = JSON.stringify({
    asset: { version: '2.0', generator: 'VoiceCAD' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    buffers: [{ byteLength: positions.byteLength + indices.byteLength }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }, { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength }],
    accessors: [{ bufferView: 0, componentType: 5126, count: positions.length / 3, type: 'VEC3', min, max }, { bufferView: 1, componentType: 5125, count: indices.length, type: 'SCALAR' }],
  });
  const text = new TextEncoder().encode(json);
  const jsonLength = Math.ceil(text.length / 4) * 4, binLength = positions.byteLength + indices.byteLength;
  const out = new Uint8Array(12 + 8 + jsonLength + 8 + binLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true);
  view.setUint32(12, jsonLength, true); view.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLength); out.set(text, 20);
  const at = 20 + jsonLength;
  view.setUint32(at, binLength, true); view.setUint32(at + 4, 0x004e4942, true);
  out.set(new Uint8Array(positions.buffer, positions.byteOffset, positions.byteLength), at + 8);
  out.set(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), at + 8 + positions.byteLength);
  return out;
}

export interface MeshStats {
  triangles: number;
  /** Distinct vertex positions (vertices that sit at the same place count once). */
  vertices: number;
  /** Triangles with two corners at the same place; they have no area and are ignored below. */
  degenerate: number;
  /** Separate pieces that do not touch. 1 for a clean single object. */
  components: number;
  /** Share of all triangles in the biggest piece (1 = nothing loose). */
  largestShare: number;
  /** Edges used by only one triangle: holes or open sheets. */
  boundaryEdges: number;
  /** Edges used by three or more triangles: fins or touching shells. */
  nonManifoldEdges: number;
  /** True when every edge is shared by exactly two triangles. */
  watertight: boolean;
  /** Overall size along x, y, z in the file's own units. */
  size: [number, number, number];
}

/** Measure a mesh. Runs in a few seconds on a 1.5M-triangle mesh using flat typed arrays. */
export function meshStats(mesh: Mesh): MeshStats {
  const { positions, indices } = mesh;
  const count = positions.length / 3;
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const v = positions[i]; if (v < min[i % 3]) min[i % 3] = v; if (v > max[i % 3]) max[i % 3] = v; }
  const size: [number, number, number] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  // Weld: vertices at the same place become one, on a grid ~131 000 steps across the largest side. The grid is
  // shifted by an odd fraction of a step so that round coordinates (0, the centre of a symmetric model) do not
  // sit exactly on a cell border, where two copies of one point differing by rounding noise would be split.
  const step = (Math.max(...size) || 1) / 131000;
  const SHIFT = 0.37;
  const seen = new Map<number, number>();
  const weld = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const key = Math.round((positions[i * 3] - min[0]) / step + SHIFT) * 2 ** 34 + Math.round((positions[i * 3 + 1] - min[1]) / step + SHIFT) * 2 ** 17 + Math.round((positions[i * 3 + 2] - min[2]) / step + SHIFT);
    let id = seen.get(key);
    if (id === undefined) { id = seen.size; seen.set(key, id); }
    weld[i] = id;
  }
  const vertices = seen.size;
  const parent = new Uint32Array(vertices).map((_, i) => i);
  const find = (v: number) => { while (parent[v] !== v) { parent[v] = parent[parent[v]]; v = parent[v]; } return v; };
  const triangles = Math.floor(indices.length / 3);
  const edges = new Float64Array(triangles * 3);
  let used = 0, degenerate = 0;
  for (let t = 0; t < triangles; t++) {
    const a = weld[indices[t * 3]], b = weld[indices[t * 3 + 1]], c = weld[indices[t * 3 + 2]];
    if (a === b || b === c || a === c) { degenerate++; continue; }
    edges[used++] = Math.min(a, b) * vertices + Math.max(a, b);
    edges[used++] = Math.min(b, c) * vertices + Math.max(b, c);
    edges[used++] = Math.min(a, c) * vertices + Math.max(a, c);
    parent[find(a)] = find(b); parent[find(b)] = find(c);
  }
  const sorted = edges.subarray(0, used).sort();
  let boundaryEdges = 0, nonManifoldEdges = 0;
  for (let i = 0; i < used;) {
    let j = i + 1;
    while (j < used && sorted[j] === sorted[i]) j++;
    if (j - i === 1) boundaryEdges++; else if (j - i > 2) nonManifoldEdges++;
    i = j;
  }
  const perPiece = new Map<number, number>();
  for (let t = 0; t < triangles; t++) {
    const a = weld[indices[t * 3]], b = weld[indices[t * 3 + 1]], c = weld[indices[t * 3 + 2]];
    if (a === b || b === c || a === c) continue;
    const root = find(a);
    perPiece.set(root, (perPiece.get(root) ?? 0) + 1);
  }
  const solid = triangles - degenerate;
  return {
    triangles, vertices, degenerate, components: perPiece.size,
    largestShare: solid ? Math.max(...perPiece.values()) / solid : 0,
    boundaryEdges, nonManifoldEdges, watertight: solid > 0 && boundaryEdges === 0 && nonManifoldEdges === 0, size,
  };
}
