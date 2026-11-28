// Prints the web/STL mesh bounding box and volume for each object of a Blender sync payload (stdin).
// Used by scripts/verify-blender-bridge.py to check that Blender and the web viewport agree.
import { volume } from '../shared/geometry';
import { exportStl } from '../shared/stl';
import type { CadObject } from '../shared/types';

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  const objects = JSON.parse(input).objects as CadObject[];
  const out = objects.map((o) => {
    const v = [...exportStl([o]).matchAll(/vertex (\S+) (\S+) (\S+)/g)].map((m) => m.slice(1, 4).map(Number));
    let six = 0;
    for (let i = 0; i < v.length; i += 3) {
      const [a, b, c] = [v[i], v[i + 1], v[i + 2]];
      six += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    const axis = (i: number) => [Math.min(...v.map((p) => p[i])), Math.max(...v.map((p) => p[i]))];
    return { id: o.id, name: o.name, min: [0, 1, 2].map((i) => axis(i)[0]), max: [0, 1, 2].map((i) => axis(i)[1]), meshVolume: six / 6, exactVolume: volume(o) };
  });
  console.log(JSON.stringify(out));
});
