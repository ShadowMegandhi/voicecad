// Deterministic closed-form geometry for the three primitives.
import type { CadObject, DimKey, Shape, Vec3 } from './types';

export const DIM_KEYS: Record<Shape, DimKey[]> = {
  box: ['width', 'height', 'depth'],
  cylinder: ['diameter', 'height'],
  sphere: ['diameter'],
};

type Dims = CadObject['dimensions'];

/** Volume in mm³. */
export function volume(shape: Shape, d: Dims): number {
  switch (shape) {
    case 'box':
      return d.width! * d.height! * d.depth!;
    case 'cylinder':
      return Math.PI * (d.diameter! / 2) ** 2 * d.height!;
    case 'sphere':
      return (4 / 3) * Math.PI * (d.diameter! / 2) ** 3;
  }
}

/** Total surface area in mm². */
export function surfaceArea(shape: Shape, d: Dims): number {
  switch (shape) {
    case 'box':
      return 2 * (d.width! * d.height! + d.width! * d.depth! + d.height! * d.depth!);
    case 'cylinder': {
      const r = d.diameter! / 2;
      return 2 * Math.PI * r * (r + d.height!);
    }
    case 'sphere':
      return 4 * Math.PI * (d.diameter! / 2) ** 2;
  }
}

/** Unrotated extents along X (width), Y (height), Z (depth). */
export function extents(shape: Shape, d: Dims): Vec3 {
  switch (shape) {
    case 'box':
      return { x: d.width!, y: d.height!, z: d.depth! };
    case 'cylinder':
      return { x: d.diameter!, y: d.height!, z: d.diameter! };
    case 'sphere':
      return { x: d.diameter!, y: d.diameter!, z: d.diameter! };
  }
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
  // A cylinder's box over-estimates slightly once tilted; callers label overlap checks approximate.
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
