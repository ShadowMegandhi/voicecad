// Reads a 3D model file in the browser (STL, OBJ, GLB, PLY), merges everything in it into one mesh,
// converts it to VoiceCAD's convention (millimetres, Y up) and normalises it to a unit box — the wire format in
// shared/imported.ts. Also opens VoiceCAD project files (the "Project JSON" export).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { IMPORT_FORMATS, type ImportedMeshWire, MAX_IMPORT_TRIANGLES, encodeMesh } from '../shared/imported';

export const MODEL_ACCEPT = IMPORT_FORMATS.map((f) => `.${f}`).join(',');
export const MAX_FILE_BYTES = 40_000_000;

export interface ParsedModel {
  name: string;
  mesh: ImportedMeshWire;
  /** Overall size in mm. */
  width: number;
  height: number;
  depth: number;
  triangles: number;
  /** What was assumed about the file (units, which way is up), shown to the user. */
  notes: string[];
}

export const fileKind = (file: File): 'model' | 'project' | null => {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if ((IMPORT_FORMATS as readonly string[]).includes(ext)) return 'model';
  return ext === 'json' ? 'project' : null;
};

/** Every mesh in a loaded scene, as world-space triangle positions. */
function collect(root: THREE.Object3D): number[] {
  root.updateMatrixWorld(true);
  const out: number[] = [];
  const v = new THREE.Vector3();
  root.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry?.getAttribute('position')) return;
    const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
    const pos = g.getAttribute('position');
    for (let i = 0; i < pos.count - (pos.count % 3); i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      out.push(v.x, v.y, v.z);
    }
  });
  return out;
}

export async function parseModel(file: File): Promise<ParsedModel> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (!(IMPORT_FORMATS as readonly string[]).includes(ext)) throw new Error(`Choose a ${IMPORT_FORMATS.map((f) => f.toUpperCase()).join(', ')} file.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`That file is ${(file.size / 1e6).toFixed(0)} MB; the limit is ${MAX_FILE_BYTES / 1e6} MB.`);
  const data = await file.arrayBuffer();
  const notes: string[] = [];
  let tris: number[];
  let scale = 1;
  let zUp = false;
  try {
    if (ext === 'stl') {
      tris = collect(new THREE.Mesh(new STLLoader().parse(data)));
      zUp = true;
      notes.push('STL has no units: read as millimetres, with Z as up');
    } else if (ext === 'ply') {
      tris = collect(new THREE.Mesh(new PLYLoader().parse(data)));
      zUp = true;
      notes.push('PLY has no units: read as millimetres, with Z as up');
    } else if (ext === 'obj') {
      tris = collect(new OBJLoader().parse(new TextDecoder().decode(data)));
      notes.push('OBJ has no units: read as millimetres, with Y as up');
    } else {
      const gltf = await new GLTFLoader().parseAsync(data, '');
      tris = collect(gltf.scene);
      scale = 1000;
      notes.push('GLB is in metres: converted to millimetres');
    }
  } catch (e) {
    const why = e instanceof Error ? e.message : '';
    throw new Error(/draco|meshopt|ktx/i.test(why)
      ? 'That GLB uses compression VoiceCAD cannot read. Re-export it without Draco / Meshopt compression.'
      : `That ${ext.toUpperCase()} file could not be read. It may be damaged or not really a ${ext.toUpperCase()} file.`);
  }
  if (tris.length < 9) throw new Error('That file has no 3D surfaces in it (it may only contain points or lines).');
  if (tris.some((n) => !Number.isFinite(n))) throw new Error('That file has damaged coordinates.');

  // To VoiceCAD's frame: millimetres, Y up. A Z-up point (x, y, z) becomes (x, z, -y).
  const pts = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    pts[i] = tris[i] * scale;
    pts[i + 1] = (zUp ? tris[i + 2] : tris[i + 1]) * scale;
    pts[i + 2] = (zUp ? -tris[i + 1] : tris[i + 2]) * scale;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pts, 3));
  const merged = mergeVertices(g, 1e-6);
  const triangles = merged.index!.count / 3;
  if (triangles > MAX_IMPORT_TRIANGLES) {
    throw new Error(`That model has ${triangles.toLocaleString('en')} triangles; the limit is ${MAX_IMPORT_TRIANGLES.toLocaleString('en')}. `
      + 'Simplify it first (in Blender: Modifiers → Decimate), then import again.');
  }
  merged.computeBoundingBox();
  const box = merged.boundingBox!;
  const size = box.getSize(new THREE.Vector3());
  const centre = box.getCenter(new THREE.Vector3());
  const largest = Math.max(size.x, size.y, size.z);
  if (!(largest > 0)) throw new Error('That model has no size.');
  if (largest > 1e6) throw new Error('That model is more than a kilometre across. Check its units and export it again.');
  // A perfectly flat model still needs a thickness above zero.
  const dim = (v: number) => Math.max(v, largest * 1e-4, 0.01);
  const [w, h, d] = [dim(size.x), dim(size.y), dim(size.z)];
  const src = merged.getAttribute('position');
  const positions = new Float32Array(src.count * 3);
  for (let i = 0; i < src.count; i++) {
    positions[i * 3] = (src.getX(i) - centre.x) / w;
    positions[i * 3 + 1] = (src.getY(i) - centre.y) / h;
    positions[i * 3 + 2] = (src.getZ(i) - centre.z) / d;
  }
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    name: file.name,
    mesh: encodeMesh({ positions, indices: new Uint32Array(merged.index!.array) }),
    width: round(w), height: round(h), depth: round(d),
    triangles,
    notes,
  };
}

/** Upload a parsed model to a project (`base` is '' locally or '/s/<id>'). It arrives as a proposal to confirm. */
export async function uploadModel(base: string, model: ParsedModel): Promise<{ ok: boolean; message?: string }> {
  const res = await fetch(`${base}/api/import/model`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: model.name, mesh: model.mesh, width: model.width, height: model.height, depth: model.depth }),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
  if (data && typeof data.ok === 'boolean') return { ok: data.ok, message: data.message };
  return { ok: false, message: res.status === 413 ? 'That model is too large to upload. Simplify it and try again.' : `The server could not take that model (HTTP ${res.status}).` };
}

/** Open a "Project JSON" export into an EMPTY project. */
export async function uploadProjectFile(base: string, file: File): Promise<{ ok: boolean; message?: string; name?: string }> {
  if (file.size > 4_000_000) return { ok: false, message: 'That project file is too large to open here (limit 4 MB).' };
  let project: unknown;
  try {
    project = JSON.parse(await file.text());
  } catch {
    return { ok: false, message: 'That file is not a VoiceCAD project (it is not valid JSON).' };
  }
  const res = await fetch(`${base}/api/import/project`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project }),
  });
  const data = (await res.json().catch(() => null)) as { ok?: boolean; message?: string; name?: string } | null;
  return data && typeof data.ok === 'boolean' ? { ok: data.ok, message: data.message, name: data.name } : { ok: false, message: `The server could not open that file (HTTP ${res.status}).` };
}
