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
import { MATERIAL_LOOK, needsBlenderMesh } from '../shared/finish';
import { API_BASE, api, apiUrl } from './api';
import { screenBounds } from './boxSelect';

const DEG = Math.PI / 180;
// Cyan is reserved for PROPOSED geometry; committed selection is silver.
const CYAN = '#47dde4';
const RED = '#f0566a';
const SILVER = '#e8edf2';

export type ViewName = 'iso' | 'front' | 'top' | 'right';
export interface ViewRequest {
  name: ViewName;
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
    const font = "500 12px 'Geist Mono', ui-monospace, Menlo, Consolas, monospace";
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

function Solid({ o, selected, deleting, inert, blenderKey }: { o: CadObject; selected: boolean; deleting: boolean; inert?: boolean; blenderKey?: string }) {
  const own = useGeometry(o);
  const fromBlender = useBlenderMesh(o, blenderKey);
  const geometry = fromBlender ?? own;
  const look = o.material ? MATERIAL_LOOK[o.material] : null;
  // A blended model carries its own per-vertex colours (each area keeps the colour of the part it came from).
  const painted = !look && Boolean(geometry.getAttribute('color'));
  return (
    <Placed o={o}>
      <mesh
        geometry={geometry}
        castShadow
        receiveShadow
        // While drawing, clicks pass through to the ground so a point can be placed anywhere.
        onClick={inert ? undefined : (e) => {
          e.stopPropagation();
          const n = e.nativeEvent;
          void api.select(o.id, n.shiftKey || n.metaKey || n.ctrlKey); // modifier-click adds to the selection
        }}
      >
        <meshStandardMaterial
          key={painted ? 'painted' : 'plain'}
          vertexColors={painted && !deleting}
          color={deleting ? RED : painted ? '#ffffff' : look?.color ?? o.color}
          emissive={deleting ? RED : '#000000'}
          emissiveIntensity={deleting ? 0.45 : 0}
          roughness={look?.roughness ?? 0.48}
          metalness={look?.metalness ?? 0.22}
          transparent={deleting || look?.opacity !== undefined}
          opacity={deleting ? 0.8 : look?.opacity ?? 1}
          depthWrite={look?.opacity === undefined}
        />
        {o.shape !== 'monkey' && o.shape !== 'import' && !fromBlender && <Edges threshold={20} color={deleting ? '#ffe4e6' : '#15181c'} />}
        {fromBlender && (o.bevel ?? 0) > 0 && !o.smooth && <Edges threshold={35} color={deleting ? '#ffe4e6' : '#15181c'} />}
        {(selected || deleting) && (
          <Outlines thickness={1.1} color={deleting ? RED : SILVER} />
        )}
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

function CameraRig({ request, objects }: { request: ViewRequest; objects: CadObject[] }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const controls = useThree((s) => s.controls) as unknown as { target: THREE.Vector3; update(): void } | null;

  useEffect(() => {
    if (!controls) return;
    const box = new THREE.Box3();
    for (const o of objects) {
      const h = aabbHalf(o);
      box.expandByPoint(new THREE.Vector3(o.position.x - h.x, o.position.y - h.y, o.position.z - h.z));
      box.expandByPoint(new THREE.Vector3(o.position.x + h.x, o.position.y + h.y, o.position.z + h.z));
    }
    const centre = box.isEmpty() ? new THREE.Vector3(0, 10, 0) : box.getCenter(new THREE.Vector3());
    const radius = box.isEmpty() ? 80 : Math.max(40, box.getSize(new THREE.Vector3()).length() / 2);
    const distance = (radius / Math.sin((camera.fov * DEG) / 2)) * 1.15;
    const dir = {
      iso: new THREE.Vector3(1, 0.75, 1.15),
      front: new THREE.Vector3(0, 0, 1),
      top: new THREE.Vector3(0, 1, 0.0001),
      right: new THREE.Vector3(1, 0, 0),
    }[request.name].normalize();
    camera.position.copy(centre).addScaledVector(dir, distance);
    controls.target.copy(centre);
    controls.update();
    // Re-frame only when a view is requested, not on every scene change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, controls]);

  return null;
}

/** Hands the live camera to the DOM layer so box selection can project objects to the screen. */
function CameraProbe({ out }: { out: React.MutableRefObject<THREE.Camera | null> }) {
  const camera = useThree((s) => s.camera);
  out.current = camera;
  return null;
}

/** Key held for box selection (like Blender's box select, but hold-to-use). */
const BOX_KEY = 'l';

/** True while the box-select key is held (ignored while typing in a field). */
function useHeldKey(key: string) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const typing = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    };
    const down = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === key && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e.target)) setHeld(true);
    };
    const up = (e: KeyboardEvent) => { if (e.key.toLowerCase() === key) setHeld(false); };
    const reset = () => setHeld(false);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', reset);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', reset); };
  }, [key]);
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

  const boxKey = useHeldKey(BOX_KEY);
  const cameraRef = useRef<THREE.Camera | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number; add: boolean } | null>(null);
  const boxMode = (boxKey || !!drag) && !draw;

  const local = (e: React.PointerEvent) => {
    const r = wrapRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const finishBox = () => {
    const d = drag;
    setDrag(null);
    const cam = cameraRef.current, el = wrapRef.current;
    if (!d || !cam || !el) return;
    const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)];
    const [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
    if (x1 - x0 < 4 && y1 - y0 < 4) return; // a click, not a box
    // Any object whose on-screen bounds touch the box is selected.
    const hits = objects.filter((o) => {
      const b = screenBounds(o, cam, el.clientWidth, el.clientHeight);
      return b && b.maxX >= x0 && b.minX <= x1 && b.maxY >= y0 && b.minY <= y1;
    }).map((o) => o.id);
    void api.selectMany(hits, d.add);
  };

  return (
    <div ref={wrapRef} className={`viewport-wrap${boxMode ? ' box-mode' : ''}`}>
    {boxMode && (
      // Captures the drag while L is held, so the camera does not orbit.
      <div
        style={{ position: 'absolute', inset: 0, zIndex: 4 }}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); const p = local(e); setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y, add: e.shiftKey || e.metaKey || e.ctrlKey }); }}
        onPointerMove={(e) => { if (!drag) return; const p = local(e); setDrag({ ...drag, x1: p.x, y1: p.y }); }}
        onPointerUp={finishBox}
        onPointerCancel={() => setDrag(null)}
      />
    )}
    {boxMode && <div className="box-hint">Box select: drag to highlight objects · Shift adds to the selection</div>}
    {drag && (
      <div className="marquee" style={{ left: Math.min(drag.x0, drag.x1), top: Math.min(drag.y0, drag.y1), width: Math.abs(drag.x1 - drag.x0), height: Math.abs(drag.y1 - drag.y0) }} />
    )}
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ position: [150, 110, 170], fov: 38, near: 1, far: 50000 }}
      onPointerMissed={() => selectedId && void api.select(null)}
    >
      <color attach="background" args={['#111316']} />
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
      <CameraRig request={view} objects={[...objects, ...ghosts]} />
      <GizmoHelper alignment="top-right" margin={[64, 64]}>
        <GizmoViewport axisColors={['#f87171', '#4ade80', '#60a5fa']} labelColor="#111316" />
      </GizmoHelper>
    </Canvas>
    </div>
  );
}
