import { describe, expect, it } from 'vitest';
import { SceneStore } from '../server/store';
import { exportStl } from '../shared/stl';

describe('STL export', () => {
  it('contains committed geometry only — never the pending preview', () => {
    const s = new SceneStore();
    s.execute({ type: 'create', shape: 'box', name: 'base plate', width: 80, depth: 50, height: 10 }, { source: 'manual' });
    s.confirm({ source: 'manual' });
    s.execute({ type: 'create', shape: 'sphere', name: 'ghost', diameter: 500 }, { source: 'manual' });
    expect(s.getState().pending).not.toBeNull();

    const stl = exportStl(s.getState().objects);
    expect(stl.match(/facet normal/g)).toHaveLength(12); // one box = 12 triangles
    const coords = [...stl.matchAll(/vertex (\S+) (\S+) (\S+)/g)].map((m) => m.slice(1, 4).map(Number));
    const range = (i: number) => [Math.min(...coords.map((c) => c[i])), Math.max(...coords.map((c) => c[i]))];
    expect(range(0)).toEqual([-40, 40]); // width 80 mm, centred
    expect(range(1)).toEqual([0, 10]); // rests on the ground, 10 mm tall
    expect(range(2)).toEqual([-25, 25]); // depth 50 mm
  });
});
