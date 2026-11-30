/* eslint-disable @typescript-eslint/no-unsafe-return -- simulator responses are read as untyped JSON on purpose */
/**
 * BUILD "Phase 10", item 2 (revised 2026-11-29, see DECISIONS), on the canonical WASM build:
 *
 *   "With `balanced` held, the instinct finishes a five-lap race on the drive's track (the first
 *   public track, where every drive is raced) with the reference design and a spread of at least
 *   ten legal designs, without retiring, with at most one off-track excursion per race, and within
 *   3 percent of the standard driver's total time on each; and on every public track, solo, its
 *   lap is within 1.5 percent of the standard driver's for each of those designs. The race figures
 *   on the other public tracks are measured and reported, not gated. `push` is faster than
 *   `save_tires` over a lap and wears the tires more, on every public track for the reference
 *   design."
 *
 * QA's readings of the words the gate leaves open:
 * - The race is the drive's race (docs/API.md "The race and the clock"): the three baseline cars in
 *   entry id order, then the car last on the grid, five laps, contact on, seed 7. "Balanced held" is
 *   an empty radio log. The standard driver's figure is the same race with the standard driver in
 *   that car. "Within 3 percent" is |instinct - standard| <= 3 % of the standard driver's total.
 *   "Finishes without retiring" is the classification's status finished: by SIM_API.md's finish
 *   rule a lapped car is flagged at its next crossing and classified finished with fewer laps. When
 *   the two runs completed different numbers of laps their totals are compared per completed lap.
 * - The designs: the reference design and ten legal designs drawn by QA's generator from a fixed
 *   seed (tests/gates/support/designs.mjs), not chosen by the driver engineer.
 * - "Its lap", solo: the best lap of a three-lap time trial from a standing start, seed 1, both
 *   finished; within 1.5 % of the standard driver's best lap either way.
 * - "Over a lap", push against save_tires: the second (flying) lap of a two-lap time trial with the
 *   command in force from the start: its time, and the mean wear of the four tires it added
 *   (tire_wear_end of lap 2 minus that of lap 1).
 * The other tracks' race figures are written to artifacts/gates/phase10/instinct-races.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WasmPool } from '../support/wasm-pool.mjs';
import { repoRoot, type Json } from '../support/product.js';
import { KNOWN_FAILING, knownFailing } from '../support/known-failing.js';
import {
  RACE_LAPS,
  designSpread,
  driveRace,
  driveTrack,
  meanWear,
  reference,
  soloRun,
  teamResult,
  tracks,
  type Command,
} from './support-instinct.js';

let pool: WasmPool;
const spread = designSpread();

beforeAll(() => {
  pool = new WasmPool();
});

afterAll(async () => {
  await pool.close();
});

interface SoloRun {
  track: string;
  design: string;
  inst: Json;
  std: Json;
  gap: number;
}

interface RacePair {
  design: string;
  track: string;
  instinct: { status: string; laps: number; total_s: number; off_track: number; incidents: number };
  standard: { status: string; laps: number; total_s: number };
  gap_pct: number;
}

/** The instinct's total against the standard driver's, in percent; per completed lap if they differ. */
function gapPct(i: Json, s: Json): number {
  const per = (r: Json) =>
    i.laps_completed === s.laps_completed ? r.total_time_s : r.total_time_s / r.laps_completed;
  return (100 * (per(i) - per(s))) / per(s);
}

async function racePair(name: string, design: Json, track: Json): Promise<RacePair> {
  const [inst, std] = await Promise.all([
    pool.value<Json>('run_race', driveRace(design, [], { track })),
    pool.value<Json>('run_race', driveRace(design, null, { track })),
  ]);
  const i = teamResult(inst.result);
  const s = teamResult(std.result);
  return {
    design: name,
    track: track.id,
    instinct: {
      status: i.row.status,
      laps: i.row.laps_completed,
      total_s: i.row.total_time_s,
      off_track: i.incidents.filter((x: Json) => x.type === 'off_track').length,
      incidents: i.incidents.length,
    },
    standard: { status: s.row.status, laps: s.row.laps_completed, total_s: s.row.total_time_s },
    gap_pct: gapPct(i.row, s.row),
  };
}

describe('gate 10 item 2: the instinct against the standard driver', () => {
  it('the spread is the reference design and ten legal designs', () => {
    expect(spread).toHaveLength(11);
    expect(new Set(spread.map((d) => JSON.stringify(d.design))).size).toBe(11);
  });

  it(`balanced, on the drive's track (${driveTrack.id}): every race finished, at most one off-track excursion, within 3 % of the standard driver`, async () => {
    const pairs = await Promise.all(spread.map((d) => racePair(d.name, d.design, driveTrack)));
    for (const p of pairs) {
      console.log(
        `gate 10 race ${p.track} ${p.design}: instinct ${p.instinct.total_s.toFixed(3)} s in ${p.instinct.laps} laps ` +
          `(${p.instinct.status}, ${p.instinct.off_track} off track), standard ${p.standard.total_s.toFixed(3)} s, ` +
          `${p.gap_pct >= 0 ? '+' : ''}${p.gap_pct.toFixed(2)} %`,
      );
    }
    const failures = pairs.flatMap((p) => {
      const out: string[] = [];
      if (p.instinct.status !== 'finished')
        out.push(`${p.design}: ${p.instinct.status} after ${p.instinct.laps} laps`);
      if (p.instinct.off_track > 1) out.push(`${p.design}: ${p.instinct.off_track} off-track`);
      if (p.standard.status !== 'finished')
        out.push(`${p.design}: the standard driver did not finish`);
      if (Math.abs(p.gap_pct) > 3)
        out.push(`${p.design}: ${p.gap_pct.toFixed(2)} % from the standard`);
      return out;
    });
    expect(failures).toEqual([]);
  });

  /** Every design solo on every public track, instinct and standard driver; run once, logged once. */
  let soloRuns: Promise<SoloRun[]> | undefined;
  function solo(): Promise<SoloRun[]> {
    soloRuns ??= Promise.all(
      tracks.flatMap((track) =>
        spread.map(async (d) => {
          const [inst, std] = await Promise.all([
            pool.value<Json>('run_time_trial', soloRun(d.design, track, 3, [])),
            pool.value<Json>('run_time_trial', soloRun(d.design, track, 3, null)),
          ]);
          const i = inst.telemetry;
          const s = std.telemetry;
          const r = {
            track: track.id as string,
            design: d.name,
            inst: i,
            std: s,
            gap: (100 * (i.best_lap_s - s.best_lap_s)) / s.best_lap_s,
          };
          console.log(
            `gate 10 solo ${r.track} ${r.design}: instinct ${i.status} ${i.best_lap_s} s, ` +
              `standard ${s.status} ${s.best_lap_s} s, ${r.gap.toFixed(2)} %`,
          );
          return r;
        }),
      ),
    );
    return soloRuns;
  }
  /** The gate's bar on one solo pair: both finished, the best laps within 1.5 % either way. */
  const soloMisses = (runs: SoloRun[]): string[] =>
    runs.flatMap((r) =>
      r.inst.status !== 'finished' || r.std.status !== 'finished'
        ? [`${r.track} ${r.design}: ${r.inst.status} / ${r.std.status}`]
        : Math.abs(r.gap) > 1.5
          ? [`${r.track} ${r.design}: ${r.gap.toFixed(2)} %`]
          : [],
    );
  const G10 = KNOWN_FAILING.gate10;
  const isRecorded = (r: SoloRun) => r.track === G10.soloTrack && r.design === G10.soloDesign;

  it('solo, on every public track: the best lap within 1.5 % of the standard driver’s (every design but the one recorded in BLOCKERS.md)', async () => {
    const runs = await solo();
    // Every track and design but one: 3 tracks x 11 designs - 1.
    // The recorded pair is run too, so that its expected failure below cannot come from a missing run.
    expect(runs.filter(isRecorded)).toHaveLength(1);
    const checked = runs.filter((r) => !isRecorded(r));
    expect(checked).toHaveLength(tracks.length * spread.length - 1);
    expect(soloMisses(checked)).toEqual([]);
  });

  it.fails(
    knownFailing(
      'gate 10 item 2, solo',
      `on ${G10.soloTrack}, design ${G10.soloDesign}'s best lap is within 1.5 % of the standard driver's; measured ${G10.measured}`,
      G10.blockers,
    ),
    async () => {
      const runs = (await solo()).filter(isRecorded);
      // The recorded pair exists, so the expected failure cannot come from a missing run.
      expect(runs).toHaveLength(1);
      expect(soloMisses(runs)).toEqual([]);
    },
  );

  it('the race figures on the other public tracks are measured and reported', async () => {
    const others = tracks.filter((t) => t.id !== driveTrack.id);
    expect(others.length).toBeGreaterThan(0);
    const pairs = await Promise.all(
      others.flatMap((track) => spread.map((d) => racePair(d.name, d.design, track))),
    );
    const dir = join(repoRoot, 'artifacts', 'gates', 'phase10');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'instinct-races.json'),
      `${JSON.stringify({ laps: RACE_LAPS, seed: 7, races: pairs }, null, 2)}\n`,
    );
    for (const p of pairs) {
      console.log(
        `gate 10 race (reported, not gated) ${p.track} ${p.design}: instinct ${p.instinct.status} ` +
          `${p.instinct.total_s.toFixed(3)} s, ${p.instinct.off_track} off track, ${p.gap_pct.toFixed(2)} %`,
      );
    }
    // Measured: every pair has both figures.
    expect(pairs).toHaveLength(others.length * spread.length);
    for (const p of pairs) expect(Number.isFinite(p.gap_pct), `${p.track} ${p.design}`).toBe(true);
  });

  it('push is faster than save_tires over a lap and wears the tires more, on every public track', async () => {
    const flying = async (track: Json, command: Command) => {
      const { telemetry } = await pool.value<Json>(
        'run_time_trial',
        soloRun(reference, track, 2, [{ t_s: 0, command }]),
      );
      expect(telemetry.status, `${track.id} ${command}`).toBe('finished');
      const [l1, l2] = telemetry.laps;
      return { time: l2.time_s, wear: meanWear(l2.tire_wear_end) - meanWear(l1.tire_wear_end) };
    };
    const failures: string[] = [];
    for (const track of tracks) {
      const [push, save] = await Promise.all([flying(track, 'push'), flying(track, 'save_tires')]);
      console.log(
        `gate 10 manners ${track.id}: push ${push.time} s wear ${push.wear.toFixed(5)}, ` +
          `save_tires ${save.time} s wear ${save.wear.toFixed(5)}`,
      );
      if (!(push.time < save.time)) failures.push(`${track.id}: push is not faster`);
      if (!(push.wear > save.wear)) failures.push(`${track.id}: push does not wear the tires more`);
    }
    expect(failures).toEqual([]);
  });
});
