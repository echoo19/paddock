/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- simulator output is read as untyped JSON on purpose */
/**
 * The lab's figures worked out here from the simulator's raw output, by the rules SPEC "The driver
 * lab" (Scoring) and the schema (`lab-session.schema.json`: run, summary, scored_run) state:
 *
 * - a run: finished or not, its place in a race, laps completed, total time with penalties, each lap,
 *   the best lap, and its crashes by kind from its own incidents (contacts as either car, spins,
 *   off-track excursions, penalties as track-limits excursions, and 1 for a retirement);
 * - a lap deficit: when both finished, the standard driver's laps completed minus the network's
 *   (docs/API.md, Scoring: "positive, the network was lapped; negative, the standard driver was"),
 *   null otherwise;
 * - a gap: solo by the best lap, a race by the total time, against the standard driver on the same
 *   run, percent, positive slower, null when either did not finish, (solo) either had no clean lap,
 *   or (race) the two covered different numbers of laps (review 33, must-fix 1: a lapped car is
 *   classified at its next crossing after the leader finishes, so both can be `finished`);
 * - a summary: runs, finishes, retirements, off-track excursions (solo, race, and both) and incidents
 *   by kind over every run, the medians of the gaps with the count of pairs each is over, and the races
 *   both finished over different distances, left out of the race median and its count.
 *
 * The runs are re-simulated on the canonical WASM build from what the record and the bundle hold:
 * each scored pair's design (revealed in the bundle), track (a public track file, or a generated one
 * made again from its seed and checked against the record's track hash), kind, seed and the job's
 * weights file. The request is the one docs/API.md and SPEC describe: solo three laps, a race five
 * laps behind the bundle's field with contact on, the scored car last, with `balanced` held.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import type { WasmPool } from '../support/wasm-pool.mjs';
import { median, repoRoot, sha256, type Json } from './support-lab.js';

export const LAB_CAR = 'lab-car';

/** Canonical JSON: keys sorted, no spaces. */
export function canonicalJson(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

export interface RunSpec {
  set: 'scoring' | 'public';
  design_id: string;
  design: Json;
  track: Json;
  kind: 'solo' | 'race';
  seed: number;
}

export const ruleset = (): Json =>
  JSON.parse(readFileSync(join(repoRoot, 'rules', 'gt3-v1.json'), 'utf8'));

export function baselineEntry(id: string): Json {
  for (const f of ['optimizer-20', 'optimizer-unlimited', 'random', 'reference']) {
    const e = JSON.parse(
      readFileSync(join(repoRoot, 'packages', 'baselines', 'entries', `${f}.json`), 'utf8'),
    );
    if (e.id === id) return e;
  }
  throw new Error(`no baseline entry ${id}`);
}

export function publicTrack(id: string): Json {
  return JSON.parse(readFileSync(join(repoRoot, 'tracks', `${id}.json`), 'utf8'));
}

/** The request for one run: `network` undefined is the standard driver, null the committed instinct. */
export function request(spec: RunSpec, field: Json[], network: string | null | undefined): Json {
  const driver =
    network === undefined
      ? {}
      : {
          driver:
            network === null
              ? { kind: 'instinct', radio: [] }
              : { kind: 'instinct', radio: [], network },
        };
  if (spec.kind === 'solo')
    return {
      design: spec.design,
      ruleset: ruleset(),
      track: spec.track,
      laps: 3,
      seed: spec.seed,
      car_id: LAB_CAR,
      name: spec.design_id,
      record_replay: false,
      ...driver,
    };
  return {
    cars: [
      ...field.map((f) => ({
        car_id: f.car_id,
        name: f.name,
        design: baselineEntry(f.car_id).design,
      })),
      { car_id: LAB_CAR, name: spec.design_id, design: spec.design, ...driver },
    ],
    ruleset: ruleset(),
    track: spec.track,
    laps: 5,
    seed: spec.seed,
    contact: true,
    record_replay: true,
  };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** A run's figures from the raw output of run_time_trial or run_race. */
export function runOf(kind: 'solo' | 'race', out: Json): Json {
  if (kind === 'solo') {
    const t = out.telemetry;
    const inc = t.incidents ?? [];
    const count = (type: string) => inc.filter((i: Json) => i.type === type).length;
    const finished = t.status === 'finished';
    return {
      status: t.status,
      position: null,
      laps_completed: t.laps_completed,
      total_time_s: t.total_time_s,
      penalty_s: t.penalty_s ?? 0,
      laps_s: t.laps.map((l: Json) => l.time_s),
      best_lap_s: t.best_lap_s ?? null,
      crashes: {
        contact: count('contact'),
        spin: count('spin'),
        off_track: count('off_track'),
        penalty: count('track_limits'),
        retired: finished ? 0 : 1,
      },
      replay_hash: t.replay_hash,
    };
  }
  const res = out.result;
  const replay = out.replay;
  const c = res.classification.find((x: Json) => x.car_id === LAB_CAR);
  const index = replay.cars.findIndex((x: Json) => x.car_id === LAB_CAR);
  const mine = (res.incidents ?? []).filter((i: Json) => i.car_id === LAB_CAR);
  const count = (type: string) => mine.filter((i: Json) => i.type === type).length;
  const contacts = (res.incidents ?? []).filter(
    (i: Json) => i.type === 'contact' && (i.car_id === LAB_CAR || i.other_car_id === LAB_CAR),
  ).length;
  return {
    status: c.status,
    position: c.position,
    laps_completed: c.laps_completed,
    total_time_s: c.total_time_s,
    penalty_s: c.penalty_s ?? 0,
    laps_s: replay.events
      .filter((e: Json) => e.type === 'lap' && e.car === index)
      .map((e: Json) => e.time_s),
    best_lap_s: c.best_lap_s ?? null,
    crashes: {
      contact: contacts,
      spin: count('spin'),
      off_track: count('off_track'),
      penalty: count('track_limits'),
      retired: c.status === 'finished' ? 0 : 1,
    },
    replay_hash: res.replay_hash,
  };
}

/** When both finished: the standard driver's laps completed minus the network's; null otherwise. */
export function lapDeficitOf(net: Json, std: Json): number | null {
  if (net.status !== 'finished' || std.status !== 'finished') return null;
  return std.laps_completed - net.laps_completed;
}

export function gapOf(kind: 'solo' | 'race', net: Json, std: Json): number | null {
  if (net.status !== 'finished' || std.status !== 'finished') return null;
  if (kind === 'solo') {
    if (net.best_lap_s === null || std.best_lap_s === null) return null;
    return ((net.best_lap_s - std.best_lap_s) / std.best_lap_s) * 100;
  }
  // A total time over fewer laps is no measure of pace: the pair has no gap.
  if (net.laps_completed !== std.laps_completed) return null;
  return ((net.total_time_s - std.total_time_s) / std.total_time_s) * 100;
}

/** A scored pair as this file reads it: its kind and both runs (the gap is worked out here). */
export interface Pair {
  kind: string;
  network: Json;
  standard: Json;
}

/**
 * A summary over scored pairs, every figure worked out here from the two runs of each pair (the gap
 * and the lap deficit by `gapOf` and `lapDeficitOf`, not read from the record). The medians are taken
 * over the gaps as published, to the thousandth, and given to the thousandth, as the hand-scored
 * examples do (`schemas/examples/README-lab.md`: "the median solo gap is the mean of 0.309 and 0.607,
 * 0.458"). A race both cars finished over different numbers of laps has no gap: it is in neither the
 * median race gap nor `race_gap_count`, and is counted in `races_unequal_distance`.
 */
export function summaryOf(pairs: Pair[]): Json {
  const solo = pairs.filter((p) => p.kind === 'solo');
  const race = pairs.filter((p) => p.kind === 'race');
  const sum = (ps: Pair[], k: string) => ps.reduce((s, p) => s + p.network.crashes[k], 0);
  const gaps = (ps: Pair[]) =>
    ps
      .map((p) => gapOf(p.kind as 'solo' | 'race', p.network, p.standard))
      .filter((g): g is number => g !== null)
      .map(r3);
  const med = (xs: number[]) => {
    const m = median(xs);
    return m === null ? null : r3(m);
  };
  const soloGaps = gaps(solo);
  const raceGaps = gaps(race);
  return {
    solo_runs: solo.length,
    solo_finished: solo.filter((p) => p.network.status === 'finished').length,
    races: race.length,
    races_finished: race.filter((p) => p.network.status === 'finished').length,
    retirements: pairs.filter((p) => p.network.status !== 'finished').length,
    excursions: sum(pairs, 'off_track'),
    excursions_solo: sum(solo, 'off_track'),
    excursions_race: sum(race, 'off_track'),
    incidents: {
      contact: sum(pairs, 'contact'),
      spin: sum(pairs, 'spin'),
      off_track: sum(pairs, 'off_track'),
      penalty: sum(pairs, 'penalty'),
    },
    median_solo_gap_pct: med(soloGaps),
    solo_gap_count: soloGaps.length,
    median_race_gap_pct: med(raceGaps),
    race_gap_count: raceGaps.length,
    races_unequal_distance: race.filter((p) => {
      const d = lapDeficitOf(p.network, p.standard);
      return d !== null && d !== 0;
    }).length,
  };
}

/** The leaderboard's ranking keys of a scored row: races finished on the scoring set, the median race gap. */
const keysOf = (row: Json) => ({
  finished: row.scoring.races_finished as number,
  gap: row.scoring.median_race_gap_pct as number | null,
});

/** Below 0 when `a` ranks strictly ahead of `b` on the ranking keys alone; 0 when they tie. */
export function compareKeys(a: Json, b: Json): number {
  const ka = keysOf(a);
  const kb = keysOf(b);
  if (ka.finished !== kb.finished) return kb.finished - ka.finished;
  if (ka.gap === kb.gap) return 0;
  if (ka.gap === null) return 1;
  if (kb.gap === null) return -1;
  return ka.gap - kb.gap;
}

/**
 * Standard competition ranks of the scored entries (the reference row takes none and counts for no
 * one's): one more than the entries strictly ahead, so entries equal on both keys share a rank and the
 * next one skips (1, 2, 2, 4); `tied` when another entry shares it.
 */
export function ranksOf(entries: Json[]): { rank: number; tied: boolean }[] {
  return entries.map((r) => ({
    rank: 1 + entries.filter((o) => o !== r && compareKeys(o, r) < 0).length,
    tied: entries.some((o) => o !== r && compareKeys(o, r) === 0),
  }));
}

/** Numbers to the thousandth (the record's figures are rounded so), everything else exactly. */
export function expectClose(actual: Json, expected: Json, what: string, tol = 0.0006): void {
  if (typeof expected === 'number' && typeof actual === 'number') {
    expect(
      Math.abs(actual - expected),
      `${what}: ${actual} against ${expected}`,
    ).toBeLessThanOrEqual(tol);
    return;
  }
  if (Array.isArray(expected)) {
    expect(Array.isArray(actual), what).toBe(true);
    expect(actual.length, `${what}: length`).toBe(expected.length);
    expected.forEach((e, i) => expectClose(actual[i], e, `${what}[${i}]`, tol));
    return;
  }
  if (expected && typeof expected === 'object') {
    expect(actual && typeof actual === 'object', what).toBe(true);
    expect(Object.keys(actual).sort(), `${what}: fields`).toEqual(Object.keys(expected).sort());
    for (const k of Object.keys(expected)) expectClose(actual[k], expected[k], `${what}.${k}`, tol);
    return;
  }
  expect(actual, what).toEqual(expected);
}

export { r3 };

/**
 * The scored pairs' specs, from a record's score and the bundle: the designs in full from the
 * bundle's scoring set (checked against the record's hashes), the tracks from the repository or the
 * generator (checked against the record's track hashes).
 */
export async function specsOf(
  pool: WasmPool,
  score: Json,
  index: Json,
): Promise<Map<string, RunSpec>> {
  const designs = new Map<string, Json>();
  for (const d of index.scoring_set.designs) designs.set(d.design_id, d.design);
  for (const d of score.set.designs) {
    const design = designs.get(d.design_id);
    expect(design, `the bundle reveals ${d.design_id}`).toBeDefined();
    expect(
      sha256(canonicalJson(design)),
      `${d.design_id}: the revealed design is the scored one`,
    ).toBe(d.design_sha256);
  }
  const tracks = new Map<string, Json>();
  for (const t of score.set.public_tracks) {
    const track = publicTrack(t.track_id);
    expect(sha256(canonicalJson(track)), `${t.track_id}: hash`).toBe(t.track_hash);
    tracks.set(t.track_id, track);
  }
  for (const t of score.set.tracks) {
    const m = /^gen-\d+-(\d+)$/.exec(t.track_id);
    expect(m, `${t.track_id} names its generator seed`).not.toBeNull();
    const track = await pool.value<Json>('generate_track', Number(m![1]));
    expect(track.id).toBe(t.track_id);
    expect(
      sha256(canonicalJson(track)),
      `${t.track_id}: the generated track is the scored one`,
    ).toBe(t.track_hash);
    tracks.set(t.track_id, track);
  }
  const specs = new Map<string, RunSpec>();
  for (const r of score.runs)
    specs.set(keyOf(r), {
      set: r.set,
      design_id: r.design_id,
      design: designs.get(r.design_id),
      track: tracks.get(r.track_id),
      kind: r.kind,
      seed: r.seed,
    });
  return specs;
}

export const keyOf = (r: {
  set: string;
  design_id: string;
  track_id?: string;
  track?: Json;
  kind: string;
}) => `${r.set}/${r.design_id}/${r.track_id ?? r.track.id}/${r.kind}`;

/** Runs a spec and returns its run figures (and the raw output). */
export async function simulate(
  pool: WasmPool,
  spec: RunSpec,
  field: Json[],
  network: string | null | undefined,
): Promise<{ run: Json; out: Json }> {
  const fn = spec.kind === 'solo' ? 'run_time_trial' : 'run_race';
  const out = await pool.value<Json>(fn, request(spec, field, network));
  return { run: runOf(spec.kind, out), out };
}
