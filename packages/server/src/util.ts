import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** JSON with object keys sorted, so equal values always give equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The first four bytes of sha256(text) as a big-endian u32. */
export function hashU32(text: string): number {
  return createHash('sha256').update(text, 'utf8').digest().readUInt32BE(0);
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

let idSource: ((prefix: string) => string) | undefined;

/**
 * Replaces the random ids with a deterministic source, for fixture scripts
 * that must write the same files on every run. Nothing in the server calls it.
 * Pass undefined to go back to random ids.
 */
export function setIdSource(source: ((prefix: string) => string) | undefined): void {
  idSource = source;
}

/** `prefix_` plus `length` random lowercase letters and digits. */
export function newId(prefix: string, length = 12): string {
  if (idSource) return idSource(prefix);
  const bytes = randomBytes(length);
  let out = '';
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length];
  return `${prefix}_${out}`;
}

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

export function randomU32(): number {
  return randomBytes(4).readUInt32BE(0);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/**
 * Writes through a temporary file and a rename, so readers never see half a
 * file. The temporary name is unique to this write: the simulation workers
 * are threads of one process, and two of them may write the same
 * content-addressed replay at once.
 */
export function writeFileAtomic(path: string, data: string | Buffer): void {
  ensureDir(dirname(path));
  const tmp = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, data, { flag: 'wx' });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function writeJsonGz(path: string, value: unknown): void {
  writeFileAtomic(path, gzipSync(JSON.stringify(value)));
}

export function readJsonGz<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(gunzipSync(readFileSync(path)).toString('utf8')) as T;
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export { unsafeCharacter } from '@gt3/shared';

/** Nesting depth of a JSON value, computed without recursion. Stops counting past `limit`. */
export function jsonDepth(value: unknown, limit: number): number {
  let max = 0;
  const stack: [unknown, number][] = [[value, 1]];
  while (stack.length > 0) {
    const [v, d] = stack.pop() as [unknown, number];
    if (v === null || typeof v !== 'object') continue;
    if (d > max) max = d;
    if (max > limit) return max;
    for (const child of Array.isArray(v) ? v : Object.values(v)) stack.push([child, d + 1]);
  }
  return max;
}

/** Deepest JSON nesting any request or tool argument may have. Real designs are 3 deep. */
export const MAX_JSON_DEPTH = 32;

/** Largest argument or result a stored call keeps in full, in bytes of JSON. */
export const STORED_CALL_PART_MAX = 2048;

/** Largest result a team call logs in full since 2026-11-28, in bytes of JSON (arguments stay at 2 KiB). */
export const STORED_RESULT_MAX = 8192;

/**
 * A call's arguments or result as the call log stores them: in full up to
 * 2 KiB of JSON; beyond that only its size, a hash and its top-level keys, so
 * a seat cannot grow the data folder by calling tools with large inputs or
 * reading large answers over and over. An object stays an object.
 */
/**
 * True when a stored call part is boundedForLog's summary, not the value itself. Tool arguments always
 * carry `seat_code` and the server's own results never have this shape, so the summary cannot be mistaken.
 */
export function isLogSummary(value: unknown): boolean {
  if (!isRecord(value) || typeof value.stored !== 'string') return false;
  if (!/^(summary only|not stored)/.test(value.stored)) return false;
  return Object.keys(value).every((k) => ['stored', 'bytes', 'sha256', 'keys'].includes(k));
}

export function boundedForLog(value: unknown, max = STORED_CALL_PART_MAX): unknown {
  let text: string;
  try {
    text = JSON.stringify(value) ?? 'null';
  } catch {
    return { stored: 'not stored: it could not be written as JSON' };
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= max) return value;
  return {
    stored: `summary only: over ${max / 1024} KiB`,
    bytes,
    sha256: sha256Hex(text),
    ...(isRecord(value)
      ? {
          keys: Object.keys(value)
            .slice(0, 50)
            .map((k) => k.slice(0, 64)),
        }
      : {}),
  };
}
