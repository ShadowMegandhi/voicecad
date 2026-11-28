// Unit conversion. Everything is stored in millimetres.

export type Unit = 'mm' | 'cm' | 'm' | 'in';

export const MM_PER_UNIT: Record<Unit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };

const ALIASES: Record<string, Unit> = {
  mm: 'mm', millimetre: 'mm', millimetres: 'mm', millimeter: 'mm', millimeters: 'mm',
  cm: 'cm', centimetre: 'cm', centimetres: 'cm', centimeter: 'cm', centimeters: 'cm',
  m: 'm', metre: 'm', metres: 'm', meter: 'm', meters: 'm',
  in: 'in', inch: 'in', inches: 'in', '"': 'in',
};

/** Regex alternation matching any supported unit word (longest first). */
export const UNIT_PATTERN = Object.keys(ALIASES)
  .filter((k) => k !== '"')
  .sort((a, b) => b.length - a.length)
  .join('|');

export class UnitError extends Error {}

/** Resolve a unit name. Undefined defaults to mm; anything unknown throws. */
export function parseUnit(unit: string | undefined | null): Unit {
  if (unit === undefined || unit === null || unit === '') return 'mm';
  const u = ALIASES[String(unit).trim().toLowerCase()];
  if (!u) throw new UnitError(`Unsupported unit "${unit}". Use mm, cm, m or inches.`);
  return u;
}

export function toMm(value: number, unit: string | undefined | null): number {
  const mm = value * MM_PER_UNIT[parseUnit(unit)];
  // Trim floating-point noise (e.g. 2.54 * 10) without losing real precision.
  return Math.round(mm * 1e6) / 1e6;
}

/** Format a millimetre value for display, at most 3 decimals, no trailing zeros. */
export function fmt(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

export function fmtMm(n: number): string {
  return `${fmt(n)} mm`;
}
