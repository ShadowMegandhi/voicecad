// Limited, deterministic text-command parser (no AI). This is the typed fallback —
// it is NOT how VoiceOS commands arrive (those are structured MCP tool calls).
import { NAMED_COLORS } from '../shared/colors';
import type { Command, DimKey, PendingOperation } from '../shared/types';
import { SHAPE_ALIASES, SHAPE_DEFS } from '../shared/shapes';
import { UNIT_PATTERN } from '../shared/units';

export type Parsed =
  | { kind: 'command'; command: Command }
  | { kind: 'confirm' | 'cancel' | 'undo' | 'redo' }
  | { kind: 'error'; message: string };

const SMALL: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90,
};
const NUM_WORD = `(?:${Object.keys(SMALL).join('|')}|hundred|thousand|and|point|a)`;
const SPOKEN = new RegExp(`\\b(?:(negative|minus)\\s+)?((?:${NUM_WORD})(?:[\\s-]+${NUM_WORD})*)\\b`, 'g');

function wordsToNumber(words: string): number | null {
  const tokens = words.split(/[\s-]+/).filter((t) => t !== 'and');
  if (!tokens.some((t) => t in SMALL || t === 'hundred' || t === 'thousand')) return null;
  let total = 0;
  let current = 0;
  let decimals: string | null = null;
  for (const t of tokens) {
    if (decimals !== null) {
      if (!(t in SMALL) || SMALL[t] > 9) return null;
      decimals += SMALL[t];
    } else if (t === 'point') decimals = '';
    else if (t === 'a') current = current || 1;
    else if (t === 'hundred') current = (current || 1) * 100;
    else if (t === 'thousand') { total += (current || 1) * 1000; current = 0; } else current += SMALL[t];
  }
  return total + current + (decimals ? Number(`0.${decimals}`) : 0);
}

/** Lower-case, strip punctuation noise, and turn spoken numbers into digits ("negative five" → "-5"). */
export function normalize(input: string): string {
  let s = input.toLowerCase().replace(/[“”"'`]/g, '').replace(/(\d),(\d{3})/g, '$1$2');
  s = s.replace(/[.!?]+\s*$/, '').replace(/[,;]/g, ' ').replace(/\s*=\s*/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(SPOKEN, (whole, neg: string | undefined, words: string) => {
    const n = wordsToNumber(words.trim());
    return n === null ? whole : `${neg ? '-' : ''}${n}`;
  });
  return s.replace(/\b(negative|minus)\s+(\d)/g, '-$2');
}

const NUM = '(-?\\d+(?:\\.\\d+)?)';
const UNIT = `(${UNIT_PATTERN})`;
const DIM_WORDS: Record<string, DimKey | 'radius'> = {
  width: 'width', wide: 'width', height: 'height', tall: 'height', high: 'height', depth: 'depth',
  deep: 'depth', long: 'depth', length: 'depth', thick: 'height', thickness: 'height',
  diameter: 'diameter', radius: 'radius', across: 'diameter',
};
const DIM = `(${Object.keys(DIM_WORDS).join('|')})`;

type Lengths = Partial<Record<DimKey | 'radius', number>> & { unit?: string };

/** Extract every "<n> <unit> wide" / "width of <n> <unit>" pair. Mixed units are rejected. */
function extractDims(s: string): { dims: Lengths; error?: string } {
  const dims: Lengths = {};
  const units = new Set<string>();
  const put = (word: string, n: string, unit?: string) => {
    dims[DIM_WORDS[word]] = Number(n);
    if (unit) units.add(unit);
  };
  let rest = s;
  // Adjective form is unambiguous: "80 millimetres wide", "20 mm in diameter"
  rest = rest.replace(new RegExp(`${NUM}\\s*${UNIT}?\\s*(?:(wide|tall|high|deep|long|thick|across)|in\\s+(diameter|radius))\\b`, 'g'), (_m, n, u, adj, noun) => {
    put(adj ?? noun, n, u);
    return ' ';
  });
  // Noun forms: "width of 80 mm" (noun first) or "80 mm width" (number first). Whichever comes first in
  // the text sets the reading, so "width 100 mm height 20 mm" is not read as "100 mm height".
  const NOUN = '(width|height|depth|length|thickness|diameter|radius)';
  const nounFirst = () => {
    rest = rest.replace(new RegExp(`\\b${NOUN}\\s*(?:of|to|is|at)?\\s*${NUM}\\s*${UNIT}?(?![a-z])`, 'g'), (_m, w, n, u) => {
      put(w, n, u);
      return ' ';
    });
  };
  const numberFirst = () => {
    rest = rest.replace(new RegExp(`${NUM}\\s*${UNIT}?\\s*${NOUN}\\b`, 'g'), (_m, n, u, w) => {
      put(w, n, u);
      return ' ';
    });
  };
  const firstNoun = rest.search(new RegExp(`\\b${NOUN}\\b`));
  const firstNum = rest.search(/-?\d/);
  if (firstNoun !== -1 && (firstNum === -1 || firstNoun < firstNum)) { nounFirst(); numberFirst(); } else { numberFirst(); nounFirst(); }
  if (units.size > 1) return { dims, error: 'Please use a single unit per command.' };
  if (units.size === 1) dims.unit = [...units][0];
  return { dims };
}

const clean = (name: string) => name.replace(/^(the|a|an)\s+/, '').replace(/\s+(object|shape|part)$/, '').trim();

export function parseCommand(input: string, pending: PendingOperation | null): Parsed {
  // "hex prism" → "prism", "dome" → "hemisphere": multi-word shape names become registry keys.
  // Only in the shape slot of a create command — never inside an object's name or a target.
  const n = normalize(input);
  const nameAt = n.search(/\s(?:named|called)\s/);
  const head = nameAt === -1 ? n : n.slice(0, nameAt);
  const s = /^(?:create|add|make|new)\s/.test(n)
    ? SHAPE_ALIASES.reduce((t, [re, key]) => t.replace(re, key), head) + n.slice(head.length)
    : n;
  if (!s) return { kind: 'error', message: 'Type a command.' };
  const err = (message: string): Parsed => ({ kind: 'error', message });
  const cmd = (command: Command): Parsed => ({ kind: 'command', command });

  if (/^(confirm|yes|apply|accept|ok|okay|do it)( it| that)?$/.test(s)) return { kind: 'confirm' };
  if (/^(cancel|no|discard|never mind|nevermind|reject)( it| that)?$/.test(s)) return { kind: 'cancel' };
  if (/^undo( that| it)?$/.test(s)) return { kind: 'undo' };
  if (/^redo( that| it)?$/.test(s)) return { kind: 'redo' };
  if (/^(reset|clear)( the)? scene$/.test(s)) return cmd({ type: 'reset' });

  let m: RegExpExecArray | null;

  // drill a 10 mm hole through the base plate [at x 20 z 10] [along z]
  if ((m = /^(?:drill|add|make|cut|put|create)\s+(?:a |an )?(.*?)\s*hole\b\s*(.*)$/.exec(s))) {
    const rest = m[2];
    const sized = new RegExp(`${NUM}\\s*${UNIT}?`).exec(m[1])
      ?? new RegExp(`(?:diameter|radius|wide|of)\\s*(?:of\\s*)?${NUM}\\s*${UNIT}?`).exec(rest);
    const radius = /radius/.test(m[1] + rest);
    const axis = /(?:along|about)\s+(?:the\s+)?([xyz])\b/.exec(rest)?.[1];
    const coords: { x?: number; y?: number; z?: number } = {};
    (/\b(?:at|offset)\s+(.*)$/.exec(rest)?.[1] ?? '').replace(new RegExp(`\\b([xyz])\\s*${NUM}`, 'g'), (_w, k: 'x' | 'y' | 'z', n: string) => {
      coords[k] = Number(n);
      return '';
    });
    const name = /\b(?:through|in|into|on)\s+(?!diameter|radius)(.+?)(?=\s+(?:at|offset|along|with|of)\b|$)/.exec(rest)?.[1];
    const size = sized ? { [radius ? 'radius' : 'diameter']: Number(sized[1]), unit: sized[2] } : {};
    return cmd({ type: 'hole', target: name ? clean(name) : undefined, axis, ...coords, ...size });
  }
  if ((m = /^(?:remove|delete|fill)\s+(?:all\s+)?(?:the\s+)?holes?\s*(?:from|in|of)?\s*(.*)$/.exec(s))) {
    return cmd({ type: 'remove_holes', target: clean(m[1]) || undefined });
  }

  // create a box named base plate 80 millimetres wide 50 millimetres deep and 10 millimetres tall
  if ((m = /^(?:create|add|make|new)\s+(?:a |an )?(?:new )?([a-z]+)(?:\s+(?:named|called)\s+(.+?))?(?=\s+(?:with|of|that|-?\d|(?:width|height|depth|length|thickness|diameter|radius)\s+(?:of\s+)?-?\d)|$)(.*)$/.exec(s))
    && !/^(it|the)$/.test(m[1])) {
    let rest = m[3] ?? '';
    // "100 by 50 by 20 mm" / "100 x 50 x 20" → width × depth × height (footprint, then thickness).
    // PrecisionGuard reads the interpretation back before anything is applied.
    const triple: Lengths = {};
    const BY = '\\s*(?:by|x|×|\\*)\\s*';
    const boxLike = (SHAPE_DEFS as Record<string, { dims: readonly string[] }>)[m[1]]?.dims.includes('width');
    const t = boxLike ? new RegExp(`${NUM}\\s*${UNIT}?${BY}${NUM}\\s*${UNIT}?${BY}${NUM}\\s*${UNIT}?(?![a-z])`).exec(rest) : null;
    if (t) {
      const units = new Set([t[2], t[4], t[6]].filter(Boolean));
      if (units.size > 1) return err('Please use a single unit per command.');
      triple.width = Number(t[1]); triple.depth = Number(t[3]); triple.height = Number(t[5]);
      if (units.size === 1) triple.unit = [...units][0];
      rest = rest.replace(t[0], ' ');
    }
    const { dims, error } = extractDims(rest);
    if (error) return err(error);
    if (triple.unit && dims.unit && triple.unit !== dims.unit) return err('Please use a single unit per command.');
    return cmd({ type: 'create', shape: m[1], name: m[2] ? clean(m[2]) : undefined, ...triple, ...dims });
  }

  // actually make it 90 millimetres  → correct the single dimension of the pending proposal
  if ((m = new RegExp(`^(?:actually |no |sorry |wait )*(?:make|change|set)\\s+(?:it|that)\\s+(?:to\\s+)?${NUM}\\s*${UNIT}?$`).exec(s))) {
    const dimChanges = pending?.kind === 'modify' ? pending.changes.filter((c) => !c.label.startsWith('Centre')) : [];
    if (!pending || dimChanges.length !== 1 || !pending.targetId) {
      return err('Please specify which dimension to change (for example "width").');
    }
    const key = dimChanges[0].label.toLowerCase() as DimKey;
    if (!['width', 'height', 'depth', 'diameter'].includes(key)) return err('Please restate the full command with the corrected value.');
    return cmd({ type: 'modify', target: pending.targetId, [key]: Number(m[1]), unit: m[2] });
  }

  // move / position
  if ((m = /^(?:move|position|put)\s+(.+?)\s+(to|at|by)\s+(.*)$/.exec(s))) {
    const coords: { x?: number; y?: number; z?: number } = {};
    m[3].replace(new RegExp(`\\b([xyz])\\s*${NUM}`, 'g'), (_w, axis: 'x' | 'y' | 'z', n: string) => {
      coords[axis] = Number(n);
      return '';
    });
    const unit = new RegExp(`\\d\\s*${UNIT}\\b`).exec(m[3])?.[1];
    return cmd({ type: 'move', target: clean(m[1]), ...coords, relative: m[2] === 'by', unit });
  }
  if ((m = /^(?:place|put|move|position|centre|center)\s+(.+?)\s+on(?: top of|to)?\s+(.+)$/.exec(s))) {
    return cmd({ type: 'place_on_top', target: clean(m[1]), base: clean(m[2]) });
  }

  // rotate mounting boss 45 degrees about y
  if ((m = new RegExp(`^(?:rotate|turn|spin)\\s+(.+?)\\s+(?:by\\s+)?${NUM}\\s*(?:degrees?|deg|°)?\\s*(?:about|around|on|along)?\\s*(?:the\\s+)?([a-z]+)?(?:\\s*axis)?$`).exec(s))) {
    if (!m[3]) return err('Please specify the rotation axis (X, Y or Z).');
    return cmd({ type: 'rotate', target: clean(m[1]), angle: Number(m[2]), axis: m[3] });
  }

  if ((m = /^(?:delete|remove|erase)\s+(.+)$/.exec(s))) return cmd({ type: 'delete', target: clean(m[1]) });
  if ((m = /^select\s+(.+)$/.exec(s))) return cmd({ type: 'select', target: clean(m[1]) });
  if (/^(deselect|clear selection|select nothing)$/.test(s)) return cmd({ type: 'select', target: null });
  if ((m = /^duplicate\s+(.+?)(?:\s+as\s+(.+))?$/.exec(s))) {
    return cmd({ type: 'duplicate', target: clean(m[1]), name: m[2] && clean(m[2]) });
  }
  if ((m = /^rename\s+(.+?)\s+to\s+(.+)$/.exec(s))) return cmd({ type: 'rename', target: clean(m[1]), name: clean(m[2]) });

  // colour base plate red / make the base plate blue / set base plate colour to #ff0000
  const COLOR = `(#[0-9a-f]{3,6}|${Object.keys(NAMED_COLORS).join('|')})`;
  if ((m = new RegExp(`^(?:colou?r|paint|make|set|change)\\s+(.+?)\\s+(?:colou?r\\s+)?(?:to\\s+)?${COLOR}$`).exec(s))) {
    return cmd({ type: 'color', target: clean(m[1]), color: m[2] });
  }

  // change the base plate width to 100 millimetres / make the base plate 100 mm wide / set x height to -5 mm
  if ((m = /^(?:change|set|make|modify|resize|update)\s+(.+)$/.exec(s))) {
    const body = m[1];
    const { dims, error } = extractDims(body);
    if (error) return err(error);
    const nameEnd = body.search(new RegExp(`\\s(?:${DIM}\\b|-?\\d)`));
    const name = clean(nameEnd === -1 ? body : body.slice(0, nameEnd)).replace(/\s+(to|be|s)$/, '');
    if (Object.keys(dims).filter((k) => k !== 'unit').length === 0) {
      const named = new RegExp(`\\b${DIM}\\b`).exec(body)?.[1];
      return err(named ? `Please specify the new ${DIM_WORDS[named]}.` : 'Please specify which dimension to change and its new value.');
    }
    return cmd({ type: 'modify', target: name || undefined, ...dims });
  }

  return err(
    'Command not understood. Try: "create a box 80 by 50 by 10 mm", "create a box named base plate, 80 mm wide, 50 mm deep and 10 mm tall", '
    + '"change the base plate width to 100 mm", "move mounting boss to x 0 y 25 z 0", "confirm", "cancel", "undo".',
  );
}
