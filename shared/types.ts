// Shared domain types. All lengths are millimetres, all angles are degrees.

export type Shape = 'box' | 'cylinder' | 'sphere';
export const SHAPES: readonly Shape[] = ['box', 'cylinder', 'sphere'];

export type DimKey = 'width' | 'height' | 'depth' | 'diameter';
export type Axis = 'x' | 'y' | 'z';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Parametric dimensions (mm). Box: width/height/depth. Cylinder: diameter/height. Sphere: diameter. */
export type Dimensions = Partial<Record<DimKey, number>>;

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
  pending: PendingOperation | null;
  precisionMode: boolean;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  history: HistoryEntry[];
  mcp: McpStatus;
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

export type Command =
  | ({ type: 'create'; shape: string; name?: string; position?: Partial<Vec3>; color?: string } & LengthInput)
  | ({ type: 'modify'; target?: string } & LengthInput)
  | { type: 'move'; target?: string; x?: number; y?: number; z?: number; relative?: boolean; unit?: string }
  | { type: 'rotate'; target?: string; axis: string; angle: number; relative?: boolean }
  | { type: 'place_on_top'; target?: string; base: string }
  | { type: 'duplicate'; target?: string; name?: string }
  | { type: 'delete'; target?: string }
  | { type: 'reset' }
  | { type: 'color'; target?: string; color: string }
  | { type: 'rename'; target?: string; name: string }
  | { type: 'select'; target: string | null };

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
