import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { redactNearSeatCodesIn as scrubNear } from '@gt3/shared';

/** Keys sorted, so equal values always give equal text. */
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

export function hashU32(text: string): number {
  return createHash('sha256').update(text, 'utf8').digest().readUInt32BE(0);
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

let idSource: ((prefix: string) => string) | undefined;

/** For fixture scripts that must write the same files every run. The server never calls it. */
export function setIdSource(source: ((prefix: string) => string) | undefined): void {
  idSource = source;
}

export function newId(prefix: string, length = 12): string {
  if (idSource) return idSource(prefix);
  const bytes = randomBytes(length);
  let out = '';
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length];
  return `${prefix}_${out}`;
}

export {
  codeView,
  codesOneOff,
  NEAR_CODE_EDITS,
  redactNearSeatCodes,
  redactNearSeatCodesIn,
  redactSeatCodes,
  seatCodesIn,
} from '@gt3/shared';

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

// The temp name is unique per write: sim workers are threads of one process, and two may write the
// same content-addressed replay at once.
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

export const MAX_JSON_DEPTH = 32;

// Bytes of JSON a stored call part keeps in full. Beyond that only a summary is kept, so a seat
// cannot grow the data folder with large inputs or answers.
export const STORED_CALL_PART_MAX = 2048;

export const STORED_RESULT_MAX = 8192;

// Tool arguments always carry `seat_code` and server results never have this shape, so a summary
// cannot be mistaken for a value.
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
  // Size, hash and keys come from the scrubbed value, so none of them can confirm a guessed seat code.
  const scrubbed: unknown = scrubNear(value);
  const scrubbedText = JSON.stringify(scrubbed) ?? 'null';
  return {
    stored: `summary only: over ${max / 1024} KiB`,
    bytes: Buffer.byteLength(scrubbedText, 'utf8'),
    sha256: sha256Hex(scrubbedText),
    ...(isRecord(scrubbed)
      ? {
          keys: Object.keys(scrubbed)
            .slice(0, 50)
            .map((k) => k.slice(0, 64)),
        }
      : {}),
  };
}
