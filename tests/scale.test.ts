// Uniform resize of an object or a whole design ("make the desk a little bigger").
import { describe, expect, it } from 'vitest';
import { parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import type { CommandMeta } from '../shared/types';

const M: CommandMeta = { source: 'text' };
function say(s: SceneStore, text: string) {
  const p = parseCommand(text, s.getState().pending);
  switch (p.kind) {
    case 'confirm': return s.confirm(M);
    case 'cancel': return s.cancel(M);
    case 'undo': return s.undo(M);
    case 'redo': return s.redo(M);
    case 'error': return s.reject(M, text, p.message);
    case 'command': return s.execute(p.command, M);
  }
}
function desk() {
  const s = new SceneStore();
  say(s, 'make me a desk 1200 mm wide, 750 mm tall and 600 mm deep');
  say(s, 'confirm');
  const part = (name: string) => s.getState().objects.find((o) => o.name === name)!;
  return { s, part };
}

describe('resize a whole design', () => {
  it('"make the desk a little bigger" scales every part by 10% and says the amount was assumed', () => {
    const { s, part } = desk();
    const r = say(s, 'Can you make the desk a little bigger?');
    expect(r.outcome).toBe('pending');
    expect(r.operation!.items).toHaveLength(5);
    expect(r.operation!.warnings.join(' ')).toMatch(/10% bigger — you did not say how much/);
    expect(part('desk top').dimensions.width).toBe(1200); // nothing applied yet
    say(s, 'confirm');
    expect(part('desk top').dimensions).toEqual({ width: 1320, height: 33, depth: 660 });
    expect(part('desk leg 1').dimensions).toEqual({ width: 33, height: 792, depth: 33 });
    // still standing on the floor, top still resting on the legs, footprint still centred
    expect(part('desk leg 1').position.y - part('desk leg 1').dimensions.height! / 2).toBeCloseTo(0, 6);
    expect(part('desk top').position.y - part('desk top').dimensions.height! / 2).toBeCloseTo(792, 6);
    expect(part('desk top').position.x).toBe(0);
    expect(part('desk leg 1').position.x).toBeCloseTo(-627, 6);
    say(s, 'undo'); // one step restores all five parts
    expect(part('desk top').dimensions.width).toBe(1200);
    expect(part('desk leg 1').dimensions.height).toBe(720);
  });

  it('takes a stated percentage, a factor, or one overall size', () => {
    const { s, part } = desk();
    say(s, 'make the desk 20% smaller'); say(s, 'confirm');
    expect(part('desk top').dimensions.width).toBe(960);
    say(s, 'scale the desk by 1.25'); say(s, 'confirm');
    expect(part('desk top').dimensions.width).toBe(1200);
    const r = say(s, 'resize the desk to 1400 mm wide');
    expect(r.operation!.warnings).toHaveLength(0);
    say(s, 'confirm');
    expect(part('desk top').dimensions.width).toBeCloseTo(1400, 2);
    expect(part('desk top').dimensions.depth).toBeCloseTo(700, 2); // proportions kept
    // and it can be resized again straight away
    expect(say(s, 'make the desk bigger').outcome).toBe('pending');
  });

  it('works on a single object, holes included, and rejects impossible requests', () => {
    const s = new SceneStore();
    say(s, 'create a box named plate, 80 mm wide, 50 mm deep and 10 mm tall'); say(s, 'confirm');
    say(s, 'drill a 10 mm hole through the plate'); say(s, 'confirm');
    say(s, 'make the plate 50% bigger'); say(s, 'confirm');
    const plate = s.getState().objects[0];
    expect(plate.dimensions).toEqual({ width: 120, height: 15, depth: 75 });
    expect(plate.holes[0].diameter).toBe(15);
    expect(plate.position.y).toBe(7.5); // base stays on the floor
    expect(say(s, 'make the plate 100% smaller').ok).toBe(false);
    expect(s.execute({ type: 'scale', target: 'plate' }, M).message).toMatch(/Please say how much/);
    expect(s.execute({ type: 'scale', target: 'plate', width: 100, height: 100 }, M).ok).toBe(false);
    expect(s.execute({ type: 'scale', target: 'plate', factor: 0 }, M).ok).toBe(false);
    expect(s.getState().pending).toBeNull();
  });
});
