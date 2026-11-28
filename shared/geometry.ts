// Deterministic closed-form geometry for the primitives.
import { SHAPE_DEFS, SHAPES, shapeDef } from './shapes';
import type { Axis, CadObject, DimKey, Hole, Shape, Vec3 } from './types';

/** Required dimension keys per shape, from the registry. */
export const DIM_KEYS = Object.fromEntries(SHAPES.map((k) => [k, [...SHAPE_DEFS[k].dims]])) as Record<Shape, DimKey[]>;

type Dims = CadObject['dimensions'];
type Solid = Pick<CadObject, 'shape' | 'dimensions'> & { holes?: Hole[] };

/** Unrotated extents along X (width), Y (height), Z (depth). */
export function extents(shape: Shape, d: Dims): Vec3 {
  return shapeDef(shape).extents(d);
}

/** Length of a through-hole along the given local axis. */
export const holeLength = (o: Solid, axis: Axis) => extents(o.shape, o.dimensions)[axis];

/**
 * Volume in mm³, exact (closed form), with through-holes subtracted.
 * Returns null for shapes with no closed-form volume (the free-form monkey mesh).
 */
export function volume(o: Solid): number | null {
  let v = shapeDef(o.shape).volume(o.dimensions);
  if (v === null) return null;
  for (const h of o.holes ?? []) v -= Math.PI * (h.diameter / 2) ** 2 * holeLength(o, h.axis);
  return v;
}

/** Total surface area in mm² (holes add their bore wall and remove two end discs). Null when there is no exact formula. */
export function surfaceArea(o: Solid): number | null {
  let a = shapeDef(o.shape).area(o.dimensions);
  if (a === null) return null;
  for (const h of o.holes ?? []) {
    const r = h.diameter / 2;
    a += 2 * Math.PI * r * holeLength(o, h.axis) - 2 * Math.PI * r * r;
  }
  return a;
}

/**
 * Check that a hole is a valid clean through-hole for this object. Returns an error message or null.
 * Rules keep the geometry exact: the hole must lie fully inside the face it enters, and may not touch another hole.
 */
export function holeProblem(o: Solid, hole: Hole, others: Hole[]): string | null {
  const r = hole.diameter / 2;
  const e = extents(o.shape, o.dimensions);
  const [u, v] = (['x', 'y', 'z'] as const).filter((k) => k !== hole.axis);
  if (o.shape === 'box') {
    if (Math.abs(hole.offset[u]) + r >= e[u] / 2 || Math.abs(hole.offset[v]) + r >= e[v] / 2) {
      return 'The hole does not fit inside the face. Reduce the diameter or move it toward the centre.';
    }
  } else if (o.shape === 'cylinder') {
    if (hole.axis !== 'y') return 'Holes in a cylinder must run along its axis (Y).';
    if (Math.hypot(hole.offset.x, hole.offset.z) + r >= o.dimensions.diameter! / 2) {
      return 'The hole does not fit inside the cylinder. Reduce the diameter or move it toward the centre.';
    }
  } else {
    return `Holes are supported in boxes and cylinders only, not in a ${o.shape}.`;
  }
  for (const other of others) {
    if (other.axis !== hole.axis) {
      return `This object already has holes along ${other.axis.toUpperCase()}. All holes in one object must share the same axis.`;
    }
    if (Math.hypot(hole.offset[u] - other.offset[u], hole.offset[v] - other.offset[v]) <= r + other.diameter / 2) {
      return 'The hole would overlap an existing hole.';
    }
  }
  return null;
}

const DEG = Math.PI / 180;

/** Half-size of the world axis-aligned bounding box, accounting for XYZ Euler rotation. */
export function aabbHalf(o: Pick<CadObject, 'shape' | 'dimensions' | 'rotation'>): Vec3 {
  const e = extents(o.shape, o.dimensions);
  if (o.shape === 'sphere') return { x: e.x / 2, y: e.y / 2, z: e.z / 2 };
  const [cx, sx] = [Math.cos(o.rotation.x * DEG), Math.sin(o.rotation.x * DEG)];
  const [cy, sy] = [Math.cos(o.rotation.y * DEG), Math.sin(o.rotation.y * DEG)];
  const [cz, sz] = [Math.cos(o.rotation.z * DEG), Math.sin(o.rotation.z * DEG)];
  // Rotation matrix for three.js Euler order 'XYZ'.
  const m = [
    [cy * cz, -cy * sz, sy],
    [cx * sz + sx * sy * cz, cx * cz - sx * sy * sz, -sx * cy],
    [sx * sz - cx * sy * cz, sx * cz + cx * sy * sz, cx * cy],
  ];
  const h = [e.x / 2, e.y / 2, e.z / 2];
  const half = m.map((row) => Math.abs(row[0]) * h[0] + Math.abs(row[1]) * h[1] + Math.abs(row[2]) * h[2]);
  // Non-box shapes are over-estimated once tilted; callers label overlap checks approximate.
  return { x: half[0], y: half[1], z: half[2] };
}

/** Approximate (bounding-box) overlap test. Touching faces do not count as overlap. */
export function boxesOverlap(a: CadObject, b: CadObject): boolean {
  const ha = aabbHalf(a);
  const hb = aabbHalf(b);
  const eps = 1e-6;
  return (['x', 'y', 'z'] as const).every(
    (k) => Math.abs(a.position[k] - b.position[k]) < ha[k] + hb[k] - eps,
  );
}
