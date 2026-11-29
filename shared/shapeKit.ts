// The shape kit: four ways to describe a solid with plain numbers, and one function that turns any of them into
// a polygon mesh. The website (shared/stl.ts) and the Blender add-on (build_kit in blender/voicecad_bridge.py)
// both build from the same description, so a kit shape looks the same in both without a builder of its own.
// Pure math only (no three.js), so the server and the MCP process can import it.

export type Pt = [number, number];

export type Build =
  /** A flat outline in (x, z), seen from above, given a thickness along Y. */
  | { kind: 'slab'; outline: Pt[]; thickness: number; smooth?: boolean }
  /** A cross-section in (x, y), seen from the front, extruded along Z. */
  | { kind: 'bar'; outline: Pt[]; length: number; smooth?: boolean }
  /**
   * A profile in (radius, y) turned about the Y axis. Start and end on the axis (radius 0) for a solid, or repeat
   * the first point at the end for a hollow ring. `sweep` (degrees, default 360) makes a partial turn with flat ends.
   */
  | { kind: 'turn'; profile: Pt[]; sweep?: number }
  /** Vertices and polygon faces, for solids none of the above can describe. */
  | { kind: 'mesh'; vertices: number[][]; faces: number[][]; smooth?: boolean };

export interface KitMesh {
  /** [x, y, z] in millimetres, centred on the bounding box. */
  vertices: number[][];
  /** Polygons (3 or more vertex indices), wound so their normals point outward. */
  faces: number[][];
  /** True when curved surfaces should be shaded smooth (sharp edges stay sharp). */
  smooth: boolean;
}

/** Segments in a full turn. Divisible by 4, so the mesh touches its exact extents on every axis. */
export const TURN_SEGMENTS = 48;

// ---------------------------------------------------------------- 2D helpers

export const signedArea = (p: Pt[]) => p.reduce((s, [x, y], i) => { const [u, v] = p[(i + 1) % p.length]; return s + (x * v - u * y) / 2; }, 0);

/** Regular polygon with `n` corners on a circle of radius R; the first corner points along −Y of the outline. */
export function polygon(n: number, R: number): Pt[] {
  return Array.from({ length: n }, (_, i) => { const a = (i * 2 * Math.PI) / n; return [-R * Math.sin(a), -R * Math.cos(a)] as Pt; });
}

/** Star with `n` tips on radius R and inner corners on radius R·inner; the first tip points along −Y of the outline. */
export function starPoints(n: number, R: number, inner: number): Pt[] {
  return Array.from({ length: 2 * n }, (_, i) => {
    const r = i % 2 === 0 ? R : R * inner;
    const a = (i * Math.PI) / n;
    return [-r * Math.sin(a), -r * Math.cos(a)] as Pt;
  });
}

/** Points on a circular or elliptical arc from angle a0 to a1 (radians), both ends included. */
export function arc(cx: number, cy: number, rx: number, ry: number, a0: number, a1: number, steps: number): Pt[] {
  return Array.from({ length: steps + 1 }, (_, i) => { const a = a0 + ((a1 - a0) * i) / steps; return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)] as Pt; });
}

/** Stretch an outline so its bounding box is exactly w × h, centred on the origin. */
export function fit(p: Pt[], w: number, h: number): Pt[] {
  const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return p.map(([x, y]) => [((x - (x0 + x1) / 2) * w) / (x1 - x0), ((y - (y0 + y1) / 2) * h) / (y1 - y0)] as Pt);
}

/** Drop consecutive points that coincide (they would make zero-area faces). */
const distinct = (p: Pt[]) => p.filter(([x, y], i) => { const [u, v] = p[(i + p.length - 1) % p.length]; return Math.hypot(x - u, y - v) > 1e-9 || p.length < 2; });

// ---------------------------------------------------------------- mesh

function extrude(outline: Pt[], half: number, place: (x: number, y: number, w: number) => number[]): { vertices: number[][]; faces: number[][] } {
  const o = distinct(outline);
  const n = o.length;
  const vertices = [...o.map(([x, y]) => place(x, y, half)), ...o.map(([x, y]) => place(x, y, -half))];
  const faces: number[][] = [o.map((_, i) => i), o.map((_, i) => 2 * n - 1 - i)];
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; faces.push([i, n + i, n + j, j]); }
  return { vertices, faces };
}

function turn(profile: Pt[], sweep: number): { vertices: number[][]; faces: number[][] } {
  const full = sweep >= 360;
  const steps = full ? TURN_SEGMENTS : Math.max(1, Math.round((TURN_SEGMENTS * sweep) / 360));
  const rings = full ? steps : steps + 1;
  const vertices: number[][] = [];
  // index[k][i]: vertex of profile point i on ring k. A point on the axis is one shared vertex.
  const index: number[][] = Array.from({ length: rings }, () => []);
  profile.forEach(([r, y], i) => {
    const onAxis = Math.abs(r) < 1e-9;
    let pole = -1;
    for (let k = 0; k < rings; k++) {
      if (onAxis && pole >= 0) { index[k][i] = pole; continue; }
      const a = (k * sweep * Math.PI) / (180 * steps);
      index[k][i] = vertices.length;
      if (onAxis) pole = vertices.length;
      vertices.push([r * Math.cos(a), y, r * Math.sin(a)]);
    }
  });
  const faces: number[][] = [];
  for (let k = 0; k < steps; k++) {
    const a = index[k], b = index[(k + 1) % rings];
    for (let i = 0; i + 1 < profile.length; i++) {
      const quad = [a[i], a[i + 1], b[i + 1], b[i]].filter((v, q, all) => all.indexOf(v) === q);
      if (quad.length >= 3) faces.push(quad);
    }
  }
  if (!full) {
    // Flat ends: the profile itself, closed along the axis.
    const ring = (k: number) => index[k].filter((v, q, all) => all.indexOf(v) === q);
    const first = ring(0), last = ring(rings - 1);
    if (first.length >= 3) { faces.push([...first].reverse()); faces.push(last); }
  }
  return { vertices, faces };
}

const sub = (a: number[], b: number[]) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Newell normal of a polygon (not normalised; its length is twice the polygon's area). */
export function faceNormal(vertices: number[][], face: number[]): number[] {
  const n = [0, 0, 0];
  face.forEach((vi, i) => {
    const a = vertices[vi], b = vertices[face[(i + 1) % face.length]];
    n[0] += (a[1] - b[1]) * (a[2] + b[2]);
    n[1] += (a[2] - b[2]) * (a[0] + b[0]);
    n[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  return n;
}

/** Volume enclosed by a closed polygon mesh. Negative when the faces wind inward. */
export function meshVolume(m: { vertices: number[][]; faces: number[][] }): number {
  let v = 0;
  for (const f of m.faces) {
    for (let i = 1; i + 1 < f.length; i++) v += dot(m.vertices[f[0]], cross(m.vertices[f[i]], m.vertices[f[i + 1]])) / 6;
  }
  return v;
}
export const meshArea = (m: { vertices: number[][]; faces: number[][] }) => m.faces.reduce((s, f) => s + Math.hypot(...faceNormal(m.vertices, f)) / 2, 0);

/** Any build as a polygon mesh: centred on its bounding box, faces wound outward. */
export function kitMesh(b: Build): KitMesh {
  const raw = b.kind === 'slab' ? extrude(b.outline, b.thickness / 2, (x, z, w) => [x, w, z])
    : b.kind === 'bar' ? extrude(b.outline, b.length / 2, (x, y, w) => [x, y, w])
      : b.kind === 'turn' ? turn(b.profile, b.sweep ?? 360)
        : { vertices: b.vertices.map((v) => [...v]), faces: b.faces.map((f) => [...f]) };
  const lo = [0, 1, 2].map((k) => Math.min(...raw.vertices.map((v) => v[k])));
  const hi = [0, 1, 2].map((k) => Math.max(...raw.vertices.map((v) => v[k])));
  const vertices = raw.vertices.map((v) => v.map((c, k) => c - (lo[k] + hi[k]) / 2));
  const faces = meshVolume({ vertices, faces: raw.faces }) < 0 ? raw.faces.map((f) => [...f].reverse()) : raw.faces;
  return { vertices, faces, smooth: b.kind === 'turn' ? true : b.smooth ?? false };
}

/** Size of the build along X, Y and Z. */
export function kitExtents(b: Build): { x: number; y: number; z: number } {
  const { vertices } = kitMesh(b);
  const size = (k: number) => Math.max(...vertices.map((v) => v[k])) - Math.min(...vertices.map((v) => v[k]));
  return { x: size(0), y: size(1), z: size(2) };
}

/** A convex solid from its corner points and faces (given in any winding): every face is turned to point outward. */
export function convex(vertices: number[][], faces: number[][]): Build {
  const c = [0, 1, 2].map((k) => vertices.reduce((s, v) => s + v[k], 0) / vertices.length);
  return {
    kind: 'mesh', vertices,
    faces: faces.map((f) => (dot(faceNormal(vertices, f), sub(vertices[f[0]], c)) < 0 ? [...f].reverse() : f)),
  };
}

/** The dual of a convex solid with triangular faces (icosahedron → dodecahedron). */
export function dual(vertices: number[][], faces: number[][]): Build {
  const centres = faces.map((f) => [0, 1, 2].map((k) => f.reduce((s, v) => s + vertices[v][k], 0) / f.length));
  const out = vertices.map((v, vi) => {
    const around = faces.map((f, fi) => (f.includes(vi) ? fi : -1)).filter((fi) => fi >= 0);
    // Order the surrounding face centres by angle about the vertex direction.
    const axis = v;
    const ref = sub(centres[around[0]], v);
    const side = cross(axis, ref);
    return around
      .map((fi) => { const d = sub(centres[fi], v); return { fi, a: Math.atan2(dot(d, side) / Math.hypot(...side), dot(d, ref) / Math.hypot(...ref)) }; })
      .sort((p, q) => p.a - q.a)
      .map((p) => p.fi);
  });
  return convex(centres, out);
}
