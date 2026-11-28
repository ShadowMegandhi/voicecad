// STL export of committed geometry only. No grid, labels, ghosts or other helpers ever enter this scene.
// STL carries no unit information; VoiceCAD writes millimetres (Y is up, as modelled).
import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import type { CadObject } from './types';

const DEG = Math.PI / 180;

export function makeGeometry(o: Pick<CadObject, 'shape' | 'dimensions'>): THREE.BufferGeometry {
  const d = o.dimensions;
  switch (o.shape) {
    case 'box':
      return new THREE.BoxGeometry(d.width!, d.height!, d.depth!);
    case 'cylinder':
      return new THREE.CylinderGeometry(d.diameter! / 2, d.diameter! / 2, d.height!, 64);
    case 'sphere':
      return new THREE.SphereGeometry(d.diameter! / 2, 48, 32);
  }
}

export function buildExportScene(objects: CadObject[]): THREE.Scene {
  const scene = new THREE.Scene();
  for (const o of objects) {
    const mesh = new THREE.Mesh(makeGeometry(o));
    mesh.name = o.name;
    mesh.position.set(o.position.x, o.position.y, o.position.z);
    mesh.rotation.set(o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG, 'XYZ');
    scene.add(mesh);
  }
  scene.updateMatrixWorld(true);
  return scene;
}

/** ASCII STL of the committed objects, in millimetres. */
export function exportStl(objects: CadObject[]): string {
  return new STLExporter().parse(buildExportScene(objects), { binary: false });
}
