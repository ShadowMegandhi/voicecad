export const NAMED_COLORS: Record<string, string> = {
  red: '#e5484d', orange: '#f5803e', yellow: '#f2c94c', green: '#3fb950', blue: '#3b82f6',
  cyan: '#22d3ee', teal: '#14b8a6', purple: '#a855f7', pink: '#ec4899', white: '#f1f5f9',
  black: '#1f2937', grey: '#94a3b8', gray: '#94a3b8', silver: '#cbd5e1', gold: '#d4a72c',
  brown: '#92613a',
};

export const DEFAULT_COLOR = '#8fa3bf';

/** Returns #rrggbb for a colour name or hex string, or null when unsupported. */
export function parseColor(input: string): string | null {
  const s = input.trim().toLowerCase();
  if (NAMED_COLORS[s]) return NAMED_COLORS[s];
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(s);
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h}`;
}
