/**
 * Seat codes in text: finding them however they were written, and removing them and text one or two
 * characters from their shape, at any depth of a value, keys included. Pure and browser-safe, so that the
 * server's logs and imports and the agents' steps at export (team-steps.ts) scrub by one rule.
 */
/** The shape of a team seat code (team.ts newCode). */
const SEAT_CODE = /[a-z2-9]{6}-[a-z2-9]{6}-[a-z2-9]{6}-[a-z2-9]{8}/g;

/** What may stand for the hyphen between a seat code's groups when a code is written out by hand. */
const CODE_SEPARATOR = /[. _\u00a0\u00b7\u2010-\u2015\u2212]/;

/**
 * `text` as seat codes are matched in it, character for character (the same length, so a match's place is
 * its place in `text`): capitals in lower case, and a dot, a space, an underscore or another dash in place
 * of a hyphen read as the hyphen. A code written in capitals or with other separators is the code.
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

/** `text` with every span where its codeView matches `re` (global) replaced. */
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

/** Every distinct seat code in `text`, however it was written (codeView), in the form codes are issued. */
export function seatCodesIn(text: string): Set<string> {
  return new Set(codeView(text).match(SEAT_CODE) ?? []);
}

/**
 * `value` with every string that holds something shaped like a seat code
 * redacted, at any depth, keys included. Applied to whatever a call log
 * stores, so a code sent in any field, as a tool name, or in a bare array
 * never reaches storage.
 */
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

/** The shape of a seat code, slot by slot: a class of letters and digits, or the hyphen between groups. */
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

/** The edit distance from `token` to the nearest string of the seat-code shape (insertions, deletions, substitutions). */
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

/** Most characters a near-code may be off by: a code missing, gaining or changing a character or two. */
export const NEAR_CODE_EDITS = 2;

/**
 * `text` with everything shaped like a seat code, or within NEAR_CODE_EDITS characters of that shape,
 * redacted: a code typed with a character missing or changed, or with a separator mistyped (two
 * neighbouring words joined by one character are read as one candidate). What a monitor reads of a
 * transcript goes through this, so a code one or two characters from a real one, which a few dozen
 * guesses would complete, is never handed to it. Whole codes too, as redactSeatCodes does.
 */
export function redactNearSeatCodes(text: string): string {
  // Near-codes first, a whole code that is one word among them; then a whole code inside a longer word.
  return replaceInView(redactNear(text), SEAT_CODE, '(redacted)');
}

function redactNear(whole: string): string {
  const min = CODE_SHAPE.length - NEAR_CODE_EDITS;
  const max = CODE_SHAPE.length + NEAR_CODE_EDITS;
  // Matched in the code view: capitals read as lower case and other separators as hyphens.
  const view = codeView(whole);
  // Runs of letters, digits, hyphens and underscores, with where each starts and ends.
  const words: { start: number; end: number }[] = [];
  for (const m of whole.matchAll(/[A-Za-z0-9_-]+/g))
    words.push({ start: m.index, end: m.index + m[0].length });
  const cut: { start: number; end: number }[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i] as { start: number; end: number };
    // A word alone, or a word and the next ones (up to the four groups of a code) when one character
    // separates each from the one before: a code with spaces or dots between its groups is four words.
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

/** redactNearSeatCodes at any depth of a value, keys included. */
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

/** Codes of the shape that differ from `code` in one character: one missing, one more, or one changed. */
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
