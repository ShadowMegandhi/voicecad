// Box selection maths: project an object's world bounding box to viewport pixels.
import * as THREE from 'three';
import { aabbHalf } from '../shared/geometry';
import type { CadObject } from '../shared/types';

/** Screen-space rectangle (px, relative to the viewport) covered by an object's world bounding box, or null if behind the camera. */
export function screenBounds(o: CadObject, camera: THREE.Camera, w: number, h: number) {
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
