import { describe, expect, it } from 'vitest';
import { normalize, parseCommand } from '../server/parser';
import { SceneStore } from '../server/store';
import type { CommandMeta } from '../shared/types';

/** Run typed text through the same parse → store path the /api/text endpoint uses. */
function say(s: SceneStore, text: string) {
  const meta: CommandMeta = { source: 'text', typedText: text };
  const p = parseCommand(text, s.getState().pending);
  switch (p.kind) {
    case 'confirm': return s.confirm(meta);
    case 'cancel': return s.cancel(meta);
    case 'undo': return s.undo(meta);
    case 'redo': return s.redo(meta);
    case 'error': return s.reject(meta, text, p.message);
    case 'command': return s.execute(p.command, meta);
  }
}

describe('text parser', () => {
  it('normalises spoken numbers', () => {
    expect(normalize('negative five millimetres')).toBe('-5 millimetres');
    expect(normalize('one hundred and twenty five mm')).toBe('125 mm');
    expect(normalize('two point five cm')).toBe('2.5 cm');
    expect(normalize('X = 0, Y = 25, Z = 0')).toBe('x 0 y 25 z 0');
  });

  it('accepts common create phrasings', () => {
    const dimsOf = (text: string) => {
      const s = new SceneStore();
      expect(say(s, text).outcome).toBe('pending');
      say(s, 'confirm');
      return s.getState().objects[0].dimensions;
    };
    expect(dimsOf('create a box 100 by 50 by 20 mm')).toEqual({ width: 100, depth: 50, height: 20 });
    expect(dimsOf('make a box 10 x 5 x 2 cm')).toEqual({ width: 100, depth: 50, height: 20 });
    expect(dimsOf('create a box named lid 100 by 50 by 20')).toEqual({ width: 100, depth: 50, height: 20 });
    expect(dimsOf('create a box width 100 mm height 20 mm depth 50 mm')).toEqual({ width: 100, height: 20, depth: 50 });
    expect(dimsOf('create a cylinder diameter 20 mm height 30 mm')).toEqual({ diameter: 20, height: 30 });
    // Mixed units are converted per value (main now allows one command to mix units).
    expect(dimsOf('create a box 100 mm by 5 cm by 20 mm')).toEqual({ width: 100, depth: 50, height: 20 });
  });

  it('runs the full required demo script', () => {
    const s = new SceneStore();
    const obj = (name: string) => s.getState().objects.find((o) => o.name === name)!;

    let r = say(s, 'Create a box named base plate, 80 millimetres wide, 50 millimetres deep and 10 millimetres tall.');
    expect(r.outcome).toBe('pending');
    expect(s.getState().objects).toHaveLength(0);
    expect(say(s, 'Confirm.').outcome).toBe('committed');
    expect(obj('base plate').dimensions).toEqual({ width: 80, height: 10, depth: 50 });

    say(s, 'Create a cylinder named mounting boss, 20 millimetres in diameter and 30 millimetres tall.');
    say(s, 'Confirm.');
    expect(obj('mounting boss').dimensions).toEqual({ diameter: 20, height: 30 });

    r = say(s, 'Position the mounting boss at X = 0, Y = 25, Z = 0');
    expect(r.outcome).toBe('pending');
    say(s, 'confirm');
    expect(obj('mounting boss').position).toEqual({ x: 0, y: 25, z: 0 });

    r = say(s, 'Change the base plate width to 100 millimetres.');
    expect(r.operation!.changes).toEqual([{ label: 'Width', from: '80 mm', to: '100 mm' }]);
    expect(obj('base plate').dimensions.width).toBe(80);

    r = say(s, 'Actually, make it 90 millimetres.');
    expect(r.operation!.changes).toEqual([{ label: 'Width', from: '80 mm', to: '90 mm' }]);
    expect(obj('base plate').dimensions.width).toBe(80);
    say(s, 'Confirm.');
    expect(obj('base plate').dimensions).toEqual({ width: 90, height: 10, depth: 50 });

    const before = JSON.stringify(s.getState().objects);
    r = say(s, 'Make the base plate height negative five millimetres.');
    expect(r.ok).toBe(false);
    expect(r.message).toBe('Height must be greater than 0 mm.');
    expect(JSON.stringify(s.getState().objects)).toBe(before);
    expect(s.getState().pending).toBeNull();

    expect(say(s, 'Undo.').ok).toBe(true);
    expect(obj('base plate').dimensions.width).toBe(80);
    expect(s.exportProject().objects).toHaveLength(2);
  });

  it('understands alternative phrasings', () => {
    const s = new SceneStore();
    say(s, 'add a sphere called ball with radius 1 inch');
    say(s, 'yes');
    expect(s.getState().objects[0].dimensions).toEqual({ diameter: 50.8 });
    expect(say(s, 'make the ball 4 cm in diameter').operation!.after!.dimensions.diameter).toBe(40);
    say(s, 'cancel');
    expect(say(s, 'rotate the ball 45 degrees about y').operation!.after!.rotation.y).toBe(45);
    say(s, 'cancel');
    expect(say(s, 'move ball by x 10 mm').operation!.after!.position.x).toBe(10);
    say(s, 'cancel');
    expect(say(s, 'colour the ball red').ok).toBe(true);
    expect(say(s, 'delete the sphere').operation!.kind).toBe('delete');
  });

  it('asks for missing values instead of guessing', () => {
    const s = new SceneStore();
    say(s, 'create a box named p 10 mm wide 10 mm tall 10 mm deep');
    say(s, 'confirm');
    expect(say(s, 'change the p width').message).toBe('Please specify the new width.');
    expect(say(s, 'actually make it 90 mm').message).toMatch(/which dimension/);
    expect(say(s, 'create a box named q 10 mm wide').message).toBe('Please specify the height and depth.');
    expect(say(s, 'extrude the thing').ok).toBe(false);
    expect(s.getState().objects).toHaveLength(1);
  });
});
