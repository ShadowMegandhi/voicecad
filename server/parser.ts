// Limited, deterministic text-command parser (no AI). This is the typed fallback —
// it is NOT how VoiceOS commands arrive (those are structured MCP tool calls).
import { NAMED_COLORS } from '../shared/colors';
import { MATERIAL_PHRASES, parseMaterial } from '../shared/materials';
import type { Command, DimKey, PendingOperation } from '../shared/types';
import { SHAPE_ALIASES, SHAPE_DEFS } from '../shared/shapes';
import { UNIT_PATTERN, toMm } from '../shared/units';

export type Parsed =
  | { kind: 'command'; command: Command }
  | { kind: 'confirm' | 'cancel' | 'undo' | 'redo' }
  | { kind: 'error'; message: string; unknown?: boolean };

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

const ADJ = '(wide|tall|high|deep|long|thick|across)';
const NOUN = '(width|height|depth|length|thickness|diameter|radius)';

/**
 * Extract every dimension from phrases like "80 millimetres wide", "20 mm in diameter",
 * "width of 300 cm", "height 1m". If any unit is given, every value is converted to millimetres
 * here, so one command may mix units ("height 1 m, width 300 cm").
 */
function extractDims(s: string): { dims: Lengths; error?: string } {
  const found: { key: DimKey | 'radius'; n: number; unit?: string }[] = [];
  const take = (pattern: string, order: 'num-word' | 'word-num', text: string) =>
    text.replace(new RegExp(pattern, 'g'), (...g: string[]) => {
      const [n, unit, word] = order === 'num-word' ? [g[1], g[2], g[3] ?? g[4]] : [g[2], g[3], g[1]];
      found.push({ key: DIM_WORDS[word], n: Number(n), unit });
      return ' ';
    });
  // 1. "80 mm wide", "20 mm in diameter"   2. "width of 300 cm", "height 1m"   3. "20 mm diameter"
  let rest = take(`${NUM}\\s*${UNIT}?\\s*(?:${ADJ}|in\\s+${NOUN})\\b`, 'num-word', s);
  rest = take(`\\b${NOUN}\\s*(?:of|to|is|at)?\\s*${NUM}\\s*${UNIT}?(?![a-z])`, 'word-num', rest);
  take(`${NUM}\\s*${UNIT}?\\s*${NOUN}\\b`, 'num-word', rest);
  const dims: Lengths = {};
  const anyUnit = found.some((f) => f.unit);
  for (const f of found) dims[f.key] = anyUnit ? toMm(f.n, f.unit) : f.n;
  if (anyUnit) dims.unit = 'mm';
  return { dims };
}

const clean = (name: string) => name.replace(/^(the|a|an)\s+/, '').replace(/\s+(object|shape|part)$/, '').trim();

/**
 * "can you build me a desk" → "build me a desk"; "i'd like a desk" → "i want a desk".
 * Courtesy words carry no modelling meaning, so they are dropped before any pattern is tried.
 * (normalize() has already removed apostrophes and the trailing question mark.)
 */
export const stripPolite = (s: string) => s
  .replace(/^(?:(?:hey|hi|ok|okay|please|can you|could you|would you|will you)\s+)+/, '')
  .replace(/^(?:id|i would) like you to\s+/, '')
  .replace(/^(?:id|i would) like\s+/, 'i want ')
  .replace(/^please\s+/, '')
  .replace(/\s+please$/, '');

export function parseCommand(input: string, pending: PendingOperation | null): Parsed {
  // "hex prism" → "prism", "dome" → "hemisphere": multi-word shape names become registry keys.
  // Only in the shape slot of a create command — never inside an object's name or a target.
  const n = stripPolite(normalize(input));
  const nameAt = n.search(/\s(?:named|called)\s/);
  const head = nameAt === -1 ? n : n.slice(0, nameAt);
  const s = /^(?:please )?(?:create|add|make|build|new|i want|i need|give me)\s/.test(n)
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

  // draw a line 500 mm long, 20 mm wide and 10 mm tall [at 30 degrees] [from x 0 z 0]
  if ((m = /^(?:draw|sketch)\s+(?:me\s+)?(?:a |an )?(?:straight )?(?:line|wall|bar|beam)(?:\s+(?:named|called)\s+(.+?))?(?=\s+(?:with|of|that|from|at|-?\d|length|width|height)|$)(.*)$/.exec(s))
    || (m = /^(?:create|make|add)\s+(?:me\s+)?(?:a |an )?(?:straight )?(?:line|wall)(?:\s+(?:named|called)\s+(.+?))?(?=\s+(?:with|of|that|from|at|-?\d|length|width|height)|$)(.*)$/.exec(s))) {
    let rest = m[2] ?? '';
    let angle = 0;
    rest = rest.replace(new RegExp(`\\b(?:at|angled at|at an angle of)\\s+${NUM}\\s*(?:degrees?|deg|°)`), (_w, a: string) => { angle = Number(a); return ' '; });
    const start = { x: 0, z: 0 };
    rest = rest.replace(new RegExp(`\\bfrom\\s+x\\s*${NUM}\\s+z\\s*${NUM}`), (_w, x: string, z: string) => { start.x = Number(x); start.z = Number(z); return ' '; });
    const { dims } = extractDims(rest);
    const missing = [dims.depth === undefined && 'length', dims.width === undefined && 'width', dims.height === undefined && 'height'].filter(Boolean);
    if (missing.length) return err(`Please specify the ${missing.join(', ').replace(/, ([^,]*)$/, ' and $1')} of the line, for example "draw a line 500 mm long, 20 mm wide and 10 mm tall".`);
    const rad = (angle * Math.PI) / 180;
    return cmd({
      type: 'path', name: m[1] ? clean(m[1]) : undefined, unit: dims.unit, width: dims.width, height: dims.height,
      // Typed start coordinates share the unit of the stated sizes; 0° runs along +X, 90° runs away (−Z).
      points: [start, { x: start.x + dims.depth! * Math.cos(rad), z: start.z - dims.depth! * Math.sin(rad) }],
    });
  }

  // create a box named base plate 80 millimetres wide 50 millimetres deep and 10 millimetres tall
  if ((m = /^(?:please )?(?:create|add|make|build|new|i want|i need|give me)\s+(?:me )?(?:a |an )?(?:new )?([a-z]+)(?:\s+(?:named|called)\s+(.+?))?(?=\s+(?:with|of|that|thats|which|about|around|roughly|approximately|-?\d|(?:width|height|depth|length|thickness|diameter|radius)\s+(?:of\s+)?-?\d)|$)(.*)$/.exec(s))
    && !/^(it|the)$/.test(m[1])) {
    let rest = m[3] ?? '';
    // "100 by 50 by 20 mm" / "100 x 50 x 20" → width × depth × height (footprint, then thickness), for
    // shapes with those three parameters. PrecisionGuard reads the interpretation back before anything is applied.
    const triple: Lengths = {};
    const boxLike = (SHAPE_DEFS as Record<string, { dims: readonly string[] }>)[m[1]]?.dims.includes('width');
    const BY = '\\s*(?:by|x|×|\\*)\\s*';
    const t = boxLike ? new RegExp(`${NUM}\\s*${UNIT}?${BY}${NUM}\\s*${UNIT}?${BY}${NUM}\\s*${UNIT}?(?![a-z])`).exec(rest) : null;
    if (t) {
      const units = [t[2], t[4], t[6]];
      const shared = units.filter(Boolean).at(-1); // "100 by 50 by 20 mm": one trailing unit covers all three
      const mm = (v: string, u?: string) => (shared ? toMm(Number(v), u ?? shared) : Number(v));
      triple.width = mm(t[1], units[0]); triple.depth = mm(t[3], units[1]); triple.height = mm(t[5], units[2]);
      if (shared) triple.unit = 'mm';
      rest = rest.replace(t[0], ' ');
    }
    const { dims: named, error } = extractDims(rest);
    if (error) return err(error);
    const dims = { ...triple, ...named };
    if (m[1] === 'desk' || m[1] === 'table') {
      return cmd({ type: 'table', kind: m[1], name: m[2] ? clean(m[2]) : undefined, ...dims });
    }
    return cmd({ type: 'create', shape: m[1], name: m[2] ? clean(m[2]) : undefined, ...dims });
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

  // Grouping: "group these as computer", "group case and fan as computer", "ungroup the desk",
  // "remove the board from the group", "add the fan to the computer group", "select all parts of the computer".
  const SELECTION = /^(?:these|them|this|it|the selection|(?:the |all )?selected(?: objects| parts| ones)?|everything selected)$/;
  if ((m = /^group\s+(.+?)(?:\s+together)?(?:\s+(?:as|named|called|into)\s+(?:a group (?:named|called)\s+)?(.+))?$/.exec(s))) {
    const name = m[2] ? clean(m[2]) : undefined;
    if (SELECTION.test(m[1])) return cmd({ type: 'group', name });
    return cmd({ type: 'group', name, targets: m[1].split(/\s+and\s+/).map(clean).filter(Boolean) });
  }
  if ((m = /^ungroup(?:\s+(.+))?$/.exec(s))) {
    return cmd({ type: 'ungroup', target: !m[1] || SELECTION.test(m[1]) ? undefined : clean(m[1]).replace(/\s+group$/, '') });
  }
  if ((m = /^(?:remove|take)\s+(.+?)\s+(?:from|out of)\s+(?:the\s+|its\s+)?(?:.+\s+)?group$/.exec(s))) {
    return cmd({ type: 'ungroup', target: clean(m[1]) });
  }
  if ((m = /^add\s+(.+?)\s+to\s+(?:the\s+)?(.+?)\s+group$/.exec(s))) {
    return cmd({ type: 'group', name: clean(m[2]), targets: SELECTION.test(m[1]) ? undefined : m[1].split(/\s+and\s+/).map(clean).filter(Boolean) });
  }
  if ((m = /^select\s+(?:all\s+)?(?:the\s+)?parts\s+of\s+(.+)$/.exec(s))) return cmd({ type: 'select', target: clean(m[1]) });

  // Resize a whole object or design, keeping proportions:
  //   "make the desk a little bigger" · "make the desk 20% smaller" · "scale the desk by 1.5" · "resize the desk to 1400 mm wide"
  if ((m = /^(?:make|scale|resize|grow|shrink|enlarge)\s+(.+?)\s+(?:(?:by\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s+)?(a little |a little bit |a bit |slightly |a lot |much |way )?(bigger|larger|smaller)$/.exec(s))) {
    const amount = m[2] ? Number(m[2]) : /little|bit|slightly/.test(m[3] ?? '') ? 10 : m[3] ? 50 : 20;
    const grow = m[4] !== 'smaller';
    if (!grow && amount >= 100) return err('Something cannot be 100% smaller or more.');
    return cmd({
      type: 'scale', target: clean(m[1]), factor: grow ? 1 + amount / 100 : 1 - amount / 100,
      assumed: m[2] ? undefined : `${amount}% ${m[4]} — you did not say how much`,
    });
  }
  if ((m = /^(?:scale|resize)\s+(.+?)\s+(by|to)\s+(\d+(?:\.\d+)?)\s*(%|percent|x|times)?$/.exec(s))) {
    const pct = m[4] === '%' || m[4] === 'percent';
    return cmd({ type: 'scale', target: clean(m[1]), factor: pct ? Number(m[3]) / 100 : Number(m[3]) });
  }
  if ((m = new RegExp(`^(?:scale|resize)\\s+(.+?)\\s+to\\s+${NUM}\\s*${UNIT}?\\s*(wide|tall|high|deep|long)$`).exec(s))) {
    const key = DIM_WORDS[m[4]] as 'width' | 'height' | 'depth';
    return cmd({ type: 'scale', target: clean(m[1]), [key]: Number(m[2]), unit: m[3] });
  }

  // Appearance — make the desk top walnut / apply stainless steel to the bracket / set the roughness to 0.3 /
  // make the case matte black / make the window transparent / restore the default material.
  // These come before "remove <object>" so "remove the material from the plate" is not read as a deletion.
  const MAT = `(${MATERIAL_PHRASES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
  const optTarget = (t?: string) => (t ? clean(t) : undefined);
  if ((m = /^(?:restore|use|apply|set)\s+(?:the\s+)?default\s+material(?:\s+(?:on|for|of|to)\s+(.+))?$/.exec(s))
    || (m = /^(?:remove|clear)\s+(?:the\s+)?material(?:\s+(?:from|of|on)\s+(.+))?$/.exec(s))) {
    return cmd({ type: 'material', target: optTarget(m[1]), material: 'default' });
  }
  if ((m = /^reset\s+(?:the\s+)?(?:material|appearance)(?:\s+(?:of|on|for)\s+(.+))?$/.exec(s))) return cmd({ type: 'material', target: optTarget(m[1]), reset: true });
  if ((m = /^(?:set|change|make)\s+(?:the\s+)?(?:material\s+)?(roughness|metalness|metallic|opacity|transparency)(?:\s+(?:of|on|for)\s+(.+?))?\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*(%|percent)?$/.exec(s))) {
    let v = Number(m[3]);
    if (m[4] || v > 1) v /= 100; // "30%" and "30" both mean 0.3
    const key = m[1] === 'metallic' ? 'metalness' : m[1] === 'transparency' ? 'opacity' : m[1] as 'roughness' | 'metalness' | 'opacity';
    return cmd({ type: 'material', target: optTarget(m[2]), [key]: m[1] === 'transparency' ? Math.round((1 - v) * 1000) / 1000 : v });
  }
  if ((m = /^(?:make|turn)\s+(.+?)\s+(transparent|see[- ]through|translucent|opaque|solid)$/.exec(s))) {
    return cmd({ type: 'material', target: clean(m[1]), opacity: /opaque|solid/.test(m[2]) ? 1 : m[2] === 'translucent' ? 0.6 : 0.35 });
  }
  if ((m = new RegExp(`^(?:make|set|change|turn)\\s+(.+?)\\s+(?:material\\s+)?(?:to\\s+|into\\s+)?(?:made of\\s+|out of\\s+)?${MAT}$`).exec(s))) {
    return cmd({ type: 'material', target: clean(m[1]), material: parseMaterial(m[2]) ?? m[2] });
  }
  if ((m = new RegExp(`^(?:use|apply)\\s+${MAT}\\s+(?:for|on|to)\\s+(.+)$`).exec(s))) return cmd({ type: 'material', target: clean(m[2]), material: parseMaterial(m[1]) ?? m[1] });
  if ((m = new RegExp(`^(?:make|set|change|turn|paint)\\s+(.+?)\\s+(?:to\\s+)?(matte|matt|flat|glossy|gloss|shiny)\\s+(${Object.keys(NAMED_COLORS).join('|')})$`).exec(s))) {
    return cmd({ type: 'material', target: clean(m[1]), material: /^(matte|matt|flat)$/.test(m[2]) ? 'matte-paint' : 'glossy-paint', color: m[3] });
  }

  // Must come before "remove <object>" so it is not read as deleting an object.
  if ((m = /^(?:remove|turn off)\s+(?:the\s+)?(?:smoothing|rounded edges|edge rounding)\s+(?:from|on)\s+(.+)$/.exec(s))) {
    return cmd(/smoothing/.test(m[0]) ? { type: 'finish', target: clean(m[1]), smooth: 0 } : { type: 'finish', target: clean(m[1]), bevel: 0 });
  }
  if ((m = /^(?:delete|remove|erase)\s+(.+)$/.exec(s))) return cmd({ type: 'delete', target: clean(m[1]) });
  if ((m = /^select\s+(.+)$/.exec(s))) return cmd({ type: 'select', target: clean(m[1]) });
  if (/^(deselect|clear selection|select nothing)$/.test(s)) return cmd({ type: 'select', target: null });
  if ((m = /^duplicate\s+(.+?)(?:\s+as\s+(.+))?$/.exec(s))) {
    return cmd({ type: 'duplicate', target: clean(m[1]), name: m[2] && clean(m[2]) });
  }
  if ((m = /^rename\s+(.+?)\s+to\s+(.+)$/.exec(s))) return cmd({ type: 'rename', target: clean(m[1]), name: clean(m[2]) });

  // Rounded edges and smoothing — round the edges of the plate 3 mm / smooth the knob
  const unitOf = (u?: string) => (!u ? 'mm' : u.startsWith('c') ? 'cm' : u.startsWith('in') ? 'in' : 'mm');
  const LEN = '(\\d+(?:\\.\\d+)?)\\s*(mm|millimet(?:re|er)s?|cm|centimet(?:re|er)s?|in|inch(?:es)?)?';
  if ((m = new RegExp(`^(?:round|bevel|fillet)\\s+(?:the\\s+)?edges?\\s+(?:of|on)\\s+(.+?)\\s+(?:by\\s+|to\\s+)?${LEN}$`).exec(s))
    || (m = new RegExp(`^(?:round|bevel|fillet)\\s+(.+?)(?:'s|s')?\\s+edges?\\s+(?:by\\s+|to\\s+)?${LEN}$`).exec(s))) {
    return cmd({ type: 'finish', target: clean(m[1]), bevel: Number(m[2]), unit: unitOf(m[3]) });
  }
  if ((m = /^make\s+(?:the\s+)?edges\s+(?:of|on)\s+(.+?)\s+sharp(?:\s+again)?$/.exec(s))) return cmd({ type: 'finish', target: clean(m[1]), bevel: 0 });
  if ((m = /^smooth\s+(?:out\s+)?(.+?)(?:\s+(?:to\s+|at\s+)?level\s+([0-3]))?$/.exec(s))) {
    return cmd({ type: 'finish', target: clean(m[1]), smooth: m[2] ? Number(m[2]) : 2 });
  }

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

  return {
    kind: 'error',
    unknown: true,
    message: 'Command not understood. Try: "create a box named base plate, 80 mm wide, 50 mm deep and 10 mm tall", '
    + '"change the base plate width to 100 mm", "move mounting boss to x 0 y 25 z 0", "confirm", "cancel", "undo".',
  };
}
