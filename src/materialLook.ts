// Drawing materials in the browser: procedural detail textures, real-world-scale texture mapping,
// the shared material settings used by the viewport, and cached preset thumbnails.
//
// Textures are small greyscale tiles generated once (no downloads, no licences to track). They multiply the
// object's base colour, so one tile serves every colour, and they double as a bump map for relief.
import { useSyncExternalStore } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { DEFAULT_LOOK, MATERIAL_PRESETS, TEXTURE_INFO, resolveLook, type ResolvedLook, type TextureName } from '../shared/materials';

// ---------------------------------------------------------------- procedural detail tiles

const SIZE = 256;
const TAU = Math.PI * 2;
const smooth = (t: number) => t * t * (3 - 2 * t);
const step = (a: number, b: number, x: number) => smooth(Math.min(1, Math.max(0, (x - a) / (b - a))));

/** Small deterministic generator, so a texture looks the same on every machine. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Value noise on a wrapping lattice: tiles seamlessly because the cell counts are whole numbers. */
function noise(rand: () => number, cx: number, cy: number) {
  const g = Float32Array.from({ length: cx * cy }, rand);
  return (u: number, v: number) => {
    const x = u * cx, y = v * cy;
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = smooth(x - xi), fy = smooth(y - yi);
    const at = (i: number, j: number) => g[(((j % cy) + cy) % cy) * cx + (((i % cx) + cx) % cx)];
    const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * fx;
    const bottom = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * fx;
    return top + (bottom - top) * fy;
  };
}

/** Several octaves of tiling noise, 0..1. */
function fbm(rand: () => number, cx: number, cy: number, octaves: number) {
  const layers = Array.from({ length: octaves }, (_, i) => noise(rand, cx << i, cy << i));
  const total = 2 - 2 ** (1 - octaves);
  return (u: number, v: number) => layers.reduce((sum, n, i) => sum + n(u, v) / 2 ** i, 0) / total;
}

/** Wrapping cell noise: distance to the nearest and second-nearest point, in cells, plus the nearest cell's id. */
function cells(rand: () => number, n: number) {
  const px = Float32Array.from({ length: n * n }, rand);
  const py = Float32Array.from({ length: n * n }, rand);
  return (u: number, v: number) => {
    const x = u * n, y = v * n;
    const xi = Math.floor(x), yi = Math.floor(y);
    let f1 = 9, f2 = 9, id = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const c = ((((yi + j) % n) + n) % n) * n + ((((xi + i) % n) + n) % n);
      const d = Math.hypot(xi + i + px[c] - x, yi + j + py[c] - y);
      if (d < f1) { f2 = f1; f1 = d; id = c; } else if (d < f2) f2 = d;
    }
    return { f1, f2, id };
  };
}

/** Brightness (0..1) at tile position (u, v) for each texture. */
const PAINTERS: Record<TextureName, () => (u: number, v: number) => number> = {
  wood: () => {
    const r = seeded(11);
    const warp = fbm(r, 2, 3, 3), fibre = noise(r, 3, 96), pore = noise(r, 24, 160);
    return (u, v) => {
      const ring = 0.5 + 0.5 * Math.sin((v * 7 + warp(u, v) * 2.2) * TAU);
      return 0.56 + 0.3 * step(0.15, 0.95, ring) + 0.1 * fibre(u, v) + 0.06 * pore(u, v);
    };
  },
  brushed: () => {
    const r = seeded(23);
    const fine = noise(r, 2, 180), coarse = noise(r, 1, 48), scratch = noise(r, 3, 96);
    return (u, v) => 0.7 + 0.18 * fine(u, v) + 0.08 * coarse(u, v) + (scratch(u, v) > 0.9 ? 0.06 : 0);
  },
  carbon: () => (u, v) => {
    // 2/2 twill: each tow passes over two and under two, shifted one step per row.
    const x = u * 8, y = v * 8;
    const i = Math.floor(x), j = Math.floor(y);
    const across = (((i - j) % 4) + 4) % 4 < 2;
    const round = Math.sin(Math.PI * (across ? y - j : x - i));
    return across ? 0.5 + 0.5 * round ** 0.7 : 0.22 + 0.36 * round ** 0.7;
  },
  concrete: () => {
    const r = seeded(37);
    const cloud = fbm(r, 3, 3, 4), grit = noise(r, 72, 72), pore = noise(r, 40, 40);
    return (u, v) => 0.74 + 0.2 * cloud(u, v) + 0.06 * grit(u, v) - (pore(u, v) > 0.88 ? 0.22 : 0);
  },
  marble: () => {
    const r = seeded(41);
    const a = fbm(r, 2, 2, 5), b = fbm(r, 3, 3, 4);
    return (u, v) => {
      const main = Math.abs(Math.sin((u * 2 + v + a(u, v) * 2.6) * Math.PI));
      const faint = Math.abs(Math.sin((u - v * 3 + b(u, v) * 3.2) * Math.PI));
      return (0.5 + 0.5 * main ** 0.3) * (0.88 + 0.12 * faint ** 0.22);
    };
  },
  fabric: () => {
    const r = seeded(53);
    const fuzz = noise(r, 96, 96);
    return (u, v) => {
      const x = u * 16, y = v * 16;
      const i = Math.floor(x), j = Math.floor(y);
      const sx = Math.sin(Math.PI * (x - i)), sy = Math.sin(Math.PI * (y - j));
      const thread = (i + j) % 2 === 0 ? sy * (0.7 + 0.3 * sx) : sx * (0.7 + 0.3 * sy);
      return 0.5 + 0.42 * thread + 0.08 * fuzz(u, v);
    };
  },
  brick: () => {
    const r = seeded(67);
    const tone = Float32Array.from({ length: 16 }, r);
    const grain = noise(r, 64, 64), cloud = fbm(r, 4, 4, 2);
    return (u, v) => {
      const row = Math.floor(v * 4);
      const x = u * 2 + (row % 2 ? 0.5 : 0), y = v * 4;
      const col = ((Math.floor(x) % 2) + 2) % 2;
      // Distance to the nearest joint, in tile units (a brick is 0.5 wide and 0.25 tall).
      const edge = Math.min((0.5 - Math.abs(x - Math.floor(x) - 0.5)) * 0.5, (0.5 - Math.abs(y - row - 0.5)) * 0.25);
      const body = 0.72 + 0.2 * tone[row * 2 + col] + 0.08 * grain(u, v) + 0.06 * cloud(u, v);
      return 0.36 + 0.06 * grain(u, v) + (body - 0.36) * step(0.014, 0.03, edge);
    };
  },
  leather: () => {
    const r = seeded(71);
    const pebble = cells(r, 14), cloud = fbm(r, 3, 3, 2);
    return (u, v) => {
      const { f1, f2 } = pebble(u, v);
      return 0.52 + 0.38 * step(0, 0.3, f2 - f1) + 0.1 * cloud(u, v);
    };
  },
  checker: () => (u, v) => ((Math.floor(u * 2) + Math.floor(v * 2)) % 2 === 0 ? 1 : 0.5),
  stone: () => {
    const r = seeded(83);
    const slab = cells(r, 3), cloud = fbm(r, 4, 4, 4), grit = noise(r, 80, 80);
    const tone = Float32Array.from({ length: 9 }, r);
    return (u, v) => {
      const w = cloud(u, v);
      const { f1, f2, id } = slab(u + (w - 0.5) * 0.06, v + (w - 0.5) * 0.06);
      const body = 0.66 + 0.16 * tone[id] + 0.14 * w + 0.05 * grit(u, v);
      return 0.34 + (body - 0.34) * step(0.02, 0.07, f2 - f1);
    };
  },
};

const tiles = new Map<TextureName, THREE.Texture>();

/** The shared detail texture for a pattern. Built on first use and reused by every object that shows it. */
export function detailTexture(name: TextureName): THREE.Texture {
  const cached = tiles.get(name);
  if (cached) return cached;
  const lum = PAINTERS[name]();
  const data = new Uint8ClampedArray(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const k = Math.round(255 * Math.min(1, Math.max(0, lum((x + 0.5) / SIZE, (y + 0.5) / SIZE))));
    const i = (y * SIZE + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = k;
    data[i + 3] = 255;
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  canvas.getContext('2d')!.putImageData(new ImageData(data, SIZE, SIZE), 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  tiles.set(name, texture);
  return texture;
}

// ---------------------------------------------------------------- texture mapping

/**
 * A copy of the geometry with box-projected texture coordinates measured in millimetres: each face is mapped
 * from the side it mostly faces, so a pattern keeps one real-world size on every face and every shape, however
 * the object is resized. `tile` is the mm covered by one repeat; `rotation` turns the pattern, in degrees.
 * Works on any mesh (it only needs positions), including shapes finished by Blender.
 */
export function withBoxUVs(source: THREE.BufferGeometry, tile: number, rotation = 0): THREE.BufferGeometry {
  const g = source.index ? source.toNonIndexed() : source.clone();
  const p = g.getAttribute('position');
  const uv = new Float32Array(p.count * 2);
  const [c, s] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i + 2 < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); d.fromBufferAttribute(p, i + 2);
    n.subVectors(b, a).cross(d.sub(a));
    const [nx, ny, nz] = [Math.abs(n.x), Math.abs(n.y), Math.abs(n.z)];
    const facing = nx >= ny && nx >= nz ? 0 : ny >= nz ? 1 : 2;
    for (let k = 0; k < 3; k++) {
      const [x, y, z] = [p.getX(i + k), p.getY(i + k), p.getZ(i + k)];
      const [u, v] = facing === 0 ? [z, y] : facing === 1 ? [x, z] : [x, y];
      uv[(i + k) * 2] = (u * c - v * s) / tile;
      uv[(i + k) * 2 + 1] = (u * s + v * c) / tile;
    }
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

// ---------------------------------------------------------------- material settings

/**
 * Settings for a MeshPhysicalMaterial that draws this look. `key` changes whenever the shader itself must be
 * rebuilt (a map appears, glass is switched on…), so callers can remount the material on those changes only.
 */
export function lookProps(look: ResolvedLook) {
  const texture = look.texture ? detailTexture(look.texture) : null;
  const bump = look.texture ? TEXTURE_INFO[look.texture].bump : 0;
  // Glass fades like every other see-through part, so the grid, shadows and previews behind it stay visible.
  const fading = look.opacity < 1;
  // Only finishes that need something to reflect take the studio reflections. A plain coloured part keeps the
  // simple lit look it always had (the reflections would act as a second ambient light and flatten it).
  const reflective = look.preset !== null || look.metalness > DEFAULT_LOOK.metalness || look.clearcoat > 0;
  return {
    reflective,
    key: `${texture ? 't' : ''}${bump > 0 ? 'b' : ''}${fading ? 'f' : ''}${look.clearcoat > 0 ? 'c' : ''}`,
    props: {
      color: look.color,
      map: texture,
      bumpMap: bump > 0 ? texture : null,
      bumpScale: bump,
      roughness: look.roughness,
      metalness: look.metalness,
      clearcoat: look.clearcoat,
      clearcoatRoughness: look.clearcoatRoughness,
      emissive: look.emissive > 0 ? look.color : '#000000',
      emissiveIntensity: look.emissive,
      transparent: fading,
      opacity: fading ? look.opacity : 1,
      depthWrite: !fading,
    },
  };
}

// The viewport's studio reflections, handed to the materials that need them (never set on the whole scene).
let studioTexture: THREE.Texture | null = null;
const studioWatchers = new Set<() => void>();
export function setStudioTexture(texture: THREE.Texture | null) {
  studioTexture = texture;
  studioWatchers.forEach((f) => f());
}
export const useStudioTexture = () => useSyncExternalStore(
  (f) => { studioWatchers.add(f); return () => { studioWatchers.delete(f); }; },
  () => studioTexture,
);

/** Soft studio reflections, generated in the browser (no HDR download). Metals need something to reflect. */
export function studioEnvironment(renderer: THREE.WebGLRenderer): { texture: THREE.Texture; dispose: () => void } {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const target = pmrem.fromScene(room, 0.04);
  room.dispose();
  pmrem.dispose();
  return { texture: target.texture, dispose: () => target.dispose() };
}

// ---------------------------------------------------------------- preset thumbnails

const thumbs = new Map<string, string>();
const watchers = new Set<() => void>();
let version = 0;
let started = false;

/**
 * Render every preset once on ONE small off-screen canvas and keep the results as images. The picker then shows
 * plain <img> tiles: no live canvases, nothing re-rendered while the user scrolls or edits.
 */
function startThumbnails() {
  if (started) return;
  started = true;
  let renderer: THREE.WebGLRenderer;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
  } catch {
    return; // no WebGL here: the picker falls back to flat colour swatches
  }
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const env = studioEnvironment(renderer);
  const scene = new THREE.Scene();
  scene.environment = env.texture;
  scene.environmentIntensity = 0.9;
  const key = new THREE.DirectionalLight('#ffffff', 2.2);
  key.position.set(2.5, 4, 3.5);
  scene.add(key, new THREE.HemisphereLight('#f2f4f7', '#1a1d21', 0.5));
  // A dark card with one pale band behind the ball, so glass has something to bend and blur.
  const card = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.MeshBasicMaterial({ color: '#15181c' }));
  card.position.z = -2.2;
  const band = new THREE.Mesh(new THREE.PlaneGeometry(8, 0.5), new THREE.MeshBasicMaterial({ color: '#aeb9c6' }));
  band.position.set(0, 0.25, -2.1);
  band.rotation.z = -0.35;
  scene.add(card, band);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  camera.position.set(0, 0, 4.4);
  const sphere = new THREE.SphereGeometry(1, 64, 40);
  const uv = sphere.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 3, uv.getY(i) * 1.5); // show the pattern clearly on a small ball
  const ball = new THREE.Mesh(sphere);
  scene.add(ball);

  const queue: { id: string; look: ResolvedLook }[] = [
    { id: 'default', look: resolveLook({ color: '#8fa3bf' }) },
    ...MATERIAL_PRESETS.map((p) => ({ id: p.id as string, look: resolveLook({ color: p.color, material: p.id, appearance: {} }) })),
  ];
  const work = () => {
    for (const { id, look } of queue.splice(0, 3)) {
      const material = new THREE.MeshPhysicalMaterial(lookProps(look).props);
      ball.material = material;
      renderer.render(scene, camera);
      thumbs.set(id, renderer.domElement.toDataURL('image/png'));
      material.dispose();
    }
    version++;
    for (const w of watchers) w();
    if (queue.length) return void setTimeout(work, 0);
    sphere.dispose();
    env.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  };
  setTimeout(work, 0);
}

/** Image URL per material id (plus "default"); fills in over a few frames after the first use. */
export function useMaterialThumbnails(): Map<string, string> {
  useSyncExternalStore(
    (fn) => { watchers.add(fn); startThumbnails(); return () => { watchers.delete(fn); }; },
    () => version,
  );
  return thumbs;
}

// ---------------------------------------------------------------- live preview while a control is dragged

export type LookPatch = Partial<Pick<ResolvedLook, 'color' | 'roughness' | 'metalness' | 'opacity' | 'textureScale' | 'textureRotation'>>;
const patches = new Map<string, LookPatch>();
const patchWatchers = new Set<() => void>();
const announce = () => { for (const w of patchWatchers) w(); };

/**
 * Temporary look shown in the viewport while a slider or colour picker is being dragged. It is never saved:
 * the change is committed through the backend when the control is released, and the preview is then dropped.
 */
export const lookPreview = {
  set(ids: string[], patch: LookPatch) {
    for (const id of ids) patches.set(id, { ...patches.get(id), ...patch });
    announce();
  },
  clear() {
    if (patches.size === 0) return;
    patches.clear();
    announce();
  },
};

export function useLookPatch(id: string): LookPatch | undefined {
  return useSyncExternalStore((fn) => { patchWatchers.add(fn); return () => { patchWatchers.delete(fn); }; }, () => patches.get(id));
}
