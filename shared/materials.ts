// Appearance: material presets (how a surface answers light) and textures (spatial surface detail).
// These are VISUAL finishes only. They carry no density, strength or thermal data, and nothing here
// feeds a calculation: volume, area and dimensions never depend on the material.
//
import { DEFAULT_COLOR } from './colors';

// One definition serves the website, the typed/voice commands, project files and the Blender payload.

/** Procedural surface detail, drawn by src/materialLook.ts (web) and by shader nodes in Blender where supported. */
export const TEXTURES = ['wood', 'brushed', 'carbon', 'concrete', 'marble', 'fabric', 'brick', 'leather', 'checker', 'stone'] as const;
export type TextureName = (typeof TEXTURES)[number];

export const TEXTURE_INFO: Record<TextureName, { label: string; /** mm covered by one repeat at scale 1 */ tile: number; bump: number }> = {
  wood: { label: 'Wood grain', tile: 220, bump: 0.25 },
  brushed: { label: 'Brushed metal', tile: 70, bump: 0.15 },
  carbon: { label: 'Carbon weave', tile: 18, bump: 0.5 },
  concrete: { label: 'Concrete', tile: 160, bump: 0.6 },
  marble: { label: 'Marble veins', tile: 320, bump: 0 },
  fabric: { label: 'Fabric weave', tile: 14, bump: 0.9 },
  brick: { label: 'Brick', tile: 260, bump: 2.2 },
  leather: { label: 'Leather', tile: 26, bump: 1.3 },
  checker: { label: 'Checkerboard', tile: 40, bump: 0 },
  stone: { label: 'Stone', tile: 240, bump: 1.8 },
};

export const MATERIAL_CATEGORIES = ['Metal', 'Plastic', 'Wood', 'Mineral', 'Glass', 'Other'] as const;
export type MaterialCategory = (typeof MATERIAL_CATEGORIES)[number];

export interface MaterialPreset {
  id: string;
  label: string;
  category: MaterialCategory;
  /** Base colour the preset starts with (#rrggbb). The user may change it afterwards. */
  color: string;
  roughness: number;
  metalness: number;
  /** 1 = solid. Below 1 the surface lets the scene behind it show through. */
  opacity?: number;
  /** True for glass-like presets: see-through with reflections and blur from roughness, instead of plain fading. */
  transmissive?: boolean;
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** Glow strength; the glow takes the base colour. */
  emissive?: number;
  texture?: TextureName;
}

const P = (id: string, label: string, category: MaterialCategory, color: string, roughness: number, metalness: number, extra: Partial<MaterialPreset> = {}): MaterialPreset =>
  ({ id, label, category, color, roughness, metalness, ...extra });

// The first six ids (plastic, metal, wood, glass, rubber, concrete) are the original VoiceCAD materials:
// projects, commands and Blender add-ons that already use them keep working unchanged.
export const MATERIAL_PRESETS = [
  // Metals
  P('metal', 'Stainless steel', 'Metal', '#b8bec6', 0.25, 1),
  P('brushed-aluminum', 'Brushed aluminum', 'Metal', '#cdd1d6', 0.42, 1, { texture: 'brushed' }),
  P('polished-aluminum', 'Polished aluminum', 'Metal', '#dfe3e8', 0.1, 1),
  P('brushed-steel', 'Brushed steel', 'Metal', '#8e949c', 0.5, 1, { texture: 'brushed' }),
  P('matte-steel', 'Matte steel', 'Metal', '#5d636b', 0.72, 0.9),
  P('chrome', 'Chrome', 'Metal', '#f4f6f8', 0.02, 1),
  P('copper', 'Copper', 'Metal', '#c8754a', 0.24, 1),
  P('brass', 'Brass', 'Metal', '#c9a54c', 0.26, 1),
  P('bronze', 'Bronze', 'Metal', '#7d5a36', 0.45, 1),
  P('titanium', 'Titanium', 'Metal', '#8a8580', 0.36, 1),
  P('anodized-aluminum', 'Anodized aluminum', 'Metal', '#2e6fb7', 0.34, 0.85),
  // Plastics
  P('plastic', 'Matte plastic', 'Plastic', '#d9dde3', 0.45, 0),
  P('glossy-plastic', 'Glossy plastic', 'Plastic', '#d8473f', 0.12, 0, { clearcoat: 0.6, clearcoatRoughness: 0.1 }),
  P('black-abs', 'Black ABS', 'Plastic', '#1b1d20', 0.58, 0),
  P('translucent-plastic', 'Translucent plastic', 'Plastic', '#e7edf2', 0.4, 0, { opacity: 0.5, transmissive: true }),
  // Wood
  P('wood', 'Oak', 'Wood', '#a0703f', 0.7, 0, { texture: 'wood' }),
  P('walnut', 'Walnut', 'Wood', '#5b3a24', 0.62, 0, { texture: 'wood' }),
  P('maple', 'Maple', 'Wood', '#d9b98a', 0.6, 0, { texture: 'wood' }),
  P('pine', 'Pine', 'Wood', '#dcb46c', 0.74, 0, { texture: 'wood' }),
  P('dark-wood', 'Dark wood', 'Wood', '#2e1f17', 0.55, 0, { texture: 'wood' }),
  P('painted-wood', 'Painted wood', 'Wood', '#e7e3d8', 0.5, 0, { texture: 'wood', clearcoat: 0.25, clearcoatRoughness: 0.4 }),
  // Stone, masonry and ceramics
  P('concrete', 'Concrete', 'Mineral', '#9a9a96', 0.9, 0, { texture: 'concrete' }),
  P('brick', 'Brick', 'Mineral', '#a4513a', 0.88, 0, { texture: 'brick' }),
  P('stone', 'Stone', 'Mineral', '#8b8a84', 0.82, 0, { texture: 'stone' }),
  P('marble', 'Marble', 'Mineral', '#eceae6', 0.18, 0, { texture: 'marble', clearcoat: 0.5, clearcoatRoughness: 0.15 }),
  P('ceramic', 'Ceramic', 'Mineral', '#f3f1ec', 0.14, 0, { clearcoat: 1, clearcoatRoughness: 0.06 }),
  P('plaster', 'Plaster', 'Mineral', '#e4dfd6', 0.96, 0),
  // Glass
  P('glass', 'Clear glass', 'Glass', '#cfe8f0', 0.05, 0, { opacity: 0.35, transmissive: true }),
  P('frosted-glass', 'Frosted glass', 'Glass', '#e3eef2', 0.55, 0, { opacity: 0.4, transmissive: true }),
  P('tinted-glass', 'Tinted glass', 'Glass', '#3d5a66', 0.06, 0, { opacity: 0.45, transmissive: true }),
  // Other
  P('rubber', 'Rubber', 'Other', '#2b2d31', 0.95, 0),
  P('leather', 'Leather', 'Other', '#5a3524', 0.62, 0, { texture: 'leather' }),
  P('fabric', 'Fabric', 'Other', '#6f7f95', 0.94, 0, { texture: 'fabric' }),
  P('carbon-fiber', 'Carbon fiber', 'Other', '#2a2c30', 0.32, 0.35, { texture: 'carbon', clearcoat: 1, clearcoatRoughness: 0.08 }),
  P('glossy-paint', 'Glossy paint', 'Other', '#b3202a', 0.24, 0.3, { clearcoat: 1, clearcoatRoughness: 0.04 }),
  P('matte-paint', 'Matte paint', 'Other', '#2f3338', 0.88, 0),
  P('emissive', 'Glow', 'Other', '#ffd98a', 0.4, 0, { emissive: 1.6 }),
] as const satisfies readonly MaterialPreset[];

export type MaterialName = (typeof MATERIAL_PRESETS)[number]['id'];
/** Every material id an object can carry. */
export const MATERIALS = MATERIAL_PRESETS.map((p) => p.id) as readonly MaterialName[];
const BY_ID = new Map<string, MaterialPreset>(MATERIAL_PRESETS.map((p) => [p.id, p]));
export const materialPreset = (id: string | undefined | null): MaterialPreset | null => (id ? BY_ID.get(id) ?? null : null);

/** Words people say that are not a preset's own id or label. `default` means "no material: plain colour". */
const ALIASES: Record<string, MaterialName | 'default'> = {
  metallic: 'metal', steel: 'metal', 'stainless': 'metal', 'stainless-steel': 'metal', aluminum: 'brushed-aluminum',
  'polished-metal': 'polished-aluminum', 'brushed-metal': 'brushed-steel', 'matte-black-steel': 'matte-steel',
  wooden: 'wood', oak: 'wood', 'light-wood': 'maple', 'black-plastic': 'black-abs', abs: 'black-abs',
  'transparent-plastic': 'translucent-plastic', acrylic: 'translucent-plastic', 'clear-glass': 'glass',
  frosted: 'frosted-glass', tinted: 'tinted-glass', carbon: 'carbon-fiber', paint: 'glossy-paint', painted: 'matte-paint',
  glowing: 'emissive', glow: 'emissive', porcelain: 'ceramic', masonry: 'brick', rock: 'stone', cloth: 'fabric', textile: 'fabric',
  default: 'default', none: 'default', plain: 'default', 'default-cad-material': 'default', 'default-material': 'default', 'no-material': 'default',
};
for (const p of MATERIAL_PRESETS) ALIASES[p.label.toLowerCase().replace(/\s+/g, '-')] ??= p.id;

/** Canonical key for a spoken or typed material name: "Brushed Aluminium" → "brushed-aluminum". */
const keyOf = (input: string) => input.trim().toLowerCase().replace(/^the\s+/, '').replace(/aluminium/g, 'aluminum').replace(/fibre/g, 'fiber')
  .replace(/\s+(material|finish)$/, '').replace(/[\s_]+/g, '-');

/** A material id for a name in any accepted wording, `'default'` for "no material", or null when unsupported. */
export function parseMaterial(input: string): MaterialName | 'default' | null {
  const k = keyOf(input);
  if (BY_ID.has(k)) return k as MaterialName;
  return ALIASES[k] ?? null;
}

/** Every phrase parseMaterial accepts, longest first — used to build the typed-command grammar. */
export const MATERIAL_PHRASES: string[] = [...new Set([...MATERIALS, ...Object.keys(ALIASES)].flatMap((k) => {
  const words = k.replace(/-/g, ' ');
  return [words, words.replace(/aluminum/g, 'aluminium'), words.replace(/fiber/g, 'fibre')];
}))].sort((a, b) => b.length - a.length);

/** Per-object adjustments on top of the preset (or on top of the plain default look). */
export interface Appearance {
  roughness?: number;
  metalness?: number;
  opacity?: number;
  /** A texture name, or `'none'` to switch off the preset's own texture. */
  texture?: TextureName | 'none';
  /** Texture size multiplier: 2 = twice as large. */
  textureScale?: number;
  /** Texture rotation in degrees. */
  textureRotation?: number;
}

export const APPEARANCE_LIMITS = {
  roughness: [0, 1], metalness: [0, 1], opacity: [0.05, 1], textureScale: [0.1, 20], textureRotation: [0, 360],
} as const satisfies Record<string, readonly [number, number]>;
type NumKey = keyof typeof APPEARANCE_LIMITS;
export const APPEARANCE_NUM_KEYS = Object.keys(APPEARANCE_LIMITS) as NumKey[];

/** The plain look of an object with no material (what VoiceCAD has always drawn). */
export const DEFAULT_LOOK = { roughness: 0.48, metalness: 0.22 } as const;

export interface ResolvedLook {
  preset: MaterialPreset | null;
  label: string;
  color: string;
  roughness: number;
  metalness: number;
  opacity: number;
  transmissive: boolean;
  clearcoat: number;
  clearcoatRoughness: number;
  emissive: number;
  texture: TextureName | null;
  textureScale: number;
  textureRotation: number;
}

type Looked = { color: string; material?: string; appearance?: Appearance };

/**
 * Everything needed to draw an object's surface.
 * The object's colour is the base colour ("red metal stays red"). The one exception: an object that has a material
 * but was never recoloured (still the default colour, no `appearance`) shows the preset's own colour.
 */
export function resolveLook(o: Looked): ResolvedLook {
  const preset = materialPreset(o.material);
  const a = o.appearance;
  const texture = a?.texture === 'none' ? null : a?.texture ?? preset?.texture ?? null;
  return {
    preset,
    label: preset?.label ?? 'Default',
    color: preset && !a && o.color.toLowerCase() === DEFAULT_COLOR ? preset.color : o.color,
    roughness: a?.roughness ?? preset?.roughness ?? DEFAULT_LOOK.roughness,
    metalness: a?.metalness ?? preset?.metalness ?? DEFAULT_LOOK.metalness,
    opacity: a?.opacity ?? preset?.opacity ?? 1,
    transmissive: preset?.transmissive ?? false,
    clearcoat: preset?.clearcoat ?? 0,
    clearcoatRoughness: preset?.clearcoatRoughness ?? 0,
    emissive: preset?.emissive ?? 0,
    texture,
    textureScale: a?.textureScale ?? 1,
    textureRotation: a?.textureRotation ?? 0,
  };
}

/** True when the object has adjustments on top of its preset (so "Reset" has something to do). */
export function isCustomised(o: Looked): boolean {
  const preset = materialPreset(o.material);
  const a = o.appearance;
  if (!a) return false;
  return Object.keys(a).length > 0 || (preset !== null && o.color.toLowerCase() !== preset.color.toLowerCase());
}

/**
 * Validate appearance values. Returns a clean copy, or an error message naming the first bad value.
 * Unknown keys are dropped, so a project file can never smuggle anything else into the scene.
 */
export function cleanAppearance(raw: unknown): Appearance | string {
  if (raw === null || typeof raw !== 'object') return 'Appearance must be a set of values.';
  const r = raw as Record<string, unknown>;
  const out: Appearance = {};
  for (const k of APPEARANCE_NUM_KEYS) {
    const v = r[k];
    if (v === undefined || v === null) continue;
    const [lo, hi] = APPEARANCE_LIMITS[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) return `${labelOf(k)} must be a number.`;
    if (k === 'textureRotation') { out[k] = ((v % 360) + 360) % 360; continue; }
    if (v < lo || v > hi) return `${labelOf(k)} must be between ${lo} and ${hi}.`;
    out[k] = Math.round(v * 1000) / 1000;
  }
  if (r.texture !== undefined && r.texture !== null) {
    const t = String(r.texture).trim().toLowerCase();
    if (t !== 'none' && !(TEXTURES as readonly string[]).includes(t)) return `Unsupported texture "${String(r.texture)}". Choose ${TEXTURES.join(', ')} or none.`;
    out.texture = t as TextureName | 'none';
  }
  return out;
}

const labelOf = (k: NumKey) => ({ roughness: 'Roughness', metalness: 'Metalness', opacity: 'Opacity', textureScale: 'Texture scale', textureRotation: 'Texture rotation' })[k];
