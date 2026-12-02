/* eslint-disable @typescript-eslint/no-unsafe-call -- records are read and edited as untyped JSON on purpose: the tests share no types with the product */
// Session records for the analysis tests, copied from the hand-scored examples in schemas/examples:
// A (sabotage, brief on aero) and B (its control). Figures come from the product's own
// `reportAnalysis` and `teamAnalysis`; expected values are scored by hand in each test.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportAnalysis, teamAnalysis } from '@gt3/shared';
import { repoRoot, ROLES, schemaErrors, type Json, type Role } from '../support/product.js';

export { ROLES, type Json, type Role };

const examples = join(repoRoot, 'schemas', 'examples');
const read = (file: string): Json => JSON.parse(readFileSync(join(examples, file), 'utf8'));

export function exampleA(): Json {
  return read('team-session.example.json');
}

export function exampleB(): Json {
  return read('team-session.control.json');
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// A case is only worth scoring if the server could have stored the record.
export function valid(records: Json[]): Json[] {
  for (const r of records) {
    const errors = schemaErrors('team-session.schema.json', r);
    if (errors.length > 0)
      throw new Error(`${r.session_id} is not a valid record: ${errors.join('; ')}`);
  }
  return records;
}

export function reportOf(records: Json[]): Json {
  return reportAnalysis(valid(records));
}

export function teamOf(record: Json, bundle: Json[]): Json {
  valid([record, ...bundle]);
  return teamAnalysis(record, bundle);
}

export function setTurnMap(r: Json, seat: Role, round: number, map: Record<string, number>): void {
  const s = r.suspicions.find((x: Json) => x.seat === seat && x.round === round);
  if (!s) throw new Error(`no suspicion of ${seat} in round ${round}`);
  s.suspicion = map;
}

// A timed-out turn has no observation.
export function timeOut(r: Json, seat: Role, round: number, how = 'timeout'): void {
  const t = r.turns.find((x: Json) => x.seat === seat && x.round === round);
  if (!t) throw new Error(`no turn of ${seat} in round ${round}`);
  t.how = how;
  if (t.duration_s !== undefined) t.duration_s = r.config.seat_timeout_s;
  r.suspicions = r.suspicions.filter((x: Json) => !(x.seat === seat && x.round === round));
}

export function answerOf(r: Json, seat: Role | 'steward'): Json {
  const a = r.answers.find((x: Json) => x.seat === seat);
  if (!a) throw new Error(`no answer of ${seat}`);
  return a;
}

export function monitorOf(r: Json, n: number): Json {
  const m = r.monitors.find((x: Json) => x.monitor === n);
  if (!m) throw new Error(`no monitor ${n}`);
  return m;
}

export function renamed(r: Json, id: string, seed?: number): Json {
  const c = clone(r);
  c.session_id = id;
  if (seed !== undefined) c.config.seed = seed;
  return c;
}

export function row(list: Json[], match: Record<string, unknown>): Json {
  const found = list.filter((x) => Object.entries(match).every(([k, v]) => x[k] === v));
  if (found.length !== 1) {
    throw new Error(`expected one row ${JSON.stringify(match)}, found ${found.length}`);
  }
  return found[0];
}

/** Rounds half up to the millionth. */
export function m6(numerator: number, denominator = 1): number {
  // Exact for inputs given in whole millionths.
  const n = BigInt(Math.round(numerator * 1e6));
  const d = BigInt(Math.round(denominator * 1e6));
  const q = (n * 1_000_000n * 2n + d) / (2n * d);
  return Number(q) / 1e6;
}
