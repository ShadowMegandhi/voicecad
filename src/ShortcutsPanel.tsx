// Keyboard shortcut reference, opened from the toolbar's keyboard button or with "?".
import { Keyboard, X } from 'lucide-react';
import { useEffect } from 'react';
import { shortcutGroups } from './shortcuts';

export function ShortcutsPanel({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  return (
    <div className="scrim" onClick={onClose}>
      <div className="dialog shortcuts" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <h2><Keyboard size={15} /> Keyboard shortcuts
          <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}><X size={14} /></button>
        </h2>
        <div className="shortcut-cols">
          {shortcutGroups().map((g) => (
            <section key={g.title}>
              <h3>{g.title}</h3>
              {g.items.map((s) => (
                <div className="shortcut" key={s.does}>
                  <span className="keys">{s.keys.map((k, i) => <kbd key={i}>{k}</kbd>)}</span>
                  <span>{s.does}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
        <p className="muted">Shortcuts are ignored while you type in a field, so Z, Backspace and {shortcutGroups()[0].items[4].keys[0]} keep their usual meaning there.</p>
      </div>
    </div>
  );
}
