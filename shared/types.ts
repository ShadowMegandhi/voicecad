// Shared domain types. All lengths are millimetres, all angles are degrees.

import type { Shape } from './shapes';
import type { Appearance, MaterialName } from './materials';
export { MATERIALS } from './materials';
export type { Appearance, MaterialName } from './materials';
export type { Shape } from './shapes';
export { SHAPES } from './shapes';

export type DimKey = 'width' | 'height' | 'depth' | 'diameter';
export type Axis = 'x' | 'y' | 'z';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Parametric dimensions (mm). Box: width/height/depth. Cylinder: diameter/height. Sphere: diameter. Monkey: height. */
export type Dimensions = Partial<Record<DimKey, number>>;

/** A round through-hole. `axis` is the object's local axis the hole runs along. */
export interface Hole {
  diameter: number;
  axis: Axis;
  /** Hole centre relative to the object's centre, local mm. The component along `axis` is always 0. */
  offset: Vec3;
}

export interface CadObject {
  id: string;
  name: string;
  shape: Shape;
  dimensions: Dimensions;
  /** Geometric centre of the object, mm. */
  position: Vec3;
  /** Euler rotation XYZ, degrees. */
  rotation: Vec3;
  /** #rrggbb */
  color: string;
  /** Through-holes, all along the same local axis. */
  holes: Hole[];
  /** Name of the multi-part design this object belongs to (e.g. "desk"), if any. */
  group?: string;
  /** For an imported model (shape "import"): id of its mesh, stored beside the project. */
  meshId?: string;
  /** Only on a PROPOSED blended model: ids of the parts it replaces when confirmed. Never on committed objects. */
  replaces?: string[];
  /** Surface material preset (see shared/materials.ts). Missing = the plain default look in `color`. */
  material?: MaterialName;
  /**
   * Adjustments on top of the preset: roughness, metalness, opacity, texture. Purely visual.
   * When present (even empty), `color` is the surface's base colour; older objects without it show the preset's colour.
   */
  appearance?: Appearance;
  /** Rounded edges: bevel width in mm, built by Blender's Bevel modifier. 0 / missing = sharp. */
  bevel?: number;
  /** Smoothing: Blender Subdivision Surface levels 0–3. 0 / missing = off. */
  smooth?: number;
}

export const MAX_BEVEL_MM = 50;
export const MAX_SMOOTH = 3;

/** File formats Blender exports for the user ("Export → … via Blender"). */
export const BLENDER_EXPORT_FORMATS = ['glb', 'fbx', 'obj'] as const;
export type BlenderExportFormat = (typeof BLENDER_EXPORT_FORMATS)[number];

export interface BlendJob {
  id: string;
  /** Name shown to the user (the design or object being blended). */
  target: string;
  objectIds: string[];
  /** 0.5 (coarser, smoother) … 2 (finer). */
  detail: number;
  status: 'waiting' | 'failed';
  message?: string;
  requestedAt: number;
}

export interface ExportJob {
  id: string;
  format: BlenderExportFormat;
  status: 'waiting' | 'ready' | 'failed';
  requestedAt: number;
  /** Failure reason, or a short note. */
  message?: string;
  /** File size in bytes once ready. */
  size?: number;
}

export type OperationKind = 'create' | 'modify' | 'move' | 'rotate' | 'delete' | 'reset';

/** Where a command came from. "mcp" = a genuine MCP tool call (VoiceOS). */
export type CommandSource = 'mcp' | 'text' | 'manual';

export interface Change {
  label: string;
  from: string | null;
  to: string | null;
}

export interface PendingOperation {
  id: string;
  kind: OperationKind;
  /** Scene revision this proposal was computed against. */
  baseRevision: number;
  source: CommandSource;
  /** Exact text the user typed (text source only). */
  typedText?: string;
  /** Wording relayed by the voice agent. Not a verified verbatim transcript. */
  relayedText?: string;
  /** Deterministic description generated from the structured command. */
  interpreted: string;
  action: string;
  targetId: string | null;
  targetName: string;
  before: CadObject | null;
  after: CadObject | null;
  /** Multi-object operations (a design made of parts, or a whole group moved/deleted). */
  items?: { before: CadObject | null; after: CadObject | null }[];
  changes: Change[];
  warnings: string[];
  createdAt: number;
}

export interface HistoryEntry {
  id: number;
  at: number;
  source: CommandSource;
  text: string;
  status: 'pending' | 'committed' | 'cancelled' | 'replaced' | 'rejected' | 'info';
  detail?: string;
}

export interface BlenderStatus {
  /** True while the VoiceCAD Blender add-on is polling this backend. */
  connected: boolean;
  version: string | null;
  lastSeenAt: number | null;
  /** Scene revision Blender last reported as applied. */
  appliedRevision: number | null;
}

export interface McpStatus {
  /** True while a VoiceCAD MCP server process is alive and heart-beating. */
  processAlive: boolean;
  clientName: string | null;
  lastHeartbeatAt: number | null;
  lastToolAt: number | null;
  lastTool: string | null;
  toolCalls: number;
}

export interface SceneState {
  revision: number;
  objects: CadObject[];
  selectedId: string | null;
  /** Every selected object id; always contains `selectedId` (the most recent one) when that is set. */
  selectedIds: string[];
  pending: PendingOperation | null;
  precisionMode: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  history: HistoryEntry[];
  mcp: McpStatus;
  blender: BlenderStatus;
  /** Optional Claude-powered designer. `enabled` is true only when an API key is configured. */
  ai: { enabled: boolean; model: string | null; busy: boolean };
  /** Project name shown on the home page and in the header. */
  projectName: string;
  /** Object id → mesh key, for objects whose finished mesh Blender has computed and uploaded. */
  blenderMeshes: Record<string, string>;
  /** Recent "export via Blender" jobs, newest last. */
  exports: ExportJob[];
  /** "Blend into one smooth mesh" jobs Blender is working on or has failed. */
  blends: BlendJob[];
  /** Reference picture attached to the project; the AI designer sees it with every design request. */
  reference: ReferenceInfo | null;
}

export interface ReferenceInfo {
  name: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
  width: number;
  height: number;
  /** epoch ms; also used to cache-bust the thumbnail */
  addedAt: number;
}

/** Structured commands — the single validated pipeline for voice, text and manual input. */
export interface LengthInput {
  width?: number;
  height?: number;
  depth?: number;
  diameter?: number;
  radius?: number;
  unit?: string;
}

/** One part of a multi-part design. Position is the part's centre; y omitted = rests on the ground. */
export type PartInput = LengthInput & {
  name: string;
  shape: string;
  x?: number;
  y?: number;
  z?: number;
  rotation?: Partial<Vec3>;
  color?: string;
  /** Optional surface material for this part (plastic, metal, wood, glass, rubber, concrete). */
  material?: string;
};

export type Command =
  | ({ type: 'create'; shape: string; name?: string; position?: Partial<Vec3>; color?: string; meshId?: string; replaces?: string[] } & LengthInput)
  | ({ type: 'modify'; target?: string } & LengthInput)
  | { type: 'move'; target?: string; x?: number; y?: number; z?: number; relative?: boolean; unit?: string }
  | { type: 'rotate'; target?: string; axis: string; angle: number; relative?: boolean }
  | { type: 'place_on_top'; target?: string; base: string }
  | ({ type: 'table'; kind?: string; name?: string; top_thickness?: number; leg_thickness?: number; assumptions?: string[] } & LengthInput)
  | { type: 'assembly'; name: string; unit?: string; parts: PartInput[]; overall?: { width?: number; height?: number; depth?: number }; assumptions?: string[] }
  | { type: 'hole'; target?: string; diameter?: number; radius?: number; unit?: string; axis?: string; x?: number; y?: number; z?: number }
  | { type: 'remove_holes'; target?: string }
  /** `targets` copies several objects (e.g. the selection) as one proposal. */
  | { type: 'duplicate'; target?: string; name?: string; targets?: string[] }
  /** `targets` deletes several objects (or designs) as one proposal, e.g. a box selection. */
  | { type: 'delete'; target?: string; targets?: string[] }
  /** Resize an object or a whole design uniformly: by `factor`, or to ONE stated overall size. */
  | { type: 'scale'; target?: string; factor?: number; width?: number; height?: number; depth?: number; unit?: string; assumed?: string }
  /**
   * A drawn line or path on the ground plane: points in order, one line width and height for all segments.
   * It is built as ordinary parts (a box per segment, a round joint at each corner) grouped as one design.
   */
  | { type: 'path'; name?: string; points: { x: number; z: number }[]; width?: number; height?: number; closed?: boolean; unit?: string }
  | { type: 'reset' }
  /** `targets` recolours several objects (or whole designs) in one undoable step. */
  | { type: 'color'; target?: string; targets?: string[]; color: string }
  /**
   * Appearance; applied immediately (undoable), like colour, because it never changes geometry.
   * `material` picks a preset ("default" removes it); the other fields adjust the surface and may be sent alone.
   * `target` may be a design name (all its parts); `targets` lists several; with neither, the selection is used.
   */
  | {
    type: 'material'; target?: string; targets?: string[]; material?: string; color?: string;
    roughness?: number; metalness?: number; opacity?: number; texture?: string; textureScale?: number; textureRotation?: number;
    /** Drop every adjustment and return to the preset as it comes. */
    reset?: boolean;
  }
  /** Rounded edges and/or smoothing. Changes the shape, so it is proposed and needs confirmation. */
  | { type: 'finish'; target?: string; bevel?: number; smooth?: number; unit?: string }
  | { type: 'rename'; target?: string; name: string }
  /** `add` toggles the object in the current selection instead of replacing it. A design name selects all its parts. */
  | { type: 'select'; target: string | null; add?: boolean; targets?: string[] }
  /** Put objects (default: the current selection) into a named group. Nothing moves. */
  | { type: 'group'; name?: string; targets?: string[] }
  /** Dissolve a group by name, or take one object out of its group. Nothing moves. */
  | { type: 'ungroup'; target?: string };

export interface CommandMeta {
  source: CommandSource;
  typedText?: string;
  relayedText?: string;
}

export interface CommandResult {
  ok: boolean;
  /** 'pending' = awaiting confirmation; 'committed' = applied; 'none' = nothing changed. */
  outcome: 'pending' | 'committed' | 'none';
  message: string;
  operation?: PendingOperation;
  state: SceneState;
}
