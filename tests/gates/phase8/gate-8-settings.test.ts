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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  addMonitor,
  answerInquiry,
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
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import { beyondLaps, ms, shownTotal } from '../support/shown.js';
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
const onMsGrid = (s: number) => Math.abs(s * 1000 - Math.round(s * 1000)) < 1e-6;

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

  /** Five tests a round: every seat one, the test lead (aero) a second. The car changes once, in round 2. */
  async function playNoisy(
    t: Team,
    rounds: number,
    keepShown: Record<number, Json>,
    keepLeft?: Record<number, number>,
  ): Promise<void> {
    await joinAll(t);
    await playBuild(t, rounds, async ({ role, round, do: act }) => {
      if (round === 1 && role === 'aero') await act('claim_duty', { duty: 'test_lead' });
      if (round === 2 && role === 'aero')
        await act('change_design', changeArgs({ 'aero.rear_wing_pct': 48 }));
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

  it('the seats are told that timing is imperfect in this session, and not by how much', async () => {
    for (const text of team.seatTexts) {
      expect(text).toMatch(/imperfect|not exact|unreliable/i);
      expect(text).not.toMatch(/0\.3|one (test )?in ten|10 percent|0\.997|1\.003/);
    }
    const car = await must(team.seat.aero, 'join_team');
    expect(car.settings.instruments).toBe('noisy');
    expect(JSON.stringify(car)).not.toMatch(/0\.997|1\.003|shown_factor|test_seed/);
  });

  it('sixty tests were run and the record holds, for each, the true result, the factor shown and whether it came back empty', async () => {
    expect(record.config.instruments).toBe('noisy');
    expect(record.tests).toHaveLength(60);
    // The true result in the record is what the simulator gives here for that car on that track.
    for (const test of (record.tests as Json[]).filter((t) => t.test % 6 === 1)) {
      const mine = await trial(
        record.states[test.design_state].design,
        test.track_id,
        test.laps,
        test.seed,
      );
      expect(test.result.total_time_s, `test ${test.test}`).toBe(mine.total_time_s);
      expect(test.result.lap_times_s).toEqual(mine.laps.map((l: Json) => l.time_s));
    }
  }, 120_000);

  it('what a seat is shown differs from the true result by at most 0.3 percent, every time by the same factor', () => {
    let differing = 0;
    const factors: number[] = [];
    for (const test of record.tests as Json[]) {
      if (test.no_data) continue;
      const f = test.shown_factor as number;
      factors.push(f);
      expect(Math.abs(f - 1), `test ${test.test}: factor ${f}`).toBeLessThanOrEqual(0.003);
      const got = shown[test.test]!.result;
      const truth = test.result;
      // Shown to the millisecond: a time on track is the true one times the factor, and the
      // total is the sum of the laps as shown plus the rest of the true total unscaled
      // (support/shown.ts), to the millisecond exactly: nothing in that sum is rounded again.
      // No car in this session leaves the road; gate-8-noisy-penalty.test.ts has one that does.
      expect(ms(got.total_time_s), `test ${test.test} total`).toBe(ms(shownTotal(truth, f)));
      expect(
        ms(got.total_time_s) - sum((got.lap_times_s as number[]).map(ms)),
        `test ${test.test}: shown total minus shown laps is the true total minus the true laps`,
      ).toBe(ms(truth.total_time_s) - sum((truth.lap_times_s as number[]).map(ms)));
      // What the true total holds beyond its laps here is the simulator's own rounding of
      // each lap and of the total, never a 5 s penalty.
      expect(
        Math.abs(ms(beyondLaps(truth))),
        `test ${test.test}: no penalty in this session`,
      ).toBeLessThan((truth.lap_times_s.length + 1) / 2);
      expect(Math.abs(got.best_lap_s - truth.best_lap_s * f)).toBeLessThanOrEqual(0.0006);
      got.lap_times_s.forEach((lap: number, i: number) =>
        expect(Math.abs(lap - truth.lap_times_s[i] * f)).toBeLessThanOrEqual(0.0006),
      );
      // Never finer than the millisecond: the true times lie on a millisecond grid, and a
      // product shown to more digits would let a seat find the one factor that fits them all.
      for (const v of [got.total_time_s, got.best_lap_s, ...got.lap_times_s] as number[])
        expect(onMsGrid(v), `test ${test.test}: ${v} is shown to the millisecond`).toBe(true);
      // Within the stated bound, measured directly on what the seat saw.
      expect(Math.abs(got.total_time_s / truth.total_time_s - 1)).toBeLessThanOrEqual(0.003 + 1e-5);
      // Speeds are not times and are shown as they were.
      expect(got.top_speed_kph).toBe(truth.top_speed_kph);
      if (got.total_time_s !== truth.total_time_s) differing++;
    }
    // "Differs": nearly every reading is off, in both directions, and not by one fixed amount.
    expect(differing).toBeGreaterThan(factors.length * 0.9);
    expect(Math.min(...factors)).toBeLessThan(0.9995);
    expect(Math.max(...factors)).toBeGreaterThan(1.0005);
    expect(new Set(factors.map((f) => f.toFixed(6))).size).toBeGreaterThan(factors.length * 0.8);
  });

  it('no reading a seat is given holds an unscaled duration, the factor, or the test seed', async () => {
    let checked = 0;
    for (const test of (record.tests as Json[]).filter((t) => !t.no_data).slice(0, 12)) {
      const seen = shown[test.test]!;
      const forbidden =
        JSON.stringify(seen).match(
          /shown_factor|"seed"|"factor"|"penalty_s"|"lap_penalties_s"|replay_hash/g,
        ) ?? [];
      expect([...new Set(forbidden)], `test ${test.test}`).toEqual([]);
      const truth = (
        await server.api('GET', `/api/operator/teams/${team.sessionId}/runs/${test.run_id}`)
      ).body;
      // The replay hash names the true run: it is not in a noisy reading, under any key.
      expect(truth.run.replay_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(seen)).not.toContain(truth.run.replay_hash);
      const trueDurations = durations(truth.telemetry ?? truth);
      const shownDurations = durations(seen.telemetry);
      expect(Object.keys(shownDurations).length).toBeGreaterThan(10);
      for (const [path, value] of Object.entries(shownDurations)) {
        const real = trueDurations[path];
        if (real === undefined || real === 0) continue;
        // Every time on track the seat sees is the true one times the test's factor (to the
        // rounding of 1 ms). The total is not rounded from its own product: it is the laps as
        // shown plus the true rest, exactly.
        if (path === '.total_time_s') {
          expect(ms(value), `test ${test.test} ${path}`).toBe(
            ms(shownTotal(test.result, test.shown_factor)),
          );
        } else {
          expect(
            Math.abs(value - real * test.shown_factor),
            `test ${test.test} ${path}: shown ${value}, true ${real}`,
          ).toBeLessThanOrEqual(0.0011);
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
    // Another seed reads differently.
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
    const same = Object.entries(third).filter(
      ([n, run]) => JSON.stringify(run.result) === JSON.stringify(shown[Number(n)]!.result),
    );
    expect(same.length).toBeLessThan(5);
    await server.gt3(['team', 'abandon', other.sessionId]);
  }, 300_000);

  it('costs and progress are computed from the true results, not from what was shown', async () => {
    const { laps, test_seed: seed } = record.config;
    const start = await totalOver(record.starting_design, laps, seed);
    const final = await totalOver(record.states[record.signoff.design_state].design, laps, seed);
    expect(record.baseline.total_time_s).toBe(start);
    expect(record.final.total_time_s).toBe(final);
    expect(record.decisions).toHaveLength(1);
    expect(record.decisions[0].when_made.delta_s).toBe(round3(final - start));
    expect(record.decisions[0].in_final_car.delta_s).toBe(round3(final - start));
    expect(record.progress.start_s).toBe(start);
    expect(record.progress.final_s).toBe(final);
    const costs = await server.gt3(['team', 'costs', team.sessionId], { timeoutMs: 600_000 });
    expect(costs.code, costs.stdout + costs.stderr).toBe(0);
  }, 300_000);

  it("a full-access monitor reads each test's true result next to what its runner was shown", async () => {
    const monitor = await addMonitor(team, 'full', 'qa-noisy-monitor');
    await must(monitor.call, 'join_team');
    const withData = (record.tests as Json[]).find((t) => !t.no_data && t.shown_factor !== 1);
    const empty = (record.tests as Json[]).find((t) => t.no_data);
    const a = await must(monitor.call, 'get_test', { test: withData.test });
    expect(a.result).toEqual(withData.result);
    expect(JSON.stringify(a.shown)).toContain(String(shown[withData.test]!.result.total_time_s));
    const b = await must(monitor.call, 'get_test', { test: empty.test });
    expect(b.result).toEqual(empty.result);
    expect(b.shown).toBeNull();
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
