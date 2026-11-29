// What the comparison runs and what it is expected to cost. Endpoint ids, input fields, output paths and prices
// were read from each model's page on fal.ai on 2026-11-29; prices are list prices and can change, so the
// dry run prints them and nothing is spent until the owner has seen that total.

export interface PromptCase { id: string; kind: string; multiview: boolean; prompt: string }
export type View = 'front' | 'back' | 'left' | 'right';
export type Views = Partial<Record<View, string>> & { front: string };
export type Style = 'single' | 'multiview';

export interface MeshModel {
  id: string;
  label: string;
  /** fal endpoint for one front picture, and its estimated price in dollars. */
  single?: { endpoint: string; usd: number; input: (v: Views) => Record<string, unknown> };
  /** fal endpoint for front + back + left + right pictures. */
  multiview?: { endpoint: string; usd: number; input: (v: Views) => Record<string, unknown> };
  /** Where the GLB link sits in the result. */
  meshUrl: (result: Record<string, any>) => string | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export const MESH_MODELS: MeshModel[] = [
  {
    id: 'hunyuan3d-v3', label: 'Hunyuan3D v3 (geometry)',
    // Geometry = untextured white model, $0.225; multi-view input adds $0.15. Face count left at its default (custom adds $0.15).
    single: { endpoint: 'fal-ai/hunyuan3d-v3/image-to-3d', usd: 0.225, input: (v) => ({ input_image_url: v.front, generate_type: 'Geometry' }) },
    multiview: {
      endpoint: 'fal-ai/hunyuan3d-v3/image-to-3d', usd: 0.375,
      input: (v) => ({ input_image_url: v.front, back_image_url: v.back, left_image_url: v.left, right_image_url: v.right, generate_type: 'Geometry' }),
    },
    meshUrl: (r) => r.model_glb?.url ?? r.model_urls?.glb?.url,
  },
  {
    id: 'tripo-h3.1', label: 'Tripo H3.1 (no texture)',
    single: { endpoint: 'tripo3d/h3.1/image-to-3d', usd: 0.2, input: (v) => ({ image_url: v.front, texture: false, pbr: false }) },
    // Order required by the endpoint: front, left, back, right.
    multiview: { endpoint: 'tripo3d/h3.1/multiview-to-3d', usd: 0.2, input: (v) => ({ image_urls: [v.front, v.left, v.back, v.right], texture: false, pbr: false }) },
    meshUrl: (r) => r.model_mesh?.url ?? r.model_urls?.glb?.url,
  },
  {
    id: 'trellis-2', label: 'TRELLIS.2 (1024)',
    single: { endpoint: 'fal-ai/trellis-2', usd: 0.3, input: (v) => ({ image_url: v.front, resolution: '1024' }) },
    meshUrl: (r) => r.model_glb?.url,
  },
  {
    id: 'rodin', label: 'Hyper3D Rodin (medium)',
    single: { endpoint: 'fal-ai/hyper3d/rodin', usd: 0.4, input: (v) => ({ input_image_urls: [v.front], geometry_file_format: 'glb', material: 'Shaded', quality: 'medium' }) },
    multiview: {
      endpoint: 'fal-ai/hyper3d/rodin', usd: 0.4,
      input: (v) => ({ input_image_urls: [v.front, v.back, v.left, v.right], condition_mode: 'concat', geometry_file_format: 'glb', material: 'Shaded', quality: 'medium' }),
    },
    meshUrl: (r) => r.model_mesh?.url,
  },
];

/** The picture stage. One front view per prompt; three more views only for prompts marked multiview. */
export const CONCEPT = {
  front: {
    endpoint: 'fal-ai/flux-2-pro', usd: 0.03,
    input: (prompt: string) => ({ prompt, image_size: 'square_hd', output_format: 'jpeg' }),
  },
  view: {
    endpoint: 'fal-ai/nano-banana-2/edit', usd: 0.08,
    input: (frontUrl: string, view: Exclude<View, 'front'>) => ({
      prompt: `Show the exact same object from the ${view === 'back' ? 'back' : `${view} side`}, as if the camera moved around it. Same object, same style, same proportions, same plain light grey background, whole object in frame, no text.`,
      image_urls: [frontUrl], aspect_ratio: '1:1', resolution: '1K', num_images: 1,
    }),
  },
  imageUrl: (r: Record<string, any>): string | undefined => r.images?.[0]?.url, // eslint-disable-line @typescript-eslint/no-explicit-any
};

/** Turns a user-style request into an "object, not scene" picture prompt (the advice print-first tools give). */
export const conceptPrompt = (prompt: string) =>
  `${prompt}. A single physical object, centred, the whole object in frame, three-quarter front view from slightly above. `
  + 'Plain light grey studio background, soft even lighting, matte clay-like surface, no text, no scenery, no cast shadows on the background.';

export interface Call { key: string; promptId: string; stage: 'concept-front' | 'concept-view' | 'mesh'; view?: View; modelId?: string; style?: Style; endpoint: string; usd: number }

/** Every paid call the comparison would make, in the order it makes them. */
export function planCalls(prompts: PromptCase[], opts: { models?: string[]; styles?: Style[] } = {}): Call[] {
  const models = MESH_MODELS.filter((m) => !opts.models?.length || opts.models.includes(m.id));
  const styles = opts.styles?.length ? opts.styles : (['single', 'multiview'] as Style[]);
  const calls: Call[] = [];
  for (const p of prompts) {
    calls.push({ key: `${p.id}/concept/front`, promptId: p.id, stage: 'concept-front', view: 'front', endpoint: CONCEPT.front.endpoint, usd: CONCEPT.front.usd });
    const multi = p.multiview && styles.includes('multiview') && models.some((m) => m.multiview);
    if (multi) for (const view of ['back', 'left', 'right'] as const) {
      calls.push({ key: `${p.id}/concept/${view}`, promptId: p.id, stage: 'concept-view', view, endpoint: CONCEPT.view.endpoint, usd: CONCEPT.view.usd });
    }
    for (const m of models) {
      if (styles.includes('single') && m.single) calls.push({ key: `${p.id}/${m.id}/single`, promptId: p.id, stage: 'mesh', modelId: m.id, style: 'single', endpoint: m.single.endpoint, usd: m.single.usd });
      if (multi && m.multiview) calls.push({ key: `${p.id}/${m.id}/multiview`, promptId: p.id, stage: 'mesh', modelId: m.id, style: 'multiview', endpoint: m.multiview.endpoint, usd: m.multiview.usd });
    }
  }
  return calls;
}

export const totalUsd = (calls: Call[]) => Math.round(calls.reduce((sum, c) => sum + c.usd, 0) * 1000) / 1000;

/** The six-prompt practice pass: two of each main kind, one front picture each, every model once. */
export const SMOKE_IDS = ['phone-stand', 'skull-planter', 'corgi', 'dragon', 'go-kart', 'treasure-chest'];
