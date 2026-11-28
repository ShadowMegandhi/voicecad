// Draw lines: click points on the ground or type exact lengths and angles, choose one line width and height,
// then propose. The draft lives only here; the result is sent as one `path` command through the same validated
// pipeline as everything else, and becomes ordinary parts (a box per segment, a round joint per corner).
import { AlertTriangle, CornerDownLeft, PenLine, Plus, Trash2, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { fmt } from '../shared/units';
import { api } from './api';

export interface DrawState {
  /** First point (x, z) in mm, or null until the first click. */
  start: [number, number] | null;
  /** Each segment: length in mm and direction in degrees (top view: 0° = +X / right, 90° = away). */
  segs: { length: number; angle: number }[];
  width: string;
  height: string;
  name: string;
  closed: boolean;
}
export const newDraw = (): DrawState => ({ start: null, segs: [], width: '', height: '', name: '', closed: false });

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The draft's points on the ground, in order. */
export function drawPoints(d: DrawState): [number, number][] {
  if (!d.start) return [];
  const pts: [number, number][] = [d.start];
  for (const s of d.segs) {
    const [x, z] = pts[pts.length - 1];
    const a = (s.angle * Math.PI) / 180;
    pts.push([r3(x + s.length * Math.cos(a)), r3(z - s.length * Math.sin(a))]);
  }
  return pts;
}

/** A click on the ground: the first sets the start, later ones add a segment from the last point. */
export function addPoint(d: DrawState, x: number, z: number): DrawState {
  if (d.closed) return d;
  if (!d.start) return { ...d, start: [x, z] };
  const [lx, lz] = drawPoints(d).at(-1)!;
  const length = r3(Math.hypot(x - lx, z - lz));
  if (length === 0) return d;
  return { ...d, segs: [...d.segs, { length, angle: r3((Math.atan2(-(z - lz), x - lx) * 180) / Math.PI) }] };
}

export function DrawPanel({ draw, setDraw, onClose }: { draw: DrawState; setDraw: (d: DrawState) => void; onClose: () => void }) {
  const [error, setError] = useState('');
  const pts = drawPoints(draw);
  const total = draw.segs.reduce((n, s) => n + s.length, 0);
  const setSeg = (i: number, patch: Partial<DrawState['segs'][number]>) =>
    setDraw({ ...draw, segs: draw.segs.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const num = (v: string) => (v.trim() === '' || Number.isNaN(Number(v)) ? null : Number(v));

  const propose = async () => {
    if (draw.segs.length === 0) return setError('Add at least one segment: click two points, or use “Add segment”.');
    if (draw.segs.some((s) => !(s.length > 0))) return setError('Every segment needs a length greater than 0.');
    const [width, height] = [num(draw.width), num(draw.height)];
    if (width === null || height === null) return setError('Enter the line width and height as numbers.');
    setError('');
    const r = await api.command({
      type: 'path', name: draw.name.trim() || undefined, width, height, closed: draw.closed, unit: 'mm',
      points: pts.map(([x, z]) => ({ x, z })),
    });
    if (r.ok) onClose();
    else setError(r.message ?? 'That path was rejected.');
  };

  return (
    <aside className="draw-panel" aria-label="Draw lines">
      <header>
        <PenLine size={14} /> <strong>Draw lines</strong>
        <button className="icon-btn" type="button" aria-label="Stop drawing" title="Stop drawing (Esc)" onClick={onClose}><X size={14} /></button>
      </header>
      <p className="muted">Click on the ground to place points (snaps to 10 mm), or type exact lengths and angles. 0° points right, 90° points away.</p>

      <div className="nums">
        <label className="num"><span>Width</span><input type="number" min="0" step="any" value={draw.width} onChange={(e) => setDraw({ ...draw, width: e.target.value })} aria-label="Line width in millimetres" /><i>mm</i></label>
        <label className="num"><span>Height</span><input type="number" min="0" step="any" value={draw.height} onChange={(e) => setDraw({ ...draw, height: e.target.value })} aria-label="Line height in millimetres" /><i>mm</i></label>
      </div>

      {draw.start && (
        <div className="nums">
          <label className="num"><span>Start X</span><input type="number" step="any" value={draw.start[0]} onChange={(e) => setDraw({ ...draw, start: [Number(e.target.value) || 0, draw.start![1]] })} /><i>mm</i></label>
          <label className="num"><span>Start Z</span><input type="number" step="any" value={draw.start[1]} onChange={(e) => setDraw({ ...draw, start: [draw.start![0], Number(e.target.value) || 0] })} /><i>mm</i></label>
        </div>
      )}

      <div className="segs">
        {draw.segs.length === 0 && <p className="empty">{draw.start ? 'Click the next point.' : 'Click the first point on the ground.'}</p>}
        {draw.segs.map((s, i) => (
          <div className="seg-row" key={i}>
            <span className="meta">{i + 1}</span>
            <label className="num"><span>Length</span><input type="number" min="0" step="any" value={s.length} onChange={(e) => setSeg(i, { length: Number(e.target.value) || 0 })} aria-label={`Segment ${i + 1} length`} /><i>mm</i></label>
            <label className="num"><span>Angle</span><input type="number" step="any" value={s.angle} onChange={(e) => setSeg(i, { angle: Number(e.target.value) || 0 })} aria-label={`Segment ${i + 1} angle`} /><i>°</i></label>
            <button className="icon-btn" type="button" aria-label={`Remove segment ${i + 1}`} title="Remove this segment" onClick={() => setDraw({ ...draw, segs: draw.segs.filter((_, j) => j !== i), closed: false })}><Trash2 size={13} /></button>
          </div>
        ))}
      </div>

      <div className="actions">
        <button className="btn" type="button" title="Add a segment by numbers, continuing from the last point"
          onClick={() => setDraw({ ...draw, start: draw.start ?? [0, 0], closed: false, segs: [...draw.segs, draw.segs.at(-1) ?? { length: 100, angle: 0 }] })}>
          <Plus size={13} /> Add segment
        </button>
        <button className="btn" type="button" disabled={!draw.start} title="Remove the last point"
          onClick={() => setDraw(draw.segs.length ? { ...draw, segs: draw.segs.slice(0, -1), closed: false } : { ...draw, start: null })}>
          <Undo2 size={13} /> Undo point
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={draw.closed} disabled={draw.segs.length < 2} onChange={(e) => setDraw({ ...draw, closed: e.target.checked })} />
        Close the shape (join the last point back to the first)
      </label>
      <label className="num wide"><span>Name</span><input value={draw.name} onChange={(e) => setDraw({ ...draw, name: e.target.value })} placeholder="optional" /></label>
      <p className="muted mono">{draw.segs.length} segment{draw.segs.length === 1 ? '' : 's'} · {fmt(r3(total))} mm drawn</p>
      {error && <p className="form-error" role="alert"><AlertTriangle size={13} /> {error}</p>}
      <button className="btn primary" type="button" onClick={propose}><CornerDownLeft size={14} /> Propose</button>
      <p className="muted">Creates a proposal in PrecisionGuard. Nothing is added until you confirm.</p>
    </aside>
  );
}
