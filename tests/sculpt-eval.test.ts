// The provider comparison's plan and cost estimate, and its picture renderer. No network and nothing paid.
import { describe, expect, it } from 'vitest';
import { MESH_MODELS, SMOKE_IDS, conceptPrompt, planCalls, totalUsd, type PromptCase } from '../scripts/sculpt-eval/config';
import { encodePng, renderViews, stack } from '../scripts/sculpt-eval/render';
import prompts from '../scripts/sculpt-eval/prompts.json';

const cases = prompts as PromptCase[];

describe('comparison plan', () => {
  it('has 24 distinct prompts, with the practice set among them', () => {
    expect(cases).toHaveLength(24);
    expect(new Set(cases.map((c) => c.id)).size).toBe(24);
    for (const id of SMOKE_IDS) expect(cases.some((c) => c.id === id)).toBe(true);
    for (const c of cases) expect(c.prompt.length).toBeLessThanOrEqual(500);
  });
  it('one picture per prompt, and every model once, when a prompt is single-view', () => {
    const calls = planCalls([{ id: 'x', kind: 'k', multiview: false, prompt: 'p' }]);
    expect(calls.map((c) => c.stage)).toEqual(['concept-front', ...MESH_MODELS.map(() => 'mesh')]);
    expect(calls.filter((c) => c.stage === 'mesh').every((c) => c.style === 'single')).toBe(true);
  });
  it('multi-view prompts add three side pictures and one extra run for each model that accepts them', () => {
    const calls = planCalls([{ id: 'x', kind: 'k', multiview: true, prompt: 'p' }]);
    expect(calls.filter((c) => c.stage === 'concept-view').map((c) => c.view)).toEqual(['back', 'left', 'right']);
    const multi = calls.filter((c) => c.style === 'multiview').map((c) => c.modelId);
    expect(multi).toEqual(MESH_MODELS.filter((m) => m.multiview).map((m) => m.id));
    expect(multi).not.toContain('trellis-2');
  });
  it('the estimate is the sum of the listed prices, and filters narrow it', () => {
    const one = planCalls([{ id: 'x', kind: 'k', multiview: false, prompt: 'p' }]);
    expect(totalUsd(one)).toBeCloseTo(0.03 + 0.225 + 0.2 + 0.3 + 0.4, 5);
    const only = planCalls(cases, { models: ['tripo-h3.1'], styles: ['single'] });
    expect(only.filter((c) => c.stage === 'mesh')).toHaveLength(24);
    expect(only.some((c) => c.stage === 'concept-view')).toBe(false);
    expect(totalUsd(planCalls(cases))).toBeLessThan(50); // the full run stays inside the agreed budget
    expect(new Set(planCalls(cases).map((c) => c.key)).size).toBe(planCalls(cases).length);
  });
  it('builds provider inputs with the documented field names', () => {
    const v = { front: 'F', back: 'B', left: 'L', right: 'R' };
    const by = (id: string) => MESH_MODELS.find((m) => m.id === id)!;
    expect(by('hunyuan3d-v3').multiview!.input(v)).toEqual({ input_image_url: 'F', back_image_url: 'B', left_image_url: 'L', right_image_url: 'R', generate_type: 'Geometry' });
    expect(by('tripo-h3.1').multiview!.input(v)).toMatchObject({ image_urls: ['F', 'L', 'B', 'R'], texture: false });
    expect(by('trellis-2').single!.input(v)).toEqual({ image_url: 'F', resolution: '1024' });
    expect(by('rodin').meshUrl({ model_mesh: { url: 'u' } })).toBe('u');
    expect(by('hunyuan3d-v3').meshUrl({ model_urls: { glb: { url: 'g' } } })).toBe('g');
    expect(conceptPrompt('a corgi')).toMatch(/^a corgi\. A single physical object/);
  });
});

describe('picture sheets', () => {
  it('draws four views of a mesh and writes a valid PNG', () => {
    const positions = Float32Array.from([-1, -1, 0, 1, -1, 0, 0, 1, 0]);
    const strip = renderViews({ positions, indices: Uint32Array.from([0, 1, 2]) }, 32);
    expect([strip.width, strip.height]).toEqual([128, 32]);
    // Front view: the triangle covers the middle of the first cell; the far corner stays background.
    const px = (x: number, y: number) => Array.from(strip.rgba.subarray((y * strip.width + x) * 4, (y * strip.width + x) * 4 + 3));
    expect(px(16, 20)[0]).toBeGreaterThan(60);
    expect(px(1, 1)).toEqual([17, 19, 22]);
    // Seen edge-on from the right side the flat triangle disappears.
    expect(px(32 + 16, 20)).toEqual([17, 19, 22]);
    const png = encodePng(stack([strip, strip]));
    expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(png.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([128, 64]);
  });
});
