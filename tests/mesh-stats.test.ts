// Mesh checks used to judge AI-generated models: GLB reading and the print-readiness measurements.
import { describe, expect, it } from 'vitest';
import { MeshError, buildGlb, meshStats, parseGlb, type Mesh } from '../shared/meshStats';

/** A closed box from (x0,y0,z0) of the given size: 8 corners, 12 triangles. */
function box(x0 = 0, y0 = 0, z0 = 0, w = 1, h = 1, d = 1): Mesh {
  const p: number[] = [];
  for (const z of [z0, z0 + d]) for (const y of [y0, y0 + h]) for (const x of [x0, x0 + w]) p.push(x, y, z);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  return { positions: Float32Array.from(p), indices: Uint32Array.from(quads.flatMap(([a, b, c, e]) => [a, b, c, a, c, e])) };
}
const join = (...meshes: Mesh[]): Mesh => {
  let offset = 0;
  const positions: number[] = [], indices: number[] = [];
  for (const m of meshes) { positions.push(...m.positions); indices.push(...Array.from(m.indices, (i) => i + offset)); offset += m.positions.length / 3; }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
};
/** The same triangles with no shared vertices at all, the way many generators write them. */
const unshared = (m: Mesh): Mesh => ({
  positions: Float32Array.from(Array.from(m.indices).flatMap((i) => [m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]])),
  indices: Uint32Array.from(m.indices, (_, i) => i),
});

describe('mesh statistics', () => {
  it('a closed box is watertight: one piece, no open or over-shared edges', () => {
    expect(meshStats(box(0, 0, 0, 2, 3, 4))).toMatchObject({
      triangles: 12, vertices: 8, degenerate: 0, components: 1, largestShare: 1, boundaryEdges: 0, nonManifoldEdges: 0, watertight: true, size: [2, 3, 4],
    });
  });
  it('still watertight when no vertices are shared (they are welded by position)', () => {
    expect(meshStats(unshared(box()))).toMatchObject({ triangles: 12, vertices: 8, watertight: true, components: 1 });
  });
  it('a box with its lid removed is reported as open', () => {
    const open = box();
    const s = meshStats({ positions: open.positions, indices: open.indices.slice(0, 30) }); // drop the last face (2 triangles)
    expect(s).toMatchObject({ triangles: 10, boundaryEdges: 4, watertight: false, components: 1 });
  });
  it('counts loose pieces and how much of the model the main piece is', () => {
    const s = meshStats(join(box(), box(5, 0, 0, 0.1, 0.1, 0.1)));
    expect(s).toMatchObject({ components: 2, largestShare: 0.5, watertight: true });
  });
  it('two boxes sharing one edge are one piece but not watertight (four faces meet on that edge)', () => {
    expect(meshStats(join(box(0, 0, 0), box(1, 1, 0)))).toMatchObject({ components: 1, nonManifoldEdges: 1, boundaryEdges: 0, watertight: false });
  });
  it('ignores zero-area triangles instead of counting them as holes', () => {
    const m = box();
    const s = meshStats({ positions: m.positions, indices: Uint32Array.from([...m.indices, 0, 0, 1]) });
    expect(s).toMatchObject({ triangles: 13, degenerate: 1, watertight: true });
  });
});

describe('welding near-identical points', () => {
  it('a ball built with a seam and poles (copies of a point differing by rounding noise) is watertight', () => {
    const seg = 24, rings = 16, p: number[] = [], ix: number[] = [];
    for (let j = 0; j <= rings; j++) for (let i = 0; i <= seg; i++) {
      const v = (j / rings) * Math.PI, u = (i / seg) * Math.PI * 2;
      p.push(Math.sin(v) * Math.cos(u), Math.cos(v), Math.sin(v) * Math.sin(u));
    }
    for (let j = 0; j < rings; j++) for (let i = 0; i < seg; i++) { const a = j * (seg + 1) + i, b = a + seg + 1; ix.push(a, b, a + 1, a + 1, b, b + 1); }
    const s = meshStats({ positions: Float32Array.from(p), indices: Uint32Array.from(ix) });
    expect(s).toMatchObject({ watertight: true, components: 1, boundaryEdges: 0, degenerate: seg * 2 });
    expect(s.vertices).toBe(seg * (rings - 1) + 2);
  });
});

describe('GLB reading', () => {
  it('round-trips a mesh', () => {
    const m = box(1, 2, 3, 4, 5, 6);
    const back = parseGlb(buildGlb(m));
    expect(Array.from(back.positions)).toEqual(Array.from(m.positions));
    expect(Array.from(back.indices)).toEqual(Array.from(m.indices));
    expect(meshStats(back).size).toEqual([4, 5, 6]);
  });
  it('applies node placement: translation, scale and nesting', () => {
    const glb = buildGlb(box());
    const view = new DataView(glb.buffer);
    const jsonLength = view.getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
    json.nodes = [{ children: [1], translation: [10, 0, 0] }, { mesh: 0, scale: [2, 3, 4] }];
    const text = new TextEncoder().encode(JSON.stringify(json));
    const padded = Math.ceil(text.length / 4) * 4;
    const rest = glb.subarray(20 + jsonLength);
    const out = new Uint8Array(20 + padded + rest.length);
    out.set(glb.subarray(0, 20)); out.fill(0x20, 20, 20 + padded); out.set(text, 20); out.set(rest, 20 + padded);
    const o = new DataView(out.buffer);
    o.setUint32(8, out.length, true); o.setUint32(12, padded, true);
    const mesh = parseGlb(out);
    expect(meshStats(mesh).size).toEqual([2, 3, 4]);
    expect(Math.min(...Array.from(mesh.positions).filter((_, i) => i % 3 === 0))).toBe(10);
  });
  it('refuses files that are not GLB, and says so when geometry is compressed', () => {
    expect(() => parseGlb(new TextEncoder().encode('solid not a glb at all, just text'))).toThrow(MeshError);
    const glb = buildGlb(box());
    const jsonLength = new DataView(glb.buffer).getUint32(12, true);
    const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
    json.meshes[0].primitives[0].extensions = { KHR_draco_mesh_compression: {} };
    const text = new TextEncoder().encode(JSON.stringify(json));
    const padded = Math.ceil(text.length / 4) * 4;
    const rest = glb.subarray(20 + jsonLength);
    const out = new Uint8Array(20 + padded + rest.length);
    out.set(glb.subarray(0, 20)); out.fill(0x20, 20, 20 + padded); out.set(text, 20); out.set(rest, 20 + padded);
    const o = new DataView(out.buffer);
    o.setUint32(8, out.length, true); o.setUint32(12, padded, true);
    expect(() => parseGlb(out)).toThrow(/Draco/);
  });
});
