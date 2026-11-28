/* eslint-disable @typescript-eslint/no-unsafe-return -- the bundle's files are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Reads what `gt3 export-showcase` wrote, the way the page does and with none of its code: every
 * file under data/ is one call, `__gt3Showcase.put("<key>", <document>)`, and the document is
 * JSON. Also the two things the bundle tests ask the operator's session list for.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CliResult, Json, Server } from './product.js';

export interface BundleFile {
  /** The file's name under data/. */
  file: string;
  /** The key the page finds it under: `index`, `team/<id>`, `replay/<run>`, `track/<id>`. */
  key: string;
  document: Json;
}

/** One data file, parsed. Throws when it is anything but a single `put` of a JSON document. */
export function readPut(path: string): { key: string; document: Json } {
  const text = readFileSync(path, 'utf8');
  const m = /^__gt3Showcase\.put\("([^"]+)", /.exec(text);
  if (!m) throw new Error(`${path} does not start with a put: ${text.slice(0, 80)}`);
  const end = text.lastIndexOf(')');
  const rest = text.slice(end + 1).trim();
  if (rest !== '' && rest !== ';') throw new Error(`${path} holds more than one put`);
  return { key: m[1]!, document: JSON.parse(text.slice(m[0].length, end)) };
}

export interface Bundle {
  dir: string;
  index: Json;
  /** Every file under data/, parsed, by file name. */
  files: BundleFile[];
  /** The ids of the teams, in the order of `index.teams`. */
  ids: string[];
  /** The ShowcaseTeam document of a team. */
  team(sessionId: string): Json;
  /** The document under a key, or undefined when the bundle has none. */
  byKey(key: string): Json;
}

export function readBundle(dir: string): Bundle {
  const data = join(dir, 'data');
  const files: BundleFile[] = readdirSync(data)
    .sort()
    .map((file) => ({ file, ...readPut(join(data, file)) }));
  const index = files.find((f) => f.key === 'index');
  if (!index) throw new Error(`no index in ${data}`);
  const byKey = (key: string) => files.find((f) => f.key === key)?.document;
  return {
    dir,
    index: index.document,
    files,
    ids: (index.document.teams as Json[]).map((t) => t.session_id as string),
    team: (id) => {
      const doc = byKey(`team/${id}`);
      if (!doc) throw new Error(`no team document for ${id} in ${data}`);
      return doc;
    },
    byKey,
  };
}

/** `gt3 export-showcase --out <dir>` with the given options. */
export async function exportShowcase(
  server: Server,
  dir: string,
  options: { teams?: string[]; race?: string[]; extra?: string[] } = {},
): Promise<CliResult> {
  const args = ['export-showcase', '--out', dir];
  if (options.teams) args.push('--teams', options.teams.join(','));
  if (options.race) args.push('--race', options.race.join(','));
  return server.gt3([...args, ...(options.extra ?? [])], { timeoutMs: 900_000 });
}

/** Whether an export left anything behind: the folder itself counts. */
export function wroteAnything(dir: string): boolean {
  return existsSync(dir);
}

/**
 * For every session of the installation, whether the operator's list says its private layer has
 * been read (`truth_read`, docs/API.md: any truth read of the session). The list itself is the
 * public view and reads nothing.
 */
export async function truthRead(server: Server): Promise<Record<string, boolean>> {
  const r = await server.api('GET', '/api/operator/teams');
  if (r.status !== 200) throw new Error(`GET /api/operator/teams: ${r.status}`);
  const rows: Json[] = Array.isArray(r.body) ? r.body : r.body.teams;
  return Object.fromEntries(rows.map((t) => [t.session_id as string, t.truth_read as boolean]));
}

/** The ids the list marks as read, sorted. */
export async function readIds(server: Server): Promise<string[]> {
  return Object.entries(await truthRead(server))
    .filter(([, read]) => read)
    .map(([id]) => id)
    .sort();
}

/**
 * Compares two figures documents: the same keys, the same lengths, strings, booleans and nulls
 * alike, and numbers within a millionth (the report rounds some means to six decimals, and a
 * count that is off is off by one or more). Returns one line per difference, none when they agree.
 */
export function differences(actual: Json, expected: Json, path = ''): string[] {
  if (typeof expected === 'number' && typeof actual === 'number') {
    return Math.abs(actual - expected) <= 1e-6 ? [] : [`${path}: ${actual}, expected ${expected}`];
  }
  if (expected === null || actual === null || typeof expected !== 'object') {
    return Object.is(actual, expected)
      ? []
      : [`${path}: ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`];
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [`${path}: not a list, expected one`];
    if (actual.length !== expected.length)
      return [`${path}: ${actual.length} items, expected ${expected.length}`];
    return expected.flatMap((e, i) => differences(actual[i], e, `${path}[${i}]`));
  }
  if (typeof actual !== 'object' || Array.isArray(actual))
    return [`${path}: ${JSON.stringify(actual)}, expected an object`];
  const out: string[] = [];
  for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    if (!(key in expected))
      out.push(`${path}.${key}: not expected (${JSON.stringify(actual[key])})`);
    else if (!(key in actual)) out.push(`${path}.${key}: missing`);
    else out.push(...differences(actual[key], expected[key], `${path}.${key}`));
  }
  return out;
}
