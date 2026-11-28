// Keyboard shortcuts: when they may fire, how they are written on this platform, and the reference list.

/** True on Apple keyboards, where the main modifier is Command. */
export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || '');

type Keyish = { tagName?: string; type?: string; isContentEditable?: boolean } | null;
const NOT_TEXT = new Set(['range', 'color', 'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image']);

/**
 * Is the keyboard focus somewhere that takes typed text? Modelling shortcuts never fire there, so Z, Backspace,
 * Ctrl/Cmd+A and Ctrl/Cmd+Z keep their normal text-editing meaning. Sliders, colour pickers and buttons are not text.
 */
export function isTyping(target: EventTarget | Keyish): boolean {
  const el = target as Keyish;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true) return true;
  return tag === 'INPUT' && !NOT_TEXT.has(String(el.type ?? 'text').toLowerCase());
}

/** Any form control at all (including sliders), where Home / arrow keys already mean something. */
export function inControl(target: EventTarget | Keyish): boolean {
  const el = target as Keyish;
  return isTyping(el) || (typeof el?.tagName === 'string' && el.tagName.toUpperCase() === 'INPUT');
}

/** "mod+shift+g" → "⇧⌘G" on a Mac, "Ctrl+Shift+G" elsewhere. */
export function keyLabel(combo: string, mac = IS_MAC): string {
  const parts = combo.split('+').map((p) => p.trim());
  const key = parts.pop()!;
  const name = (k: string) => (mac
    ? ({ delete: '⌫', backspace: '⌫', escape: 'Esc' } as Record<string, string>)[k]
    : ({ delete: 'Del', backspace: 'Backspace', escape: 'Esc' } as Record<string, string>)[k]) ?? (k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1));
  if (mac) {
    const sym = { shift: '⇧', mod: '⌘', ctrl: '⌃', alt: '⌥' } as Record<string, string>;
    return ['ctrl', 'alt', 'shift', 'mod'].filter((m) => parts.includes(m)).map((m) => sym[m]).join('') + name(key);
  }
  const word = { shift: 'Shift', mod: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt' } as Record<string, string>;
  return [...['mod', 'ctrl', 'alt', 'shift'].filter((m) => parts.includes(m)).map((m) => word[m]), name(key)].join('+');
}

export interface Shortcut { keys: string[]; does: string }

/** The reference shown in the app. Every entry here is wired in App.tsx / Viewport.tsx. */
export function shortcutGroups(mac = IS_MAC): { title: string; items: Shortcut[] }[] {
  const k = (c: string) => keyLabel(c, mac);
  return [
    {
      title: 'Selection',
      items: [
        { keys: ['Click'], does: 'Select an object' },
        { keys: [mac ? '⇧ Click' : 'Shift+Click'], does: 'Add to or remove from the selection' },
        { keys: ['Hold Z', 'Drag'], does: 'Box select — drag right: fully inside · drag left: anything touched' },
        { keys: ['Hold Z', mac ? '⇧ Drag' : 'Shift+Drag'], does: 'Box select, adding to the selection' },
        { keys: [k('mod+a')], does: 'Select everything' },
        { keys: [k('escape')], does: 'Cancel a box or drawing, then clear the selection' },
      ],
    },
    {
      title: 'Objects',
      items: [
        { keys: [k('delete'), ...(mac ? ['Del'] : ['Backspace'])], does: 'Delete the selection (asks for confirmation)' },
        { keys: [k('mod+d')], does: 'Duplicate the selection' },
        { keys: [k('mod+g')], does: 'Group the selection' },
        { keys: [k('mod+shift+g')], does: 'Ungroup' },
        { keys: ['F2'], does: 'Rename' },
      ],
    },
    {
      title: 'History',
      items: [
        { keys: [k('mod+z')], does: 'Undo' },
        { keys: [k('mod+shift+z'), ...(mac ? [] : ['Ctrl+Y'])], does: 'Redo' },
      ],
    },
    {
      title: 'View',
      items: [
        { keys: ['F'], does: 'Frame the selection' },
        { keys: ['Home'], does: 'Frame the whole scene' },
        { keys: ['Drag'], does: 'Orbit' },
        { keys: ['Right-drag'], does: 'Pan' },
        { keys: ['Scroll'], does: 'Zoom' },
        { keys: ['?'], does: 'Show this list' },
      ],
    },
  ];
}
