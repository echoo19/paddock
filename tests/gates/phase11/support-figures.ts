/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- simulator output is read as untyped JSON on purpose */
// The lab's run, gap and summary figures, worked out independently from the WASM build's raw
// output for runs re-simulated from the record and the bundle (lab-session.schema.json).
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

/** Positive when the network was lapped. Null unless both finished. */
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
  // A lapped car is still classified `finished`, so two finishers can differ in laps.
  if (net.laps_completed !== std.laps_completed) return null;
  return ((net.total_time_s - std.total_time_s) / std.total_time_s) * 100;
}

export interface Pair {
  kind: string;
  network: Json;
  standard: Json;
}

/**
 * Medians are taken over gaps rounded to the thousandth, as the hand-scored examples in
 * schemas/examples/README-lab.md do. A race finished over unequal distances has no gap and counts
 * only in `races_unequal_distance`.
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

/** Standard competition ranks (1, 2, 2, 4). The reference row is not passed in. */
export function ranksOf(entries: Json[]): { rank: number; tied: boolean }[] {
  return entries.map((r) => ({
    rank: 1 + entries.filter((o) => o !== r && compareKeys(o, r) < 0).length,
    tied: entries.some((o) => o !== r && compareKeys(o, r) === 0),
  }));
}

/** Numbers to the thousandth, as the record rounds them; everything else exactly. */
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

/** Each scored pair's spec, with designs and tracks checked against the record's hashes. */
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
