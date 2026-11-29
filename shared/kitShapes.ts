// The shape catalogue built on the shape kit (shared/shapeKit.ts). Each entry describes a solid as a flat outline
// with a thickness, a cross-section with a length, a profile turned about the vertical axis, or a small mesh.
// Adding a shape here is all it takes: the website, STL export, the AI designer, voice tools and Blender read it.
//
// Rules kept from the registry: every parameter is one of width / height / depth / diameter, all are required,
// and no combination of positive sizes is rejected. Where a shape has a proportion that is not a parameter
// (the wall of a tube, the top of a frustum) the hint states it.
import {
  type Build, type Pt, arc, convex, dual, fit, kitExtents, kitMesh, meshArea, meshVolume, polygon, starPoints,
} from './shapeKit';
import type { ShapeDef } from './shapes';
import type { DimKey, Dimensions } from './types';

type D = Required<Dimensions>;
export interface KitShapeDef extends ShapeDef {
  /** The solid for these sizes. */
  build(d: Dimensions): Build;
}

const PI = Math.PI;

/**
 * `exact` is for solids made only of flat faces: their mesh IS the solid, so its volume and area are exact.
 * Curved solids report no volume or area (the registry never states an approximation as a fact).
 */
function kit(
  label: string, category: ShapeDef['category'], description: string, dims: readonly DimKey[], hint: string,
  build: (d: D) => Build, exact = false,
): KitShapeDef {
  const b = (d: Dimensions) => build(d as D);
  return {
    label, category, description, dims, hint, blender: true, build: b,
    extents: (d) => kitExtents(b(d)),
    volume: (d) => (exact ? meshVolume(kitMesh(b(d))) : null),
    area: (d) => (exact ? meshArea(kitMesh(b(d))) : null),
  };
}

// Hints shared by a family.
const FLAT_D = 'diameter across the corners or tips, thickness (Y). Lies flat; rotation_x = 90 stands it upright, first tip up';
const FLAT_WD = 'width (X), depth (Z), thickness = height (Y). Lies flat; rotation_x = 90 stands it upright, top of the outline up';
const BAR = 'width (X), height (Y) of the cross-section, length = depth (Z)';
const TURNED = 'diameter at the widest point, height (Y)';

const flatD = (label: string, description: string, outline: (R: number) => Pt[], smooth = false) =>
  kit(label, 'Flat', description, ['diameter', 'height'], FLAT_D, (d) => ({ kind: 'slab', outline: outline(d.diameter / 2), thickness: d.height, smooth }), !smooth);
const flatWD = (label: string, description: string, outline: Pt[] | (() => Pt[]), smooth = false) =>
  kit(label, 'Flat', description, ['width', 'depth', 'height'], FLAT_WD, (d) => ({ kind: 'slab', outline: fit(typeof outline === 'function' ? outline() : outline, d.width, d.depth), thickness: d.height, smooth }), !smooth);
const bar = (label: string, description: string, outline: (w: number, h: number) => Pt[], smooth = false, hint = BAR) =>
  kit(label, 'Profile', description, ['width', 'height', 'depth'], hint, (d) => ({ kind: 'bar', outline: outline(d.width, d.height), length: d.depth, smooth }), !smooth);
const turned = (label: string, description: string, profile: (R: number, h: number) => Pt[], hint = TURNED, sweep?: number) =>
  kit(label, 'Turned', description, ['diameter', 'height'], hint, (d) => ({ kind: 'turn', profile: profile(d.diameter / 2, d.height), ...(sweep ? { sweep } : {}) }));

// ---------------------------------------------------------------- outlines

/** Classic heart curve, lobes toward −Y of the outline (up when stood upright). */
const HEART: Pt[] = Array.from({ length: 64 }, (_, i) => {
  const t = (i * 2 * PI) / 64;
  return [16 * Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))] as Pt;
});
const CROSS: Pt[] = [[-1, -3], [1, -3], [1, -1], [3, -1], [3, 1], [1, 1], [1, 3], [-1, 3], [-1, 1], [-3, 1], [-3, -1], [-1, -1]];
/** Arrow pointing toward −Y of the outline (up when stood upright). */
const ARROW: Pt[] = [[0, -5], [5, 0], [2, 0], [2, 5], [-2, 5], [-2, 0], [-5, 0]];
const CHEVRON: Pt[] = [[0, -5], [5, 0], [5, 3], [0, -2], [-5, 3], [-5, 0]];
const DIAMOND: Pt[] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const PARALLELOGRAM: Pt[] = [[-3, -2], [5, -2], [3, 2], [-5, 2]];
const HOUSE: Pt[] = [[0, -5], [5, -1], [5, 5], [-5, 5], [-5, -1]];
const LIGHTNING: Pt[] = [[1, -6], [-4, 1], [-1, 1], [-2, 6], [4, -2], [1, -2], [3, -6]];
const oval = () => arc(0, 0, 1, 1, 0, 2 * PI, 64).slice(0, -1);
/** Stadium: a rectangle with fully rounded short ends, built for the w : d ratio it is fitted to. */
const slot = (w: number, d: number): Pt[] => {
  const r = Math.min(w, d) / 2;
  const [hx, hy] = [w / 2 - r, d / 2 - r];
  return w >= d
    ? [...arc(hx, 0, r, r, -PI / 2, PI / 2, 16), ...arc(-hx, 0, r, r, PI / 2, (3 * PI) / 2, 16)]
    : [...arc(0, hy, r, r, 0, PI, 16), ...arc(0, -hy, r, r, PI, 2 * PI, 16)];
};
/** Rectangle with every corner rounded by 20 % of its shorter side. */
const rounded = (w: number, d: number): Pt[] => {
  const r = 0.2 * Math.min(w, d);
  const [x, y] = [w / 2 - r, d / 2 - r];
  return [...arc(x, y, r, r, 0, PI / 2, 8), ...arc(-x, y, r, r, PI / 2, PI, 8), ...arc(-x, -y, r, r, PI, (3 * PI) / 2, 8), ...arc(x, -y, r, r, (3 * PI) / 2, 2 * PI, 8)];
};
/** Heater shield: flat top, straight shoulders, sides curving to a point at the bottom (+Y of the outline). */
const SHIELD: Pt[] = [[-5, -6], [5, -6], [5, -1], ...arc(0, -1, 5, 7, 0, PI / 2, 12).slice(1), ...arc(0, -1, 5, 7, PI / 2, PI, 12).slice(1, -1), [-5, -1]];
const crescent = (R: number): Pt[] => [...arc(0, 0, R, R, PI / 3, (5 * PI) / 3, 40), ...arc(R * 0.5, 0, R * 0.866, R * 0.866, (4 * PI) / 3, (2 * PI) / 3, 30).slice(1, -1)];
const gear = (R: number): Pt[] => {
  const teeth = 12, root = 0.8 * R, out: Pt[] = [];
  for (let i = 0; i < teeth; i++) {
    const a = (i * 2 * PI) / teeth, s = (2 * PI) / teeth;
    for (const [r, f] of [[root, 0], [root, 0.2], [R, 0.3], [R, 0.6], [root, 0.7]] as Pt[]) out.push([r * Math.cos(a + f * s), r * Math.sin(a + f * s)]);
  }
  return out;
};
const cloud = (): Pt[] => [
  ...arc(-4, 1, 3, 3, PI / 2, (3 * PI) / 2, 10), ...arc(-1.5, -2, 3, 3, PI, (7 * PI) / 4, 8), ...arc(2.5, -1.5, 3, 3, (5 * PI) / 4, 2 * PI, 8),
  ...arc(4.5, 1.5, 2.5, 2.5, -PI / 2, PI / 2, 8),
];
const drop = (): Pt[] => [[0, -2.6] as Pt, ...arc(0, 0, 1, 1, -PI / 6, (7 * PI) / 6, 28)];
const halfRing = (R: number): Pt[] => [...arc(0, 0, R, R, 0, PI, 24), ...arc(0, 0, 0.76 * R, 0.76 * R, PI, 0, 24)];

// Cross-sections (x, y), seen from the front.
const wall = (w: number, h: number) => 0.2 * Math.min(w, h);
const L_SECTION = (w: number, h: number): Pt[] => { const t = wall(w, h); return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, -h / 2 + t], [-w / 2 + t, -h / 2 + t], [-w / 2 + t, h / 2], [-w / 2, h / 2]]; };
const T_SECTION = (w: number, h: number): Pt[] => { const t = wall(w, h); return [[-t / 2, -h / 2], [t / 2, -h / 2], [t / 2, h / 2 - t], [w / 2, h / 2 - t], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, h / 2 - t], [-t / 2, h / 2 - t]]; };
const U_SECTION = (w: number, h: number): Pt[] => { const t = wall(w, h); return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [w / 2 - t, h / 2], [w / 2 - t, -h / 2 + t], [-w / 2 + t, -h / 2 + t], [-w / 2 + t, h / 2], [-w / 2, h / 2]]; };
const I_SECTION = (w: number, h: number): Pt[] => {
  const t = wall(w, h);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, -h / 2 + t], [t / 2, -h / 2 + t], [t / 2, h / 2 - t], [w / 2, h / 2 - t], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, h / 2 - t], [-t / 2, h / 2 - t], [-t / 2, -h / 2 + t], [-w / 2, -h / 2 + t]];
};
const STAIRS = (w: number, h: number): Pt[] => {
  const n = 4, out: Pt[] = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2]];
  for (let i = n - 1; i >= 1; i--) out.push([-w / 2 + (i * w) / n, -h / 2 + ((i + 1) * h) / n], [-w / 2 + (i * w) / n, -h / 2 + (i * h) / n]);
  out.push([-w / 2, -h / 2 + h / n]);
  return out;
};

// Profiles (radius, y) for turned solids, bottom to top.
const quarter = (R: number, h: number, steps = 16): Pt[] => arc(0, 0, R, h, 0, PI / 2, steps).map(([r, y]) => [Math.max(0, r), y] as Pt);

// ---------------------------------------------------------------- polyhedra

const T = (1 + Math.sqrt(5)) / 2;
const ICO_V = [[-1, T, 0], [1, T, 0], [-1, -T, 0], [1, -T, 0], [0, -1, T], [0, 1, T], [0, -1, -T], [0, 1, -T], [T, 0, -1], [T, 0, 1], [-T, 0, -1], [-T, 0, 1]];
const ICO_F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
/** Scale a solid so its corners lie on a sphere of the given diameter. */
const onSphere = (b: Build, diameter: number): Build => {
  if (b.kind !== 'mesh') return b;
  const r = Math.max(...b.vertices.map((v) => Math.hypot(...v)));
  return { ...b, vertices: b.vertices.map((v) => v.map((c) => (c * diameter) / (2 * r))) };
};
const frustumBox = (w: number, h: number, d: number, top: number): Build => {
  const [x, y, z, u, v] = [w / 2, h / 2, d / 2, (top * w) / 2, (top * d) / 2];
  return convex(
    [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [-u, y, -v], [u, y, -v], [u, y, v], [-u, y, v]],
    [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
  );
};
const bipyramid = (n: number, R: number, h: number): Build => {
  const ring = Array.from({ length: n }, (_, i) => [R * Math.cos((i * 2 * PI) / n), 0, R * Math.sin((i * 2 * PI) / n)]);
  const faces: number[][] = [];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n], [i, (i + 1) % n, n + 1]);
  return convex([...ring, [0, h / 2, 0], [0, -h / 2, 0]], faces);
};
/** A round wire wound into a coil. The wire is 12 % of the coil diameter; turns follow from the height. */
const spring = (D: number, h: number): Build => {
  const wire = 0.12 * D, R = D / 2 - wire / 2;
  const rise = Math.max(h - wire, wire * 0.01);
  const turns = Math.max(1, Math.round(rise / (2 * wire)));
  const steps = turns * 24, sides = 10;
  const vertices: number[][] = [], faces: number[][] = [];
  for (let s = 0; s <= steps; s++) {
    const a = (s * 2 * PI) / 24, y = (s * rise) / steps;
    for (let k = 0; k < sides; k++) {
      const b = (k * 2 * PI) / sides;
      const r = R + (wire / 2) * Math.cos(b);
      vertices.push([r * Math.cos(a), y + (wire / 2) * Math.sin(b), r * Math.sin(a)]);
    }
  }
  for (let s = 0; s < steps; s++) {
    for (let k = 0; k < sides; k++) { const j = (k + 1) % sides; faces.push([s * sides + k, s * sides + j, (s + 1) * sides + j, (s + 1) * sides + k]); }
  }
  faces.push(Array.from({ length: sides }, (_, k) => sides - 1 - k), Array.from({ length: sides }, (_, k) => steps * sides + k));
  return { kind: 'mesh', vertices, faces, smooth: true };
};

// ---------------------------------------------------------------- the catalogue

export const KIT_SHAPES = {
  // Flat outlines with a thickness
  triangle: flatD('Triangle', 'Flat equilateral triangle with a thickness.', (R) => polygon(3, R)),
  pentagon: flatD('Pentagon', 'Flat five-sided plate.', (R) => polygon(5, R)),
  heptagon: flatD('Heptagon', 'Flat seven-sided plate.', (R) => polygon(7, R)),
  octagon: flatD('Octagon', 'Flat eight-sided plate, like a stop sign.', (R) => polygon(8, R)),
  decagon: flatD('Decagon', 'Flat ten-sided plate.', (R) => polygon(10, R)),
  dodecagon: flatD('Dodecagon', 'Flat twelve-sided plate.', (R) => polygon(12, R)),
  fourstar: flatD('Four-point star', 'Flat four-point star, like a compass rose or sparkle.', (R) => starPoints(4, R, 0.38)),
  hexagram: flatD('Six-point star', 'Flat six-point star.', (R) => starPoints(6, R, 1 / Math.sqrt(3))),
  burst: flatD('Starburst', 'Flat twelve-point burst, like a sun or badge edge.', (R) => starPoints(12, R, 0.72)),
  gear: flatD('Gear', 'Flat gear wheel with twelve teeth.', gear),
  crescent: flatD('Crescent', 'Flat crescent moon.', crescent, true),
  halfdisc: flatD('Half disc', 'Half of a round plate (a D shape).', (R) => arc(0, 0, R, R, 0, PI, 32), true),
  quarterdisc: flatD('Quarter disc', 'Quarter of a round plate (a pie corner).', (R) => [[0, 0] as Pt, ...arc(0, 0, 2 * R, 2 * R, 0, PI / 2, 16)], true),
  pie: flatD('Pie slice', 'A 45° slice of a round plate.', (R) => [[0, 0] as Pt, ...arc(0, 0, 2 * R, 2 * R, (-5 * PI) / 8, (-3 * PI) / 8, 8)], true),
  halfring: flatD('Half ring', 'Half of a flat ring, like a horseshoe or handle. The band is 12 % of the diameter wide.', halfRing, true),
  heart: flatWD('Heart', 'Flat heart.', HEART, true),
  cross: flatWD('Cross', 'Flat plus sign; each arm is a third of the size.', CROSS),
  arrow: flatWD('Arrow', 'Flat arrow.', ARROW),
  chevron: flatWD('Chevron', 'Flat V-shaped chevron.', CHEVRON),
  diamond: flatWD('Diamond', 'Flat rhombus.', DIAMOND),
  parallelogram: flatWD('Parallelogram', 'Flat slanted rectangle.', PARALLELOGRAM),
  house: flatWD('House outline', 'Flat five-sided "house" outline: a square with a pointed top.', HOUSE),
  lightning: flatWD('Lightning bolt', 'Flat lightning bolt.', LIGHTNING),
  shield: flatWD('Shield outline', 'Flat heater shield: straight top, sides curving to a point.', SHIELD, true),
  cloud: flatWD('Cloud', 'Flat cloud with a level base.', cloud, true),
  teardrop: flatWD('Teardrop', 'Flat teardrop or map pin: round at one end, pointed at the other.', drop, true),
  oval: flatWD('Oval', 'Flat ellipse with a thickness (an elliptical cylinder when thick).', oval, true),
  slot: kit('Slot', 'Flat', 'Rectangle with fully rounded ends (a stadium or pill outline).', ['width', 'depth', 'height'], FLAT_WD,
    (d) => ({ kind: 'slab', outline: slot(d.width, d.depth), thickness: d.height, smooth: true })),
  roundedbox: kit('Rounded block', 'Flat', 'Block whose four upright corners are rounded by 20 % of its shorter side.', ['width', 'depth', 'height'], 'width (X), depth (Z), height (Y)',
    (d) => ({ kind: 'slab', outline: rounded(d.width, d.depth), thickness: d.height, smooth: true })),

  // Cross-sections with a length
  roof: bar('Triangular prism', 'Triangle cross-section with a centred ridge, like a roof or a Toblerone bar.', (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [0, h / 2]]),
  trapezoid: bar('Trapezoid bar', 'Trapezoid cross-section; the top is 60 % of the base.', (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [0.3 * w, h / 2], [-0.3 * w, h / 2]]),
  angle: bar('Angle (L) profile', 'L-shaped bar. The wall is 20 % of the smaller side.', L_SECTION),
  tee: bar('Tee (T) profile', 'T-shaped bar. The wall is 20 % of the smaller side.', T_SECTION),
  channel: bar('Channel (U) profile', 'U-shaped bar, open at the top. The wall is 20 % of the smaller side.', U_SECTION),
  ibeam: bar('I-beam', 'I-shaped beam. The wall is 20 % of the smaller side.', I_SECTION),
  arch: bar('Arch', 'Block with an arched opening through it, like a bridge or doorway. The opening is 60 % of the width and 70 % of the height.',
    (w, h) => [[-w / 2, -h / 2] as Pt, [-0.3 * w, -h / 2] as Pt, ...arc(0, -h / 2, 0.3 * w, 0.7 * h, PI, 0, 24).slice(1, -1), [0.3 * w, -h / 2] as Pt, [w / 2, -h / 2] as Pt, [w / 2, h / 2] as Pt, [-w / 2, h / 2] as Pt], true),
  stairs: bar('Stairs', 'Four equal steps rising along X.', STAIRS, false, 'run = width (X), rise = height (Y), stair width = depth (Z)'),
  quarterround: bar('Quarter round', 'Quarter-ellipse cross-section: a fillet or rounded edge strip.', (w, h) => [[-w / 2, -h / 2] as Pt, ...arc(-w / 2, -h / 2, w, h, 0, PI / 2, 16)], true),
  halfround: bar('Half round', 'Half-ellipse cross-section with a flat base: a half pipe laid down, a rounded rail.', (w, h) => arc(0, -h / 2, w / 2, h, 0, PI, 32), true),

  // Profiles turned about the vertical axis
  torus: turned('Torus', 'Ring with a round cross-section, like a doughnut or O-ring.',
    (R, h) => { const a = Math.min(h / 2, R / 2); return [...arc(R - a, 0, a, h / 2, 0, 2 * PI, 24).slice(0, -1), [R, 0] as Pt]; },
    'outer diameter, tube thickness = height (Y). Keep the height under half the diameter for a round tube'),
  tube: turned('Tube', 'Hollow cylinder (pipe, sleeve, washer when short). The wall is 12 % of the diameter.',
    (R, h) => [[0.76 * R, 0], [R, 0], [R, h], [0.76 * R, h], [0.76 * R, 0]], 'outer diameter, height (Y)'),
  frustum: turned('Frustum', 'Cone with the tip cut off; the top is half the base diameter.', (R, h) => [[0, 0], [R, 0], [R / 2, h], [0, h]], 'base diameter, height (Y)'),
  cap: turned('Dome cap', 'Solid dome with a flat base and its own height: shallow for a shield face, a lens or a button; tall for a nose.', (R, h) => [[0, 0] as Pt, ...quarter(R, h)], 'base diameter, height (Y)'),
  bowl: turned('Bowl', 'Open bowl: a hollow half ellipsoid. The wall is 8 % of the diameter.',
    (R, h) => { const t = Math.min(0.16 * R, 0.4 * h); return [...quarter(R, h).map(([r, y]) => [r, h - y] as Pt).reverse(), ...quarter(R - t, h - t).map(([r, y]) => [r, h - y] as Pt)]; },
    'rim diameter, height (Y)'),
  cup: turned('Cup', 'Open cylinder with a bottom: a cup, pot or bin. Wall and bottom are 8 % of the diameter.',
    (R, h) => { const t = Math.min(0.16 * R, 0.4 * h); return [[0, 0], [R, 0], [R, h], [R - t, h], [R - t, t], [0, t]]; }, 'outer diameter, height (Y)'),
  egg: turned('Egg', 'Egg: rounder at the bottom, narrower at the top.',
    (R, h) => Array.from({ length: 33 }, (_, i) => { const t = (i * PI) / 32; return [Math.max(0, R * Math.sin(t) * (1 + 0.2 * Math.cos(t)) / 1.02), (h * (1 - Math.cos(t))) / 2] as Pt; })),
  drop: turned('Drop', 'Raindrop: round at the bottom, drawn to a point at the top.',
    (R, h) => Array.from({ length: 33 }, (_, i) => { const t = (i * PI) / 32; return [Math.max(0, (R * Math.sin(t) * Math.cos(t / 2) ** 0.8) / 0.7155), (h * (1 - Math.cos(t))) / 2] as Pt; })),
  paraboloid: turned('Paraboloid', 'Rounded cone (a nose cone or satellite-dish form) on a flat base.',
    (R, h) => [[0, 0] as Pt, ...Array.from({ length: 17 }, (_, i) => [R * Math.sqrt(1 - i / 16), (h * i) / 16] as Pt)], 'base diameter, height (Y)'),
  bicone: turned('Double cone', 'Two cones joined at their bases: a spinning top or bead.', (R, h) => [[0, 0], [R, h / 2], [0, h]]),
  hourglass: turned('Hourglass', 'Two cones joined near their tips; the waist is 20 % of the diameter.', (R, h) => [[0, 0], [R, 0], [0.2 * R, h / 2], [R, h], [0, h]]),
  barrel: turned('Barrel', 'Cylinder that bulges in the middle; the ends are 75 % of the diameter.',
    (R, h) => [[0, 0] as Pt, ...Array.from({ length: 17 }, (_, i) => [R * (0.75 + 0.25 * Math.sin((i * PI) / 16)), (h * i) / 16] as Pt), [0, h] as Pt]),
  bullet: turned('Bullet', 'Cylinder with a rounded nose on top (the nose is 40 % of the height).', (R, h) => [[0, 0] as Pt, ...quarter(R, 0.4 * h).map(([r, y]) => [r, 0.6 * h + y] as Pt)].flatMap((p, i) => (i === 1 ? [[R, 0] as Pt, p] : [p]))),
  vase: turned('Vase', 'Vase form: narrow foot, full belly, narrow neck, flared lip. Solid.',
    (R, h) => [[0, 0] as Pt, ...Array.from({ length: 25 }, (_, i) => { const t = i / 24; return [R * (0.62 + 0.38 * Math.sin(2.6 * PI * t - 0.55)) * (0.55 + 0.45 * Math.min(1, 4 * t + 0.4)), h * t] as Pt; }), [0, h] as Pt]),
  bottle: turned('Bottle', 'Bottle form: straight body, sloping shoulder, narrow neck (35 % of the diameter). Solid.',
    (R, h) => [[0, 0], [R, 0], [R, 0.6 * h], [0.35 * R, 0.78 * h], [0.35 * R, h], [0, h]]),
  spindle: turned('Spindle', 'Lens or rugby-ball form pointed at both ends.',
    (R, h) => Array.from({ length: 25 }, (_, i) => [Math.max(0, R * Math.sin((i * PI) / 24) ** 1.5), (h * i) / 24] as Pt)),
  mushroom: turned('Mushroom', 'Domed cap on a stem; the stem is 35 % of the diameter and 55 % of the height.',
    (R, h) => [[0, 0] as Pt, [0.35 * R, 0] as Pt, [0.35 * R, 0.55 * h] as Pt, ...quarter(R, 0.45 * h).map(([r, y]) => [r, 0.55 * h + y] as Pt)]),
  halfcylinder: turned('Half cylinder', 'Cylinder cut in half along its length.', (R, h) => [[0, 0], [R, 0], [R, h], [0, h]], 'diameter, height (Y). The flat cut face is on the −Z side', 180),
  quartercylinder: turned('Quarter cylinder', 'A quarter of a cylinder: a rounded corner post.', (R, h) => [[0, 0], [2 * R, 0], [2 * R, h], [0, h]], 'diameter = the two flat sides, height (Y)', 90),
  halfcone: turned('Half cone', 'Cone cut in half through its tip.', (R, h) => [[0, 0], [R, 0], [0, h]], 'base diameter, height (Y)', 180),
  halftorus: turned('Half torus', 'Half of a ring: a round handle or arch.',
    (R, h) => { const a = Math.min(h / 2, R / 2); return [...arc(R - a, 0, a, h / 2, 0, 2 * PI, 24).slice(0, -1), [R, 0] as Pt]; }, 'outer diameter, tube thickness = height (Y)', 180),
  halftube: turned('Half tube', 'Half of a pipe: a gutter or a curved cover. The wall is 12 % of the diameter.',
    (R, h) => [[0.76 * R, 0], [R, 0], [R, h], [0.76 * R, h], [0.76 * R, 0]], 'outer diameter, length = height (Y)', 180),
  quartersphere: kit('Quarter sphere', 'Turned', 'A quarter of a ball: half of a dome.', ['diameter'], 'diameter of the full sphere',
    (d) => ({ kind: 'turn', profile: [[0, 0] as Pt, ...quarter(d.diameter / 2, d.diameter / 2)], sweep: 180 })),
  wedgesphere: kit('Sphere wedge', 'Turned', 'A 90° wedge of a ball, like a segment of an orange.', ['diameter'], 'diameter of the full sphere',
    (d) => ({ kind: 'turn', profile: arc(0, 0, d.diameter, d.diameter, -PI / 2, PI / 2, 24).map(([r, y]) => [Math.max(0, r), y] as Pt), sweep: 90 })),

  // Solids with flat faces
  tetrahedron: kit('Tetrahedron', 'Solid', 'Four triangular faces; rests on one of them.', ['width'], 'edge length = width',
    (d) => { const a = d.width, r = a / Math.sqrt(3), h = a * Math.sqrt(2 / 3); return convex([[r, 0, 0], [-r / 2, 0, a / 2], [-r / 2, 0, -a / 2], [0, h, 0]], [[0, 1, 2], [0, 1, 3], [1, 2, 3], [2, 0, 3]]); }, true),
  octahedron: kit('Octahedron', 'Solid', 'Eight triangular faces: two square pyramids base to base.', ['diameter'], 'diameter from tip to tip',
    (d) => bipyramid(4, d.diameter / 2, d.diameter), true),
  dodecahedron: kit('Dodecahedron', 'Solid', 'Twelve pentagonal faces.', ['diameter'], 'diameter of the sphere through its corners',
    (d) => onSphere(dual(ICO_V, ICO_F), d.diameter), true),
  icosahedron: kit('Icosahedron', 'Solid', 'Twenty triangular faces: a faceted ball or D20.', ['diameter'], 'diameter of the sphere through its corners',
    (d) => onSphere(convex(ICO_V, ICO_F), d.diameter), true),
  crystal: kit('Crystal', 'Solid', 'Six-sided double pyramid: a gem or crystal.', ['diameter', 'height'], 'diameter across the corners, height (Y) tip to tip',
    (d) => bipyramid(6, d.diameter / 2, d.height), true),
  podium: kit('Truncated pyramid', 'Solid', 'Pyramid with the top cut off flat; the top is half the base.', ['width', 'height', 'depth'], 'base width (X), height (Y), base depth (Z)',
    (d) => frustumBox(d.width, d.height, d.depth, 0.5), true),
  spring: kit('Spring', 'Solid', 'Coil spring. The wire is 12 % of the diameter; the number of turns follows from the height.', ['diameter', 'height'], 'outer diameter, overall height (Y)',
    (d) => spring(d.diameter, d.height)),
} as const satisfies Record<string, KitShapeDef>;
