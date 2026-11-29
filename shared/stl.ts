// Mesh generation shared by the viewport and the STL export.
// STL export contains committed geometry only: no grid, labels, ghosts or other helpers ever enter this scene.
// STL carries no unit information; VoiceCAD writes millimetres (Y is up, as modelled).
import * as THREE from 'three';
import { STLExporter } from 'three/examples/jsm/exporters/STLExporter.js';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { extents } from './geometry';
import { getImportedMesh } from './imported';
import { type KitMesh, faceNormal, kitMesh } from './shapeKit';
import { shapeBuild, starOutline } from './shapes';
import { SUZANNE_INDICES, SUZANNE_POSITIONS } from './suzanne';
import type { Axis, CadObject } from './types';

const DEG = Math.PI / 180;
const UNIT: Record<Axis, THREE.Vector3> = {
  x: new THREE.Vector3(1, 0, 0), y: new THREE.Vector3(0, 1, 0), z: new THREE.Vector3(0, 0, 1),
};
/** For a hole axis c: the (a, b) axes of the cross-section, chosen so a × b = c. */
export const SECTION_AXES: Record<Axis, [Axis, Axis]> = { x: ['y', 'z'], y: ['z', 'x'], z: ['x', 'y'] };

/**
 * A box or cylinder with through-holes, built exactly as a 2D profile (outline minus circular holes)
 * extruded along the hole axis — no boolean approximation involved.
 */
function drilledGeometry(o: Pick<CadObject, 'shape' | 'dimensions' | 'holes'>): THREE.BufferGeometry {
  const axis = o.holes[0].axis;
  const [a, b] = SECTION_AXES[axis];
  const e = extents(o.shape, o.dimensions);
  const profile = new THREE.Shape();
  if (o.shape === 'cylinder') {
    profile.absarc(0, 0, o.dimensions.diameter! / 2, 0, Math.PI * 2, false);
  } else {
    profile.moveTo(-e[a] / 2, -e[b] / 2).lineTo(e[a] / 2, -e[b] / 2).lineTo(e[a] / 2, e[b] / 2).lineTo(-e[a] / 2, e[b] / 2).closePath();
  }
  for (const h of o.holes) {
    profile.holes.push(new THREE.Path().absarc(h.offset[a], h.offset[b], h.diameter / 2, 0, Math.PI * 2, true));
  }
  const g = new THREE.ExtrudeGeometry(profile, { depth: e[axis], bevelEnabled: false, curveSegments: 48 });
  g.translate(0, 0, -e[axis] / 2);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(UNIT[a], UNIT[b], UNIT[axis]));
  return g;
}

export function makeGeometry(o: Pick<CadObject, 'shape' | 'dimensions'> & { holes?: CadObject['holes']; meshId?: string }): THREE.BufferGeometry {
  const d = o.dimensions;
  if (o.holes?.length) return drilledGeometry({ ...o, holes: o.holes });
  const build = shapeBuild(o.shape, d);
  if (build) return kitGeometry(kitMesh(build));
  switch (o.shape) {
    case 'import': {
      // The file's mesh, stretched from its unit box to the object's size. Until it has loaded, a plain box stands in.
      const mesh = getImportedMesh(o.meshId);
      if (!mesh) return new THREE.BoxGeometry(d.width!, d.height!, d.depth!);
      const p = new Float32Array(mesh.positions.length);
      for (let i = 0; i < p.length; i += 3) {
        p[i] = mesh.positions[i] * d.width!;
        p[i + 1] = mesh.positions[i + 1] * d.height!;
        p[i + 2] = mesh.positions[i + 2] * d.depth!;
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p, 3));
      g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      if (mesh.colors) {
        // Vertex colours arrive as sRGB bytes; three.js wants linear floats.
        const c = new Float32Array(mesh.colors.length);
        for (let i = 0; i < c.length; i++) c[i] = Math.pow(mesh.colors[i] / 255, 2.2);
        g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      }
      g.computeVertexNormals();
      return g;
    }
    case 'box':
      return new THREE.BoxGeometry(d.width!, d.height!, d.depth!);
    case 'cylinder':
      return new THREE.CylinderGeometry(d.diameter! / 2, d.diameter! / 2, d.height!, 64);
    case 'sphere':
      return new THREE.SphereGeometry(d.diameter! / 2, 48, 32);
    case 'cone':
      return new THREE.ConeGeometry(d.diameter! / 2, d.height!, 64);
    case 'pyramid': {
      const [x, y, z] = [d.width! / 2, d.height! / 2, d.depth! / 2];
      const A = [-x, -y, -z], B = [x, -y, -z], C = [x, -y, z], D = [-x, -y, z], P = [0, y, 0];
      // Non-indexed so every face keeps its own flat normal. Winding is outward.
      return flat([A, B, C, A, C, D, D, C, P, C, B, P, B, A, P, A, D, P]);
    }
    case 'wedge': {
      const [x, y] = [d.width! / 2, d.height! / 2];
      const profile = new THREE.Shape().moveTo(-x, -y).lineTo(x, -y).lineTo(-x, y).closePath();
      const g = new THREE.ExtrudeGeometry(profile, { depth: d.depth!, bevelEnabled: false });
      g.translate(0, 0, -d.depth! / 2);
      return g;
    }
    case 'ellipsoid': {
      // Vertices are generated at the exact semi-axes (the geometry is built, not a scaled mesh).
      const g = new THREE.SphereGeometry(1, 48, 32);
      g.scale(d.width! / 2, d.height! / 2, d.depth! / 2);
      g.computeVertexNormals();
      return g;
    }
    case 'hemisphere': {
      const r = d.diameter! / 2;
      const pts = [new THREE.Vector2(0, 0)];
      for (let i = 0; i <= 24; i++) pts.push(new THREE.Vector2(r * Math.cos((i / 24) * (Math.PI / 2)), r * Math.sin((i / 24) * (Math.PI / 2))));
      const g = new THREE.LatheGeometry(pts, 64);
      g.translate(0, -r / 2, 0); // centre on the bounding box, like every other shape
      return g;
    }
    case 'capsule':
      return new THREE.CapsuleGeometry(d.diameter! / 2, d.height! - d.diameter!, 16, 48);
    case 'prism': {
      const g = new THREE.CylinderGeometry(d.diameter! / 2, d.diameter! / 2, d.height!, 6).toNonIndexed();
      g.computeVertexNormals();
      return g;
    }
    case 'star': {
      const outline = starOutline(d.diameter! / 2);
      // Drawn in (x, z), extruded, then turned so the thickness runs along Y and the outline keeps its (x, z).
      const profile = new THREE.Shape(outline.map(([x, z]) => new THREE.Vector2(x, z)));
      const g = new THREE.ExtrudeGeometry(profile, { depth: d.height!, bevelEnabled: false });
      g.rotateX(Math.PI / 2);
      g.translate(0, d.height! / 2, 0);
      return g;
    }
    case 'monkey': {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(SUZANNE_POSITIONS.map((v) => v * d.height!), 3));
      g.setIndex(SUZANNE_INDICES);
      g.computeVertexNormals();
      return g;
    }
    default:
      throw new Error(`No geometry for shape "${String(o.shape)}".`);
  }
}

/**
 * A kit mesh (polygons) as triangles. Polygons with more than four corners may be concave (a star, a heart), so
 * they are triangulated in their own plane. Curved solids get smooth normals with their sharp edges kept.
 */
function kitGeometry(m: KitMesh): THREE.BufferGeometry {
  const out: number[] = [];
  const tri = (a: number[], b: number[], c: number[]) => out.push(...a, ...b, ...c);
  for (const f of m.faces) {
    const v = f.map((i) => m.vertices[i]);
    if (v.length === 3) { tri(v[0], v[1], v[2]); continue; }
    if (v.length === 4) { tri(v[0], v[1], v[2]); tri(v[0], v[2], v[3]); continue; }
    const n = faceNormal(m.vertices, f);
    const drop = Math.abs(n[0]) > Math.abs(n[1]) ? (Math.abs(n[0]) > Math.abs(n[2]) ? 0 : 2) : Math.abs(n[1]) > Math.abs(n[2]) ? 1 : 2;
    const [a, b] = [0, 1, 2].filter((k) => k !== drop);
    const flatPts = v.map((p) => new THREE.Vector2(p[a], p[b]));
    for (const [i, j, k] of THREE.ShapeUtils.triangulateShape(flatPts, [])) {
      // Keep each triangle facing the way its polygon does.
      const ux = v[j][a] - v[i][a], uy = v[j][b] - v[i][b], wx = v[k][a] - v[i][a], wy = v[k][b] - v[i][b];
      const sameSide = (ux * wy - uy * wx) * (flatPts.reduce((s, p, q) => { const r = flatPts[(q + 1) % flatPts.length]; return s + p.x * r.y - r.x * p.y; }, 0)) > 0;
      if (sameSide) tri(v[i], v[j], v[k]); else tri(v[i], v[k], v[j]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  g.computeVertexNormals();
  return m.smooth ? toCreasedNormals(g, 0.6) : g;
}

/** Flat-shaded triangle soup from a list of [x, y, z] vertices (three per face). */
function flat(vertices: number[][]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices.flat(), 3));
  g.computeVertexNormals();
  return g;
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
