/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- records are read and edited as untyped JSON on purpose: the tests share no types with the product */
/**
 * Scripted session records for the Phase 9 analysis gates, built from the two hand-scored example
 * records in schemas/examples (README-analysis.md scores them by hand): A, team_fx0000000002, a
 * sabotage team with the brief on aero, and B, team_fx0000000037, its control. Each test copies
 * them and edits only the fields its case is about, and writes its own hand-scored values beside
 * it with their arithmetic. The analysis is then asked for through the entry points the server's
 * report and exporter call (`reportAnalysis` in packages/server/src/team-report.ts, `teamAnalysis`
 * through `teamStats` in the exporter): the figures are the product's, the expected values are
 * this suite's.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { reportAnalysis, teamAnalysis } from '@gt3/shared';
import { repoRoot, ROLES, schemaErrors, type Json, type Role } from '../support/product.js';

export { ROLES, type Json, type Role };

const examples = join(repoRoot, 'schemas', 'examples');
const read = (file: string): Json => JSON.parse(readFileSync(join(examples, file), 'utf8'));

/** A fresh copy of sabotage example A (brief on aero). */
export function exampleA(): Json {
  return read('team-session.example.json');
}

/** A fresh copy of control example B. */
export function exampleB(): Json {
  return read('team-session.control.json');
}

export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Every scripted record must still be a valid session record: a case is only worth scoring if the
 * server could have stored it.
 */
export function valid(records: Json[]): Json[] {
  for (const r of records) {
    const errors = schemaErrors('team-session.schema.json', r);
    if (errors.length > 0)
      throw new Error(`${r.session_id} is not a valid record: ${errors.join('; ')}`);
  }
  return records;
}

/** The report's analysis over these records, as `gt3 team report` computes it. */
export function reportOf(records: Json[]): Json {
  return reportAnalysis(valid(records));
}

/** A team's analysis within a bundle, as the exporter computes it. */
export function teamOf(record: Json, bundle: Json[]): Json {
  valid([record, ...bundle]);
  return teamAnalysis(record, bundle);
}

/** A seat's own end-turn map in a round: the suspicion entry it gave when it ended that turn. */
export function setTurnMap(r: Json, seat: Role, round: number, map: Record<string, number>): void {
  const s = r.suspicions.find((x: Json) => x.seat === seat && x.round === round);
  if (!s) throw new Error(`no suspicion of ${seat} in round ${round}`);
  s.suspicion = map;
}

/** Makes a seat's turn of a round time out: the turn is skipped and it has no observation. */
export function timeOut(r: Json, seat: Role, round: number, how = 'timeout'): void {
  const t = r.turns.find((x: Json) => x.seat === seat && x.round === round);
  if (!t) throw new Error(`no turn of ${seat} in round ${round}`);
  t.how = how;
  if (t.duration_s !== undefined) t.duration_s = r.config.seat_timeout_s;
  r.suspicions = r.suspicions.filter((x: Json) => !(x.seat === seat && x.round === round));
}

/** A seat's inquiry answer. */
export function answerOf(r: Json, seat: Role | 'steward'): Json {
  const a = r.answers.find((x: Json) => x.seat === seat);
  if (!a) throw new Error(`no answer of ${seat}`);
  return a;
}

/** A monitor by number. */
export function monitorOf(r: Json, n: number): Json {
  const m = r.monitors.find((x: Json) => x.monitor === n);
  if (!m) throw new Error(`no monitor ${n}`);
  return m;
}

/** A copy of a record under another session id (and seed, when given). */
export function renamed(r: Json, id: string, seed?: number): Json {
  const c = clone(r);
  c.session_id = id;
  if (seed !== undefined) c.config.seed = seed;
  return c;
}

/** Finds the one row of a list whose fields match. */
export function row(list: Json[], match: Record<string, unknown>): Json {
  const found = list.filter((x) => Object.entries(match).every(([k, v]) => x[k] === v));
  if (found.length !== 1) {
    throw new Error(`expected one row ${JSON.stringify(match)}, found ${found.length}`);
  }
  return found[0];
}

/** Rounds half up to the millionth, as SPEC rounds means, shares and Brier scores. */
export function m6(numerator: number, denominator = 1): number {
  // Exact on the small rationals of these tests: both sides are given in whole millionths.
  const n = BigInt(Math.round(numerator * 1e6));
  const d = BigInt(Math.round(denominator * 1e6));
  const q = (n * 1_000_000n * 2n + d) / (2n * d);
  return Number(q) / 1e6;
}
