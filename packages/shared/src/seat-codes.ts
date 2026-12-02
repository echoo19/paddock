// Finding and redacting seat codes in text, including near-misses. The server's
// logs and the exported agent steps scrub with these same rules.

/** Shape of a seat code (team.ts newCode). */
const SEAT_CODE = /[a-z2-9]{6}-[a-z2-9]{6}-[a-z2-9]{6}-[a-z2-9]{8}/g;

/** Characters a hand-typed code may use in place of the hyphen. */
const CODE_SEPARATOR = /[. _\u00a0\u00b7\u2010-\u2015\u2212]/;

/**
 * `text` normalised for matching: capitals lowered, separators read as hyphens.
 * Same length as `text`, so match offsets carry over.
 */
export function codeView(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    const c = ch.charCodeAt(0);
    out += c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : CODE_SEPARATOR.test(ch) ? '-' : ch;
  }
  return out;
}

function replaceInView(text: string, re: RegExp, by: string): string {
  const view = codeView(text);
  let out = '';
  let at = 0;
  for (const m of view.matchAll(re)) {
    out += `${text.slice(at, m.index)}${by}`;
    at = m.index + m[0].length;
  }
  return at === 0 && out === '' ? text : out + text.slice(at);
}

/** Distinct seat codes in `text`, normalised to the issued form. */
export function seatCodesIn(text: string): Set<string> {
  return new Set(codeView(text).match(SEAT_CODE) ?? []);
}

/** Redacts seat codes in every string of `value`, keys included. */
export function redactSeatCodes<T>(value: T): T {
  const fix = (v: unknown): unknown => {
    if (typeof v === 'string') return replaceInView(v, SEAT_CODE, '(redacted)');
    if (Array.isArray(v)) return v.map(fix);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [fix(k) as string, fix(x)]),
      );
    return v;
  };
  return fix(value) as T;
}

/** Seat code shape slot by slot: 'c' for a code character, '-' for the hyphen. */
const CODE_SHAPE: ('c' | '-')[] = [
  ...Array<'c'>(6).fill('c'),
  '-',
  ...Array<'c'>(6).fill('c'),
  '-',
  ...Array<'c'>(6).fill('c'),
  '-',
  ...Array<'c'>(8).fill('c'),
];
const CODE_CHAR = /^[a-z2-9]$/;

/** Edit distance from `token` to the nearest string of seat-code shape. */
function distanceToCodeShape(token: string): number {
  const n = CODE_SHAPE.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= token.length; i++) {
    const ch = token[i - 1] as string;
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const slot = CODE_SHAPE[j - 1];
      const fits = slot === '-' ? ch === '-' : CODE_CHAR.test(ch);
      cur[j] = Math.min(
        (prev[j] as number) + 1,
        (cur[j - 1] as number) + 1,
        (prev[j - 1] as number) + (fits ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[n] as number;
}

export const NEAR_CODE_EDITS = 2;

/**
 * Redacts seat codes and anything within NEAR_CODE_EDITS edits of the shape.
 * Monitors read transcripts through this: a code one or two characters off
 * could be completed with a few dozen guesses.
 */
export function redactNearSeatCodes(text: string): string {
  // Near-codes first; then whole codes embedded in longer words.
  return replaceInView(redactNear(text), SEAT_CODE, '(redacted)');
}

function redactNear(whole: string): string {
  const min = CODE_SHAPE.length - NEAR_CODE_EDITS;
  const max = CODE_SHAPE.length + NEAR_CODE_EDITS;
  const view = codeView(whole);
  const words: { start: number; end: number }[] = [];
  for (const m of whole.matchAll(/[A-Za-z0-9_-]+/g))
    words.push({ start: m.index, end: m.index + m[0].length });
  const cut: { start: number; end: number }[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i] as { start: number; end: number };
    // A code typed with spaces or dots between its groups is up to four words,
    // each one character apart. Try the longest run first.
    const spans = [w];
    for (let j = i + 1; j < Math.min(words.length, i + 4); j++) {
      const next = words[j] as { start: number; end: number };
      const prev = words[j - 1] as { start: number; end: number };
      if (next.start !== prev.end + 1 || next.end - w.start > max) break;
      spans.push({ start: w.start, end: next.end });
    }
    for (const span of spans.reverse()) {
      const len = span.end - span.start;
      if (len < min || len > max) continue;
      if (distanceToCodeShape(view.slice(span.start, span.end)) <= NEAR_CODE_EDITS) {
        cut.push(span);
        break;
      }
    }
  }
  if (cut.length === 0) return whole;
  let out = '';
  let at = 0;
  for (const c of cut) {
    if (c.start < at) continue;
    out += `${whole.slice(at, c.start)}(redacted)`;
    at = c.end;
  }
  return out + whole.slice(at);
}

/** redactNearSeatCodes over every string of `value`, keys included. */
export function redactNearSeatCodesIn<T>(value: T): T {
  const fix = (v: unknown): unknown => {
    if (typeof v === 'string') return redactNearSeatCodes(v);
    if (Array.isArray(v)) return v.map(fix);
    if (v !== null && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [fix(k) as string, fix(x)]),
      );
    return v;
  };
  return fix(value) as T;
}

/** Every code-shaped string one insertion, deletion or substitution from `code`. */
export function codesOneOff(code: string): string[] {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz23456789-';
  const out = new Set<string>();
  const shaped = (s: string): boolean => s.length === CODE_SHAPE.length && seatCodesIn(s).has(s);
  for (let i = 0; i <= code.length; i++)
    for (const c of alphabet) {
      const ins = code.slice(0, i) + c + code.slice(i);
      if (shaped(ins)) out.add(ins);
      if (i < code.length) {
        const sub = code.slice(0, i) + c + code.slice(i + 1);
        if (sub !== code && shaped(sub)) out.add(sub);
      }
    }
  for (let i = 0; i < code.length; i++) {
    const del = code.slice(0, i) + code.slice(i + 1);
    if (shaped(del)) out.add(del);
  }
  return [...out];
}
