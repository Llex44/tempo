/**
 * Wording helpers shared by the debrief rules. Every string a player reads goes through these,
 * so times, numbers and units look the same everywhere.
 */

/** ms -> "m:ss". */
export function fmtTime(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

/** Rounds to `decimals` and drops a trailing ".0". */
export function fmtNum(n: number, decimals = 0): string {
  const f = 10 ** decimals;
  const r = Math.round(n * f) / f;
  const s = r.toFixed(decimals);
  const trimmed = decimals > 0 ? s.replace(/\.0+$/, '') : s;
  // thousands separator for big integers
  const [int, frac] = trimmed.split('.');
  const withSep = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return frac ? `${withSep}.${frac}` : withSep;
}

/** 2140 -> "2.1k gold", 850 -> "850 gold". */
export function fmtGold(n: number): string {
  const a = Math.abs(n);
  if (a >= 1000) return `${fmtNum(a / 1000, 1)}k gold`;
  return `${fmtNum(a)} gold`;
}

/** 0.623 -> "62%". */
export function fmtPct(frac: number): string {
  return `${Math.round(frac * 100)}%`;
}

export function plural(n: number, one: string, many?: string): string {
  return `${fmtNum(n)} ${n === 1 ? one : (many ?? `${one}s`)}`;
}

/** Number words for small counts, used at the start of titles ("Two solo deaths..."). */
export function countWord(n: number): string {
  const words = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  return n >= 0 && n < words.length ? words[n] : fmtNum(n);
}

/** ["a","b","c"] -> "a, b and c". */
export function joinList(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Timestamps list, e.g. "3:12, 7:40 and 12:05". */
export function fmtTimes(ts: number[]): string {
  return joinList(ts.map(fmtTime));
}

export const OBJECTIVE_LABEL: Record<string, string> = {
  DRAGON: 'dragon',
  ELDER: 'Elder Dragon',
  BARON: 'Baron',
  HERALD: 'Rift Herald',
  GRUBS: 'Void Grubs',
  ATAKHAN: 'Atakhan',
};

/** Sentence-case first letter. */
export function cap(s: string): string {
  return s.length ? s[0].toUpperCase() + s.slice(1) : s;
}

/** Defensive: strip em/en dashes in case one sneaks in from data (e.g. a profile tip). */
export function clean(s: string): string {
  return s.replace(/\s*[–—]\s*/g, ', ').replace(/\s+/g, ' ').trim();
}
