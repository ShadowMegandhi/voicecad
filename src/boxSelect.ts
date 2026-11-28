// Box selection maths. Everything here works in viewport pixels: an object's oriented bounding box is
// projected through the live camera, so the result follows the camera's position, rotation and zoom, the
// object's own rotation, and the viewport's current size. No DOM and no React, so it is unit-tested directly.
import * as THREE from 'three';
import { aabbHalf, extents } from '../shared/geometry';
import type { CadObject } from '../shared/types';

type Boxed = Pick<CadObject, 'shape' | 'dimensions' | 'position' | 'rotation'>;
export type Point = [number, number];
export interface Rect { x0: number; y0: number; x1: number; y1: number }
/** `window` = only objects fully inside the box; `crossing` = anything the box touches. */
export type BoxMode = 'window' | 'crossing';

/** Screen-space rectangle (px, relative to the viewport) covered by an object's world bounding box, or null if behind the camera. */
export function screenBounds(o: Boxed, camera: THREE.Camera, w: number, h: number) {
  const hb = aabbHalf(o);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const v = new THREE.Vector3();
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    v.set(o.position.x + sx * hb.x, o.position.y + sy * hb.y, o.position.z + sz * hb.z).project(camera);
    if (v.z > 1 || v.z < -1) return null; // a corner is behind the camera or past the far plane
    const px = ((v.x + 1) / 2) * w, py = ((1 - v.y) / 2) * h;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px); minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  return { minX, minY, maxX, maxY };
}

const DEG = Math.PI / 180;
const euler = new THREE.Euler();
const corner = new THREE.Vector3();
const view = new THREE.Vector3();

const RIM = Array.from({ length: 12 }, (_, i) => [Math.cos((i * Math.PI) / 6), Math.sin((i * Math.PI) / 6)] as const);
const BALL: [number, number, number][] = [];
for (const x of [-1, 0, 1]) for (const y of [-1, 0, 1]) for (const z of [-1, 0, 1]) {
  const n = Math.hypot(x, y, z);
  if (n > 0) BALL.push([x / n, y / n, z / n]);
}

/**
 * Points on the object's surface, in its own frame (fractions of its extents: ±0.5 is the bounding box).
 * A ball's bounding cube sticks out well past the ball on screen, so round shapes get points on their real
 * surface; that keeps "fully inside the box" true to what the user sees. Everything else uses its box corners.
 */
function outline(shape: CadObject['shape']): [number, number, number][] {
  switch (shape) {
    case 'sphere':
    case 'ellipsoid':
      return BALL.map(([x, y, z]) => [x / 2, y / 2, z / 2]);
    case 'cylinder':
      return RIM.flatMap(([c, s]) => [[c / 2, -0.5, s / 2], [c / 2, 0.5, s / 2]] as [number, number, number][]);
    case 'cone':
      return [...RIM.map(([c, s]) => [c / 2, -0.5, s / 2] as [number, number, number]), [0, 0.5, 0]];
    default: {
      const corners: [number, number, number][] = [];
      for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) corners.push([x, y, z]);
      return corners;
    }
  }
}

/**
 * The object's outline on screen: the convex hull of points on its oriented shape, in pixels.
 * `clipped` is true when part of it is behind the camera (it can then never count as fully inside a box).
 * Null when nothing of it is in front of the camera.
 */
export function screenFootprint(o: Boxed, camera: THREE.Camera, w: number, h: number): { hull: Point[]; clipped: boolean } | null {
  const e = extents(o.shape, o.dimensions);
  euler.set(o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG, 'XYZ');
  const near = (camera as THREE.PerspectiveCamera).near ?? 0;
  const points: Point[] = [];
  let clipped = false;
  for (const [fx, fy, fz] of outline(o.shape)) {
    corner.set(fx * e.x, fy * e.y, fz * e.z).applyEuler(euler);
    corner.set(corner.x + o.position.x, corner.y + o.position.y, corner.z + o.position.z);
    // In camera space the camera looks down -Z: anything at or behind the near plane cannot be projected sensibly.
    if (view.copy(corner).applyMatrix4(camera.matrixWorldInverse).z > -near) { clipped = true; continue; }
    corner.project(camera);
    points.push([((corner.x + 1) / 2) * w, ((1 - corner.y) / 2) * h]);
  }
  return points.length ? { hull: convexHull(points), clipped } : null;
}

/** Andrew's monotone chain. Fewer than three points come back as they are. */
export function convexHull(points: Point[]): Point[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: Point, a: Point, b: Point) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point[]) => {
    const out: Point[] = [];
    for (const q of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], q) <= 0) out.pop();
      out.push(q);
    }
    out.pop();
    return out;
  };
  return [...half(p), ...half([...p].reverse())];
}

/** A drag from (ax, ay) to (bx, by) as a tidy rectangle. */
export const rectOf = (ax: number, ay: number, bx: number, by: number): Rect =>
  ({ x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) });

/** Left-to-right drags select what is fully inside; right-to-left drags select what the box touches (the CAD convention). */
export const modeOf = (startX: number, endX: number): BoxMode => (endX < startX ? 'crossing' : 'window');

/** Does a convex outline overlap a rectangle? Separating-axis test: exact for convex shapes. */
export function hullTouchesRect(hull: Point[], r: Rect): boolean {
  if (hull.length === 0) return false;
  const xs = hull.map((q) => q[0]), ys = hull.map((q) => q[1]);
  if (Math.max(...xs) < r.x0 || Math.min(...xs) > r.x1 || Math.max(...ys) < r.y0 || Math.min(...ys) > r.y1) return false;
  const box: Point[] = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
  for (let i = 0; i < hull.length && hull.length > 1; i++) {
    const [a, b] = [hull[i], hull[(i + 1) % hull.length]];
    const [nx, ny] = [b[1] - a[1], a[0] - b[0]]; // a normal of this edge
    const side = (q: Point) => (q[0] - a[0]) * nx + (q[1] - a[1]) * ny;
    const hullSides = hull.map(side), boxSides = box.map(side);
    if (Math.max(...boxSides) < Math.min(...hullSides) || Math.min(...boxSides) > Math.max(...hullSides)) return false;
  }
  return true;
}

export function footprintHit(fp: { hull: Point[]; clipped: boolean }, r: Rect, mode: BoxMode): boolean {
  if (mode === 'crossing') return hullTouchesRect(fp.hull, r);
  return !fp.clipped && fp.hull.every(([x, y]) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
}

/** Ids of the objects a box selects, in scene order. */
export function boxSelect<T extends Boxed & { id: string }>(objects: T[], camera: THREE.Camera, w: number, h: number, r: Rect, mode: BoxMode): string[] {
  return objects.filter((o) => {
    const fp = screenFootprint(o, camera, w, h);
    return fp !== null && footprintHit(fp, r, mode);
  }).map((o) => o.id);
}
