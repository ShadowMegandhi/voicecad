// Home page centrepiece: "VC-01", a demo assembly drawn as a holographic blueprint. It opens into an
// exploded view and closes again. Purely decorative and fully local: it never touches a project, the
// backend, VoiceOS or Blender. Every number on screen is computed from the geometry below.
import { Edges, Grid, Line, OrbitControls } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Component, Fragment, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import * as THREE from 'three';

const MM = 20; // one scene unit is 20 mm
const CYAN = '#47dde4';
const EDGE = '#7fe9ee';
const EDGE_HOT = '#eaffff';
const TICK = '#2a8f97';
const FILL = '#06141a';
const FILL_HOT = '#0e3a42';
const LAY: [number, number, number] = [0, 0, Math.PI / 2]; // lays a cylinder along the assembly (X) axis
const TARGET_Y = -0.2;
const LO = -0.08; // left face of part 01, measured from its own origin
const HI = 0.24; // right face of part 07 (boss included), measured from its own origin
const HUD_CLEAR = 54; // callout rows that could run under the corner readouts stay below this height (px)

const mm = (u: number) => (u * MM).toFixed(1);
const af = (r: number) => mm(2 * r * Math.cos(Math.PI / 8)); // across flats of an octagon of radius r

/** Octagonal prism = a square with chamfered corners. Flats face up and to the front. */
function Oct({ r, h, open = false }: { r: number; h: number; open?: boolean }) {
  return <cylinderGeometry args={[r, r, h, 8, 1, open, Math.PI / 8]} />;
}

/** One hard-surface solid: dark x-ray fill, a crisp edge line and a wide additive halo line. */
function Solid({ children, hot = false, wire = false, position, rotation }: {
  children: ReactNode; hot?: boolean; wire?: boolean;
  position?: [number, number, number]; rotation?: [number, number, number];
}) {
  return (
    <mesh position={position} rotation={rotation}>
      {children}
      <meshBasicMaterial
        visible={!wire} color={hot ? FILL_HOT : FILL} transparent opacity={hot ? 0.9 : 0.72} side={THREE.DoubleSide}
        polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} toneMapped={false}
      />
      <Edges threshold={20} color={hot ? EDGE_HOT : EDGE} lineWidth={1.4} toneMapped={false} />
      <Edges
        threshold={20} color={CYAN} lineWidth={5} transparent opacity={0.16}
        blending={THREE.AdditiveBlending} depthWrite={false} renderOrder={2} toneMapped={false}
      />
    </mesh>
  );
}

interface Part {
  key: string;
  name: string;
  dim: string; // real size, from the geometry arguments
  x: number; // assembled position on the axis
  ex: number; // exploded position on the axis
  spin: number; // twist about the axis while it travels (a multiple of 45 degrees, so it lands aligned)
  top: number; // height of the point the callout's leader starts from
  tick: number; // where the witness tick sits, relative to the part
  node: ReactNode;
}

const PARTS: Part[] = [
  { key: 'bezel', name: 'Bezel', dim: `${af(1.3)} AF × ${mm(0.15)}`, x: -1.3, ex: -3.0, spin: Math.PI / 4, top: 1.2, tick: LO, node: (
    <>
      <Solid rotation={LAY}><Oct r={1.3} h={0.15} /></Solid>
      <Solid rotation={LAY} wire><Oct r={0.8} h={0.16} open /></Solid>
    </>
  ) },
  { key: 'ring', name: 'Aperture ring', dim: `Ø${mm(2 * (0.82 + 0.07))} × ${mm(0.14)}`, x: -1.14, ex: -2.5, spin: -Math.PI / 4, top: 0.86, tick: 0, node: (
    <Solid rotation={[Math.PI / 8, Math.PI / 2, 0]}><torusGeometry args={[0.82, 0.07, 4, 8]} /></Solid>
  ) },
  { key: 'housing', name: 'Housing', dim: `${af(1.2)} AF × ${mm(1.5)}`, x: -0.3, ex: -1.4, spin: 0, top: 1.11, tick: 0, node: (
    <Solid rotation={LAY}><Oct r={1.2} h={1.5} open /></Solid>
  ) },
  { key: 'core', name: 'Core', dim: `${mm(0.6)} × ${mm(1.3)} × ${mm(1.3)}`, x: 0, ex: 0, spin: 0, top: 0.65, tick: 0, node: (
    <>
      <Solid hot><boxGeometry args={[0.6, 1.3, 1.3]} /></Solid>
      <Solid hot><boxGeometry args={[0.7, 0.5, 0.5]} /></Solid>
    </>
  ) },
  { key: 'sink', name: 'Heat sink', dim: `5 × ${mm(1.5)} SQ · P${mm(0.1)}`, x: 0.7, ex: 1.0, spin: 0, top: 0.75, tick: 0, node: (
    <>
      {[-0.2, -0.1, 0, 0.1, 0.2].map((fx) => (
        <Solid key={fx} position={[fx, 0, 0]}><boxGeometry args={[0.04, 1.5, 1.5]} /></Solid>
      ))}
    </>
  ) },
  { key: 'board', name: 'Control board', dim: `${mm(1.5)} × ${mm(1.5)} × ${mm(0.05)}`, x: 1.02, ex: 1.75, spin: 0, top: 0.75, tick: 0, node: (
    <>
      <Solid><boxGeometry args={[0.05, 1.5, 1.5]} /></Solid>
      <Solid position={[0.06, 0.3, -0.25]}><boxGeometry args={[0.08, 0.4, 0.4]} /></Solid>
      <Solid position={[0.06, -0.35, 0.3]}><boxGeometry args={[0.08, 0.22, 0.5]} /></Solid>
    </>
  ) },
  { key: 'cap', name: 'Rear cap', dim: `${af(1.3)} AF × ${mm(0.2)}`, x: 1.23, ex: 2.6, spin: -Math.PI / 4, top: 1.2, tick: HI, node: (
    <>
      <Solid rotation={LAY}><Oct r={1.3} h={0.2} /></Solid>
      <Solid rotation={LAY} position={[0.17, 0, 0]}><Oct r={0.32} h={0.14} /></Solid>
    </>
  ) },
];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const inOut = (v: number) => (v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2);
const outCubic = (v: number) => 1 - Math.pow(1 - v, 3);
const signed = (deg: number) => `${deg < 0 ? '-' : '+'}${Math.abs(deg).toFixed(1).padStart(5, '0')}`;

interface Hud {
  span: RefObject<HTMLSpanElement | null>;
  view: RefObject<HTMLSpanElement | null>;
  tags: RefObject<(HTMLDivElement | null)[]>;
  leads: RefObject<(HTMLDivElement | null)[]>;
}

/**
 * Places the part callouts (plain DOM over the canvas) so they never sit on each other: ordered by where the
 * parts are on screen, the outermost labels take the lowest row and point outwards, the middle one sits highest.
 * xs/ys are the leader start points in canvas pixels.
 */
function layoutCallouts(xs: number[], ys: number[], width: number, hud: Hud) {
  const tags = hud.tags.current;
  const leads = hud.leads.current;
  const n = xs.length;
  // Read every size first, then write, so the browser lays out once.
  let h = 0;
  const ws = xs.map((_, i) => {
    const el = tags[i];
    if (!el) return 0;
    h = Math.max(h, el.offsetHeight);
    return el.offsetWidth;
  });
  if (h === 0) return;
  const pitch = h + 4;
  const mid = (n - 1) / 2;
  const base = Math.max(Math.min(...ys) - 12, HUD_CLEAR + Math.floor(mid - 1) * pitch + h);
  const order = xs.map((_, i) => i).sort((a, b) => xs[a] - xs[b]);
  order.forEach((i, k) => {
    const tag = tags[i];
    const lead = leads[i];
    if (!tag || !lead) return;
    const bottom = base - Math.min(k, n - 1 - k) * pitch;
    const wanted = k === mid ? xs[i] - ws[i] / 2 : k < mid ? xs[i] - ws[i] - 8 : xs[i] + 8;
    const left = Math.min(Math.max(wanted, 10), width - ws[i] - 10);
    // The leader runs up beside the label, or stops under it when the label had to sit over the leader.
    const beside = xs[i] < left - 2 || xs[i] > left + ws[i] + 2;
    const top = beside ? bottom - h + 3 : bottom + 3;
    tag.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(bottom - h)}px, 0)`;
    tag.style.textAlign = k === mid ? 'center' : k < mid ? 'right' : 'left';
    lead.style.transform = `translate3d(${Math.round(xs[i])}px, ${Math.round(top)}px, 0)`;
    lead.style.height = `${Math.max(0, Math.round(ys[i] - top))}px`;
  });
}

function Assembly({ open, still, hud }: { open: boolean; still: boolean; hud: Hud }) {
  const outer = useRef<(THREE.Group | null)[]>([]);
  const inner = useRef<(THREE.Group | null)[]>([]);
  const rail = useRef<THREE.Group>(null);
  const root = useRef<THREE.Group>(null);
  const t = useRef(open ? 1 : 0);
  const anchor = useMemo(() => new THREE.Vector3(), []);
  const sx = useRef<number[]>([]);
  const sy = useRef<number[]>([]);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => invalidate(), [open, invalidate]);
  // Label widths change when the web fonts arrive, so place the callouts again.
  useEffect(() => { void document.fonts?.ready.then(() => invalidate()); }, [invalidate]);
  useFrame(({ camera, size }, dt) => {
    // The camera's field of view is vertical, so a frame narrower than the design aspect shrinks the assembly to fit.
    if (root.current) root.current.scale.setScalar(Math.min(1, size.width / size.height / 1.16));
    const target = open ? 1 : 0;
    if (still) t.current = target; // reduced motion: jump to the end state
    else if (t.current !== target) {
      // The first frame after idle reports a huge delta, so clamp it.
      const step = Math.min(dt, 1 / 30) / (open ? 1.4 : 1.1);
      t.current = open ? Math.min(1, t.current + step) : Math.max(0, t.current - step);
    }
    const n = PARTS.length;
    let first = 0;
    let last = 0;
    PARTS.forEach((p, i) => {
      // Outermost parts leave first; each twists to unlock, then travels.
      const raw = clamp01((t.current - Math.min(i, n - 1 - i) * 0.06) / 0.82);
      const x = p.x + (p.ex - p.x) * inOut(raw);
      const g = outer.current[i];
      if (g) g.position.x = x;
      const s = inner.current[i];
      if (s) s.rotation.x = p.spin * outCubic(clamp01(raw * 1.8));
      if (i === 0) first = x + LO;
      if (i === n - 1) last = x + HI;
    });
    // The dimension rail and the SPAN readout follow the real part positions.
    if (rail.current) {
      rail.current.position.x = (first + last) / 2;
      rail.current.scale.x = (last - first) / 2;
    }
    if (hud.span.current) hud.span.current.textContent = mm(last - first).padStart(5, '0');
    if (hud.view.current) {
      const az = THREE.MathUtils.radToDeg(Math.atan2(camera.position.x, camera.position.z));
      const el = THREE.MathUtils.radToDeg(Math.atan2(camera.position.y - TARGET_Y, Math.hypot(camera.position.x, camera.position.z)));
      hud.view.current.textContent = `AZ ${signed(az)}°  EL ${signed(el)}°`;
    }
    // Callouts follow the parts: project each leader start point to canvas pixels.
    camera.updateMatrixWorld();
    PARTS.forEach((p, i) => {
      const g = outer.current[i];
      if (!g) return;
      g.updateWorldMatrix(true, false);
      anchor.set(0, p.top, 0).applyMatrix4(g.matrixWorld).project(camera);
      sx.current[i] = (anchor.x * 0.5 + 0.5) * size.width;
      sy.current[i] = (0.5 - anchor.y * 0.5) * size.height;
    });
    if (sx.current.length === n) layoutCallouts(sx.current, sy.current, size.width, hud);
    if (t.current !== target) invalidate();
  });
  const nodes = useMemo(() => PARTS.map((p, i) => (
    <group key={p.key} ref={(g) => { outer.current[i] = g; }} position={[open ? p.ex : p.x, 0, 0]}>
      <group ref={(g) => { inner.current[i] = g; }}>{p.node}</group>
      <Line points={[[p.tick, -1.36, 0], [p.tick, -1.66, 0]]} color={TICK} lineWidth={1} toneMapped={false} />
    </group>
  // Initial positions only; useFrame owns them afterwards.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  )), []);
  // The assembly axis runs across the view (slightly receding), so the exploded parts read left to right.
  return (
    <group ref={root} rotation={[0.06, -0.14, 0]} position={[0, -0.32, 0]}>
      {nodes}
      <Line points={[[-3.9, 0, 0], [3.9, 0, 0]]} color={CYAN} lineWidth={1} dashed dashSize={0.14} gapSize={0.09} transparent opacity={0.4} toneMapped={false} />
      <group ref={rail}>
        <Line points={[[-1, -1.56, 0], [1, -1.56, 0]]} color={EDGE} lineWidth={1.2} toneMapped={false} />
      </group>
    </group>
  );
}

/** If WebGL or the scene fails, the rest of the home page keeps working without the model. */
class Safe extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <div className="home-model is-off"><span>3D preview unavailable</span></div>
      : this.props.children;
  }
}

export function HomeModel() {
  const still = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, []);
  // Reduced motion: start already open, with no animated introduction.
  const [open, setOpen] = useState(still);
  const span = useRef<HTMLSpanElement>(null);
  const view = useRef<HTMLSpanElement>(null);
  const tags = useRef<(HTMLDivElement | null)[]>([]);
  const leads = useRef<(HTMLDivElement | null)[]>([]);
  const hud = useMemo<Hud>(() => ({ span, view, tags, leads }), []);
  // One short introduction: assembled first, then it opens on its own.
  useEffect(() => {
    if (still) return;
    const id = setTimeout(() => setOpen(true), 1100);
    return () => clearTimeout(id);
  }, [still]);
  return (
    <Safe>
      <div className={`home-model${open ? ' is-open' : ''}`}>
        <Canvas flat frameloop="demand" dpr={[1, 2]} camera={{ position: [5.2, 2.6, 9.4], fov: 30 }} gl={{ antialias: true, alpha: true }}>
          <Grid
            position={[0, -1.95, 0]} infiniteGrid cellSize={0.5} cellThickness={0.6} cellColor="#10282e"
            sectionSize={2.5} sectionThickness={1} sectionColor="#1d5059" fadeDistance={18} fadeStrength={1.5}
          />
          <Assembly open={open} still={still} hud={hud} />
          <OrbitControls
            target={[0, TARGET_Y, 0]} enableZoom={false} enablePan={false} enableDamping dampingFactor={0.12}
            minPolarAngle={Math.PI * 0.36} maxPolarAngle={Math.PI * 0.5}
            minAzimuthAngle={-0.45} maxAzimuthAngle={1.95}
          />
        </Canvas>
        <div className="hud-tags" aria-hidden="true">
          {PARTS.map((p, i) => (
            <Fragment key={p.key}>
              <div className="hud-lead" ref={(el) => { leads.current[i] = el; }} style={{ '--i': i } as CSSProperties} />
              <div className="hud-tag" ref={(el) => { tags.current[i] = el; }} style={{ '--i': i } as CSSProperties}>
                <b>{String(i + 1).padStart(2, '0')} {p.name}</b>
                <i>{p.dim}</i>
              </div>
            </Fragment>
          ))}
        </div>
        <div className="hm-hud hud-tl"><b>VC-01</b> // Demo assembly<span className="hud-more"><br />{PARTS.length} parts · units mm · grid {mm(0.5)} mm</span></div>
        <div className="hm-hud hud-tr"><i className="hud-dot" />State <b>{open ? 'Exploded' : 'Assembled'}</b><br />Drag to rotate</div>
        <div className="hm-hud hud-bl"><span ref={view}>AZ  EL</span></div>
        <div className="hm-hud hud-br">Span <b><span ref={span}>000.0</span> mm</b></div>
        <div className="home-model-scan" aria-hidden="true" />
        <div className="home-model-bar">
          <button type="button" className="btn" onClick={() => setOpen((o) => !o)} aria-pressed={open}>
            {open ? 'Reassemble' : 'Explore assembly'}
          </button>
        </div>
      </div>
    </Safe>
  );
}
