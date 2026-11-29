// 3D viewport. Scene units are millimetres; Y is up. Renders committed objects from backend
// state, plus the PrecisionGuard ghost preview for the pending operation.
import { Edges, GizmoHelper, GizmoViewport, Grid, Line, OrbitControls, Outlines } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { aabbHalf, extents } from '../shared/geometry';
import { deletingIdsOf, ghostsOf } from '../shared/pending';
import { makeGeometry } from '../shared/stl';
import { decodeMesh, getImportedMesh, registerImportedMesh } from '../shared/imported';
import type { CadObject, SceneState } from '../shared/types';
import { fmt } from '../shared/units';
import { needsBlenderMesh } from '../shared/finish';
import { TEXTURE_INFO, resolveLook } from '../shared/materials';
import { API_BASE, api, apiUrl } from './api';
import { boxSelect, modeOf, rectOf } from './boxSelect';
import { lookPreview, lookProps, setStudioTexture, studioEnvironment, useLookPatch, useStudioTexture, withBoxUVs } from './materialLook';
import { isTyping } from './shortcuts';

const DEG = Math.PI / 180;
// Cyan is reserved for PROPOSED geometry; committed selection is silver.
const CYAN = '#47dde4';
const RED = '#f0566a';
const SILVER = '#e8edf2';

export type ViewName = 'iso' | 'front' | 'top' | 'right';
export interface ViewRequest {
  /** A named view, or `focus` (frame the selection) / `fit` (frame everything) keeping the current viewing angle. */
  name: ViewName | 'focus' | 'fit';
  nonce: number;
}

/** Fetch an imported model's mesh once per project and remember it; returns true when it is ready to draw. */
const importLoads = new Map<string, Promise<boolean>>();
function useImportedMesh(o: CadObject): boolean {
  const id = o.shape === 'import' ? o.meshId : undefined;
  const [ready, setReady] = useState(() => Boolean(getImportedMesh(id)));
  useEffect(() => {
    if (!id) return;
    if (getImportedMesh(id)) { setReady(true); return; }
    setReady(false);
    const cacheKey = `${API_BASE}|${id}`;
    if (!importLoads.has(cacheKey)) {
      importLoads.set(cacheKey, fetch(apiUrl(`/api/import/model/${id}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((wire) => {
          const mesh = wire ? decodeMesh(wire) : 'missing';
          if (typeof mesh === 'string') { importLoads.delete(cacheKey); return false; }
          registerImportedMesh(id, mesh);
          return true;
        })
        .catch(() => { importLoads.delete(cacheKey); return false; }));
    }
    let live = true;
    void importLoads.get(cacheKey)!.then((ok) => { if (live && ok) setReady(true); });
    return () => { live = false; };
  }, [id]);
  return ready;
}

function useGeometry(o: CadObject) {
  const imported = useImportedMesh(o);
  const key = `${o.shape}:${JSON.stringify(o.dimensions)}:${JSON.stringify(o.holes)}:${o.meshId ?? ''}:${imported}`;
  // Geometry is regenerated from the exact parametric dimensions — meshes are never scaled.
  const geometry = useMemo(() => makeGeometry(o), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => geometry.dispose(), [geometry]);
  return geometry;
}

/**
 * Measurement label drawn inside the WebGL scene as a constant-size sprite
 * (a canvas texture — no DOM overlay to keep in sync).
 */
function Label({ position, text, pending }: { position: P3; text: string; pending: boolean }) {
  const height = useThree((s) => s.size.height);
  const fov = useThree((s) => (s.camera as THREE.PerspectiveCamera).fov);
  const { texture, w, h } = useMemo(() => {
    const scale = 2;
    const font = "500 12px 'IBM Plex Mono', ui-monospace, Menlo, Consolas, monospace";
    const canvas = document.createElement('canvas');
    let ctx = canvas.getContext('2d')!;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + 14;
    const h = 22;
    canvas.width = w * scale;
    canvas.height = h * scale;
    ctx = canvas.getContext('2d')!;
    ctx.scale(scale, scale);
    ctx.fillStyle = pending ? 'rgba(10, 34, 38, 0.95)' : 'rgba(17, 19, 22, 0.94)';
    ctx.strokeStyle = pending ? CYAN : '#5b6572';
    if (pending) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.roundRect(0.5, 0.5, w - 1, h - 1, 3);
    ctx.fill();
    ctx.stroke();
    ctx.font = font;
    ctx.fillStyle = pending ? CYAN : SILVER;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 7, h / 2 + 1);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return { texture, w, h };
  }, [text, pending]);
  useEffect(() => () => texture.dispose(), [texture]);
  const k = (2 * Math.tan((fov * DEG) / 2)) / height; // scene units per pixel at unit distance
  return (
    <sprite position={position} scale={[w * k, h * k, 1]} renderOrder={10}>
      <spriteMaterial map={texture} sizeAttenuation={false} depthTest={false} transparent toneMapped={false} />
    </sprite>
  );
}

function Placed({ o, children }: { o: CadObject; children: React.ReactNode }) {
  return (
    <group
      position={[o.position.x, o.position.y, o.position.z]}
      rotation={[o.rotation.x * DEG, o.rotation.y * DEG, o.rotation.z * DEG]}
    >
      {children}
    </group>
  );
}

/**
 * The finished mesh Blender built for this object (rounded edges / smoothing), fetched once per
 * object+mesh key. Null until it arrives, or when Blender has not built one for the current shape.
 */
const blenderMeshCache = new Map<string, Promise<THREE.BufferGeometry | null>>();
function useBlenderMesh(o: CadObject, key: string | undefined) {
  const [geometry, setGeometry] = useState<THREE.BufferGeometry | null>(null);
  useEffect(() => {
    if (!key || !needsBlenderMesh(o)) { setGeometry(null); return; }
    const cacheKey = `${API_BASE}|${o.id}|${key}`;
    if (!blenderMeshCache.has(cacheKey)) {
      blenderMeshCache.set(cacheKey, fetch(apiUrl(`/api/blender/mesh/${o.id}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((m: { positions: number[]; indices: number[] } | null) => {
          if (!m) { blenderMeshCache.delete(cacheKey); return null; }
          const g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.Float32BufferAttribute(m.positions, 3));
          g.setIndex(m.indices);
          g.computeVertexNormals();
          g.computeBoundingSphere();
          return g;
        })
        .catch(() => { blenderMeshCache.delete(cacheKey); return null; }));
    }
    let live = true;
    void blenderMeshCache.get(cacheKey)!.then((g) => { if (live) setGeometry(g); });
    return () => { live = false; };
  }, [o.id, key, o.bevel, o.smooth]); // eslint-disable-line react-hooks/exhaustive-deps
  return geometry;
}

function Solid({ o, selected, candidate, deleting, inert, blenderKey }: {
  o: CadObject; selected: boolean; candidate: boolean; deleting: boolean; inert?: boolean; blenderKey?: string;
}) {
  const own = useGeometry(o);
  const fromBlender = useBlenderMesh(o, blenderKey);
  const geometry = fromBlender ?? own;
  // The committed look, plus whatever a slider or colour picker is previewing right now (never saved from here).
  const patch = useLookPatch(o.id);
  const look = { ...resolveLook(o), ...patch };
  // A blended model carries its own per-vertex colours (each area keeps the colour of the part it came from).
  const painted = !o.material && !look.texture && Boolean(geometry.getAttribute('color'));
  const surface = lookProps(painted ? { ...look, color: '#ffffff' } : look);
  const studioTexture = useStudioTexture();
  const studio = surface.reflective ? studioTexture : null;
  // Textures are mapped in millimetres, so the pattern keeps its size on every face when the object is resized.
  const tile = look.texture ? TEXTURE_INFO[look.texture].tile * look.textureScale : 0;
  const mapped = useMemo(() => (tile > 0 ? withBoxUVs(geometry, tile, look.textureRotation) : null), [geometry, tile, look.textureRotation]);
  useEffect(() => () => mapped?.dispose(), [mapped]);
  return (
    <Placed o={o}>
      <mesh
        geometry={mapped ?? geometry}
        castShadow
        receiveShadow
        // While drawing, clicks pass through to the ground so a point can be placed anywhere.
        onClick={inert ? undefined : (e) => {
          // Turning the camera with the cursor on a part is a drag, not a click: it must not change the selection.
          if (e.delta > 4) return;
          e.stopPropagation();
          const n = e.nativeEvent;
          void api.select(o.id, n.shiftKey || n.metaKey || n.ctrlKey); // modifier-click adds to the selection
        }}
      >
        {/* Three separate visual states: the object's own material, the red "about to be deleted" wash, and
            (below) the selection outline, which never touches the material. */}
        {deleting ? (
          <meshStandardMaterial key="deleting" color={RED} emissive={RED} emissiveIntensity={0.45} roughness={0.5} transparent opacity={0.8} />
        ) : (
          <meshPhysicalMaterial key={`${painted ? 'v' : ''}${studio ? 'e' : ''}${surface.key}`} vertexColors={painted} envMap={studio} envMapIntensity={0.45} {...surface.props} />
        )}
        {o.shape !== 'monkey' && o.shape !== 'import' && !fromBlender && <Edges threshold={20} color={deleting ? '#ffe4e6' : '#15181c'} />}
        {fromBlender && (o.bevel ?? 0) > 0 && !o.smooth && <Edges threshold={35} color={deleting ? '#ffe4e6' : '#15181c'} />}
        {(selected || deleting) && (
          <Outlines thickness={1.1} color={deleting ? RED : SILVER} />
        )}
        {candidate && !selected && !deleting && <Outlines thickness={0.9} color={SILVER} transparent opacity={0.55} />}
      </mesh>
    </Placed>
  );
}

function Ghost({ o }: { o: CadObject }) {
  const geometry = useGeometry(o);
  return (
    <Placed o={o}>
      <mesh geometry={geometry} renderOrder={2}>
        {/* polygonOffset: where the ghost is coplanar with the committed solid, draw it cleanly in front (no z-fighting). */}
        <meshBasicMaterial color={CYAN} transparent opacity={0.2} depthWrite={false} side={THREE.DoubleSide} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} />
        <Edges threshold={20} color={CYAN} />
      </mesh>
      {(o.shape === 'sphere' || o.shape === 'ellipsoid' || o.shape === 'hemisphere' || o.shape === 'capsule') && (
        <mesh geometry={geometry} renderOrder={2}>
          <meshBasicMaterial color={CYAN} wireframe transparent opacity={0.18} depthWrite={false} />
        </mesh>
      )}
    </Placed>
  );
}

/** Highlights where a proposed hole will be drilled: a cyan rod poking out of both faces. */
function HolePreview({ o }: { o: CadObject }) {
  const h = o.holes[o.holes.length - 1];
  const length = extents(o.shape, o.dimensions)[h.axis] * 1.5 + 10;
  const rotation: P3 = h.axis === 'x' ? [0, 0, Math.PI / 2] : h.axis === 'z' ? [Math.PI / 2, 0, 0] : [0, 0, 0];
  return (
    <Placed o={o}>
      <mesh position={[h.offset.x, h.offset.y, h.offset.z]} rotation={rotation} renderOrder={3}>
        <cylinderGeometry args={[h.diameter / 2, h.diameter / 2, length, 48]} />
        <meshBasicMaterial color={CYAN} transparent opacity={0.55} depthTest={false} />
        <Edges threshold={20} color="#ecfeff" />
      </mesh>
      <Label
        pending
        text={`⌀ ${fmt(h.diameter)} mm · pending hole`}
        position={[h.offset.x + (h.axis === 'x' ? length / 2 : 0), h.offset.y + (h.axis === 'y' ? length / 2 : 0), h.offset.z + (h.axis === 'z' ? length / 2 : 0)]}
      />
    </Placed>
  );
}

type P3 = [number, number, number];

/** CAD-style dimension lines in the object's local frame, so they follow its rotation. */
function Dimensions({ o, pending }: { o: CadObject; pending: boolean }) {
  const e = extents(o.shape, o.dimensions);
  const [hx, hy, hz] = [e.x / 2, e.y / 2, e.z / 2];
  const g = Math.max(4, Math.max(e.x, e.y, e.z) * 0.1) * (pending ? 2.1 : 1);
  const color = pending ? CYAN : '#c5ccd4';
  const d = o.dimensions;

  // Each entry: dimension line from a to b, with extension lines back to the object at a0/b0.
  const dims: { key: string; label: string; a: P3; b: P3; a0: P3; b0: P3 }[] = [];
  // Lines are chosen from the shape's parameters, so every registered shape gets them.
  if (d.width !== undefined) {
    dims.push(
      { key: 'w', label: `W ${fmt(d.width!)}`, a: [-hx, -hy, hz + g], b: [hx, -hy, hz + g], a0: [-hx, -hy, hz], b0: [hx, -hy, hz] },
      { key: 'd', label: `D ${fmt(d.depth!)}`, a: [hx + g, -hy, -hz], b: [hx + g, -hy, hz], a0: [hx, -hy, -hz], b0: [hx, -hy, hz] },
      { key: 'h', label: `H ${fmt(d.height!)}`, a: [-hx - g, -hy, hz], b: [-hx - g, hy, hz], a0: [-hx, -hy, hz], b0: [-hx, hy, hz] },
    );
  } else if (d.diameter !== undefined && d.height !== undefined) {
    dims.push(
      { key: 'dia', label: `⌀ ${fmt(d.diameter!)}`, a: [-hx, hy + g, 0], b: [hx, hy + g, 0], a0: [-hx, hy, 0], b0: [hx, hy, 0] },
      { key: 'h', label: `H ${fmt(d.height!)}`, a: [hx + g, -hy, 0], b: [hx + g, hy, 0], a0: [hx, -hy, 0], b0: [hx, hy, 0] },
    );
  } else if (d.height !== undefined) {
    dims.push({ key: 'h', label: `H ${fmt(d.height!)}`, a: [hx + g, -hy, 0], b: [hx + g, hy, 0], a0: [0, -hy, 0], b0: [0, hy, 0] });
  } else {
    dims.push({ key: 'dia', label: `⌀ ${fmt(d.diameter!)}`, a: [-hx, hy + g, 0], b: [hx, hy + g, 0], a0: [-hx, 0, 0], b0: [hx, 0, 0] });
  }

  return (
    <Placed o={o}>
      {dims.map(({ key, label, a, b, a0, b0 }) => (
        <group key={key}>
          <Line points={[a, b]} color={color} lineWidth={1.5} dashed={pending} dashSize={g * 0.25} gapSize={g * 0.15} depthTest={false} renderOrder={5} />
          <Line points={[a0, a]} color={color} lineWidth={1} transparent opacity={0.55} depthTest={false} renderOrder={5} />
          <Line points={[b0, b]} color={color} lineWidth={1} transparent opacity={0.55} depthTest={false} renderOrder={5} />
          <Label
            pending={pending}
            text={`${label} mm${pending ? ' · pending' : ''}`}
            position={[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]}
          />
        </group>
      ))}
    </Placed>
  );
}

function CameraRig({ request, objects, focus }: { request: ViewRequest; objects: CadObject[]; focus: CadObject[] }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update(): void } | null;

  useEffect(() => {
    if (!controls) return;
    const framed = request.name === 'focus' && focus.length ? focus : objects;
    const box = new THREE.Box3();
    for (const o of framed) {
      const h = aabbHalf(o);
      box.expandByPoint(new THREE.Vector3(o.position.x - h.x, o.position.y - h.y, o.position.z - h.z));
      box.expandByPoint(new THREE.Vector3(o.position.x + h.x, o.position.y + h.y, o.position.z + h.z));
    }
    const centre = box.isEmpty() ? new THREE.Vector3(0, 10, 0) : box.getCenter(new THREE.Vector3());
    const radius = box.isEmpty() ? 80 : Math.max(request.name === 'focus' ? 8 : 40, box.getSize(new THREE.Vector3()).length() / 2);
    const distance = (radius / Math.sin((camera.fov * DEG) / 2)) * 1.15;
    const named: Record<ViewName, THREE.Vector3> = {
      iso: new THREE.Vector3(1, 0.75, 1.15),
      front: new THREE.Vector3(0, 0, 1),
      top: new THREE.Vector3(0, 1, 0.0001),
      right: new THREE.Vector3(1, 0, 0),
    };
    // Focus / fit keep the angle the user is looking from; only the framing changes.
    const dir = request.name === 'focus' || request.name === 'fit'
      ? camera.position.clone().sub(controls.target)
      : named[request.name];
    if (dir.lengthSq() === 0) dir.copy(named.iso);
    camera.position.copy(centre).addScaledVector(dir.normalize(), distance);
    controls.target.copy(centre);
    controls.update();
    // Re-frame only when a view is requested, not on every scene change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, controls]);

  return null;
}

/** Studio reflections for metal, glass and glossy finishes. Plain coloured parts do not take them. */
function StudioLight() {
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const env = studioEnvironment(gl);
    setStudioTexture(env.texture);
    return () => { setStudioTexture(null); env.dispose(); };
  }, [gl]);
  return null;
}

/** Hands the live camera to the DOM layer so box selection can project objects to the screen. */
function CameraProbe({ out }: { out: React.MutableRefObject<THREE.Camera | null> }) {
  const camera = useThree((s) => s.camera);
  out.current = camera;
  return null;
}

/** Keys that start box selection while held. Z is the documented one; L is kept for anyone used to it. */
const BOX_KEYS = ['z', 'l'];

/**
 * True while a box-select key is held. Never true while typing in a field or with a dialog open, and it always
 * lets go when the window loses focus or the tab is hidden, so the viewport can never be left stuck in box mode.
 */
function useBoxKey() {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!BOX_KEYS.includes(e.key.toLowerCase())) return;
      // With Ctrl/Cmd this is undo, not box select; some systems then never send the key-up, so let go now.
      if (e.ctrlKey || e.metaKey || e.altKey) return setHeld(false);
      if (isTyping(e.target) || document.querySelector('.scrim')) return;
      setHeld(true);
    };
    const up = (e: KeyboardEvent) => { if (BOX_KEYS.includes(e.key.toLowerCase()) || e.key === 'Meta' || e.key === 'Control') setHeld(false); };
    const reset = () => setHeld(false);
    const hidden = () => { if (document.hidden) setHeld(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('keydown', down); window.removeEventListener('keyup', up);
      window.removeEventListener('blur', reset); document.removeEventListener('visibilitychange', hidden);
    };
  }, []);
  return held;
}

/** Draft of a drawn path: silver dashed centre line with a length label per segment. Not geometry yet. */
function DrawLayer({ points, closed, onPoint }: { points: [number, number][]; closed: boolean; onPoint: (x: number, z: number) => void }) {
  const [hover, setHover] = useState<[number, number] | null>(null);
  const snap = (v: number) => Math.round(v / 10) * 10;
  const placed: P3[] = points.map(([x, z]) => [x, 0.5, z]);
  const line: P3[] = closed && placed.length > 2 ? [...placed, placed[0]]
    : hover && placed.length ? [...placed, [hover[0], 0.5, hover[1]]] : placed;
  return (
    <>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        onPointerMove={(e) => setHover([snap(e.point.x), snap(e.point.z)])}
        onPointerOut={() => setHover(null)}
        onClick={(e) => {
          if (e.delta > 4) return; // a drag orbits the camera; only a still click places a point
          e.stopPropagation();
          onPoint(snap(e.point.x), snap(e.point.z));
        }}
      >
        <planeGeometry args={[40000, 40000]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      {line.length >= 2 && <Line points={line} color={SILVER} lineWidth={2} dashed dashSize={8} gapSize={5} depthTest={false} renderOrder={6} />}
      {placed.map((p, i) => (
        <mesh key={i} position={p} renderOrder={7}>
          <sphereGeometry args={[3, 16, 12]} />
          <meshBasicMaterial color={SILVER} depthTest={false} />
        </mesh>
      ))}
      {line.slice(0, -1).map((a, i) => {
        const b = line[i + 1];
        const length = Math.hypot(b[0] - a[0], b[2] - a[2]);
        return length > 0 && <Label key={i} pending={false} text={`${fmt(Math.round(length * 1000) / 1000)} mm`} position={[(a[0] + b[0]) / 2, 0.5, (a[2] + b[2]) / 2]} />;
      })}
    </>
  );
}

export function Viewport({ state, showDims, view, draw, onDrawPoint }: {
  state: SceneState; showDims: boolean; view: ViewRequest;
  draw?: { points: [number, number][]; closed: boolean } | null; onDrawPoint?: (x: number, z: number) => void;
}) {
  const { objects, pending, selectedId } = state;
  const selectedIds = new Set(state.selectedIds ?? (selectedId ? [selectedId] : []));
  // Dimension lines only make sense for a single selected object.
  const selected = selectedIds.size === 1 ? objects.find((o) => o.id === selectedId) : undefined;
  const ghosts = ghostsOf(pending);
  const ghost = pending?.items ? null : ghosts[0] ?? null; // single-object proposals get dimension lines
  const deleting = deletingIdsOf(pending, objects);
  // Pending dimension lines only when the proposal creates the object or changes a dimension.
  const ghostDims = pending?.kind === 'create' || !!pending?.changes.some((c) => /^(Width|Height|Depth|Diameter)$/.test(c.label));

  // ---- box selection: hold Z and drag. The rectangle is moved straight on the DOM node, and the objects it
  // would pick are worked out at most once per frame, so dragging costs no React render per mouse move.
  const boxKey = useBoxKey();
  const cameraRef = useRef<THREE.Camera | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x0: number; y0: number; x1: number; y1: number; add: boolean } | null>(null);
  const frame = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [crossing, setCrossing] = useState(false);
  const [candidates, setCandidates] = useState<string[]>([]);
  const boxMode = (boxKey || dragging) && !draw;
  const objectsRef = useRef(objects);
  objectsRef.current = objects;

  /** Pointer position inside the viewport, kept within its edges (the rectangle never leaves the viewport). */
  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: Math.min(r.width, Math.max(0, e.clientX - r.left)), y: Math.min(r.height, Math.max(0, e.clientY - r.top)) };
  };
  /** What the current rectangle picks, using the live camera and the viewport's size right now. */
  const picked = (d: NonNullable<typeof drag.current>) => {
    const cam = cameraRef.current, el = wrapRef.current;
    if (!cam || !el) return [];
    return boxSelect(objectsRef.current, cam, el.clientWidth, el.clientHeight, rectOf(d.x0, d.y0, d.x1, d.y1), modeOf(d.x0, d.x1));
  };
  const paint = () => {
    frame.current = 0;
    const d = drag.current, m = marqueeRef.current;
    if (!d || !m) return;
    const r = rectOf(d.x0, d.y0, d.x1, d.y1);
    Object.assign(m.style, { left: `${r.x0}px`, top: `${r.y0}px`, width: `${r.x1 - r.x0}px`, height: `${r.y1 - r.y0}px` });
    setCrossing(d.x1 < d.x0);
    const ids = picked(d);
    setCandidates((old) => (old.length === ids.length && old.every((id, i) => id === ids[i]) ? old : ids));
  };
  /** End the drag: select what is inside (commit), or just drop the rectangle (Escape, lost focus, cancelled touch). */
  const endBox = (commit: boolean) => {
    const d = drag.current;
    drag.current = null;
    if (frame.current) cancelAnimationFrame(frame.current);
    frame.current = 0;
    setDragging(false);
    setCandidates([]);
    if (!commit || !d) return;
    if (Math.abs(d.x1 - d.x0) < 4 && Math.abs(d.y1 - d.y0) < 4) return; // a click, not a box
    void api.selectMany(picked(d), d.add);
  };
  const endBoxRef = useRef(endBox);
  endBoxRef.current = endBox;
  useEffect(() => {
    if (!dragging) return;
    // Anything that takes the pointer away mid-drag cancels cleanly; the camera is free again at once.
    const cancel = () => endBoxRef.current(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
    const onHidden = () => { if (document.hidden) cancel(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', cancel);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [dragging]);
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);
  // A drawing session or a deleted object must never leave a rectangle behind.
  useEffect(() => { if (draw && drag.current) endBoxRef.current(false); }, [draw]);
  // A committed change replaces any slider / colour preview.
  useEffect(() => lookPreview.clear(), [state.revision]);
  const candidateIds = new Set(candidates);

  return (
    <div ref={wrapRef} className={`viewport-wrap${boxMode ? ' box-mode' : ''}`}>
    {boxMode && (
      // Sits over the canvas while Z is held, so the drag draws a box instead of orbiting the camera.
      <div
        className="box-catcher"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          // Capture keeps the drag alive when the pointer leaves the viewport or the window.
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* pointer already gone: the drag still ends on pointer-up */ }
          const p = local(e);
          drag.current = { x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.shiftKey };
          setCrossing(false);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const p = local(e);
          d.x1 = p.x; d.y1 = p.y; d.add = d.add || e.shiftKey;
          if (!frame.current) frame.current = requestAnimationFrame(paint);
        }}
        onPointerUp={() => endBox(true)}
        onPointerCancel={() => endBox(false)}
        onLostPointerCapture={() => { if (drag.current) endBox(false); }}
      />
    )}
    {boxMode && (
      <div className="box-hint">
        {dragging
          ? <>{crossing ? 'Touching' : 'Fully inside'} · <b>{candidates.length}</b> object{candidates.length === 1 ? '' : 's'}</>
          : <>Box select · drag right: fully inside · drag left: anything touched · Shift adds</>}
      </div>
    )}
    {dragging && <div ref={marqueeRef} className={`marquee${crossing ? ' crossing' : ''}`} />}
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: [150, 110, 170], fov: 38, near: 1, far: 50000 }}
      onPointerMissed={() => selectedId && void api.select(null)}
    >
      <color attach="background" args={['#111316']} />
      <StudioLight />
      <hemisphereLight args={['#f2f4f7', '#1a1d21', 0.85]} />
      <directionalLight position={[220, 380, 260]} intensity={2.3} castShadow shadow-mapSize={[2048, 2048]}>
        <orthographicCamera attach="shadow-camera" args={[-500, 500, 500, -500, 1, 2000]} />
      </directionalLight>
      <directionalLight position={[-240, 160, -220]} intensity={0.75} color="#dfe6ee" />

      <Grid
        position={[0, -0.02, 0]}
        infiniteGrid
        cellSize={10}
        sectionSize={50}
        cellThickness={0.6}
        sectionThickness={1.1}
        cellColor="#30363f"
        sectionColor="#525b68"
        fadeDistance={1400}
        fadeStrength={1.4}
      />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]} receiveShadow>
        <planeGeometry args={[4000, 4000]} />
        <shadowMaterial transparent opacity={0.34} />
      </mesh>
      {/* World axes: X red, Y green, Z blue */}
      <Line points={[[0, 0, 0], [70, 0, 0]]} color="#f87171" lineWidth={2} />
      <Line points={[[0, 0, 0], [0, 70, 0]]} color="#4ade80" lineWidth={2} />
      <Line points={[[0, 0, 0], [0, 0, 70]]} color="#60a5fa" lineWidth={2} />

      {objects.map((o) => (
        <Solid
          inert={!!draw}
          key={o.id}
          o={o}
          selected={selectedIds.has(o.id)}
          candidate={candidateIds.has(o.id)}
          deleting={deleting.has(o.id)}
          blenderKey={state.blenderMeshes?.[o.id]}
        />
      ))}
      {ghosts.map((g) => <Ghost key={g.id} o={g} />)}
      {ghost && pending?.before && ghost.holes.length > pending.before.holes.length && <HolePreview o={ghost} />}

      {showDims && selected && <Dimensions o={selected} pending={false} />}
      {showDims && ghost && ghostDims && <Dimensions o={ghost} pending />}

      {draw && onDrawPoint && <DrawLayer points={draw.points} closed={draw.closed} onPoint={onDrawPoint} />}

      <CameraProbe out={cameraRef} />
      <OrbitControls enabled={!boxMode} makeDefault target={[0, 10, 0]} enableDamping dampingFactor={0.12} maxPolarAngle={Math.PI * 0.98} />
      <CameraRig request={view} objects={[...objects, ...ghosts]} focus={objects.filter((o) => selectedIds.has(o.id))} />
      <GizmoHelper alignment="top-right" margin={[64, 64]}>
        <GizmoViewport axisColors={['#f87171', '#4ade80', '#60a5fa']} labelColor="#111316" />
      </GizmoHelper>
    </Canvas>
    </div>
  );
}
