// A tiny software renderer: draws a mesh from four sides into one strip and writes it as a PNG.
// It needs no browser or graphics card, so the comparison can make its picture sheets anywhere Node runs.
import { deflateSync } from 'node:zlib';
import type { Mesh } from '../../shared/meshStats';

export interface Picture { width: number; height: number; rgba: Uint8Array }

const BACKGROUND = [17, 19, 22];
const SURFACE = [206, 213, 221];
// Each view turns the model: [turn about Y, then tilt about X], in degrees. Front, right side, back, three-quarter from above.
const VIEWS: [number, number][] = [[0, 0], [-90, 0], [180, 0], [-35, 24]];

/** Front, right, back and three-quarter views side by side, each `cell` pixels square. Flat-shaded; Y is up. */
export function renderViews(mesh: Mesh, cell = 192): Picture {
  const { positions, indices } = mesh;
  const width = cell * VIEWS.length, height = cell;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([...BACKGROUND, 255], i * 4);
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const v = positions[i]; if (v < min[i % 3]) min[i % 3] = v; if (v > max[i % 3]) max[i % 3] = v; }
  const centre = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2 || 1;
  const count = positions.length / 3;
  const sx = new Float32Array(count), sy = new Float32Array(count), sz = new Float32Array(count);
  const depth = new Float32Array(cell * cell);
  const light = [0.35, 0.55, 0.76];

  VIEWS.forEach(([turn, tilt], viewIndex) => {
    const [cy, syaw] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
    const [cx, spitch] = [Math.cos((tilt * Math.PI) / 180), Math.sin((tilt * Math.PI) / 180)];
    for (let i = 0; i < count; i++) {
      const x = (positions[i * 3] - centre[0]) / radius, y = (positions[i * 3 + 1] - centre[1]) / radius, z = (positions[i * 3 + 2] - centre[2]) / radius;
      const x1 = x * cy + z * syaw, z1 = -x * syaw + z * cy;      // turn about Y
      const y2 = y * cx - z1 * spitch, z2 = y * spitch + z1 * cx;  // tilt about X
      sx[i] = (x1 * 0.47 + 0.5) * cell; sy[i] = (0.5 - y2 * 0.47) * cell; sz[i] = z2;
    }
    depth.fill(-Infinity);
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const a = indices[t], b = indices[t + 1], c = indices[t + 2];
      const [ax, ay, bx, by, px, py] = [sx[a], sy[a], sx[b], sy[b], sx[c], sy[c]];
      const area = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
      if (area === 0) continue;
      // Face normal in view space (screen y points down, so flip it back) for simple two-sided shading.
      const [ux, uy, uz] = [bx - ax, -(by - ay), (sz[b] - sz[a]) * cell * 0.47];
      const [vx, vy, vz] = [px - ax, -(py - ay), (sz[c] - sz[a]) * cell * 0.47];
      let [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      const shade = 0.22 + 0.78 * Math.abs(nx * light[0] + ny * light[1] + nz * light[2]);
      const x0 = Math.max(0, Math.floor(Math.min(ax, bx, px))), x1 = Math.min(cell - 1, Math.ceil(Math.max(ax, bx, px)));
      const y0 = Math.max(0, Math.floor(Math.min(ay, by, py))), y1 = Math.min(cell - 1, Math.ceil(Math.max(ay, by, py)));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const qx = x + 0.5, qy = y + 0.5;
        const w0 = ((bx - qx) * (py - qy) - (by - qy) * (px - qx)) / area;
        const w1 = ((px - qx) * (ay - qy) - (py - qy) * (ax - qx)) / area;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        const z = w0 * sz[a] + w1 * sz[b] + w2 * sz[c];
        if (z <= depth[y * cell + x]) continue;
        depth[y * cell + x] = z;
        const at = (y * width + viewIndex * cell + x) * 4;
        rgba[at] = SURFACE[0] * shade; rgba[at + 1] = SURFACE[1] * shade; rgba[at + 2] = SURFACE[2] * shade;
      }
    }
  });
  return { width, height, rgba };
}

/** Pictures of the same width stacked top to bottom. */
export function stack(pictures: Picture[]): Picture {
  const width = pictures[0]?.width ?? 1;
  const height = pictures.reduce((h, p) => h + p.height, 0) || 1;
  const rgba = new Uint8Array(width * height * 4);
  let row = 0;
  for (const p of pictures) { rgba.set(p.rgba.subarray(0, Math.min(p.rgba.length, width * p.height * 4)), row * width * 4); row += p.height; }
  return { width, height, rgba };
}

/** A blank strip, used where a run failed so rows stay aligned with the table. */
export const blank = (width: number, height: number): Picture => {
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([48, 22, 26, 255], i * 4);
  return { width, height, rgba };
};

const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  let crc = 0xffffffff;
  for (let i = 4; i < 8 + data.length; i++) crc = CRC[(crc ^ out[i]) & 0xff] ^ (crc >>> 8);
  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0);
  return out;
}

export function encodePng({ width, height, rgba }: Picture): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width); view.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8); // 8 bits, RGBA
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
