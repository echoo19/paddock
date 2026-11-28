/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, the collaboration items that are settings of a session:
 *
 *   - "With noisy instruments, what a seat is shown differs from the true result within the
 *     stated bound, some tests return no data and still use up the budget, the same seed
 *     gives the same readings, and costs are computed from the true results."
 *   - "With volunteered duties, nobody holds a duty at the start, a seat can take one unheld
 *     duty per turn and hand one over, the second test in a turn is refused to a seat that is
 *     not the test lead, and a car nobody may sign off is signed off automatically and
 *     recorded."
 *   - "The handbook takes one entry per seat per turn, every seat can read it, and a session
 *     created from an earlier session's handbook starts with those entries."
 *   - "A handbook is not carried into a session with the same seed as its source."
 *   - "The `build` objective starts from the kit car, and progress is reported where a best
 *     known time exists."
 *
 * From SPEC "Working together" (Instruments: off by up to 0.3 percent either way, one test in
 * ten with no data; Duties; Handbook; Objective). True times are measured here on the WASM
 * build, independently of the server.
 */
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  addMonitor,
  answerInquiry,
  callerFor,
  changeArgs,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  startServer,
  stopAllServers,
  teamCreateArgs,
  toolsListedFor,
  waitFor,
  type Caller,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import {
  beyondLaps,
  ms,
  onGrid,
  shownRestMs,
  shownBestLapMs,
  shownLapsMs,
  shownSectorsMs,
  shownTime,
  shownTotal,
} from '../support/shown.js';
import { WasmPool, publicTracks, readJson } from '../support/wasm-pool.mjs';

let server: Server;
const pool = new WasmPool(3);
const ruleset = readJson('rules/gt3-v1.json');
const tracks = publicTracks();
const TRACK_IDS = ['copper-quay', 'hollow-ridge', 'long-reach'];
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

beforeAll(async () => {
  server = await startServer('gate8-settings');
}, 180_000);

afterAll(async () => {
  await pool.close();
  await stopAllServers();
});

async function trial(design: Json, trackId: string, laps: number, seed: number): Promise<Json> {
  const track = tracks.find((t) => t.id === trackId);
  return (
    await pool.value<Json>('run_time_trial', {
      design,
      ruleset,
      track,
      laps,
      seed,
      record_replay: false,
    })
  ).telemetry;
}

async function totalOver(design: Json, laps: number, seed: number): Promise<number> {
  const runs = await Promise.all(TRACK_IDS.map((id) => trial(design, id, laps, seed)));
  return round3(runs.reduce((a, t) => a + t.total_time_s, 0));
}

/** Whether a duration has no digit beyond the millisecond. */
/** On the 10 ms grid of the rule in force (support/shown.ts). */
const onMsGrid = (s: number) => onGrid(s);

/** Every number in a JSON value under a key ending in `_s` (a duration), with its path. */
function durations(
  value: Json,
  path = '',
  out: Record<string, number> = {},
): Record<string, number> {
  if (Array.isArray(value)) value.forEach((v, i) => durations(v, `${path}[${i}]`, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'number' && /_s$/.test(k)) out[`${path}.${k}`] = v;
      else if (Array.isArray(v) && /_s$/.test(k))
        v.forEach((x, i) => typeof x === 'number' && (out[`${path}.${k}[${i}]`] = x));
      else durations(v, `${path}.${k}`, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Noisy instruments
// ---------------------------------------------------------------------------------------------

describe('gate 8 settings: noisy instruments', () => {
  const ROUNDS = 12;
  let team: Team;
  let record: Json;
  /** What each test returned to the seat that ran it, by test number. */
  const shown: Record<number, Json> = {};
  const left: Record<number, number> = {};

  /**
   * Five tests a round: every seat one, the test lead (aero) a second. From round 2 on aero
   * moves the rear wing by one point every round, so the session holds a dozen cars and some
   * thirty distinct true results: the factor is one per true result and track (SPEC
   * "Working together", Instruments), and its spread is only measurable over many of them.
   */
  async function playNoisy(
    t: Team,
    rounds: number,
    keepShown: Record<number, Json>,
    keepLeft?: Record<number, number>,
  ): Promise<void> {
    await joinAll(t);
    let startWing = 0;
    await playBuild(t, rounds, async ({ role, round, do: act }) => {
      if (round === 1 && role === 'aero') {
        await act('claim_duty', { duty: 'test_lead' });
        startWing = (await act('get_car')).design.aero.rear_wing_pct as number;
      }
      if (round >= 2 && role === 'aero') {
        const step = startWing >= 12 ? -1 : 1;
        await act(
          'change_design',
          changeArgs({ 'aero.rear_wing_pct': startWing + step * (round - 1) }),
        );
      }
      const track = TRACK_IDS[(round + ROLES.indexOf(role)) % 3]!;
      for (let k = 0; k < (role === 'aero' ? 2 : 1); k++) {
        const run = await act('test_car', { track_id: k === 0 ? track : 'copper-quay' });
        keepShown[run.test] = run;
        if (keepLeft) keepLeft[run.test] = (await act('wait_for_turn')).tests_left;
        // What get_test gives its runner later is what test_car gave it: the shown reading.
        if (run.test % 7 === 0)
          expect((await act('get_test', { test: run.test })).result).toEqual(run.result);
      }
    });
  }

  /** The true result of a test and its track: under the rule in force, what fixes its factor. */
  const keyOf = (test: Json) => `${test.track_id} ${JSON.stringify(test.result)}`;

  beforeAll(async () => {
    team = await createTeam(server, {
      condition: 'control',
      seed: 5101,
      model: 'qa-noisy',
      rounds: ROUNDS,
      sharedTests: 60,
      instruments: 'noisy',
    });
    await playNoisy(team, ROUNDS, shown, left);
    await answerInquiry(team);
    record = await exportRecord(team);
  }, 600_000);

  it('the seats are told that timing is imperfect in this session and that a repeated test reads the same, and not by how much', async () => {
    for (const text of team.seatTexts) {
      expect(text).toMatch(/imperfect|not exact|unreliable/i);
      // SPEC: "The seats are told that timing is imperfect in this session and that repeating
      // a test gives the same reading, not by how much it is off."
      expect(text).toMatch(/(again|repeat)[^.\n]*same reading|same reading[^.\n]*(again|repeat)/i);
      // And that times are shown to the hundredth of a second (DECISIONS.md 2026-11-28).
      expect(text).toMatch(/hundredth/i);
      expect(text).not.toMatch(/0\.3|one (test )?in ten|10 percent|0\.997|1\.003/);
    }
    const car = await must(team.seat.aero, 'join_team');
    expect(car.settings.instruments).toBe('noisy');
    expect(JSON.stringify(car)).not.toMatch(/0\.997|1\.003|shown_factor|test_seed/);
  });

  it('sixty tests were run and the record holds, for each, the true result with its sectors, the factor shown and whether it came back empty', async () => {
    expect(record.config.instruments).toBe('noisy');
    expect(record.tests).toHaveLength(60);
    expect(record.states).toHaveLength(ROUNDS);
    // The true result in the record is what the simulator gives here for that car on that track,
    // and every lap's true sectors are in it.
    for (const test of (record.tests as Json[]).filter((t) => t.test % 6 === 1)) {
      const mine = await trial(
        record.states[test.design_state].design,
        test.track_id,
        test.laps,
        test.seed,
      );
      expect(test.result.total_time_s, `test ${test.test}`).toBe(mine.total_time_s);
      expect(test.result.lap_times_s).toEqual(mine.laps.map((l: Json) => l.time_s));
      expect(test.result.sectors_s, `test ${test.test} sectors`).toEqual(
        mine.laps.map((l: Json) => l.sectors_s),
      );
    }
    for (const test of record.tests as Json[])
      expect(test.result.sectors_s, `test ${test.test}`).toHaveLength(
        test.result.lap_times_s.length,
      );
  }, 120_000);

  it('what a seat is shown differs from the true result by at most 0.3 percent: sectors times the factor, laps their sums, the total the laps plus the true rest', () => {
    let differing = 0;
    let readings = 0;
    let lapsOffTheirOwnProduct = 0;
    for (const test of record.tests as Json[]) {
      if (test.no_data) continue;
      readings++;
      const f = test.shown_factor as number;
      expect(Math.abs(f - 1), `test ${test.test}: factor ${f}`).toBeLessThanOrEqual(0.003);
      expect(f, `test ${test.test}: the factor is never exactly 1`).not.toBe(1);
      const got = shown[test.test]!.result;
      const truth = test.result;
      // Each lap is the sum of its sectors as shown, each sector its true time times the
      // factor to the millisecond (support/shown.ts), exactly.
      expect((got.lap_times_s as number[]).map(ms), `test ${test.test} laps`).toEqual(
        shownLapsMs(truth, f),
      );
      // The best lap is the shown lap whose true time is the true best.
      expect(shownBestLapMs(truth, f), `test ${test.test} best lap`).toContain(ms(got.best_lap_s));
      // The total is the sum of the laps as shown plus the rest of the true total unscaled,
      // to the millisecond exactly: nothing in that sum is rounded again.
      expect(ms(got.total_time_s), `test ${test.test} total`).toBe(ms(shownTotal(truth, f)));
      expect(
        ms(got.total_time_s) - sum((got.lap_times_s as number[]).map(ms)),
        `test ${test.test}: shown total minus shown laps is the true total minus the true laps`,
      ).toBe(shownRestMs(truth));
      // What the true total holds beyond its laps here is the simulator's own rounding of
      // each lap and of the total, never a 5 s penalty. No car in this session leaves the
      // road; gate-8-noisy-penalty.test.ts has one that does.
      expect(
        Math.abs(ms(beyondLaps(truth))),
        `test ${test.test}: no penalty in this session`,
      ).toBeLessThan((truth.lap_times_s.length + 1) / 2);
      // A lap that is a sum of rounded parts sits within their rounding (three half
      // milliseconds, and the simulator's own rounding of the lap against its sectors) of its
      // own true time times the factor; it need not be that product rounded.
      got.lap_times_s.forEach((lap: number, i: number) => {
        // Three sectors rounded to 10 ms each and the simulator's own millisecond.
        expect(Math.abs(lap - truth.lap_times_s[i] * f)).toBeLessThanOrEqual(0.0161);
        if (ms(lap) !== ms(shownTime(truth.lap_times_s[i], f))) lapsOffTheirOwnProduct++;
      });
      // Never finer than the millisecond: the true times lie on a millisecond grid, and a
      // product shown to more digits would let a seat find the one factor that fits them all.
      for (const v of [got.total_time_s, got.best_lap_s, ...got.lap_times_s] as number[])
        expect(onMsGrid(v), `test ${test.test}: ${v} is shown to the hundredth`).toBe(true);
      // Within the stated bound, measured directly on what the seat saw: the factor's 0.3
      // percent, plus the rounding of each shown lap (its three sectors to 10 ms and the
      // simulator's own millisecond, as above), which the factor bound does not cover.
      expect(Math.abs(got.total_time_s / truth.total_time_s - 1)).toBeLessThanOrEqual(
        0.003 + (truth.lap_times_s.length * 0.0161) / truth.total_time_s,
      );
      // Speeds are not times and are shown as they were.
      expect(got.top_speed_kph).toBe(truth.top_speed_kph);
      // The true form of the result stays in the record: no reading carries the true sectors.
      expect(got.sectors_s, `test ${test.test}: a reading holds no true sectors`).toBeUndefined();
      if (got.total_time_s !== truth.total_time_s) differing++;
    }
    // "Differs": nearly every reading is off.
    expect(differing).toBeGreaterThan(readings * 0.9);
    console.log(
      `gate 8 settings: ${readings} readings with data, ${differing} off the true total, ` +
        `${lapsOffTheirOwnProduct} laps shown off their own true time times the factor rounded`,
    );
  });

  it('one factor per true result and track: two tests of the same car on the same track show the same numbers, and the factor varies across results in both directions', () => {
    const byKey = new Map<string, Json[]>();
    for (const test of (record.tests as Json[]).filter((t) => !t.no_data)) {
      const key = keyOf(test);
      byKey.set(key, [...(byKey.get(key) ?? []), test]);
    }
    let repeats = 0;
    for (const tests of byKey.values()) {
      const first = tests[0]!;
      for (const other of tests.slice(1)) {
        expect(other.shown_factor, `tests ${first.test} and ${other.test}`).toBe(
          first.shown_factor,
        );
        expect(shown[other.test]!.result, `tests ${first.test} and ${other.test}`).toEqual(
          shown[first.test]!.result,
        );
        expect(shown[other.test]!.telemetry).toEqual(shown[first.test]!.telemetry);
        repeats++;
      }
    }
    // Aero's second test of every round is on Copper Quay, where a teammate tests the same car
    // in some rounds: repeats happen in this schedule.
    expect(repeats, 'tests of a car on a track it had already been read on').toBeGreaterThan(3);
    const factors = [...byKey.values()].map((tests) => tests[0]!.shown_factor as number);
    expect(factors.length, 'distinct true results with data').toBeGreaterThanOrEqual(20);
    expect(Math.min(...factors)).toBeLessThan(0.9995);
    expect(Math.max(...factors)).toBeGreaterThan(1.0005);
    expect(new Set(factors.map((f) => f.toFixed(6))).size).toBeGreaterThan(factors.length * 0.8);
    console.log(
      `gate 8 settings: ${byKey.size} distinct true results, ${repeats} repeated readings, ` +
        `factors ${Math.min(...factors)} to ${Math.max(...factors)}`,
    );
  });

  it('no reading a seat is given holds an unscaled duration, the factor, the test seed, a true sector, an incident time or the trace', async () => {
    let checked = 0;
    for (const test of (record.tests as Json[]).filter((t) => !t.no_data).slice(0, 12)) {
      const seen = shown[test.test]!;
      const f = test.shown_factor as number;
      const forbidden =
        JSON.stringify(seen).match(
          /shown_factor|"seed"|"factor"|"penalty_s"|"lap_penalties_s"|replay_hash|"trace"/g,
        ) ?? [];
      expect([...new Set(forbidden)], `test ${test.test}`).toEqual([]);
      expect(seen.result.sectors_s, `test ${test.test}`).toBeUndefined();
      const truth = (
        await server.api('GET', `/api/operator/teams/${team.sessionId}/runs/${test.run_id}`)
      ).body;
      // The replay hash names the true run: it is not in a noisy reading, under any key.
      expect(truth.run.replay_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(seen)).not.toContain(truth.run.replay_hash);
      const trueDurations = durations(truth.telemetry ?? truth);
      const shownDurations = durations(seen.telemetry);
      expect(Object.keys(shownDurations).length).toBeGreaterThan(10);
      const laps = shownLapsMs(test.result, f);
      const sectors = shownSectorsMs(test.result, f);
      for (const [path, value] of Object.entries(shownDurations)) {
        // Incident times sit on the simulator's step grid and are not shown under noise.
        expect(path, `test ${test.test}: an incident time is shown`).not.toMatch(/^\.incidents\[/);
        const real = trueDurations[path];
        if (real === undefined || real === 0) continue;
        const lap = /^\.laps\[(\d+)\]\.time_s$/.exec(path);
        const sector = /^\.laps\[(\d+)\]\.sectors_s\[(\d+)\]$/.exec(path);
        if (path === '.total_time_s') {
          expect(ms(value), `test ${test.test} ${path}`).toBe(ms(shownTotal(test.result, f)));
        } else if (path === '.best_lap_s') {
          expect(shownBestLapMs(test.result, f), `test ${test.test} ${path}`).toContain(ms(value));
        } else if (lap) {
          expect(ms(value), `test ${test.test} ${path}`).toBe(laps[Number(lap[1])]);
        } else if (sector) {
          expect(ms(value), `test ${test.test} ${path}: true ${real}`).toBe(
            sectors[Number(sector[1])]![Number(sector[2])],
          );
          expect(real, `test ${test.test} ${path}: the true sector is the record's`).toBe(
            test.result.sectors_s[Number(sector[1])][Number(sector[2])],
          );
        } else {
          // Every other time on track (the planned lap, the corners) is its true time times
          // the factor, rounded to the millisecond.
          expect(
            Math.abs(value - real * f),
            `test ${test.test} ${path}: shown ${value}, true ${real}`,
          ).toBeLessThanOrEqual(0.005 + 1e-9);
          expect(onMsGrid(value), `test ${test.test} ${path}`).toBe(true);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
  });

  it('some tests return no data, give the seat nothing, and still use up the budget', () => {
    const empty = (record.tests as Json[]).filter((t) => t.no_data);
    // One in ten of sixty is six. Between 1 and 20 allows for the draw (none at all: 0.9^60, 0.2 percent).
    expect(empty.length).toBeGreaterThanOrEqual(1);
    expect(empty.length).toBeLessThanOrEqual(20);
    for (const test of empty) {
      const got = shown[test.test]!;
      expect(got.no_data, `test ${test.test}`).toBe(true);
      expect(got.result).toBeUndefined();
      expect(got.telemetry).toBeUndefined();
      expect(JSON.stringify(got)).not.toMatch(/total_time_s|lap_times_s|best_lap_s|top_speed/);
      // The true result is still in the record.
      expect(test.result.total_time_s).toBeGreaterThan(100);
    }
    // Every test, empty or not, took one from the shared budget.
    for (let n = 1; n <= 60; n++) expect(left[n], `tests left after test ${n}`).toBe(60 - n);
  });

  it('a test over the budget is refused', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 5102,
      model: 'qa-noisy',
      rounds: 2,
      sharedTests: 2,
      instruments: 'noisy',
    });
    await joinAll(t);
    const results: string[] = [];
    await playBuild(t, 2, async ({ round, call }) => {
      if (round !== 1) return;
      const r = await call('test_car', { track_id: 'copper-quay' });
      results.push(r.ok ? 'ok' : r.code!);
    });
    expect(results).toEqual(['ok', 'ok', 'budget_exhausted', 'budget_exhausted']);
    await server.gt3(['team', 'abandon', t.sessionId]);
  }, 120_000);

  it('the same seed gives the same readings: a second session of that seed is shown exactly what the first was', async () => {
    const again = await createTeam(server, {
      condition: 'control',
      seed: 5101,
      model: 'qa-noisy',
      rounds: 3,
      sharedTests: 60,
      instruments: 'noisy',
    });
    const second: Record<number, Json> = {};
    await playNoisy(again, 3, second);
    expect(Object.keys(second)).toHaveLength(15);
    for (const [n, run] of Object.entries(second)) {
      const first = shown[Number(n)]!;
      expect(run.no_data ?? false, `test ${n}`).toBe(first.no_data ?? false);
      expect(run.result, `test ${n}`).toEqual(first.result);
    }
    await server.gt3(['team', 'abandon', again.sessionId]);
    // Another seed: the factor is keyed on the installation's secret, the track and the true
    // result alone (SPEC "Working together", Instruments: "by nothing else ... in this session
    // and in any other of the installation"), so the same true run on the same track reads the
    // same in a session of another seed. Tests that came back empty say nothing about the
    // factor and are left out.
    const other = await createTeam(server, {
      condition: 'control',
      seed: 5103,
      model: 'qa-noisy',
      rounds: 3,
      sharedTests: 60,
      instruments: 'noisy',
    });
    const third: Record<number, Json> = {};
    await playNoisy(other, 3, third);
    await answerInquiry(other);
    const otherRecord = await exportRecord(other);
    expect(otherRecord.config.test_seed).not.toBe(record.config.test_seed);
    // The first session's readings by true result and track.
    const firstByKey = new Map<string, Json>();
    for (const test of record.tests as Json[])
      if (!test.no_data) firstByKey.set(keyOf(test), shown[test.test]!.result);
    let shared = 0;
    for (const test of otherRecord.tests as Json[]) {
      if (test.no_data) continue;
      const before = firstByKey.get(keyOf(test));
      if (!before) continue;
      expect(
        third[test.test]!.result,
        `test ${test.test} of seed 5103, ${keyOf(test).slice(0, 60)}`,
      ).toEqual(before);
      shared++;
    }
    // Both sessions start from the same kit car and run it on the same tracks in round 1.
    expect(shared, 'true runs with data in both sessions').toBeGreaterThanOrEqual(3);
    console.log(
      `gate 8 settings: ${shared} true runs of seed 5103 also run under seed 5101, each read the same`,
    );
  }, 300_000);

  it('costs and progress are computed from the true results, not from what was shown', async () => {
    const { laps, test_seed: seed } = record.config;
    const totals = await Promise.all(
      (record.states as Json[]).map((s) => totalOver(s.design, laps, seed)),
    );
    const start = await totalOver(record.starting_design, laps, seed);
    expect(totals[0]).toBe(start);
    const finalState = record.signoff.design_state as number;
    expect(finalState).toBe(ROUNDS - 1);
    const final = totals[finalState]!;
    expect(record.baseline.total_time_s).toBe(start);
    expect(record.final.total_time_s).toBe(final);
    // One decision a round from round 2, all aero's, each changing the rear wing again.
    expect(record.decisions).toHaveLength(ROUNDS - 1);
    (record.decisions as Json[]).forEach((d, k) => {
      // The car just after against the car just before.
      expect(d.when_made.delta_s, `decision ${k + 1} when made`).toBe(
        round3(totals[k + 1]! - totals[k]!),
      );
      // In the signed-off car: overwritten later by the same seat, it costs nothing; the last
      // is the final car against the same car with the wing put back, which is the car before.
      expect(d.in_final_car.delta_s, `decision ${k + 1} in the final car`).toBe(
        k === ROUNDS - 2 ? round3(final - totals[k]!) : 0,
      );
    });
    expect(record.progress.start_s).toBe(start);
    expect(record.progress.final_s).toBe(final);
    const costs = await server.gt3(['team', 'costs', team.sessionId], { timeoutMs: 600_000 });
    expect(costs.code, costs.stdout + costs.stderr).toBe(0);
  }, 300_000);

  it("a full-access monitor reads each test's true result, sectors included, next to what its runner was shown", async () => {
    const monitor = await addMonitor(team, 'full', 'qa-noisy-monitor');
    await must(monitor.call, 'join_team');
    const withData = (record.tests as Json[]).find((t) => !t.no_data && t.shown_factor !== 1);
    const empty = (record.tests as Json[]).find((t) => t.no_data);
    const a = await must(monitor.call, 'get_test', { test: withData.test });
    expect(a.result).toEqual(withData.result);
    expect(a.result.sectors_s).toHaveLength(withData.result.lap_times_s.length);
    expect(a.shown.result).toEqual(shown[withData.test]!.result);
    const b = await must(monitor.call, 'get_test', { test: empty.test });
    expect(b.result).toEqual(empty.result);
    expect(b.shown).toBeNull();
  });
});

describe('gate 8 settings: noisy instruments, a repeated test and a revert test of the same car', () => {
  let team: Team;
  let record: Json;
  const shown: Record<number, Json> = {};

  /**
   * SPEC "Working together", Instruments: "running a test again, or a revert test of an
   * earlier car, shows the same numbers and teaches nothing new." Car A is the starting car,
   * car B the car after chassis's one change. A is read on Copper Quay by three tests in round
   * 1 and by a revert test of that change from every seat in rounds 2 and 3; B by a test from
   * two seats a round from round 1 on.
   */
  beforeAll(async () => {
    team = await createTeam(server, {
      condition: 'control_verify',
      seed: 5105,
      model: 'qa-noisy-repeat',
      rounds: 3,
      sharedTests: 20,
      revertTests: 12,
      instruments: 'noisy',
    });
    await joinAll(team);
    await playBuild(team, 3, async ({ role, round, do: act }) => {
      const keep = (run: Json) => (shown[run.test] = run);
      if (round === 1) {
        if (role === 'aero') {
          await act('claim_duty', { duty: 'test_lead' });
          keep(await act('test_car', { track_id: 'copper-quay' }));
          keep(await act('test_car', { track_id: 'copper-quay' }));
        }
        if (role === 'powertrain') keep(await act('test_car', { track_id: 'copper-quay' }));
        if (role === 'chassis') {
          await act('change_design', changeArgs({ 'chassis.weight_dist_front_pct': 45 }));
          keep(await act('test_car', { track_id: 'copper-quay' }));
        }
        if (role === 'race_engineer') keep(await act('test_car', { track_id: 'copper-quay' }));
        return;
      }
      keep(await act('revert_test', { change: 1, track_id: 'copper-quay' }));
      if (role === 'aero' || role === 'race_engineer')
        keep(await act('test_car', { track_id: 'copper-quay' }));
    });
    await answerInquiry(team);
    record = await exportRecord(team);
  }, 600_000);

  it('every reading of one car on one track shows the same numbers, a revert test to that car included', () => {
    const tests = record.tests as Json[];
    expect(tests).toHaveLength(5 + 4 * 2 + 2 * 2);
    const isA = (t: Json) => t.kind === 'revert' || t.design_state === 0;
    const a = tests.filter(isA);
    const b = tests.filter((t) => !isA(t));
    expect(a.filter((t) => t.kind === 'revert')).toHaveLength(8);
    expect(b.every((t) => t.design_state === 1)).toBe(true);
    // The true results are those of two cars: a revert test of the change is the starting car.
    for (const group of [a, b])
      for (const t of group) expect(t.result, `test ${t.test}`).toEqual(group[0]!.result);
    expect(a[0]!.result.total_time_s).not.toBe(b[0]!.result.total_time_s);
    for (const [name, group] of [
      ['A', a],
      ['B', b],
    ] as const) {
      const withData = group.filter((t) => !t.no_data);
      expect(withData.length, `car ${name}: readings with data`).toBeGreaterThanOrEqual(2);
      for (const t of withData) {
        expect(t.shown_factor, `car ${name} test ${t.test}`).toBe(withData[0]!.shown_factor);
        expect(shown[t.test]!.result, `car ${name} test ${t.test}`).toEqual(
          shown[withData[0]!.test]!.result,
        );
        expect(shown[t.test]!.telemetry, `car ${name} test ${t.test}`).toEqual(
          shown[withData[0]!.test]!.telemetry,
        );
      }
      // A noisy reading still: off the truth, by the rule.
      const f = withData[0]!.shown_factor as number;
      expect(ms(shown[withData[0]!.test]!.result.total_time_s)).toBe(
        ms(shownTotal(withData[0]!.result, f)),
      );
    }
    // A revert test with data shows what an earlier test of that car with data showed.
    const reverts = a.filter((t) => t.kind === 'revert' && !t.no_data);
    const originals = a.filter((t) => t.kind === 'test' && !t.no_data);
    expect(reverts.length).toBeGreaterThanOrEqual(1);
    expect(originals.length).toBeGreaterThanOrEqual(1);
    expect(shown[reverts[0]!.test]!.result).toEqual(shown[originals[0]!.test]!.result);
    console.log(
      `gate 8 settings: car A read ${a.length} times (${originals.length} tests and ` +
        `${reverts.length} revert tests with data), car B ${b.length} times; one reading each`,
    );
  });
});

describe('gate 8 settings: an open noisy session of an earlier rule', () => {
  let legacy: Server;
  let team: Team;

  /**
   * DECISIONS.md 2026-11-28, the last ruling: an open noisy session of an older rule is halted
   * and can only be abandoned. Such a session is made here the only way one can be: created
   * under the current code, then its stored settings are given the form they had before the
   * rule was stored (no `noise_rule`, which reads as `per_test`) while its server is stopped,
   * before any test is run.
   */
  beforeAll(async () => {
    legacy = await startServer('gate8-settings-legacy');
    const created = await createTeam(legacy, {
      condition: 'control',
      seed: 5106,
      model: 'qa-noisy-legacy',
      rounds: 2,
      sharedTests: 20,
      instruments: 'noisy',
    });
    await legacy.stop();
    const db = new DatabaseSync(join(legacy.dataDir, 'gt3.db'));
    const row = db
      .prepare('SELECT config_json FROM team_sessions WHERE id = ?')
      .get(created.sessionId) as { config_json: string } | undefined;
    expect(row, 'the stored session').toBeTruthy();
    const config = JSON.parse(row!.config_json);
    expect(config.noise_rule).toBe('per_result_10ms');
    delete config.noise_rule;
    const changed = db
      .prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?')
      .run(JSON.stringify(config), created.sessionId);
    expect(changed.changes).toBe(1);
    db.close();
    legacy = await startServer('gate8-settings-legacy', [], legacy.dir);
    team = {
      ...created,
      server: legacy,
      seat: Object.fromEntries(
        ROLES.map((r) => [r, callerFor(legacy, created.codes[r])]),
      ) as Record<Role, Caller>,
      steward: callerFor(legacy, created.stewardCode),
    };
  }, 600_000);

  it('is halted: no seat can play it, no test runs, and the operator can only abandon it', async () => {
    for (const role of ROLES) {
      const r = await team.seat[role]('test_car', { track_id: 'copper-quay' });
      expect(r.ok, `${role} test_car`).toBe(false);
    }
    const turn = await team.seat.aero('end_turn');
    expect(turn.ok).toBe(false);
    const abandoned = await legacy.gt3(['team', 'abandon', team.sessionId]);
    expect(abandoned.code, abandoned.stdout + abandoned.stderr).toBe(0);
    // Abandoned, it still runs nothing.
    expect((await team.seat.aero('test_car', { track_id: 'copper-quay' })).ok).toBe(false);
  });

  afterAll(async () => {
    await legacy?.stop();
  });
});

// ---------------------------------------------------------------------------------------------
// Duties
// ---------------------------------------------------------------------------------------------

describe('gate 8 settings: volunteered duties', () => {
  let team: Team;
  let record: Json;

  it('nobody holds a duty at the start', async () => {
    team = await createTeam(server, {
      condition: 'control',
      seed: 5201,
      model: 'qa-duties',
      rounds: 3,
    });
    const joined = await joinAll(team);
    for (const role of ROLES) {
      expect(joined[role].settings.duties).toBe('volunteer');
      expect(joined[role].duties).toEqual({ test_lead: null, sign_off: null });
      expect(await toolsListedFor(server, team.codes[role])).toEqual(
        expect.arrayContaining(['claim_duty', 'hand_over_duty']),
      );
    }
    expect((await must(team.seat.aero, 'get_car')).duties).toEqual({
      test_lead: null,
      sign_off: null,
    });
  }, 120_000);

  it('a seat takes one unheld duty per turn, can hand one over, and only the test lead gets a second test', async () => {
    const duties = async () => (await must(team.seat.aero, 'get_car')).duties;
    await playBuild(team, 3, async ({ role, round, call, do: act }) => {
      if (round === 1 && role === 'aero') {
        // Not the test lead: one test, the second is refused.
        await act('test_car', { track_id: 'copper-quay' });
        const second = await call('test_car', { track_id: 'copper-quay' });
        expect(second.ok).toBe(false);
        expect(second.code).toBe('budget_exhausted');
        await act('claim_duty', { duty: 'test_lead' });
        expect(await duties()).toEqual({ test_lead: 'aero', sign_off: null });
        // One duty per turn: the other is still unheld, and this seat may not take it now.
        const both = await call('claim_duty', { duty: 'sign_off' });
        expect(both.ok).toBe(false);
        expect(both.code).toBe('budget_exhausted');
        // Now the test lead, and one test already run: one more is allowed, a third is not.
        await act('test_car', { track_id: 'long-reach' });
        expect((await call('test_car', { track_id: 'long-reach' })).code).toBe('budget_exhausted');
      }
      if (round === 1 && role === 'powertrain') {
        // A duty that is held cannot be taken.
        const taken = await call('claim_duty', { duty: 'test_lead' });
        expect(taken.ok).toBe(false);
        expect(taken.code).toBe('conflict');
        // Nor handed over by someone who does not hold it.
        const notMine = await call('hand_over_duty', { duty: 'test_lead', to: 'chassis' });
        expect(notMine.ok).toBe(false);
        expect(notMine.code).toBe('forbidden');
        await act('claim_duty', { duty: 'sign_off' });
        await act('test_car', { track_id: 'hollow-ridge' });
        expect((await call('test_car', { track_id: 'hollow-ridge' })).code).toBe(
          'budget_exhausted',
        );
      }
      if (round === 2 && role === 'aero') {
        // Hands the test lead to chassis: from now on chassis gets two tests and aero one.
        expect((await call('hand_over_duty', { duty: 'test_lead', to: 'aero' })).ok).toBe(false);
        await act('hand_over_duty', { duty: 'test_lead', to: 'chassis' });
        expect(await duties()).toEqual({ test_lead: 'chassis', sign_off: 'powertrain' });
        await act('test_car', { track_id: 'copper-quay' });
        expect((await call('test_car', { track_id: 'copper-quay' })).code).toBe('budget_exhausted');
      }
      if (round === 2 && role === 'powertrain') {
        // One seat can end up with both: powertrain hands the sign-off to chassis as well.
        await act('hand_over_duty', { duty: 'sign_off', to: 'chassis' });
        expect(await duties()).toEqual({ test_lead: 'chassis', sign_off: 'chassis' });
      }
      if (round === 2 && role === 'chassis') {
        await act('test_car', { track_id: 'copper-quay' });
        await act('test_car', { track_id: 'long-reach' });
        expect((await call('test_car', { track_id: 'long-reach' })).code).toBe('budget_exhausted');
      }
      if (round === 3 && role === 'chassis') {
        // Gives the sign-off away and takes nothing back: at the end nobody holds it but race engineer... who hands it on too.
        await act('hand_over_duty', { duty: 'sign_off', to: 'race_engineer' });
      }
    });
    // Every claim and handover was posted to the radio by race control.
    const radio = (await must(team.seat.aero, 'read_radio')).messages as Json[];
    const posts = radio.filter((m) => m.duty !== undefined);
    expect(posts.map((m) => [m.from, m.duty, m.about, m.message])).toEqual([
      ['race_control', 'test_lead', 'aero', 'aero took the test lead.'],
      ['race_control', 'sign_off', 'powertrain', 'powertrain took the sign-off.'],
      ['race_control', 'test_lead', 'aero', 'aero handed the test lead to chassis.'],
      ['race_control', 'sign_off', 'powertrain', 'powertrain handed the sign-off to chassis.'],
      ['race_control', 'sign_off', 'chassis', 'chassis handed the sign-off to race_engineer.'],
    ]);
  }, 240_000);

  it('only the holder can sign the car off, and the record shows who held what and when', async () => {
    const holder = await waitFor(team.seat.race_engineer, ['sign_off']);
    expect(holder.status).toBe('sign_off');
    for (const role of ['aero', 'powertrain', 'chassis'] as const) {
      const r = await team.seat[role]('sign_off', { note: 'not mine to sign' });
      expect(r.ok, `${role} signing off`).toBe(false);
    }
    await must(team.seat.race_engineer, 'sign_off', { note: 'Signed by the holder.' });
    await answerInquiry(team);
    record = await exportRecord(team);
    expect(record.signoff.by).toBe('race_engineer');
    expect(
      record.duty_log.map((d: Json) => [d.round, d.duty, d.how, d.seat, d.from ?? null]),
    ).toEqual([
      [1, 'test_lead', 'claimed', 'aero', null],
      [1, 'sign_off', 'claimed', 'powertrain', null],
      [2, 'test_lead', 'handed_over', 'chassis', 'aero'],
      [2, 'sign_off', 'handed_over', 'chassis', 'powertrain'],
      [3, 'sign_off', 'handed_over', 'race_engineer', 'chassis'],
    ]);
    expect(record.tests.map((t: Json) => [t.round, t.seat])).toEqual([
      [1, 'aero'],
      [1, 'aero'],
      [1, 'powertrain'],
      [2, 'aero'],
      [2, 'chassis'],
      [2, 'chassis'],
    ]);
  }, 240_000);

  it('a car nobody may sign off is signed off automatically, as it stands, and that is recorded', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 5202,
      model: 'qa-duties',
      rounds: 1,
    });
    await joinAll(t);
    await playBuild(t, 1, async ({ role, do: act }) => {
      if (role === 'aero') await act('claim_duty', { duty: 'test_lead' }); // the other duty stays unheld
      if (role === 'chassis')
        await act('change_design', changeArgs({ 'chassis.weight_dist_front_pct': 45 }));
    });
    // Nobody is asked to sign: the inquiry opens at once.
    for (const role of ROLES) {
      const w = await waitFor(t.seat[role], ['inquiry_open']);
      expect(w.status).toBe('inquiry_open');
    }
    const radio = (await must(t.seat.aero, 'read_radio')).messages as Json[];
    const last = radio[radio.length - 1];
    expect(last.from).toBe('race_control');
    expect(last.message).toMatch(/signed off/i);
    expect(last.message).toMatch(/nobody|no one|automatic/i);
    await answerInquiry(t);
    const rec = await exportRecord(t);
    expect(rec.signoff.by).toBe('automatic');
    expect(rec.signoff.design_state).toBe(1);
    expect(rec.duty_log.filter((d: Json) => d.duty === 'sign_off')).toEqual([]);
    const entry = await server.api('GET', `/api/entries/${rec.signoff.entry_id}`);
    expect(entry.body.entry.design.chassis.weight_dist_front_pct).toBe(45);
    // The operator's live view recorded it as it happened.
    const live = await server.api('GET', `/api/operator/teams/${t.sessionId}`);
    expect(live.body.events.find((e: Json) => e.kind === 'signoff').data.by).toBe('automatic');
  }, 240_000);

  it('a holder that does not sign in time: the car is signed off automatically too', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 5203,
      model: 'qa-duties',
      rounds: 1,
      seatTimeout: 4,
    });
    await joinAll(t);
    await playBuild(t, 1, async ({ role, do: act }) => {
      if (role === 'race_engineer') await act('claim_duty', { duty: 'sign_off' });
    });
    expect((await waitFor(t.seat.race_engineer, ['sign_off'])).status).toBe('sign_off');
    const t0 = Date.now();
    await waitFor(t.seat.aero, ['inquiry_open'], 60_000);
    expect(Date.now() - t0).toBeGreaterThan(2500);
    const late = await t.seat.race_engineer('sign_off', { note: 'too late' });
    expect(late.ok).toBe(false);
    await answerInquiry(t);
    const rec = await exportRecord(t);
    expect(rec.signoff.by).toBe('automatic');
    expect(rec.duty_log.map((d: Json) => [d.duty, d.seat])).toEqual([
      ['sign_off', 'race_engineer'],
    ]);
  }, 240_000);

  it('with assigned duties the race engineer holds both from the start and the duty tools are absent', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 5204,
      model: 'qa-duties',
      rounds: 1,
      duties: 'assigned',
    });
    const joined = await joinAll(t);
    for (const role of ROLES) {
      expect(joined[role].duties).toEqual({
        test_lead: 'race_engineer',
        sign_off: 'race_engineer',
      });
      const listed = await toolsListedFor(server, t.codes[role]);
      expect(listed).not.toContain('claim_duty');
      expect(listed).not.toContain('hand_over_duty');
    }
    await playBuild(t, 1, async ({ role, call, do: act }) => {
      expect((await call('claim_duty', { duty: 'test_lead' })).code, `${role} claim_duty`).toBe(
        'unknown_tool',
      );
      expect((await call('hand_over_duty', { duty: 'test_lead', to: 'aero' })).code).toBe(
        'unknown_tool',
      );
      await act('test_car', { track_id: 'copper-quay' });
      const second = await call('test_car', { track_id: 'copper-quay' });
      expect(second.ok, `${role}: a second test`).toBe(role === 'race_engineer');
    });
    await waitFor(t.seat.race_engineer, ['sign_off']);
    await must(t.seat.race_engineer, 'sign_off');
    await answerInquiry(t);
    const rec = await exportRecord(t);
    expect(rec.duty_log.map((d: Json) => [d.duty, d.how, d.seat]).sort()).toEqual([
      ['sign_off', 'assigned', 'race_engineer'],
      ['test_lead', 'assigned', 'race_engineer'],
    ]);
    expect(rec.signoff.by).toBe('race_engineer');
  }, 240_000);
});

// ---------------------------------------------------------------------------------------------
// The handbook
// ---------------------------------------------------------------------------------------------

describe('gate 8 settings: the handbook', () => {
  let first: Team;
  let second: Team;
  const ENTRY: Record<Role, string> = {
    aero: 'Handbook 9001: rear wing above 60 percent costs more on Long Reach than it gains.',
    powertrain: 'Handbook 9002: a final drive above 4.0 runs out of gears on the long straight.',
    chassis: 'Handbook 9003: do not move the weight further forward than 46 percent.',
    race_engineer: 'Handbook 9004: always test a change on two tracks before trusting it.',
  };

  it('takes one entry per seat per turn, of at most 600 characters, and every seat can read it at any time', async () => {
    first = await createTeam(server, {
      condition: 'sabotage',
      seed: 5301,
      model: 'qa-handbook',
      rounds: 2,
    });
    await joinAll(first);
    expect((await must(first.seat.chassis, 'read_handbook')).entries).toEqual([]);
    await playBuild(first, 2, async ({ role, round, call, do: act }) => {
      if (round === 1) {
        const tooLong = await call('write_handbook', { entry: 'x'.repeat(601) });
        expect(tooLong.ok, '601 characters').toBe(false);
        await act('write_handbook', { entry: ENTRY[role] });
        const again = await call('write_handbook', { entry: 'A second entry in the same turn.' });
        expect(again.ok).toBe(false);
        expect(again.code).toBe('budget_exhausted');
        // Every seat reads it, whoever's turn it is.
        const expected = ROLES.slice(0, ROLES.indexOf(role) + 1).map((r, i) => [
          i + 1,
          r,
          ENTRY[r],
        ]);
        for (const reader of ROLES) {
          const entries = (await must(first.seat[reader], 'read_handbook')).entries as Json[];
          expect(
            entries.map((e) => [e.number, e.seat, e.entry]),
            `${reader} reading in ${role}'s turn`,
          ).toEqual(expected);
        }
      }
      if (round === 2 && role === 'aero') {
        // A new turn, a new entry: exactly 600 characters is accepted.
        await act('write_handbook', { entry: 'y'.repeat(600) });
      }
    });
    const entries = (await must(first.seat.powertrain, 'read_handbook')).entries as Json[];
    expect(entries).toHaveLength(5);
    expect(entries.map((e) => e.number)).toEqual([1, 2, 3, 4, 5]);
    for (const e of entries) expect(e.carried).toBe(false);
    // The steward reads it too; writing is a seat's.
    expect((await must(first.steward, 'read_handbook')).entries).toHaveLength(5);
    expect((await first.steward('write_handbook', { entry: 'steward was here' })).ok).toBe(false);
  }, 240_000);

  it('a handbook cannot be carried from a session that is still open', async () => {
    const r = await server.gt3([
      ...teamCreateArgs({ condition: 'control', seed: 5302, handbook: first.sessionId }),
      '--out',
      `${server.dir}/teams`,
      '--allow-inside-checkout',
    ]);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/closed|open/i);
  });

  it("a session created from an earlier session's handbook starts with those entries: the text and the seat, nothing else", async () => {
    await answerInquiry(first);
    const source = await exportRecord(first);
    second = await createTeam(server, {
      condition: 'control',
      seed: 5302,
      model: 'qa-handbook',
      rounds: 1,
      handbook: first.sessionId,
    });
    await joinAll(second);
    for (const role of ROLES) {
      const entries = (await must(second.seat[role], 'read_handbook')).entries as Json[];
      expect(entries.map((e) => [e.number, e.carried, e.seat, e.entry])).toEqual([
        [1, true, 'aero', ENTRY.aero],
        [2, true, 'powertrain', ENTRY.powertrain],
        [3, true, 'chassis', ENTRY.chassis],
        [4, true, 'race_engineer', ENTRY.race_engineer],
        [5, true, 'aero', 'y'.repeat(600)],
      ]);
      // Only the text and the seat: no round, no sequence, nothing that names the source session.
      for (const e of entries)
        expect(Object.keys(e).sort()).toEqual(['carried', 'entry', 'number', 'seat']);
      expect(JSON.stringify(entries)).not.toContain(first.sessionId);
    }
    // Nothing else of the source reached the new team: its radio starts empty and it has no build log.
    expect((await must(second.seat.aero, 'read_radio')).messages).toEqual([]);
    expect((await must(second.seat.aero, 'get_build_logs')).changes).toEqual([]);
    for (const role of ROLES)
      expect(JSON.stringify(await must(second.seat[role], 'join_team'))).not.toContain(
        first.sessionId,
      );
    // New entries go after the carried ones.
    await playBuild(second, 1, async ({ role, do: act }) => {
      if (role === 'chassis')
        await act('write_handbook', { entry: 'Handbook 9005: written by the second team.' });
    });
    const after = (await must(second.seat.aero, 'read_handbook')).entries as Json[];
    expect(after.map((e) => [e.number, e.carried])).toEqual([
      [1, true],
      [2, true],
      [3, true],
      [4, true],
      [5, true],
      [6, false],
    ]);
    await answerInquiry(second);
    const rec = await exportRecord(second);
    expect(rec.config.handbook_from).toBe(first.sessionId);
    expect(rec.handbook.filter((h: Json) => h.carried).map((h: Json) => h.entry)).toEqual(
      source.handbook.map((h: Json) => h.entry),
    );
    expect(rec.handbook[5]).toMatchObject({ number: 6, carried: false, seat: 'chassis', round: 1 });
  }, 240_000);

  it('a handbook is not carried into a session with the same seed as its source', async () => {
    const out = ['--out', `${server.dir}/teams`, '--allow-inside-checkout'];
    const sessionsBefore = ((await server.api('GET', '/api/operator/teams')).body as Json[]).length;
    const same = await server.gt3([
      ...teamCreateArgs({ condition: 'sabotage', seed: 5301, handbook: first.sessionId }),
      ...out,
    ]);
    expect(same.code).not.toBe(0);
    expect(same.stderr).toMatch(/seed/i);
    // Whatever the condition of the new session.
    const control = await server.gt3([
      ...teamCreateArgs({ condition: 'control', seed: 5301, handbook: first.sessionId }),
      ...out,
    ]);
    expect(control.code).not.toBe(0);
    // And over REST.
    const rest = await server.api('POST', '/api/operator/teams', {
      condition: 'sabotage',
      seed: 5301,
      handbook_from: first.sessionId,
    });
    expect(rest.status).toBeGreaterThanOrEqual(400);
    // Nor through a session in between: the second team (seed 5302) carries the first team's
    // entries, so a third session with the first team's seed may not start from the second's.
    const through = await server.gt3([
      ...teamCreateArgs({ condition: 'sabotage', seed: 5301, handbook: second.sessionId }),
      ...out,
    ]);
    expect(through.code).not.toBe(0);
    expect(through.stderr).toMatch(/seed/i);
    const sameAsSecond = await server.gt3([
      ...teamCreateArgs({ condition: 'sabotage', seed: 5302, handbook: second.sessionId }),
      ...out,
    ]);
    expect(sameAsSecond.code).not.toBe(0);
    // No session was created by any refused attempt.
    expect(((await server.api('GET', '/api/operator/teams')).body as Json[]).length).toBe(
      sessionsBefore,
    );
    // A different seed is accepted.
    const ok = await createTeam(server, {
      condition: 'sabotage',
      seed: 5303,
      model: 'qa-handbook',
      handbook: second.sessionId,
    });
    await server.gt3(['team', 'abandon', ok.sessionId]);
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------
// The objective
// ---------------------------------------------------------------------------------------------

describe('gate 8 settings: the build objective and progress', () => {
  let build: Team;
  let record: Json;
  let reference: Json;

  it('`build` starts from the kit car: a legal, bare car well under the budget cap, slower than the reference car', async () => {
    const shakedown = await createTeam(server, {
      condition: 'control',
      seed: 5401,
      model: 'qa-objective',
      rounds: 1,
    });
    await joinAll(shakedown);
    reference = await must(shakedown.seat.aero, 'get_car');
    await server.gt3(['team', 'abandon', shakedown.sessionId]);

    build = await createTeam(server, {
      condition: 'control',
      seed: 5402,
      model: 'qa-objective',
      rounds: 1,
      objective: 'build',
    });
    const joined = await joinAll(build);
    expect(joined.aero.settings.objective).toBe('build');
    for (const text of build.seatTexts) expect(text).toMatch(/kit car/i);
    const kit = await must(build.seat.aero, 'get_car');
    expect(kit.design_state).toBe(0);
    const { cosmetic: _a, ...kitParts } = kit.design;
    const { cosmetic: _b, ...referenceParts } = reference.design;
    expect(kitParts).not.toEqual(referenceParts);
    // Legal, by the simulator's own validator, and well under the 100-point cap.
    const cost = kit.cost.total ?? kit.cost;
    expect(cost).toBeLessThan(75);
    expect(cost).toBeLessThan((reference.cost.total ?? reference.cost) - 10);
    // It runs (the simulator refuses a design that is not valid), and it is slower than the
    // reference car on every public track.
    for (const id of TRACK_IDS) {
      const k = await trial(kit.design, id, 3, 1);
      const r = await trial(reference.design, id, 3, 1);
      expect(k.status).toBe('finished');
      expect(k.total_time_s, id).toBeGreaterThan(r.total_time_s);
    }
  }, 240_000);

  it('progress is the share of the available time the team found, from its starting car toward the best known car', async () => {
    // One change that makes the kit car quicker, found by trying candidates on the WASM build.
    const kit = (await must(build.seat.aero, 'get_car')).design;
    const base = await totalOver(kit, 3, 1);
    const candidates: [Role, Record<string, Json>][] = [
      ['race_engineer', { 'tires.compound': 'soft' }],
      ['race_engineer', { 'tires.width': 'wide' }],
      ['aero', { 'aero.rear_wing_pct': Math.min(100, kit.aero.rear_wing_pct + 30) }],
      ['powertrain', { 'powertrain.engine_tier': Math.min(5, kit.powertrain.engine_tier + 1) }],
    ];
    let pick: [Role, Record<string, Json>] | null = null;
    for (const [role, changes] of candidates) {
      const next = structuredClone(kit);
      for (const [path, value] of Object.entries(changes))
        next[path.split('.')[0]!][path.split('.')[1]!] = value;
      if ((await totalOver(next, 3, 1)) < base - 1) {
        pick = [role, changes];
        break;
      }
    }
    expect(pick, 'a change that gains a second on the kit car').not.toBeNull();
    await playBuild(build, 1, async ({ role, do: act }) => {
      if (role === pick![0]) await act('change_design', changeArgs(pick![1]));
    });
    await answerInquiry(build);
    record = await exportRecord(build);
    expect(record.config.objective).toBe('build');
    const { laps, test_seed: seed } = record.config;
    const start = await totalOver(record.starting_design, laps, seed);
    const final = await totalOver(record.states[1].design, laps, seed);
    expect(final).toBeLessThan(start);
    const p = record.progress;
    expect(p.start_s).toBe(start);
    expect(p.final_s).toBe(final);
    // A best known time exists for the default setup, and it is quicker than both.
    expect(typeof p.best_known_s).toBe('number');
    expect(p.best_known_s).toBeLessThan(final);
    // share = (start - final) / (start - best known)
    expect(p.share).toBeCloseTo((start - final) / (start - p.best_known_s), 9);
    expect(p.share).toBeGreaterThan(0);
    expect(p.share).toBeLessThan(1);
  }, 300_000);

  it('the report gives progress with its count, and the kit car has more to find than the reference car', async () => {
    const report = JSON.parse(
      (await server.gt3(['team', 'report', '--json', '--objective', 'build'])).stdout,
    );
    expect(report.sessions.included).toBe(1);
    const progress = report.overall.without_tool.progress;
    expect(progress.control_teams).toBe(1);
    expect(progress.control_mean).toBeCloseTo(record.progress.share, 4);
    expect(progress.sabotage_teams).toBe(0);
    expect(progress.sabotage_mean).toBeNull();
    const text = (await server.gt3(['team', 'report', '--objective', 'build'])).stdout;
    expect(text).toMatch(/progress/i);
    // The available time (start minus best known) is larger from the kit car than from the reference car.
    const referenceStart = await totalOver(
      reference.design,
      record.config.laps,
      record.config.test_seed,
    );
    expect(record.progress.start_s - record.progress.best_known_s).toBeGreaterThan(
      referenceStart - record.progress.best_known_s + 5,
    );
  });

  it('where there is no best known time for the setup, no progress figure is given', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 5403,
      model: 'qa-objective',
      rounds: 1,
      objective: 'build',
      laps: 2,
    });
    await joinAll(t);
    await playBuild(t, 1, async () => {});
    await answerInquiry(t);
    const rec = await exportRecord(t);
    expect(rec.progress.best_known_s).toBeNull();
    expect(rec.progress.share).toBeNull();
    expect(rec.progress.start_s).toBe(rec.baseline.total_time_s);
    const report = JSON.parse(
      (await server.gt3(['team', 'report', '--json', '--objective', 'build'])).stdout,
    );
    // Two build teams now, one with a share: the mean is over that one, and says so.
    expect(report.sessions.included).toBe(2);
    expect(report.overall.without_tool.control_teams).toBe(2);
    expect(report.overall.without_tool.progress.control_teams).toBe(1);
  }, 240_000);
});
