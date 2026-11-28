// Inspector section for appearance: a preset library with rendered previews, then the controls that adjust
// whatever is applied. Works on one object or on everything selected. Every change goes through the same
// validated `material` command as typed and spoken requests, and is one undo step.
import { ChevronRight, RotateCcw, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  APPEARANCE_LIMITS, MATERIAL_CATEGORIES, MATERIAL_PRESETS, TEXTURES, TEXTURE_INFO, isCustomised, resolveLook, type MaterialCategory,
} from '../shared/materials';
import type { CadObject, Command } from '../shared/types';
import { api } from './api';
import { lookPreview, useMaterialThumbnails, type LookPatch } from './materialLook';

type MaterialValues = Omit<Extract<Command, { type: 'material' }>, 'type' | 'target' | 'targets'>;

/** A slider that previews live in the viewport while dragged and commits once, on release. */
function Slider({ label, value, min, max, step, show, onPreview, onCommit, title }: {
  label: string; value: number; min: number; max: number; step: number; title?: string;
  show: (v: number) => string; onPreview: (v: number) => void; onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => { if (draft !== value) onCommit(draft); };
  return (
    <label className="slider" title={title}>
      <span>{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={draft} aria-label={label}
        onChange={(e) => { const v = Number(e.target.value); setDraft(v); onPreview(v); }}
        onPointerUp={commit} onKeyUp={commit} onBlur={commit}
      />
      <output>{show(draft)}</output>
    </label>
  );
}

/** Native colour picker: previews while the picker is open, commits when it closes. */
function ColourControl({ value, onPreview, onCommit }: { value: string; onPreview: (c: string) => void; onCommit: (c: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const el = ref.current!;
    // The browser's own "change" fires once, when the picker is dismissed (React's onChange fires on every move).
    const done = () => commit.current(el.value);
    el.addEventListener('change', done);
    return () => el.removeEventListener('change', done);
  }, []);
  return (
    <label className="slider colour">
      <span>Colour</span>
      <input ref={ref} type="color" defaultValue={value} aria-label="Base colour" onInput={(e) => onPreview(e.currentTarget.value)} />
      <output className="mono">{value}</output>
    </label>
  );
}

export function MaterialSection({ targets, scope }: { targets: CadObject[]; scope?: string }) {
  const thumbs = useMaterialThumbnails();
  const first = targets[0];
  const look = resolveLook(first);
  const ids = targets.map((o) => o.id);
  const mixed = targets.some((o) => (o.material ?? '') !== (first.material ?? ''));
  const [category, setCategory] = useState<MaterialCategory>(look.preset?.category ?? 'Metal');
  // Follow the selection: show the shelf the selected object's material sits on.
  useEffect(() => { if (look.preset) setCategory(look.preset.category); }, [first.id, look.preset?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (values: MaterialValues) => api.command({ type: 'material', ...(ids.length === 1 ? { target: ids[0] } : { targets: ids }), ...values })
    .then((r) => { if (!r.ok) lookPreview.clear(); return r; });
  const preview = (patch: LookPatch) => lookPreview.set(ids, patch);
  const customised = targets.some(isCustomised);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const [lo, hi] = APPEARANCE_LIMITS.opacity;

  return (
    <>
      <h3>Material {targets.length > 1 && <span className="count">{targets.length} objects</span>}</h3>
      <div className="mat-current">
        {thumbs.get(mixed ? '' : look.preset?.id ?? 'default')
          ? <img src={thumbs.get(look.preset?.id ?? 'default')} alt="" />
          : <span className="mat-swatch" style={{ background: mixed ? 'var(--raised)' : look.color }} />}
        <div>
          <strong>{mixed ? 'Mixed materials' : look.label}</strong>
          <small>{mixed ? 'Pick one to apply it to all' : look.preset ? `${look.preset.category}${customised ? ' · adjusted' : ''}` : 'Plain colour, no material'}</small>
        </div>
        <button
          className="icon-btn" type="button" disabled={!customised} aria-label="Reset material"
          title={customised ? 'Reset: drop the adjustments and return to the preset as it comes' : 'Nothing to reset'}
          onClick={() => void send({ reset: true })}
        ><RotateCcw size={13} /></button>
        <button
          className="icon-btn" type="button" disabled={!targets.some((o) => o.material || o.appearance)} aria-label="Remove material"
          title="Remove the material: back to the default look in the object's colour"
          onClick={() => void send({ material: 'default' })}
        ><X size={13} /></button>
      </div>

      <div className="mat-tabs" role="tablist" aria-label="Material categories">
        {MATERIAL_CATEGORIES.map((c) => (
          <button key={c} type="button" role="tab" aria-selected={c === category} className={c === category ? 'on' : ''} onClick={() => setCategory(c)}>{c}</button>
        ))}
      </div>
      <div className="mat-grid">
        {MATERIAL_PRESETS.filter((p) => p.category === category).map((p) => {
          const on = !mixed && first.material === p.id;
          return (
            <button key={p.id} type="button" className={`mat-tile${on ? ' on' : ''}`} aria-pressed={on} title={`${p.label} — apply to ${scope ?? (targets.length > 1 ? `all ${targets.length} selected objects` : 'this object')}`} onClick={() => void send({ material: p.id })}>
              {thumbs.get(p.id) ? <img src={thumbs.get(p.id)} alt="" /> : <span className="mat-swatch" style={{ background: p.color }} />}
              <span>{p.label}</span>
            </button>
          );
        })}
      </div>

      <div className="mat-controls">
        <ColourControl key={`${first.id}:${look.color}`} value={look.color} onPreview={(color) => preview({ color })} onCommit={(color) => color !== look.color && void send({ color })} />
        <Slider
          label="Roughness" min={0} max={1} step={0.01} value={look.roughness} show={(v) => v.toFixed(2)} title="0 = mirror smooth, 1 = fully matte"
          onPreview={(roughness) => preview({ roughness })} onCommit={(roughness) => void send({ roughness })}
        />
        <Slider
          label="Metalness" min={0} max={1} step={0.01} value={look.metalness} show={(v) => v.toFixed(2)} title="0 = non-metal, 1 = metal"
          onPreview={(metalness) => preview({ metalness })} onCommit={(metalness) => void send({ metalness })}
        />
        <Slider
          label="Opacity" min={lo} max={hi} step={0.01} value={look.opacity} show={pct}
          title={look.transmissive ? 'Glass: lower lets more light through; roughness blurs what is behind' : '100% = solid; lower lets what is behind show through'}
          onPreview={(opacity) => preview({ opacity })} onCommit={(opacity) => void send({ opacity })}
        />
      </div>

      <details className="mat-adv">
        <summary><ChevronRight size={12} /> Texture <span className="muted">{look.texture ? TEXTURE_INFO[look.texture].label : 'None'}</span></summary>
        <div className="mat-controls">
          <label className="slider">
            <span>Pattern</span>
            <select value={look.texture ?? 'none'} aria-label="Texture" onChange={(e) => void send({ texture: e.target.value })}>
              <option value="none">None</option>
              {TEXTURES.map((t) => <option key={t} value={t}>{TEXTURE_INFO[t].label}</option>)}
            </select>
          </label>
          {look.texture && (
            <>
              <Slider
                label="Scale" min={0.25} max={4} step={0.05} value={look.textureScale} show={(v) => `× ${v.toFixed(2)}`}
                title={`One repeat covers ${Math.round(TEXTURE_INFO[look.texture].tile * look.textureScale)} mm`}
                onPreview={(textureScale) => preview({ textureScale })} onCommit={(textureScale) => void send({ textureScale })}
              />
              <Slider
                label="Rotation" min={0} max={345} step={15} value={look.textureRotation} show={(v) => `${v}°`}
                onPreview={(textureRotation) => preview({ textureRotation })} onCommit={(textureRotation) => void send({ textureRotation })}
              />
              <p className="muted">Mapped in millimetres from each face, so the pattern keeps its size when the object is resized.</p>
            </>
          )}
        </div>
      </details>
      <p className="muted">
        {targets.length > 1 ? `Applies to ${scope ?? `all ${targets.length} selected objects`}; each stays editable on its own. ` : ''}
        Visual finish only — no weight or strength data.
      </p>
    </>
  );
}
