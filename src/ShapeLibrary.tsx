// Shape library: search, categories, a real preview per registered shape, and a parameter form generated
// from the registry. Creating a shape sends one `create` command through the validated pipeline.
import { AlertTriangle, Info, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { DIM_KEYS } from '../shared/geometry';
import { SHAPE_CATEGORIES, SHAPE_DEFS, SHAPES, type Shape, type ShapeCategory } from '../shared/shapes';
import { makeGeometry } from '../shared/stl';
import type { Dimensions } from '../shared/types';
import { api } from './api';
import { SHAPE_ICON } from './Panels';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Proportions used ONLY to draw the thumbnail. They are never sent anywhere and never pre-fill the form.
const PREVIEW_DIMS: Required<Dimensions> = { width: 40, height: 30, depth: 26, diameter: 30 };

// One offscreen renderer for every thumbnail; each shape is rendered once and cached as an image.
let renderer: THREE.WebGLRenderer | null | undefined;
const cache = new Map<Shape, string | null>();

function preview(shape: Shape): string | null {
  if (cache.has(shape)) return cache.get(shape)!;
  let url: string | null = null;
  try {
    if (renderer === undefined) {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      renderer.setSize(240, 180, false);
      renderer.setPixelRatio(2);
    }
    if (renderer) {
      const dims = Object.fromEntries(DIM_KEYS[shape].map((k) => [k, PREVIEW_DIMS[k]])) as Dimensions;
      const geometry = makeGeometry({ shape, dimensions: dims });
      geometry.computeBoundingSphere();
      const r = geometry.boundingSphere!.radius;
      const scene = new THREE.Scene();
      const material = new THREE.MeshStandardMaterial({ color: '#9aa7b5', roughness: 0.5, metalness: 0.2 });
      scene.add(new THREE.Mesh(geometry, material));
      const edges = shape === 'monkey' ? null : new THREE.EdgesGeometry(geometry, 20);
      const line = new THREE.LineBasicMaterial({ color: '#15181c' });
      if (edges) scene.add(new THREE.LineSegments(edges, line));
      scene.add(new THREE.HemisphereLight('#f2f4f7', '#1a1d21', 0.9));
      const key = new THREE.DirectionalLight('#ffffff', 2.2);
      key.position.set(2, 3.5, 2.5);
      scene.add(key);
      const camera = new THREE.PerspectiveCamera(30, 240 / 180, 0.1, r * 20);
      camera.position.copy(new THREE.Vector3(1, 0.75, 1.15).normalize().multiplyScalar(r / Math.sin((15 * Math.PI) / 180) * 1.05));
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      url = renderer.domElement.toDataURL('image/png');
      geometry.dispose(); edges?.dispose(); material.dispose(); line.dispose();
    }
  } catch {
    renderer = null; // no WebGL for thumbnails: cards fall back to icons
  }
  cache.set(shape, url);
  return url;
}

function Thumb({ shape, size }: { shape: Shape; size: 'sm' | 'large' }) {
  const url = useMemo(() => preview(shape), [shape]);
  const Icon = SHAPE_ICON[shape];
  return <span className={`thumb ${size}`}>{url ? <img src={url} alt="" /> : <Icon size={size === 'large' ? 48 : 28} />}</span>;
}

export function ShapeLibrary({ initial, onClose }: { initial: Shape; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ShapeCategory | 'All'>('All');
  const [shape, setShape] = useState<Shape>(initial);
  const [values, setValues] = useState<Record<string, string>>({});
  const [name, setName] = useState('');
  const [unit, setUnit] = useState('mm');
  const [error, setError] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const def = SHAPE_DEFS[shape];

  useEffect(() => search.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const q = query.trim().toLowerCase();
  const shown = SHAPES.filter((k) => {
    const d = SHAPE_DEFS[k];
    return (category === 'All' || d.category === category)
      && (!q || `${k} ${d.label} ${d.description} ${d.category}`.toLowerCase().includes(q));
  });

  const pick = (k: Shape) => { setShape(k); setError(''); };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    // Nothing is guessed: an empty or non-numeric field stops here, next to the field.
    // Anything that is sent is still validated by the backend (sign, range, units, shape rules).
    const missing = DIM_KEYS[shape].filter((k) => !values[k]?.trim() || Number.isNaN(Number(values[k])));
    if (missing.length) return setError(`Enter a ${missing.join(' and ')} as a number.`);
    setError('');
    const dims: Record<string, number> = {};
    for (const k of DIM_KEYS[shape]) dims[k] = Number(values[k]);
    const r = await api.command({ type: 'create', shape, name: name.trim() || undefined, unit, ...dims });
    if (r.ok) onClose();
    else setError(r.message ?? 'That shape was rejected.');
  };

  return (
    <div className="scrim">
      <div className="dialog library" role="dialog" aria-modal="true" aria-labelledby="library-title">
        <header className="library-head">
          <h2 id="library-title">Shape library</h2>
          <span className="muted">{SHAPES.length} shapes</span>
          <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}><X size={15} /></button>
        </header>

        <div className="library-body">
          <section className="library-browse">
            <label className="search">
              <Search size={14} />
              <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search shapes" aria-label="Search shapes" />
            </label>
            <div className="tabs" role="tablist">
              {(['All', ...SHAPE_CATEGORIES] as const).map((c) => (
                <button key={c} role="tab" aria-selected={category === c} className={category === c ? 'on' : ''} onClick={() => setCategory(c)}>{c}</button>
              ))}
            </div>
            <div className="cards">
              {shown.map((k) => (
                <button key={k} type="button" className={`card${k === shape ? ' on' : ''}`} onClick={() => pick(k)} aria-pressed={k === shape}>
                  <Thumb shape={k} size="sm" />
                  <span>{SHAPE_DEFS[k].label}</span>
                </button>
              ))}
              {shown.length === 0 && <p className="empty">No shape matches “{query}”.</p>}
            </div>
          </section>

          <form className="library-form" onSubmit={submit} noValidate>
            <Thumb shape={shape} size="large" />
            <div>
              <strong className="library-name">{def.label}</strong>
              <p className="muted">{def.description}</p>
            </div>
            <label className="num wide"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="optional" /></label>
            {DIM_KEYS[shape].map((k) => (
              <label className="num wide" key={k}>
                <span>{cap(k)}</span>
                <input inputMode="decimal" value={values[k] ?? ''} onChange={(e) => setValues({ ...values, [k]: e.target.value })} />
                <i>{unit}</i>
              </label>
            ))}
            <label className="num wide">
              <span>Unit</span>
              <select value={unit} onChange={(e) => setUnit(e.target.value)}>
                <option value="mm">mm</option><option value="cm">cm</option><option value="m">m</option><option value="in">inches</option>
              </select>
            </label>
            <p className="muted note"><Info size={12} /> {cap(def.hint)}.</p>
            {!def.blender && <p className="muted note"><Info size={12} /> Web only: not mirrored in Blender yet.</p>}
            {error && <p className="form-error" role="alert"><AlertTriangle size={13} /> {error}</p>}
            <div className="actions">
              <button className="btn primary" type="submit">Propose {def.label.toLowerCase()}</button>
              <button className="btn" type="button" onClick={onClose}>Close</button>
            </div>
            <p className="muted">Creates a proposal in PrecisionGuard. Nothing is added until you confirm.</p>
          </form>
        </div>
      </div>
    </div>
  );
}
