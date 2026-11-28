// The shape registry: one entry per supported solid. Everything that used to `switch (shape)` —
// validation, extents, volume, area, the MCP tool enum, the shape library and the inspector — reads this.
// Pure math only (no three.js), so the server and MCP process can import it.
//
// Rules: every listed parameter is required and editable; nothing is defaulted for voice or typed
// commands. `volume` / `area` are exact closed forms, or null when no exact formula exists (never a guess).
import { SUZANNE_EXTENTS } from './suzanne';
import type { Dimensions, DimKey, Vec3 } from './types';

export type ShapeCategory = 'Basic' | 'Advanced' | 'Organic';

export interface ShapeDef {
  label: string;
  category: ShapeCategory;
  description: string;
  /** Required, editable parameters (all lengths in mm). */
  dims: readonly DimKey[];
  /** What each parameter means for this shape, shown in the library and the MCP tool description. */
  hint: string;
  /** Unrotated size along X (width), Y (height, up), Z (depth). */
  extents(d: Dimensions): Vec3;
  volume(d: Dimensions): number | null;
  area(d: Dimensions): number | null;
  /** Extra rule between parameters. Returns an error message or null. */
  check?(d: Dimensions): string | null;
  /** True when blender/voicecad_bridge.py has a matching builder. False = web only, and labelled so. */
  blender: boolean;
}

const PI = Math.PI;
const HEX = (3 * Math.sqrt(3)) / 2; // area of a regular hexagon with circumradius 1

export const SHAPE_DEFS = {
  box: {
    label: 'Box', category: 'Basic', description: 'Rectangular block.', dims: ['width', 'height', 'depth'],
    hint: 'width (X), height (Y, vertical), depth (Z)', blender: true,
    extents: (d) => ({ x: d.width!, y: d.height!, z: d.depth! }),
    volume: (d) => d.width! * d.height! * d.depth!,
    area: (d) => 2 * (d.width! * d.height! + d.width! * d.depth! + d.height! * d.depth!),
  },
  cylinder: {
    label: 'Cylinder', category: 'Basic', description: 'Round bar standing on its end.', dims: ['diameter', 'height'],
    hint: 'diameter, height (Y)', blender: true,
    extents: (d) => ({ x: d.diameter!, y: d.height!, z: d.diameter! }),
    volume: (d) => PI * (d.diameter! / 2) ** 2 * d.height!,
    area: (d) => 2 * PI * (d.diameter! / 2) * (d.diameter! / 2 + d.height!),
  },
  sphere: {
    label: 'Sphere', category: 'Basic', description: 'Ball.', dims: ['diameter'],
    hint: 'diameter', blender: true,
    extents: (d) => ({ x: d.diameter!, y: d.diameter!, z: d.diameter! }),
    volume: (d) => (4 / 3) * PI * (d.diameter! / 2) ** 3,
    area: (d) => 4 * PI * (d.diameter! / 2) ** 2,
  },
  cone: {
    label: 'Cone', category: 'Basic', description: 'Round base tapering to a point.', dims: ['diameter', 'height'],
    hint: 'base diameter, height (Y)', blender: true,
    extents: (d) => ({ x: d.diameter!, y: d.height!, z: d.diameter! }),
    volume: (d) => (PI * (d.diameter! / 2) ** 2 * d.height!) / 3,
    area: (d) => { const r = d.diameter! / 2; return PI * r * (r + Math.hypot(r, d.height!)); },
  },
  pyramid: {
    label: 'Pyramid', category: 'Basic', description: 'Rectangular base rising to a centred point.', dims: ['width', 'height', 'depth'],
    hint: 'base width (X), height (Y), base depth (Z)', blender: true,
    extents: (d) => ({ x: d.width!, y: d.height!, z: d.depth! }),
    volume: (d) => (d.width! * d.depth! * d.height!) / 3,
    area: (d) => d.width! * d.depth! + d.width! * Math.hypot(d.depth! / 2, d.height!) + d.depth! * Math.hypot(d.width! / 2, d.height!),
  },
  wedge: {
    label: 'Wedge', category: 'Basic', description: 'Ramp: a right-triangle profile extruded along its depth.', dims: ['width', 'height', 'depth'],
    hint: 'run width (X), rise height (Y, tall side at −X), depth (Z)', blender: true,
    extents: (d) => ({ x: d.width!, y: d.height!, z: d.depth! }),
    volume: (d) => (d.width! * d.height! * d.depth!) / 2,
    area: (d) => d.width! * d.height! + d.depth! * (d.width! + d.height! + Math.hypot(d.width!, d.height!)),
  },
  ellipsoid: {
    label: 'Ellipsoid', category: 'Basic', description: 'Stretched sphere with three independent axes.', dims: ['width', 'height', 'depth'],
    hint: 'full width (X), height (Y) and depth (Z) of the ellipsoid', blender: true,
    extents: (d) => ({ x: d.width!, y: d.height!, z: d.depth! }),
    volume: (d) => (PI * d.width! * d.height! * d.depth!) / 6,
    area: () => null, // no closed form for a general ellipsoid
  },
  hemisphere: {
    label: 'Hemisphere', category: 'Advanced', description: 'Dome: half a sphere with a flat base.', dims: ['diameter'],
    hint: 'diameter (height is half of it)', blender: false,
    extents: (d) => ({ x: d.diameter!, y: d.diameter! / 2, z: d.diameter! }),
    volume: (d) => (2 / 3) * PI * (d.diameter! / 2) ** 3,
    area: (d) => 3 * PI * (d.diameter! / 2) ** 2,
  },
  capsule: {
    label: 'Capsule', category: 'Advanced', description: 'Cylinder with hemispherical ends.', dims: ['diameter', 'height'],
    hint: 'diameter, overall height (Y) including both rounded ends', blender: false,
    extents: (d) => ({ x: d.diameter!, y: d.height!, z: d.diameter! }),
    volume: (d) => { const r = d.diameter! / 2; return PI * r * r * (d.height! - d.diameter!) + (4 / 3) * PI * r ** 3; },
    area: (d) => { const r = d.diameter! / 2; return 2 * PI * r * (d.height! - d.diameter!) + 4 * PI * r * r; },
    check: (d) => (d.height! < d.diameter! ? 'A capsule must be at least as tall as its diameter.' : null),
  },
  prism: {
    label: 'Hexagonal prism', category: 'Advanced', description: 'Six-sided bar, like hex stock.', dims: ['diameter', 'height'],
    hint: 'diameter across corners, height (Y)', blender: false,
    // Corners lie along Z; across the flats (X) it is √3/2 of the corner diameter.
    extents: (d) => ({ x: (Math.sqrt(3) / 2) * d.diameter!, y: d.height!, z: d.diameter! }),
    volume: (d) => HEX * (d.diameter! / 2) ** 2 * d.height!,
    area: (d) => 2 * HEX * (d.diameter! / 2) ** 2 + 6 * (d.diameter! / 2) * d.height!,
  },
  monkey: {
    label: 'Monkey', category: 'Organic', description: 'Suzanne, the Blender test mesh. Free-form: only its height is a parameter.', dims: ['height'],
    hint: 'overall height (Y)', blender: true,
    extents: (d) => ({ x: SUZANNE_EXTENTS.x * d.height!, y: d.height!, z: SUZANNE_EXTENTS.z * d.height! }),
    volume: () => null,
    area: () => null,
  },
  import: {
    label: 'Imported model', category: 'Organic',
    description: 'A model from an STL, OBJ, GLB or PLY file. Added with "Import 3D model", not from a description; its overall size can be changed.',
    dims: ['width', 'height', 'depth'],
    hint: 'overall width (X), height (Y), depth (Z) of the imported model — the model is stretched to fit',
    blender: true,
    extents: (d) => ({ x: d.width!, y: d.height!, z: d.depth! }),
    volume: () => null,
    area: () => null,
  },
} as const satisfies Record<string, ShapeDef>;

/** Shapes a person or the AI can create from words or the shape library (an imported model needs a file). */
export const CREATABLE_SHAPES = (Object.keys(SHAPE_DEFS) as (keyof typeof SHAPE_DEFS)[]).filter((k) => k !== 'import');

export type Shape = keyof typeof SHAPE_DEFS;
export const SHAPES = Object.keys(SHAPE_DEFS) as Shape[];
export const shapeDef = (shape: Shape): ShapeDef => SHAPE_DEFS[shape];
export const SHAPE_CATEGORIES: readonly ShapeCategory[] = ['Basic', 'Advanced', 'Organic'];

/** Spoken / typed names that map to a registry key ("hex prism" → "prism"). Longest first. */
export const SHAPE_ALIASES: readonly [RegExp, Shape][] = [
  [/\b(?:hexagonal|hexagon|hex) prism\b/g, 'prism'],
  [/\b(?:half sphere|dome)\b/g, 'hemisphere'],
  [/\b(?:ramp)\b/g, 'wedge'],
  [/\b(?:pill)\b/g, 'capsule'],
];
