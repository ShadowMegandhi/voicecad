// Professional interactions: box selection maths, keyboard-shortcut rules, the Delete-key selection race,
// multi-object delete / duplicate / select-all, and the material system (presets, adjustments, textures,
// multi-selection, groups, undo, project files, typed commands, the Blender payload).
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { SceneStore } from '../server/store';
import { parseCommand } from '../server/parser';

const parseText = (text: string) => parseCommand(text, null);
import { MATERIAL_PRESETS, TEXTURES, cleanAppearance, isCustomised, parseMaterial, resolveLook } from '../shared/materials';
import type { CadObject, Command, CommandMeta } from '../shared/types';
import { boxSelect, convexHull, hullTouchesRect, modeOf, rectOf, screenFootprint } from '../src/boxSelect';
import { selectionTracker } from '../src/selectionSync';
import { isTyping, inControl, keyLabel, shortcutGroups } from '../src/shortcuts';

const M: CommandMeta = { source: 'manual' };
const run = (s: SceneStore, c: Command) => {
  const r = s.execute(c, M);
  return r.outcome === 'pending' ? s.confirm(M) : r;
};
const named = (s: SceneStore, name: string) => s.getState().objects.find((o) => o.name === name) as CadObject;
const ids = (s: SceneStore, ...names: string[]) => names.map((n) => named(s, n).id);

/** a, b, c in a row along X (10 mm cubes at x = 0, 50, 100), plus a ball at x = -50. */
function scene() {
  const s = new SceneStore();
  run(s, { type: 'create', shape: 'box', name: 'a', width: 10, height: 10, depth: 10 });
  run(s, { type: 'create', shape: 'box', name: 'b', width: 10, height: 10, depth: 10, position: { x: 50, y: 5, z: 0 } });
  run(s, { type: 'create', shape: 'box', name: 'c', width: 10, height: 10, depth: 10, position: { x: 100, y: 5, z: 0 } });
  run(s, { type: 'create', shape: 'sphere', name: 'ball', diameter: 20, position: { x: -50, y: 10, z: 0 } });
  s.execute({ type: 'select', target: null }, M);
  return s;
}

function camera(x: number, y: number, z: number, aspect = 1) {
  const cam = new THREE.PerspectiveCamera(38, aspect, 1, 5000);
  cam.position.set(x, y, z);
  cam.lookAt(50, 5, 0);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}
/** Screen rectangle hugging one object, grown by `pad` pixels. */
function around(o: CadObject, cam: THREE.Camera, w: number, h: number, pad: number) {
  const { hull } = screenFootprint(o, cam, w, h)!;
  const xs = hull.map((p) => p[0]), ys = hull.map((p) => p[1]);
  return rectOf(Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad);
}

describe('box selection in screen space', () => {
  const W = 800, H = 800;
  it('a left-to-right box selects only what is fully inside; right-to-left selects what it touches', () => {
    const s = scene();
    const objects = s.getState().objects;
    const cam = camera(50, 5, 400);
    const rb = around(named(s, 'b'), cam, W, H, 3);
    expect(boxSelect(objects, cam, W, H, rb, 'window')).toEqual(ids(s, 'b'));
    // Half of b: nothing is fully inside, but the crossing box still touches it.
    const half = { ...rb, x1: (rb.x0 + rb.x1) / 2 };
    expect(boxSelect(objects, cam, W, H, half, 'window')).toEqual([]);
    expect(boxSelect(objects, cam, W, H, half, 'crossing')).toEqual(ids(s, 'b'));
    expect(modeOf(10, 200)).toBe('window');
    expect(modeOf(200, 10)).toBe('crossing');
  });
  it('objects outside the box stay unselected, and everything is selected by a box over the whole view', () => {
    const s = scene();
    const objects = s.getState().objects;
    const cam = camera(50, 5, 400);
    expect(boxSelect(objects, cam, W, H, around(named(s, 'c'), cam, W, H, 2), 'crossing')).toEqual(ids(s, 'c'));
    expect(boxSelect(objects, cam, W, H, rectOf(0, 0, W, H), 'window')).toHaveLength(4);
    expect(boxSelect(objects, cam, W, H, rectOf(0, 0, 5, 5), 'crossing')).toEqual([]);
  });
  it('follows the camera: after orbiting and zooming the same object is found at its new place on screen', () => {
    const s = scene();
    const objects = s.getState().objects;
    const front = camera(50, 5, 400), orbited = camera(-250, 180, 260), zoomed = camera(50, 5, 150);
    for (const cam of [front, orbited, zoomed]) {
      expect(boxSelect(objects, cam, W, H, around(named(s, 'a'), cam, W, H, 2), 'window')).toContain(named(s, 'a').id);
    }
    // The rectangle that framed "a" from the front no longer frames it once the camera has moved in.
    expect(boxSelect(objects, zoomed, W, H, around(named(s, 'a'), front, W, H, 2), 'window')).not.toContain(named(s, 'a').id);
  });
  it('uses the viewport size it is given, so a resized viewport still selects the right object', () => {
    const s = scene();
    const objects = s.getState().objects;
    const wide = camera(50, 5, 400, 2);
    expect(boxSelect(objects, wide, 1600, 800, around(named(s, 'b'), wide, 1600, 800, 2), 'window')).toEqual(ids(s, 'b'));
    const centre = screenFootprint(named(s, 'b'), wide, 1600, 800)!.hull[0];
    expect(centre[0]).toBeGreaterThan(700);
    expect(centre[0]).toBeLessThan(900);
  });
  it('respects an object\'s own rotation', () => {
    const s = scene();
    run(s, { type: 'create', shape: 'box', name: 'bar', width: 200, height: 4, depth: 4, position: { x: 50, y: 60, z: 0 } });
    const cam = camera(50, 5, 400);
    const flat = screenFootprint(named(s, 'bar'), cam, W, H)!.hull;
    run(s, { type: 'rotate', target: 'bar', axis: 'z', angle: 90, relative: false });
    const upright = screenFootprint(named(s, 'bar'), cam, W, H)!.hull;
    const span = (hull: [number, number][], k: 0 | 1) => Math.max(...hull.map((p) => p[k])) - Math.min(...hull.map((p) => p[k]));
    expect(span(flat, 0)).toBeGreaterThan(span(flat, 1) * 10);
    expect(span(upright, 1)).toBeGreaterThan(span(upright, 0) * 10);
  });
  it('a ball counts as fully inside a box that hugs the ball, not its bounding cube', () => {
    const s = scene();
    const cam = camera(-50, 10, 300);
    const ball = named(s, 'ball');
    const { hull } = screenFootprint(ball, cam, W, H)!;
    const radius = (Math.max(...hull.map((p) => p[0])) - Math.min(...hull.map((p) => p[0]))) / 2;
    const cube = screenFootprint({ ...ball, shape: 'box', dimensions: { width: 20, height: 20, depth: 20 } }, cam, W, H)!.hull;
    expect(radius).toBeLessThan((Math.max(...cube.map((p) => p[0])) - Math.min(...cube.map((p) => p[0]))) / 2);
    expect(boxSelect([ball], cam, W, H, around(ball, cam, W, H, 1), 'window')).toEqual([ball.id]);
  });
  it('never selects what is behind the camera, and a partly-behind object is never "fully inside"', () => {
    const s = scene();
    const behind = camera(50, 5, -400);
    behind.lookAt(50, 5, -1000);
    behind.updateMatrixWorld();
    expect(boxSelect(s.getState().objects, behind, W, H, rectOf(0, 0, W, H), 'crossing')).toEqual([]);
    const inside = new THREE.PerspectiveCamera(38, 1, 1, 5000);
    inside.position.set(0, 5, 2);
    inside.lookAt(0, 5, -100);
    inside.updateMatrixWorld();
    const fp = screenFootprint(named(s, 'a'), inside, W, H)!;
    expect(fp.clipped).toBe(true);
    expect(boxSelect([named(s, 'a')], inside, W, H, rectOf(-1e6, -1e6, 1e6, 1e6), 'window')).toEqual([]);
  });
  it('hull helpers: a diamond only touches a rectangle it really overlaps', () => {
    const diamond = convexHull([[50, 0], [100, 50], [50, 100], [0, 50], [50, 50]]);
    expect(diamond).toHaveLength(4);
    expect(hullTouchesRect(diamond, rectOf(40, 40, 60, 60))).toBe(true);
    // Inside the diamond's bounding box, but in the empty corner beside it.
    expect(hullTouchesRect(diamond, rectOf(0, 0, 12, 12))).toBe(false);
    expect(hullTouchesRect(diamond, rectOf(200, 200, 300, 300))).toBe(false);
  });
});

describe('keyboard shortcut rules', () => {
  it('modelling shortcuts never fire while typing text', () => {
    for (const el of [{ tagName: 'INPUT', type: 'text' }, { tagName: 'INPUT' }, { tagName: 'input', type: 'number' }, { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' }, { tagName: 'DIV', isContentEditable: true }, { tagName: 'INPUT', type: 'search' }]) {
      expect(isTyping(el)).toBe(true);
    }
  });
  it('but they do fire from the viewport, buttons, sliders and colour pickers', () => {
    for (const el of [null, { tagName: 'BODY' }, { tagName: 'CANVAS' }, { tagName: 'BUTTON' }, { tagName: 'INPUT', type: 'range' }, { tagName: 'INPUT', type: 'color' }]) {
      expect(isTyping(el)).toBe(false);
    }
    // Home already means "minimum" on a slider, so the fit-scene shortcut leaves every form control alone.
    expect(inControl({ tagName: 'INPUT', type: 'range' })).toBe(true);
    expect(inControl({ tagName: 'CANVAS' })).toBe(false);
  });
  it('shows the right modifier for the platform', () => {
    expect(keyLabel('mod+g', true)).toBe('⌘G');
    expect(keyLabel('mod+shift+g', true)).toBe('⇧⌘G');
    expect(keyLabel('delete', true)).toBe('⌫');
    expect(keyLabel('mod+g', false)).toBe('Ctrl+G');
    expect(keyLabel('mod+shift+z', false)).toBe('Ctrl+Shift+Z');
    expect(keyLabel('delete', false)).toBe('Del');
    const all = (mac: boolean) => shortcutGroups(mac).flatMap((g) => g.items.flatMap((i) => i.keys)).join(' ');
    expect(all(true)).toContain('⌘');
    expect(all(true)).not.toContain('Ctrl');
    expect(all(false)).toContain('Ctrl+A');
    expect(all(false)).not.toContain('⌘');
    expect(all(false)).toContain('Hold Z');
  });
});

describe('Delete right after a click (selection still on its way to the backend)', () => {
  it('waits for the outstanding selection and uses the state it returns', async () => {
    const t = selectionTracker<{ state?: string }, string>();
    expect(await t.settled()).toBeNull(); // nothing outstanding: the caller's own state is current
    let finish!: (r: { state: string }) => void;
    void t.track(new Promise<{ state: string }>((res) => { finish = res; }));
    let got: string | null | undefined;
    const waiting = t.settled().then((s) => { got = s; });
    await Promise.resolve();
    expect(got).toBeUndefined(); // still waiting for the click's round trip
    finish({ state: 'ball selected' });
    await waiting;
    expect(got).toBe('ball selected');
    expect(await t.settled()).toBeNull();
  });
  it('follows the latest of several quick selections, and survives a failed request', async () => {
    const t = selectionTracker<{ state?: string }, string>();
    let first!: (r: { state: string }) => void;
    void t.track(new Promise<{ state: string }>((res) => { first = res; }));
    const waiting = t.settled();
    let second!: (r: { state: string }) => void;
    void t.track(new Promise<{ state: string }>((res) => { second = res; }));
    first({ state: 'one' });
    await Promise.resolve();
    second({ state: 'two' });
    expect(await waiting).toBe('two');
    t.track(Promise.reject(new Error('offline'))).catch(() => {});
    expect(await t.settled()).toBeNull();
  });
});

describe('selection commands', () => {
  it('"select all" selects every object, unless an object is really called that', () => {
    const s = scene();
    expect(s.execute({ type: 'select', target: 'all' }, M).message).toMatch(/all 4 objects/);
    expect(s.getState().selectedIds).toHaveLength(4);
    expect(parseText('select all objects')).toMatchObject({ kind: 'command', command: { type: 'select', target: 'all objects' } });
    s.execute({ type: 'select', target: 'all objects' }, M);
    expect(s.getState().selectedIds).toHaveLength(4);
  });
  it('deleting with nothing named deletes the whole multi-selection as ONE proposal, and names the groups it cuts into', () => {
    const s = scene();
    run(s, { type: 'group', name: 'pair', targets: ['a', 'b'] });
    s.execute({ type: 'select', target: null, targets: ids(s, 'b', 'c') }, M);
    const r = s.execute({ type: 'delete' }, M);
    expect(r).toMatchObject({ ok: true, outcome: 'pending' });
    expect(r.operation!.items).toHaveLength(2);
    expect(r.operation!.changes.map((c) => c.label)).toEqual(['Objects', 'Groups affected']);
    expect(r.operation!.changes[1].from).toBe('pair (1 of 2 parts)');
    expect(s.getState().objects).toHaveLength(4); // nothing removed yet
    s.confirm(M);
    expect(s.getState().objects.map((o) => o.name)).toEqual(['a', 'ball']);
    expect(s.getState().selectedIds).toEqual([]); // no stale selection
    s.undo(M);
    expect(s.getState().objects).toHaveLength(4);
    s.redo(M);
    expect(s.getState().objects).toHaveLength(2);
  });
  it('a selection that is exactly one whole group is proposed as deleting that design', () => {
    const s = scene();
    run(s, { type: 'group', name: 'pair', targets: ['a', 'b'] });
    s.execute({ type: 'select', target: 'pair' }, M);
    const r = s.execute({ type: 'delete', targets: ids(s, 'a', 'b') }, M);
    expect(r.operation!.interpreted).toBe('Delete "pair" (2 parts)');
    s.cancel(M);
    expect(s.getState().objects).toHaveLength(4);
  });
  it('deletion needs confirmation in Rapid Mode too, and the next edit works straight after', () => {
    const s = scene();
    s.setPrecisionMode(false);
    s.execute({ type: 'select', target: null, targets: ids(s, 'a', 'b') }, M);
    expect(s.execute({ type: 'delete' }, M).outcome).toBe('pending');
    s.confirm(M);
    expect(s.getState().objects.map((o) => o.name)).toEqual(['c', 'ball']);
    expect(s.execute({ type: 'modify', target: 'c', width: 30 }, M)).toMatchObject({ ok: true, outcome: 'committed' });
    expect(named(s, 'c').dimensions.width).toBe(30);
  });
  it('duplicates a multi-selection as one proposal, keeping each copy\'s material', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'walnut' });
    s.execute({ type: 'select', target: null, targets: ids(s, 'a', 'ball') }, M);
    const r = s.execute({ type: 'duplicate' }, M);
    expect(r.operation!.items).toHaveLength(2);
    s.confirm(M);
    expect(named(s, 'a copy')).toMatchObject({ material: 'walnut', color: named(s, 'a').color, dimensions: { width: 10 } });
    expect(named(s, 'ball copy').shape).toBe('sphere');
    expect(new Set(s.getState().objects.map((o) => o.id)).size).toBe(6);
  });
});

describe('materials', () => {
  it('every preset is distinct, valid and resolvable', () => {
    const looks = MATERIAL_PRESETS.map((p) => JSON.stringify([p.color, p.roughness, p.metalness, p.opacity ?? 1, p.texture ?? '', p.clearcoat ?? 0, p.emissive ?? 0]));
    expect(new Set(looks).size).toBe(MATERIAL_PRESETS.length);
    expect(new Set(MATERIAL_PRESETS.map((p) => p.id)).size).toBe(MATERIAL_PRESETS.length);
    for (const p of MATERIAL_PRESETS) {
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/);
      expect(parseMaterial(p.label)).toBe(p.id);
      if (p.texture) expect(TEXTURES).toContain(p.texture);
    }
  });
  it('understands the ways people name materials', () => {
    expect(parseMaterial('Brushed Aluminium')).toBe('brushed-aluminum');
    expect(parseMaterial('stainless steel')).toBe('metal');
    expect(parseMaterial('carbon fibre')).toBe('carbon-fiber');
    expect(parseMaterial('the walnut finish')).toBe('walnut');
    expect(parseMaterial('default material')).toBe('default');
    expect(parseMaterial('cheese')).toBeNull();
  });
  it('applying a preset gives the object its colour and look; geometry is untouched', () => {
    const s = scene();
    const before = named(s, 'a');
    const r = s.execute({ type: 'material', target: 'a', material: 'Brushed Aluminum' }, M);
    expect(r).toMatchObject({ ok: true, outcome: 'committed' });
    const a = named(s, 'a');
    expect(a).toMatchObject({ material: 'brushed-aluminum', color: '#cdd1d6', appearance: {} });
    expect(resolveLook(a)).toMatchObject({ metalness: 1, texture: 'brushed', label: 'Brushed aluminum' });
    expect([a.dimensions, a.position, a.rotation, a.holes]).toEqual([before.dimensions, before.position, before.rotation, before.holes]);
  });
  it('adjusting a preset keeps it and records only the adjustment; reset and undo both work', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'copper' });
    run(s, { type: 'material', target: 'a', roughness: 0.6, color: '#aa5522' });
    expect(named(s, 'a')).toMatchObject({ material: 'copper', color: '#aa5522', appearance: { roughness: 0.6 } });
    expect(resolveLook(named(s, 'a'))).toMatchObject({ roughness: 0.6, metalness: 1, color: '#aa5522' });
    expect(isCustomised(named(s, 'a'))).toBe(true);
    s.undo(M);
    expect(named(s, 'a')).toMatchObject({ material: 'copper', color: '#c8754a', appearance: {} });
    s.redo(M);
    run(s, { type: 'material', target: 'a', reset: true });
    expect(named(s, 'a')).toMatchObject({ material: 'copper', color: '#c8754a', appearance: {} });
    expect(isCustomised(named(s, 'a'))).toBe(false);
  });
  it('rejects values that would not render, and changes nothing', () => {
    const s = scene();
    const rev = s.getState().revision;
    for (const bad of [{ roughness: 2 }, { metalness: -0.1 }, { opacity: 0 }, { texture: 'lava' }, { textureScale: 500 }, { color: 'blurple' }, {}]) {
      expect(s.execute({ type: 'material', target: 'a', ...bad }, M).ok).toBe(false);
    }
    expect(s.getState().revision).toBe(rev);
    expect(cleanAppearance({ roughness: 0.25, evil: '<script>', textureRotation: 450 })).toEqual({ roughness: 0.25, textureRotation: 90 });
  });
  it('textures can be switched, scaled, rotated and turned off', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'walnut' });
    expect(resolveLook(named(s, 'a')).texture).toBe('wood');
    run(s, { type: 'material', target: 'a', texture: 'checker', textureScale: 2, textureRotation: 45 });
    expect(resolveLook(named(s, 'a'))).toMatchObject({ texture: 'checker', textureScale: 2, textureRotation: 45 });
    run(s, { type: 'material', target: 'a', texture: 'none' });
    expect(resolveLook(named(s, 'a')).texture).toBeNull();
  });
  it('applies to the whole selection in one undo step when nothing is named', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'copper' });
    s.execute({ type: 'select', target: null, targets: ids(s, 'a', 'b', 'c') }, M);
    expect(s.execute({ type: 'material', material: 'stainless steel' }, M).message).toMatch(/3 objects to Stainless steel/);
    expect(['a', 'b', 'c'].map((n) => named(s, n).material)).toEqual(['metal', 'metal', 'metal']);
    expect(named(s, 'ball').material).toBeUndefined();
    s.undo(M);
    expect(['a', 'b', 'c'].map((n) => named(s, n).material)).toEqual(['copper', undefined, undefined]);
  });
  it('a design name applies to every part, and parts stay individually editable afterwards', () => {
    const s = scene();
    run(s, { type: 'group', name: 'desk', targets: ['a', 'b', 'c'] });
    run(s, { type: 'material', target: 'desk', material: 'walnut' });
    run(s, { type: 'material', target: 'b', material: 'matte steel' });
    expect(['a', 'b', 'c'].map((n) => named(s, n).material)).toEqual(['walnut', 'matte-steel', 'walnut']);
    expect(named(s, 'a').group).toBe('desk');
  });
  it('colour on a material keeps the material; "default" removes it', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'glossy paint' });
    run(s, { type: 'color', target: 'a', color: 'blue' });
    expect(named(s, 'a')).toMatchObject({ material: 'glossy-paint', color: '#3b82f6' });
    expect(resolveLook(named(s, 'a'))).toMatchObject({ color: '#3b82f6', clearcoat: 1 });
    run(s, { type: 'material', target: 'a', material: 'default' });
    expect(named(s, 'a').material).toBeUndefined();
    expect(named(s, 'a').appearance).toBeUndefined();
    expect(named(s, 'a').color).toBe('#3b82f6');
  });
  it('older objects (a material but no appearance) still show the preset\'s own colour', () => {
    const legacy = { color: '#8fa3bf', material: 'wood' };
    expect(resolveLook(legacy)).toMatchObject({ color: '#a0703f', roughness: 0.7, texture: 'wood' });
    // ...but one that was given its own colour keeps it: a red metal part is red metal.
    expect(resolveLook({ color: '#e5484d', material: 'metal' })).toMatchObject({ color: '#e5484d', metalness: 1 });
    expect(resolveLook({ color: '#8fa3bf' })).toMatchObject({ color: '#8fa3bf', roughness: 0.48, metalness: 0.22, opacity: 1, texture: null });
  });
  it('survives resizing, duplicating, and saving and reopening a project; bad appearance in a file is dropped', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'tinted glass' });
    run(s, { type: 'material', target: 'a', opacity: 0.6, textureScale: 1.5 });
    run(s, { type: 'modify', target: 'a', width: 40 });
    run(s, { type: 'duplicate', target: 'a' });
    expect(named(s, 'a copy')).toMatchObject({ material: 'tinted-glass', appearance: { opacity: 0.6, textureScale: 1.5 } });
    const file = JSON.parse(JSON.stringify(s.exportProject()));
    file.objects[1].appearance = { roughness: 'shiny' }; // b: nonsense value
    file.objects[2].material = 'unobtainium';
    const reopened = new SceneStore();
    reopened.importProject(file);
    expect(named(reopened, 'a')).toMatchObject({ material: 'tinted-glass', color: '#3d5a66', appearance: { opacity: 0.6, textureScale: 1.5 }, dimensions: { width: 40 } });
    expect(named(reopened, 'b').appearance).toBeUndefined();
    expect(named(reopened, 'c').material).toBeUndefined();
    // A project saved before this feature: material only.
    const old = new SceneStore();
    old.importProject({ app: 'VoiceCAD', objects: [{ name: 'plank', shape: 'box', dimensions: { width: 10, height: 10, depth: 10 }, position: { x: 0, y: 5, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, color: '#8fa3bf', material: 'wood' }] });
    expect(resolveLook(named(old, 'plank')).color).toBe('#a0703f');
  });
  it('sends Blender the resolved surface for objects with a material, and nothing extra for plain ones', () => {
    const s = scene();
    run(s, { type: 'material', target: 'a', material: 'frosted glass' });
    run(s, { type: 'material', target: 'a', roughness: 0.7 });
    const payload = s.blenderScene(null, null).objects as (CadObject & { look?: Record<string, unknown> })[];
    expect(payload.find((o) => o.name === 'a')!.look).toMatchObject({ color: '#e3eef2', roughness: 0.7, metallic: 0, opacity: 0.4, transmissive: true, texture: null });
    expect(payload.find((o) => o.name === 'b')!.look).toBeUndefined();
  });
  it('is refused while another change is waiting for confirmation', () => {
    const s = scene();
    s.execute({ type: 'modify', target: 'a', width: 30 }, M);
    expect(s.execute({ type: 'material', target: 'a', material: 'chrome' }, M)).toMatchObject({ ok: false });
    expect(s.getState().pending).not.toBeNull();
  });
});

describe('typed appearance commands', () => {
  const cmd = (text: string) => { const p = parseText(text); return p.kind === 'command' ? p.command : p; };
  it('reads material requests', () => {
    expect(cmd('make the selected objects brushed aluminum')).toEqual({ type: 'material', target: 'selected objects', material: 'brushed-aluminum' });
    expect(cmd('change the desk surface to walnut')).toEqual({ type: 'material', target: 'desk surface', material: 'walnut' });
    expect(cmd('apply stainless steel to the mounting bracket')).toEqual({ type: 'material', target: 'mounting bracket', material: 'metal' });
    expect(cmd('make the computer case matte black')).toEqual({ type: 'material', target: 'computer case', material: 'matte-paint', color: 'black' });
    expect(cmd('make the window transparent')).toEqual({ type: 'material', target: 'window', opacity: 0.35 });
    expect(cmd('set the material roughness to 0.3')).toEqual({ type: 'material', target: undefined, roughness: 0.3 });
    expect(cmd('set the roughness of the plate to 30%')).toEqual({ type: 'material', target: 'plate', roughness: 0.3 });
    expect(cmd('make the selected group metallic')).toEqual({ type: 'material', target: 'selected group', material: 'metal' });
    expect(cmd('restore the default material')).toEqual({ type: 'material', target: undefined, material: 'default' });
  });
  it('"remove the material from X" is not a deletion, and plain colours and deletes still parse as before', () => {
    expect(cmd('remove the material from the plate')).toEqual({ type: 'material', target: 'plate', material: 'default' });
    expect(cmd('delete the selected objects')).toEqual({ type: 'delete', target: 'selected objects' });
    expect(cmd('remove the plate')).toEqual({ type: 'delete', target: 'plate' });
    expect(cmd('make the base plate blue')).toMatchObject({ type: 'color', color: 'blue' });
  });
  it('typed requests act on the selection end to end', () => {
    const s = scene();
    s.execute({ type: 'select', target: null, targets: ids(s, 'a', 'b') }, M);
    const typed = (text: string) => { const p = parseText(text); if (p.kind !== 'command') throw new Error(text); return s.execute(p.command, { source: 'text', typedText: text }); };
    expect(typed('make the selected objects brushed aluminum').ok).toBe(true);
    expect([named(s, 'a').material, named(s, 'b').material, named(s, 'c').material]).toEqual(['brushed-aluminum', 'brushed-aluminum', undefined]);
    expect(typed('delete the selected objects').operation!.items).toHaveLength(2);
  });
});

describe('fixes after the material and blend pushes', () => {
  it('a material keeps the colour the object already has; an uncoloured object takes the material colour', () => {
    const s = scene();
    s.execute({ type: 'color', target: 'a', color: 'red' }, M);
    const red = named(s, 'a').color;
    s.execute({ type: 'material', target: 'a', material: 'metal' }, M);
    expect(named(s, 'a')).toMatchObject({ material: 'metal', color: red });
    expect(resolveLook(named(s, 'a')).color).toBe(red);
    s.execute({ type: 'material', target: 'b', material: 'oak' }, M);
    const oak = named(s, 'b').color;
    s.execute({ type: 'material', target: 'b', material: 'walnut' }, M);
    expect(named(s, 'b').color).not.toBe(oak); // stock colour follows the material while it was never the object's own
  });
  it('a design cannot contain an "import" part with no model file', () => {
    const s = new SceneStore();
    const r = s.execute({ type: 'assembly', name: 'x', parts: [{ shape: 'import', width: 10, height: 10, depth: 10 }] } as Command, M);
    expect(r.ok).toBe(false);
  });
});
