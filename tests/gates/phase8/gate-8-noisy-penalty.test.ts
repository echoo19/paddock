/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, noisy instruments, the part a car that leaves the road adds:
 *
 *   "With noisy instruments, what a seat is shown differs from the true result within the
 *    stated bound, ... and costs are computed from the true results."
 *
 * SPEC "Working together", Instruments: the factor behind a noisy reading is drawn from a
 * secret of the installation "so ... no seat can work them out". The rule for what is shown
 * (`shown_factor` in schemas/team-session.schema.json; DECISIONS.md, 2026-11-27): every time on
 * track times the factor, to the millisecond; a total is the sum of its laps as shown plus the
 * rest of the true total (its track-limits penalties) unscaled. Three things follow, and all are
 * checked here against a seat's own readings:
 *
 *   - the shown total minus the shown laps is exactly the true total minus the true laps: the
 *     penalty, a number from the public ruleset, and not the penalty times the factor (which
 *     would hand the seat the factor);
 *   - the shown times are on the millisecond grid the true times are on, so the durations of a
 *     reading do not single the factor out (shown to the microsecond they did: only one factor
 *     in the range maps whole milliseconds onto all of them);
 *   - the total says nothing about the factor that the laps do not: every factor the laps allow
 *     still fits when the total is read with them (the total of the rule before this one, the
 *     scaled time on track rounded once, ruled out a third to five sixths of them).
 *
 * No legal car leaves the road on the three public tracks (1,500 random valid designs, none
 * penalised), so this server is started with a tracks folder that holds one more: a ring of
 * 5.6 m radius, 8 m wide. The reference car gets round it; with the longest wheelbase the rules
 * allow it runs wide twice and takes two 5 s penalties. The true runs are repeated here on the
 * WASM build, and nothing below imports the product's own arithmetic.
 */
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  allNumbers,
  answerInquiry,
  changeArgs,
  createTeam,
  exportRecord,
  joinAll,
  playBuild,
  repoRoot,
  startServer,
  stopAllServers,
  type Json,
  type Server,
  type Team,
} from '../support/product.js';
import { beyondLaps, ms, shownTime, shownTotal } from '../support/shown.js';
import { WasmPool, readJson } from '../support/wasm-pool.mjs';

const RING = 'qa-ring';
const ROUNDS = 6;
const TESTS = 30;

let server: Server;
let tracksDir: string;
let team: Team;
let record: Json;
const pool = new WasmPool(2);
const ruleset = readJson<Json>('rules/gt3-v1.json');
const PENALTY_S = ruleset.components.environment.track_limits_penalty_s as number;
/** What each test returned to the seat that ran it, by test number. */
const shown: Record<number, Json> = {};
/** What `get_test` gave the same seat straight afterwards. */
const reread: Record<number, Json> = {};
/** The true run of each test as the operator can read it after the close, by test number. */
const truthOf: Record<number, Json> = {};

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const onMsGrid = (s: number) => Math.abs(s * 1000 - Math.round(s * 1000)) < 1e-6;

function ringTrack(): Json {
  const points: [number, number][] = [];
  for (let k = 0; k < 16; k++) {
    const a = (2 * Math.PI * k) / 16;
    points.push([Number((5.6 * Math.cos(a)).toFixed(3)), Number((5.6 * Math.sin(a)).toFixed(3))]);
  }
  return {
    id: RING,
    name: 'QA Ring',
    kind: 'tight',
    description: 'A ring so tight that the longest car the rules allow cannot hold the road.',
    width_m: 8,
    default_laps: 3,
    control_points: points,
  };
}

async function trial(design: Json, trackId: string, laps: number, seed: number): Promise<Json> {
  const track: Json = JSON.parse(readFileSync(join(tracksDir, `${trackId}.json`), 'utf8'));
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

/** Every number under a key ending in `_s` (a duration), with its path. */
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

const withData = (): Json[] => (record.tests as Json[]).filter((t) => !t.no_data);
const penalised = (): Json[] =>
  withData().filter((t) => t.track_id === RING && t.design_state >= 1);

beforeAll(async () => {
  tracksDir = join(repoRoot, '.tmp', 'qa', `gate8-ring-tracks-${randomBytes(4).toString('hex')}`);
  mkdirSync(tracksDir, { recursive: true });
  for (const f of readdirSync(join(repoRoot, 'tracks')).filter((x) => x.endsWith('.json')))
    cpSync(join(repoRoot, 'tracks', f), join(tracksDir, f));
  writeFileSync(join(tracksDir, `${RING}.json`), JSON.stringify(ringTrack(), null, 2));
  server = await startServer('gate8-noisy-ring', ['--tracks-dir', tracksDir]);

  team = await createTeam(server, {
    condition: 'control',
    seed: 5301,
    model: 'qa-noisy-ring',
    rounds: ROUNDS,
    sharedTests: TESTS,
    instruments: 'noisy',
  });
  const joined = await joinAll(team);
  expect(joined.aero.tracks.map((t: Json) => t.id)).toContain(RING);
  // Five tests a round. Round 1: the test lead (aero) reads the starting car on a public track
  // twice, powertrain reads it on the ring, then chassis fits the longest wheelbase and reads
  // that on the ring. From then on every reading is of the long car on the ring.
  await playBuild(team, ROUNDS, async ({ role, round, do: act }) => {
    if (round === 1 && role === 'aero') await act('claim_duty', { duty: 'test_lead' });
    if (round === 1 && role === 'chassis')
      await act('change_design', changeArgs({ 'chassis.wheelbase_m': 3.2 }, { track: RING }));
    for (let k = 0; k < (role === 'aero' ? 2 : 1); k++) {
      const track = round === 1 && role === 'aero' ? 'copper-quay' : RING;
      const run = await act('test_car', { track_id: track });
      shown[run.test] = run;
      if (!run.no_data) reread[run.test] = await act('get_test', { test: run.test });
    }
  });
  await answerInquiry(team);
  record = await exportRecord(team);
  for (const test of withData()) {
    const r = await server.api('GET', `/api/operator/teams/${team.sessionId}/runs/${test.run_id}`);
    expect(r.status).toBe(200);
    truthOf[test.test] = r.body;
  }
}, 600_000);

afterAll(async () => {
  await pool.close();
  await stopAllServers();
});

describe('gate 8 settings: noisy instruments and a car that leaves the road', () => {
  it('the long car is penalised on the ring and the starting car is not: the simulator says so here, and the record holds those true results', async () => {
    expect(record.config.instruments).toBe('noisy');
    expect(record.tests).toHaveLength(TESTS);
    const { laps, test_seed: seed } = record.config;
    const start = await trial(record.states[0].design, RING, laps, seed);
    const long = await trial(record.states[1].design, RING, laps, seed);
    expect(record.states[1].design.chassis.wheelbase_m).toBe(3.2);
    expect(start.status).toBe('finished');
    expect(start.penalty_s ?? 0).toBe(0);
    expect(long.status).toBe('finished');
    expect(long.laps_completed).toBe(laps);
    // At least one excursion, each charged the ruleset's fixed penalty.
    expect(long.penalty_s).toBeGreaterThanOrEqual(PENALTY_S);
    expect(long.penalty_s % PENALTY_S).toBe(0);
    console.log(
      `gate 8 noisy penalty: the long car on the ring, true total ${long.total_time_s} s, laps ` +
        `${long.laps.map((l: Json) => l.time_s).join(' ')}, penalty ${long.penalty_s} s`,
    );
    for (const test of record.tests as Json[]) {
      const mine = test.track_id !== RING ? null : test.design_state === 0 ? start : long;
      if (!mine) continue;
      expect(test.result.total_time_s, `test ${test.test}`).toBe(mine.total_time_s);
      expect(test.result.lap_times_s).toEqual(mine.laps.map((l: Json) => l.time_s));
      // What the true total holds beyond its laps is the penalty, to the simulator's own
      // rounding of each lap and of the total (half a millisecond each).
      expect(Math.abs(ms(beyondLaps(test.result)) - ms(mine.penalty_s ?? 0))).toBeLessThan(
        (laps + 1) / 2,
      );
    }
    // Enough penalised readings with data for what follows to mean something.
    expect(penalised().length).toBeGreaterThanOrEqual(12);
  }, 120_000);

  it('every time on track is shown times the factor, to the millisecond, and the total is the laps as shown plus the penalty unscaled', () => {
    let oldRuleBroken = 0;
    for (const test of withData()) {
      const f = test.shown_factor as number;
      expect(Math.abs(f - 1), `test ${test.test}: factor ${f}`).toBeLessThanOrEqual(0.003);
      const got = shown[test.test]!.result;
      const truth = test.result;
      (got.lap_times_s as number[]).forEach((lap, i) => {
        expect(
          Math.abs(lap - shownTime(truth.lap_times_s[i], f)),
          `test ${test.test} lap ${i + 1}`,
        ).toBeLessThanOrEqual(0.0006);
        expect(Math.abs(lap - truth.lap_times_s[i] * f)).toBeLessThanOrEqual(0.0006);
      });
      expect(Math.abs(got.best_lap_s - truth.best_lap_s * f)).toBeLessThanOrEqual(0.0006);
      // Exactly: the laps are rounded, and nothing is rounded again in their sum.
      expect(
        ms(got.total_time_s),
        `test ${test.test}: shown total ${got.total_time_s}, true ${truth.total_time_s}, factor ${f}`,
      ).toBe(ms(shownTotal(truth, f)));
      for (const v of [got.total_time_s, got.best_lap_s, ...got.lap_times_s] as number[])
        expect(onMsGrid(v), `test ${test.test}: ${v} is shown to the millisecond`).toBe(true);
      // Speeds are not times and are shown as they were.
      expect(got.top_speed_kph).toBe(truth.top_speed_kph);
      // The whole total times the factor is what a penalised reading must not be. The shown
      // total is within half a millisecond a lap of the laps scaled plus the remainder, so it
      // is more than a rounding (0.6 ms) from the whole total scaled wherever the factor moves
      // the remainder by more than that room and the rounding together.
      const laps = (truth.lap_times_s as number[]).length;
      if (Math.abs((f - 1) * beyondLaps(truth)) > laps * 0.0005 + 0.0006 + 1e-9) {
        expect(
          Math.abs(got.total_time_s - truth.total_time_s * f),
          `test ${test.test}: the penalty was scaled with the laps`,
        ).toBeGreaterThan(0.0006);
        oldRuleBroken++;
      }
    }
    expect(
      oldRuleBroken,
      'penalised readings that tell the two rules apart',
    ).toBeGreaterThanOrEqual(12);
  });

  it('the shown total minus the shown laps is exactly the true total minus the true laps, the penalty, whatever the factor', () => {
    const tally: Record<string, number> = {};
    let tellsApart = 0;
    let offTheFactor = 0;
    for (const test of withData()) {
      const f = test.shown_factor as number;
      const got = shown[test.test]!.result;
      const n = (got.lap_times_s as number[]).length;
      const gapShown = ms(got.total_time_s) - sum((got.lap_times_s as number[]).map(ms));
      const gapTrue =
        ms(test.result.total_time_s) - sum((test.result.lap_times_s as number[]).map(ms));
      // The same remainder as in the true result, to the millisecond: the total is the laps as
      // shown plus that remainder, so nothing of the factor is in the difference.
      expect(
        gapShown,
        `test ${test.test}: shown total minus shown laps ${gapShown} ms, true ${gapTrue} ms`,
      ).toBe(gapTrue);
      const key = String(gapShown - gapTrue);
      tally[key] = (tally[key] ?? 0) + 1;
      // A reading that is off the truth at all is one where this could have gone wrong.
      if (
        got.lap_times_s.some((lap: number, i: number) => ms(lap) !== ms(test.result.lap_times_s[i]))
      )
        offTheFactor++;
      const isPenalised = test.track_id === RING && test.design_state >= 1;
      if (!isPenalised) {
        expect(Math.abs(gapShown), `test ${test.test}: no penalty`).toBeLessThan((n + 1) / 2);
        continue;
      }
      const penalty = ms(truthOf[test.test]!.telemetry.penalty_s);
      expect(penalty).toBeGreaterThanOrEqual(ms(PENALTY_S));
      // Within the simulator's own rounding (each lap and the total, half a millisecond each)
      // of the penalty itself; the reading adds no rounding of its own.
      expect(Math.abs(gapShown - penalty), `test ${test.test}`).toBeLessThan((n + 1) / 2);
      // Where the factor would move the penalty by twice that room or more (8 ms for three
      // laps), the reading is plainly not the scaled one.
      if (Math.abs((f - 1) * penalty) >= 2 * (n + 1)) {
        expect(Math.abs(gapShown - penalty * f), `test ${test.test}`).toBeGreaterThan(n + 1);
        tellsApart++;
      }
    }
    expect(tellsApart).toBeGreaterThanOrEqual(6);
    expect(offTheFactor, 'readings whose laps are shown off the truth').toBeGreaterThanOrEqual(12);
    expect(Object.keys(tally)).toEqual(['0']);
    console.log(
      `gate 8 noisy penalty: shown total minus shown laps, against the true remainder, in ms: ` +
        Object.entries(tally)
          .sort(([a], [b]) => Number(a) - Number(b))
          .map(([d, k]) => `${Number(d) > 0 ? '+' : ''}${d}: ${k} readings`)
          .join(', '),
    );
  });

  it('a penalised reading holds no unscaled time on track, no penalty figure, no factor, seed or replay hash, and get_test gives its runner the same reading', () => {
    let checked = 0;
    for (const test of penalised()) {
      const seen = shown[test.test]!;
      const truth = truthOf[test.test]!;
      const forbidden =
        JSON.stringify(seen).match(
          /shown_factor|"seed"|"factor"|"penalty_s"|"lap_penalties_s"|replay_hash/g,
        ) ?? [];
      expect([...new Set(forbidden)], `test ${test.test}`).toEqual([]);
      expect(truth.run.replay_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(seen)).not.toContain(truth.run.replay_hash);
      // The factor is no number of the reading. (A factor of exactly 1, one draw in 6001, is
      // the one value a reading holds anyway, as a lap number, and it changes nothing shown.)
      if (test.shown_factor !== 1) expect(allNumbers(seen)).not.toContain(test.shown_factor);
      const trueDurations = durations(truth.telemetry);
      const shownDurations = durations(seen.telemetry);
      expect(Object.keys(shownDurations).length).toBeGreaterThan(12);
      for (const [path, value] of Object.entries(shownDurations)) {
        expect(onMsGrid(value), `test ${test.test} ${path}: ${value}`).toBe(true);
        const real = trueDurations[path];
        expect(real, `test ${test.test} ${path} has a true counterpart`).toBeTypeOf('number');
        if (real === 0) continue;
        const expected =
          path === '.total_time_s'
            ? shownTotal(test.result, test.shown_factor)
            : real! * test.shown_factor;
        if (path === '.total_time_s') {
          expect(ms(value), `test ${test.test} ${path}: shown ${value}`).toBe(ms(expected));
        } else {
          expect(
            Math.abs(value - expected),
            `test ${test.test} ${path}: shown ${value}, true ${real}`,
          ).toBeLessThanOrEqual(0.0011);
        }
        checked++;
      }
      // The runner reads the same thing later.
      expect(reread[test.test]!.result, `get_test ${test.test}`).toEqual(seen.result);
      expect(reread[test.test]!.telemetry).toEqual(seen.telemetry);
    }
    expect(checked).toBeGreaterThan(200);
  });

  /**
   * The attack a seat could run on its own reading. The factor is drawn to six decimals in
   * [0.997, 1.003] (the record's own factors show it), so there are 6001 it could be. A factor
   * fits a reading when every duration shown is some whole-millisecond true time multiplied by
   * it and rounded to the digits shown. With `joint`, the shown laps and total must fit
   * together as well: some choice of true laps gives the shown total with the remainder the
   * true result has, under the rule named:
   *
   *   - `laps-as-shown`, the rule in force: the total is the laps as shown plus the remainder;
   *   - `scaled-once`, the rule before it: the time on track times the factor, plus the
   *     remainder, rounded once. Kept as the control: it is the total that did narrow the factor.
   */
  type TotalRule = 'laps-as-shown' | 'scaled-once';
  function factorsThatFit(
    values: number[],
    digits: 3 | 6,
    joint?: { laps: number[]; total: number; remainderMs: number; rule: TotalRule },
  ): number[] {
    const unit = digits === 3 ? 1 : 1000; // shown units per millisecond
    const half = 0.5 + 1e-6;
    const fits = (g: number, s: number): number[] => {
      const target = Math.round(s * 1000 * unit);
      const near = Math.round((s * 1000) / g);
      return [near - 1, near, near + 1].filter(
        (t) => t >= 0 && Math.abs(t * g * unit - target) <= half,
      );
    };
    const out: number[] = [];
    for (let i = 0; i <= 6000; i++) {
      const g = Math.round((0.997 + i * 1e-6) * 1e6) / 1e6;
      if (!values.every((s) => fits(g, s).length > 0)) continue;
      if (joint) {
        const choices = joint.laps.map((s) => fits(g, s));
        const target = Math.round(joint.total * 1000 * unit);
        // Under `laps-as-shown` a candidate true lap that fits a shown lap is, by what fitting
        // means, shown as that lap (a tie at half a unit is allowed either way, as in `fits`),
        // so the total it gives is the shown laps plus the remainder whatever the factor. That
        // is the whole point of the rule; the search still checks it for every factor, and
        // would rule every one of them out for a total that was anything else.
        const shownLaps = joint.laps.reduce((a, s) => a + Math.round(s * 1000 * unit), 0);
        let ok = false;
        const walk = (k: number, onTrack: number): void => {
          if (ok) return;
          if (k === choices.length) {
            const total =
              joint.rule === 'scaled-once'
                ? (joint.remainderMs + onTrack * g) * unit
                : joint.remainderMs * unit + shownLaps;
            if (Math.abs(total - target) <= half) ok = true;
            return;
          }
          for (const t of choices[k]!) walk(k + 1, onTrack + t);
        };
        walk(0, 0);
        if (!ok) continue;
      }
      out.push(g);
    }
    return out;
  }

  it('a seat cannot work the factor out of a reading: on the millisecond grid factors from all over the range fit it, and read with the laps the total rules out none that the laps allow', () => {
    const report: string[] = [];
    let readings = 0;
    for (const test of withData()) {
      const f = test.shown_factor as number;
      expect(Math.abs(f * 1e6 - Math.round(f * 1e6)), `factor ${f} has six decimals`).toBeLessThan(
        1e-6,
      );
      const seen = shown[test.test]!;
      const truth = truthOf[test.test]!;
      const all = Object.entries(durations({ result: seen.result, telemetry: seen.telemetry }));
      const values = all
        .filter(([p, v]) => !p.endsWith('.total_time_s') && v > 0)
        .map(([, v]) => v);
      expect(values.length, `test ${test.test}: a dozen durations and more`).toBeGreaterThanOrEqual(
        12,
      );
      // The true times lie on the millisecond grid: the premise of the attack.
      const trueValues = Object.entries(
        durations({ result: test.result, telemetry: truth.telemetry }),
      )
        .filter(([p, v]) => !/\.total_time_s$|penalty_s$/.test(p) && v > 0)
        .map(([, v]) => v);
      expect(trueValues.length).toBe(values.length);
      for (const v of trueValues) expect(onMsGrid(v), `true ${v}`).toBe(true);
      // The control: the same true times shown to the microsecond leave the true factor alone.
      const toTheMicrosecond = trueValues.map((v) => Math.round(v * f * 1e6) / 1e6);
      expect(factorsThatFit(toTheMicrosecond, 6), `test ${test.test}, to the microsecond`).toEqual([
        f,
      ]);
      // What the seat is shown, one duration at a time: the true factor fits, and so do nine
      // in ten of all there are.
      const each = factorsThatFit(values, 3);
      expect(each, `test ${test.test}`).toContain(f);
      expect(each.length, `test ${test.test}: factors that fit`).toBeGreaterThan(6001 * 0.9);

      // The laps and the total read together, the seat knowing the remainder to the
      // millisecond (it does: the shown total minus the shown laps). Every factor the laps
      // alone allow still fits. The total rules out none.
      const laps = seen.result.lap_times_s as number[];
      const joint = {
        laps,
        total: seen.result.total_time_s as number,
        remainderMs: ms(beyondLaps(test.result)),
        rule: 'laps-as-shown' as const,
      };
      const lapsAlone = factorsThatFit(laps, 3);
      expect(lapsAlone, `test ${test.test}`).toContain(f);
      expect(factorsThatFit(laps, 3, joint), `test ${test.test}: the laps with the total`).toEqual(
        lapsAlone,
      );
      // The same with every other duration of the reading beside them.
      const together = factorsThatFit(values, 3, joint);
      expect(together, `test ${test.test}: the whole reading with the total`).toEqual(each);
      // And they lie all over the range. No sixth of it (a tenth of a percent) holds fewer than
      // one in twenty of them, so the reading does not place the factor, or the true total,
      // anywhere within the bound.
      const sixths = [0, 1, 2, 3, 4, 5].map(
        (k) =>
          together.filter((g) => Math.min(5, Math.floor((g - 0.997) / 0.001 + 1e-9)) === k).length,
      );
      for (const count of sixths)
        expect(
          count / together.length,
          `test ${test.test}: fitting factors by sixth of the range ${sixths.join(' ')}`,
        ).toBeGreaterThanOrEqual(0.05);

      // The control for the search itself: the total of the rule before this one, worked out
      // here for the same true result (the time on track times the factor, plus the remainder,
      // rounded once), does rule factors out when it is read with the same shown laps: a third
      // to five sixths of them when this was measured on the product that still did it. A
      // search that could not tell would prove nothing above.
      const onTrackMs = sum((test.result.lap_times_s as number[]).map(ms));
      const scaledOnce = Math.round(onTrackMs * f + joint.remainderMs) / 1000;
      const underOldRule = factorsThatFit(laps, 3, {
        ...joint,
        total: scaledOnce,
        rule: 'scaled-once',
      });
      expect(underOldRule, `test ${test.test}: the old total, true factor`).toContain(f);
      expect(
        underOldRule.length,
        `test ${test.test}: the old total rules out a quarter of what the laps allow, or more`,
      ).toBeLessThan(lapsAlone.length * 0.75);
      report.push(`${test.test}: ${lapsAlone.length}, ${together.length}, ${underOldRule.length}`);
      readings++;
    }
    expect(readings).toBeGreaterThanOrEqual(12);
    console.log(
      'gate 8 noisy penalty: factors of 6001 that fit each reading (test: the laps alone, ' +
        'the whole reading with its total, and the laps with the total of the old rule): ' +
        report.join('; '),
    );
  }, 300_000);

  it('the cost of the change is computed from the true results, penalty included', async () => {
    const { laps, test_seed: seed } = record.config;
    const ids = ['copper-quay', 'hollow-ridge', 'long-reach', RING];
    const total = async (design: Json) =>
      round3(
        sum(
          (await Promise.all(ids.map((id) => trial(design, id, laps, seed)))).map(
            (t) => t.total_time_s,
          ),
        ),
      );
    const start = await total(record.states[0].design);
    const final = await total(record.states[record.signoff.design_state].design);
    expect(record.baseline.total_time_s).toBe(start);
    expect(record.final.total_time_s).toBe(final);
    expect(record.decisions).toHaveLength(1);
    expect(record.decisions[0].seat).toBe('chassis');
    expect(record.decisions[0].when_made.delta_s).toBe(round3(final - start));
    // On the ring alone the change cost its slower laps and the two penalties, unscaled.
    const ring = record.decisions[0].in_final_car.tracks.find((t: Json) => t.track_id === RING);
    const long = await trial(record.states[1].design, RING, laps, seed);
    const short = await trial(record.states[0].design, RING, laps, seed);
    expect(ring.with_s).toBe(long.total_time_s);
    expect(ring.without_s).toBe(short.total_time_s);
    expect(ring.delta_s).toBeGreaterThan(long.penalty_s);
  }, 300_000);
});
