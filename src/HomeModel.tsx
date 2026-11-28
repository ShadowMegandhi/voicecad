// Home page centrepiece: a small device shown as an assembly that opens into an exploded view and closes
// again. Purely decorative and fully local — it never touches a project, the backend, VoiceOS or Blender.
import { OrbitControls, RoundedBox } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';

const WHITE = '#ecebe6';
const GRAPHITE = '#2b2e33';
const STEEL = '#9aa1a9';
const ORANGE = '#e2572b';
const BOARD = '#3f5c4d';

/** Each part: where it sits assembled (x) and where it travels to when the assembly opens (ex). One shared axis. */
const PARTS: { key: string; x: number; ex: number; node: ReactNode }[] = [
  { key: 'bezel', x: -1.22, ex: -3.5, node: (
    <>
      <RoundedBox args={[0.22, 2.3, 2.3]} radius={0.1} smoothness={4}><meshStandardMaterial color={GRAPHITE} roughness={0.5} metalness={0.35} /></RoundedBox>
      <mesh rotation={[0, 0, Math.PI / 2]} position={[-0.09, 0, 0]}><cylinderGeometry args={[0.72, 0.72, 0.08, 48]} /><meshStandardMaterial color="#14161a" roughness={0.2} metalness={0.6} /></mesh>
    </>
  ) },
  { key: 'ring', x: -1.02, ex: -2.75, node: (
    <mesh rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[0.82, 0.055, 16, 64]} /><meshStandardMaterial color={WHITE} roughness={0.45} /></mesh>
  ) },
  { key: 'shell', x: -0.12, ex: -1.5, node: (
    <RoundedBox args={[1.7, 2.2, 2.2]} radius={0.42} smoothness={6}><meshStandardMaterial color={WHITE} roughness={0.55} metalness={0.05} /></RoundedBox>
  ) },
  { key: 'core', x: 0.2, ex: 0, node: (
    <>
      <RoundedBox args={[0.55, 1.45, 1.45]} radius={0.1} smoothness={4}><meshStandardMaterial color={STEEL} roughness={0.35} metalness={0.7} /></RoundedBox>
      <mesh rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[0.55, 0.08, 16, 48]} /><meshStandardMaterial color={ORANGE} roughness={0.5} /></mesh>
    </>
  ) },
  { key: 'gasket', x: 0.74, ex: 0.95, node: (
    <mesh rotation={[0, Math.PI / 2, 0]}><torusGeometry args={[0.86, 0.09, 16, 64]} /><meshStandardMaterial color={ORANGE} roughness={0.55} /></mesh>
  ) },
  { key: 'board', x: 0.88, ex: 1.7, node: (
    <>
      <mesh><boxGeometry args={[0.07, 1.5, 1.5]} /><meshStandardMaterial color={BOARD} roughness={0.6} metalness={0.2} /></mesh>
      <mesh position={[0.06, 0.3, -0.25]}><boxGeometry args={[0.08, 0.4, 0.4]} /><meshStandardMaterial color="#1b1d20" roughness={0.4} /></mesh>
      <mesh position={[0.06, -0.35, 0.3]}><boxGeometry args={[0.08, 0.22, 0.5]} /><meshStandardMaterial color={STEEL} roughness={0.3} metalness={0.8} /></mesh>
    </>
  ) },
  { key: 'disc', x: 1.02, ex: 2.5, node: (
    <>
      <mesh rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[1.02, 1.02, 0.07, 64]} /><meshStandardMaterial color="#c9ccd0" roughness={0.4} metalness={0.5} /></mesh>
      <mesh rotation={[0, 0, Math.PI / 2]}><cylinderGeometry args={[0.3, 0.3, 0.1, 40]} /><meshStandardMaterial color={GRAPHITE} roughness={0.4} metalness={0.5} /></mesh>
    </>
  ) },
  { key: 'cap', x: 1.3, ex: 3.4, node: (
    <>
      <RoundedBox args={[0.45, 2.05, 2.05]} radius={0.2} smoothness={5}><meshStandardMaterial color={WHITE} roughness={0.55} metalness={0.05} /></RoundedBox>
      <mesh position={[0.25, -0.55, 0.5]}><boxGeometry args={[0.12, 0.3, 0.42]} /><meshStandardMaterial color={ORANGE} roughness={0.5} /></mesh>
    </>
  ) },
];

const ease = (t: number) => t * t * (3 - 2 * t);

function Assembly({ open, still }: { open: boolean; still: boolean }) {
  const groups = useRef<(THREE.Group | null)[]>([]);
  const t = useRef(open ? 1 : 0);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => invalidate(), [open, invalidate]);
  useFrame((_, dt) => {
    const target = open ? 1 : 0;
    // Reduced motion: jump to the end state instead of animating.
    t.current = still ? target : t.current + (target - t.current) * Math.min(1, dt * 3.2);
    if (Math.abs(target - t.current) < 0.0005) t.current = target;
    PARTS.forEach((p, i) => {
      // Parts leave slightly one after another, outermost first, like a mechanism being drawn apart.
      const lag = (Math.abs(i - (PARTS.length - 1) / 2) / PARTS.length) * 0.25;
      const local = ease(Math.min(1, Math.max(0, t.current * 1.25 - 0.25 + lag)));
      const g = groups.current[i];
      if (g) g.position.x = p.x + (p.ex - p.x) * local;
    });
    if (t.current !== target) invalidate();
  });
  const nodes = useMemo(() => PARTS.map((p, i) => (
    <group key={p.key} ref={(g) => { groups.current[i] = g; }} position={[open ? p.ex : p.x, 0, 0]}>{p.node}</group>
  // Initial positions only; useFrame owns them afterwards.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  )), []);
  // The assembly axis runs across the view (slightly receding), so the exploded parts read left to right.
  return <group rotation={[0.06, -0.14, 0]} position={[0, -0.25, 0]}>{nodes}</group>;
}

/** If WebGL or the scene fails, the rest of the home page keeps working without the model. */
class Safe extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}

export function HomeModel() {
  const [open, setOpen] = useState(false);
  const still = useMemo(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false, []);
  // One short introduction: assembled first, then it opens on its own.
  useEffect(() => { const id = setTimeout(() => setOpen(true), 700); return () => clearTimeout(id); }, []);
  return (
    <Safe>
      <div className="home-model">
        <Canvas frameloop="demand" dpr={[1, 2]} camera={{ position: [4.6, 3.1, 9.6], fov: 32 }} gl={{ antialias: true, alpha: true }}>
          <ambientLight intensity={0.55} />
          <directionalLight position={[5, 8, 6]} intensity={2.3} />
          <directionalLight position={[-6, 2, -4]} intensity={0.9} color="#bcd4ff" />
          <directionalLight position={[0, -5, 3]} intensity={0.25} />
          <Assembly open={open} still={still} />
          <OrbitControls enableZoom={false} enablePan={false} enableDamping dampingFactor={0.12} minPolarAngle={Math.PI * 0.2} maxPolarAngle={Math.PI * 0.75} />
        </Canvas>
        <div className="home-model-bar">
          <button type="button" className="btn" onClick={() => setOpen((o) => !o)} aria-pressed={open}>
            {open ? 'Reassemble' : 'Explore assembly'}
          </button>
          <span>Drag to rotate</span>
        </div>
      </div>
    </Safe>
  );
}
