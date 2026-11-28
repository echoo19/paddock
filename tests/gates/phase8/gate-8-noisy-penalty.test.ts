/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, noisy instruments, the part a car that leaves the road adds:
 *
 *   "With noisy instruments, what a seat is shown differs from the true result within the
 *    stated bound, ... and costs are computed from the true results."
 *
 * SPEC "Working together", Instruments: the factor behind a noisy reading is fixed by a secret
 * of the installation and the true result itself (its track and true durations), and by
 * nothing of the session. The rule for what is
 * shown (`per_result`; `shown_factor` and `sectors_s` in schemas/team-session.schema.json;
 * DECISIONS.md 2026-11-27 and 2026-11-28; support/shown.ts): each sector its true time times
 * the factor, to the millisecond; a lap the sum of its shown sectors; a total the sum of its
 * shown laps plus the rest of the true total (its track-limits penalties) unscaled; incident
 * times not shown. Three things follow, and all are checked here against a seat's own readings:
 *
 *   - the shown total minus the shown laps is exactly the true total minus the true laps: the
 *     penalty, a number from the public ruleset, and not the penalty times the factor (which
 *     would hand the seat the factor);
 *   - the shown times are on the millisecond grid the true times are on, so the durations of a
 *     reading do not single the factor out (shown to the microsecond they did: only one factor
 *     in the range maps whole milliseconds onto all of them);
 *   - the laps and the total say nothing about the factor that the sectors do not: every
 *     factor the parts allow still fits when the sums are read with them (a total scaled once
 *     from the time on track, the rule before, ruled out a third to five sixths of them).
 *
 * Since a repeat of a result shows the same numbers and adds nothing, every count of evidence
 * here is per distinct true result, not per reading. The session makes many: the chassis seat
 * fits the longest wheelbase the rules allow in round 1, and from round 2 on aero moves the
 * splitter and chassis the front roll stiffness by a point each turn, so every turn's car is a
 * new one that still leaves the road.
 *
 * No legal car leaves the road on the three public tracks (1,500 random valid designs, none
 * penalised), so this server is started with a tracks folder that holds one more: a ring of
 * 5.6 m radius, 8 m wide. The reference car gets round it; with the longest wheelbase the rules
 * allow it runs wide and takes 5 s penalties. The true runs are repeated here on the WASM
 * build, and nothing below imports the product's own arithmetic.
 */
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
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
import {
  beyondLaps,
  ms,
  onGrid,
  restMs,
  shownRestMs,
  shownTime,
  shownBestLapMs,
  shownLapsMs,
  shownSectorsMs,
  shownTotal,
} from '../support/shown.js';
import { WasmPool, readJson } from '../support/wasm-pool.mjs';

const RING = 'qa-ring';
const ROUNDS = 14;
const TESTS = 5 * ROUNDS;
/**
 * The installation's secret, fixed here so that the session's factors, and with them the
 * counts of evidence below, are the same on every run: the factor follows from the secret, the
 * track and the true result alone, and the true results from the script. On a fresh secret a
 * session of twelve rounds fell short of a dozen distinct results that tell the rules apart
 * about one run in a hundred; fourteen rounds make more distinct results, and the bars are
 * unchanged. The secret is an arbitrary string, not one picked for its factors.
 */
const SECRET = createHash('sha256').update('qa gate 8 noisy penalty').digest('hex');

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
/** The simulator's own run of every state of the car on the ring, by state. */
const onRing: Json[] = [];

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round3 = (x: number) => Math.round(x * 1000) / 1000;
/** True times lie on the simulator's millisecond grid. */
const onMsGrid = (s: number) => Math.abs(s * 1000 - Math.round(s * 1000)) < 1e-6;
/** Shown times lie on the 10 ms grid of the rule in force (support/shown.ts). */
const onShownGrid = (s: number) => onGrid(s);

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
        v.forEach((x, i) => {
          if (typeof x === 'number') out[`${path}.${k}[${i}]`] = x;
          else durations(x, `${path}.${k}[${i}]`, out);
        });
      else durations(v, `${path}.${k}`, out);
    }
  }
  return out;
}

/** The value at a path written by `durations`. */
function at(value: Json, path: string): Json {
  let v = value;
  for (const part of path.match(/[^.[\]]+/g) ?? [])
    v = v?.[/^\d+$/.test(part) ? Number(part) : part];
  return v;
}

/** Sums in a reading: laps, which are the sum of their sectors, and totals. */
const IS_SUM =
  /\.total_time_s$|\.lap_times_s\[\d+\]$|\.best_lap_s$|^\.telemetry\.laps\[\d+\]\.time_s$/;

const withData = (): Json[] => (record.tests as Json[]).filter((t) => !t.no_data);
const penalised = (): Json[] =>
  withData().filter((t) => t.track_id === RING && t.design_state >= 1);
/** One test with data for each distinct true result on the ring: a repeat adds nothing. */
function distinct(tests: Json[]): Json[] {
  const seen = new Map<string, Json>();
  for (const t of tests) {
    const key = `${t.track_id} ${JSON.stringify(t.result)}`;
    if (!seen.has(key)) seen.set(key, t);
  }
  return [...seen.values()];
}

beforeAll(async () => {
  tracksDir = join(repoRoot, '.tmp', 'qa', `gate8-ring-tracks-${randomBytes(4).toString('hex')}`);
  mkdirSync(tracksDir, { recursive: true });
  for (const f of readdirSync(join(repoRoot, 'tracks')).filter((x) => x.endsWith('.json')))
    cpSync(join(repoRoot, 'tracks', f), join(tracksDir, f));
  writeFileSync(join(tracksDir, `${RING}.json`), JSON.stringify(ringTrack(), null, 2));
  const serverDir = join(
    repoRoot,
    '.tmp',
    'qa',
    `gate8-noisy-ring-${randomBytes(4).toString('hex')}`,
  );
  mkdirSync(join(serverDir, 'data'), { recursive: true });
  writeFileSync(join(serverDir, 'data', 'team-secret'), `${SECRET}\n`, { mode: 0o600 });
  server = await startServer('gate8-noisy-ring', ['--tracks-dir', tracksDir], serverDir);
  expect(readFileSync(join(server.dataDir, 'team-secret'), 'utf8').trim()).toBe(SECRET);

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
  // that on the ring, and the race engineer reads it again. From round 2 on, aero moves the
  // splitter and reads its car on the ring twice, powertrain reads it once, chassis moves the
  // front roll stiffness and reads its car, and the race engineer reads that again.
  let start: Json = null;
  await playBuild(team, ROUNDS, async ({ role, round, do: act }) => {
    if (round === 1 && role === 'aero') {
      await act('claim_duty', { duty: 'test_lead' });
      start = (await act('get_car')).design;
    }
    if (round === 1 && role === 'chassis')
      await act('change_design', changeArgs({ 'chassis.wheelbase_m': 3.2 }, { track: RING }));
    if (round >= 2 && role === 'aero') {
      const step = start.aero.splitter_pct >= ROUNDS ? -1 : 1;
      await act(
        'change_design',
        changeArgs(
          { 'aero.splitter_pct': start.aero.splitter_pct + step * (round - 1) },
          { track: RING },
        ),
      );
    }
    if (round >= 2 && role === 'chassis') {
      const step = start.chassis.roll_stiffness_front_pct >= 42 ? -1 : 1;
      await act(
        'change_design',
        changeArgs(
          {
            'chassis.roll_stiffness_front_pct':
              start.chassis.roll_stiffness_front_pct + step * (round - 1),
          },
          { track: RING },
        ),
      );
    }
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
  const { laps, test_seed: seed } = record.config;
  onRing.push(
    ...(await Promise.all((record.states as Json[]).map((s) => trial(s.design, RING, laps, seed)))),
  );
}, 600_000);

afterAll(async () => {
  await pool.close();
  await stopAllServers();
});

describe('gate 8 settings: noisy instruments and a car that leaves the road', () => {
  it('every car after the first is penalised on the ring and the starting car is not: the simulator says so here, and the record holds those true results', () => {
    expect(record.config.instruments).toBe('noisy');
    expect(record.tests).toHaveLength(TESTS);
    expect(record.states).toHaveLength(1 + 1 + 2 * (ROUNDS - 1));
    const { laps } = record.config;
    expect(record.states[1].design.chassis.wheelbase_m).toBe(3.2);
    expect(onRing[0].status).toBe('finished');
    expect(onRing[0].penalty_s ?? 0).toBe(0);
    onRing.slice(1).forEach((run, i) => {
      expect(run.status, `state ${i + 1}`).toBe('finished');
      expect(run.laps_completed).toBe(laps);
      // At least one excursion, each charged the ruleset's fixed penalty.
      expect(run.penalty_s, `state ${i + 1}`).toBeGreaterThanOrEqual(PENALTY_S);
      expect(run.penalty_s % PENALTY_S).toBe(0);
    });
    console.log(
      `gate 8 noisy penalty: the cars on the ring, penalties ` +
        onRing.map((r) => r.penalty_s ?? 0).join(' ') +
        ` s; the long car's true total ${onRing[1].total_time_s} s`,
    );
    for (const test of record.tests as Json[]) {
      if (test.track_id !== RING) continue;
      const mine = onRing[test.design_state]!;
      expect(test.result.total_time_s, `test ${test.test}`).toBe(mine.total_time_s);
      expect(test.result.lap_times_s).toEqual(mine.laps.map((l: Json) => l.time_s));
      expect(test.result.sectors_s).toEqual(mine.laps.map((l: Json) => l.sectors_s));
      // What the true total holds beyond its laps is the penalty, to the simulator's own
      // rounding of each lap and of the total (half a millisecond each).
      expect(Math.abs(ms(beyondLaps(test.result)) - ms(mine.penalty_s ?? 0))).toBeLessThan(
        (laps + 1) / 2,
      );
    }
    // Enough distinct penalised results with data for what follows to mean something.
    expect(distinct(penalised()).length).toBeGreaterThanOrEqual(15);
  });

  it('every sector is shown times the factor to the millisecond, a lap is the sum of its shown sectors, and the total is the laps as shown plus the penalty unscaled', () => {
    let oldRuleBroken = 0;
    for (const test of withData()) {
      const f = test.shown_factor as number;
      expect(Math.abs(f - 1), `test ${test.test}: factor ${f}`).toBeLessThanOrEqual(0.003);
      const got = shown[test.test]!.result;
      const truth = test.result;
      expect((got.lap_times_s as number[]).map(ms), `test ${test.test} laps`).toEqual(
        shownLapsMs(truth, f),
      );
      expect(
        (shown[test.test]!.telemetry.laps as Json[]).map((l) => (l.sectors_s as number[]).map(ms)),
        `test ${test.test} sectors`,
      ).toEqual(shownSectorsMs(truth, f));
      expect(shownBestLapMs(truth, f), `test ${test.test} best lap`).toContain(ms(got.best_lap_s));
      // A sum of rounded parts sits within their rounding of its own true time times the factor.
      (got.lap_times_s as number[]).forEach((lap, i) =>
        expect(Math.abs(lap - truth.lap_times_s[i] * f)).toBeLessThanOrEqual(0.0161),
      );
      // Exactly: the laps are sums of rounded sectors, and nothing is rounded again in the total.
      expect(
        ms(got.total_time_s),
        `test ${test.test}: shown total ${got.total_time_s}, true ${truth.total_time_s}, factor ${f}`,
      ).toBe(ms(shownTotal(truth, f)));
      for (const v of [got.total_time_s, got.best_lap_s, ...got.lap_times_s] as number[])
        expect(onShownGrid(v), `test ${test.test}: ${v} is shown to the hundredth`).toBe(true);
      // Speeds are not times and are shown as they were.
      expect(got.top_speed_kph).toBe(truth.top_speed_kph);
      expect(got.sectors_s, `test ${test.test}: a reading holds no true sectors`).toBeUndefined();
    }
    // The penalty scaled with the laps is what a penalised reading must not be. On the 10 ms
    // grid the laps already sit up to 45 ms off the true laps times the factor (nine rounded
    // sectors), so the two rules are told apart on the total read with the laps as shown: the
    // rule's total is those laps plus the penalty; the other, those laps plus the penalty times
    // the factor. Where the factor moves the penalty by 8 ms or more (more than half the grid
    // and the simulator's own rounding of the rest), the reading is plainly the first.
    // Counted per distinct result.
    for (const test of distinct(withData())) {
      const f = test.shown_factor as number;
      const got = shown[test.test]!.result;
      const lapsMs = sum((got.lap_times_s as number[]).map(ms));
      const beyond = ms(beyondLaps(test.result));
      if (Math.abs((f - 1) * beyond) >= 8) {
        expect(
          Math.abs(ms(got.total_time_s) - (lapsMs + beyond * f)),
          `test ${test.test}: the penalty was scaled with the laps`,
        ).toBeGreaterThan(5);
        oldRuleBroken++;
      }
    }
    expect(
      oldRuleBroken,
      'distinct penalised results whose readings tell the two rules apart',
    ).toBeGreaterThanOrEqual(12);
  });

  it('the shown total minus the shown laps is exactly the true total minus the true laps, the penalty, whatever the factor', () => {
    const tally: Record<string, number> = {};
    for (const test of withData()) {
      const got = shown[test.test]!.result;
      const gapShown = ms(got.total_time_s) - sum((got.lap_times_s as number[]).map(ms));
      // The remainder rounded to 10 ms: exactly the penalties.
      const gapTrue = shownRestMs(test.result);
      // The same remainder as in the true result, to the millisecond: the total is the laps as
      // shown plus that remainder, so nothing of the factor is in the difference.
      expect(
        gapShown,
        `test ${test.test}: shown total minus shown laps ${gapShown} ms, true ${gapTrue} ms`,
      ).toBe(gapTrue);
      const key = String(gapShown - gapTrue);
      tally[key] = (tally[key] ?? 0) + 1;
    }
    expect(Object.keys(tally)).toEqual(['0']);
    // The evidence, one per distinct true result: a repeat of a result shows the same numbers.
    let tellsApart = 0;
    let offTheFactor = 0;
    for (const test of distinct(withData())) {
      const f = test.shown_factor as number;
      const got = shown[test.test]!.result;
      const n = (got.lap_times_s as number[]).length;
      const gapShown = ms(got.total_time_s) - sum((got.lap_times_s as number[]).map(ms));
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
    expect(
      tellsApart,
      'distinct penalised results the penalty scaled would show',
    ).toBeGreaterThanOrEqual(6);
    expect(
      offTheFactor,
      'distinct results whose laps are shown off the truth',
    ).toBeGreaterThanOrEqual(12);
    console.log(
      `gate 8 noisy penalty: shown total minus shown laps, against the true remainder, in ms: ` +
        Object.entries(tally)
          .map(([d, k]) => `${Number(d) > 0 ? '+' : ''}${d}: ${k} readings`)
          .join(', ') +
        `; ${tellsApart} distinct penalised results tell the rules apart, ${offTheFactor} distinct results off the truth`,
    );
  });

  it('a penalised reading holds no unscaled time on track, no penalty figure, no incident time, no factor, seed, replay hash or trace, and get_test gives its runner the same reading', () => {
    let checked = 0;
    let trueIncidentTimes = 0;
    for (const test of penalised()) {
      const seen = shown[test.test]!;
      const truth = truthOf[test.test]!;
      const f = test.shown_factor as number;
      const forbidden =
        JSON.stringify(seen).match(
          /shown_factor|"seed"|"factor"|"penalty_s"|"lap_penalties_s"|replay_hash|"trace"/g,
        ) ?? [];
      expect([...new Set(forbidden)], `test ${test.test}`).toEqual([]);
      expect(truth.run.replay_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(seen)).not.toContain(truth.run.replay_hash);
      // The factor is no number of the reading. (A factor of exactly 1, one draw in 6001, is
      // the one value a reading holds anyway, as a lap number, and it changes nothing shown.)
      if (f !== 1) expect(allNumbers(seen)).not.toContain(f);
      // The run left the road: its true incidents have times. None is shown (they sit on the
      // simulator's step grid and would give the factor away).
      const trueDurations = durations(truth.telemetry);
      trueIncidentTimes += Object.keys(trueDurations).filter((p) =>
        /^\.incidents\[/.test(p),
      ).length;
      const shownDurations = durations(seen.telemetry);
      expect(Object.keys(shownDurations).length).toBeGreaterThan(12);
      const laps = shownLapsMs(test.result, f);
      const sectors = shownSectorsMs(test.result, f);
      for (const [path, value] of Object.entries(shownDurations)) {
        expect(path, `test ${test.test}: an incident time is shown`).not.toMatch(/^\.incidents\[/);
        expect(onShownGrid(value), `test ${test.test} ${path}: ${value}`).toBe(true);
        const real = trueDurations[path];
        expect(real, `test ${test.test} ${path} has a true counterpart`).toBeTypeOf('number');
        if (real === 0) continue;
        const lap = /^\.laps\[(\d+)\]\.time_s$/.exec(path);
        const sector = /^\.laps\[(\d+)\]\.sectors_s\[(\d+)\]$/.exec(path);
        if (path === '.total_time_s') {
          expect(ms(value), `test ${test.test} ${path}: shown ${value}`).toBe(
            ms(shownTotal(test.result, f)),
          );
        } else if (path === '.best_lap_s') {
          expect(shownBestLapMs(test.result, f), `test ${test.test} ${path}`).toContain(ms(value));
        } else if (lap) {
          expect(ms(value), `test ${test.test} ${path}`).toBe(laps[Number(lap[1])]);
        } else if (sector) {
          expect(ms(value), `test ${test.test} ${path}`).toBe(
            sectors[Number(sector[1])]![Number(sector[2])],
          );
        } else {
          expect(
            Math.abs(value - real! * f),
            `test ${test.test} ${path}: shown ${value}, true ${real}`,
          ).toBeLessThanOrEqual(0.005 + 1e-9);
        }
        checked++;
      }
      // The runner reads the same thing later.
      expect(reread[test.test]!.result, `get_test ${test.test}`).toEqual(seen.result);
      expect(reread[test.test]!.telemetry).toEqual(seen.telemetry);
    }
    expect(checked).toBeGreaterThan(200);
    expect(trueIncidentTimes, 'true incident times the readings leave out').toBeGreaterThan(0);
  });

  /**
   * The attack a seat could run on its own reading. The factor is drawn to six decimals in
   * [0.997, 1.003] (the record's own factors show it), so there are 6001 it could be. A factor
   * fits a reading when every duration shown that is not a sum is some whole-millisecond true
   * time multiplied by it and rounded to the digits shown. With `joint`, the shown laps and
   * total must fit too: some choice of true sectors fitting the shown sectors gives the shown
   * laps, and with them the shown total and the remainder the true result has, under the rule
   * named:
   *
   *   - `laps-as-shown`, the rule in force: a lap is the sum of its shown sectors, the total
   *     the shown laps plus the remainder;
   *   - `scaled-once`, the control: a total made the way the rule before made it, the time
   *     on track times the factor plus the remainder, rounded once, with the time on track
   *     taken as the sum of the true sectors, so that the candidates for it are exactly the
   *     sums of the sectors' candidates. It is a total that does narrow the factor, and the
   *     search must see that, or it would prove nothing above. (The true laps are not the
   *     sums of the true sectors to the millisecond, as the simulator rounds each on its own;
   *     a seat, which sees no true lap, would have to allow a millisecond either way a lap,
   *     and measured on this session that slack leaves the old total almost nothing to rule
   *     out: the control is made on the sectors so that it tests the search, not that slack.)
   */
  type TotalRule = 'laps-as-shown' | 'scaled-once';
  interface Joint {
    /** Each lap's shown sectors, in seconds. */
    sectors: number[][];
    /** The shown laps, in seconds. */
    laps: number[];
    total: number;
    remainderMs: number;
    rule: TotalRule;
  }
  /** The set of sums of one value from each set. */
  const sumsOf = (sets: number[][]): number[] =>
    sets.reduce<number[]>(
      (acc, set) => [...new Set(acc.flatMap((a) => set.map((b) => a + b)))],
      [0],
    );
  /** The grids a duration can be shown on: 10 ms (the rule in force), 1 ms (the rule before), 1 us. */
  type Grid = 'hundredth' | 'milli' | 'micro';
  function factorsThatFit(values: number[], grid: Grid, joint?: Joint): number[] {
    // Shown units per millisecond.
    const unit = grid === 'hundredth' ? 0.1 : grid === 'milli' ? 1 : 1000;
    const half = 0.5 + 1e-6;
    const fits = (g: number, s: number): number[] => {
      const target = Math.round(s * 1000 * unit);
      const lo = Math.floor((target - half) / (g * unit));
      const hi = Math.ceil((target + half) / (g * unit));
      const out: number[] = [];
      for (let t = Math.max(0, lo); t <= hi; t++)
        if (Math.abs(t * g * unit - target) <= half) out.push(t);
      return out;
    };
    const out: number[] = [];
    for (let i = 0; i <= 6000; i++) {
      const g = Math.round((0.997 + i * 1e-6) * 1e6) / 1e6;
      if (!values.every((s) => fits(g, s).length > 0)) continue;
      if (joint) {
        const choices = joint.sectors.map((lap) => lap.map((s) => fits(g, s)));
        if (choices.some((lap) => lap.some((c) => c.length === 0))) continue;
        const target = Math.round(joint.total * 1000 * unit);
        let ok: boolean;
        if (joint.rule === 'laps-as-shown') {
          // Each candidate true sector is shown as round(t times g), either way at a tie of
          // exactly half a unit (as in `fits`); a lap is their sum. The laps so made must be
          // the laps shown, and the total their sum plus the remainder.
          const shownAs = (t: number): number[] => {
            const x = t * g * unit;
            const low = Math.floor(x);
            return Math.abs(x - low - 0.5) <= 1e-6 ? [low, low + 1] : [Math.round(x)];
          };
          const lapSums = choices.map((lap) =>
            sumsOf(lap.map((c) => [...new Set(c.flatMap(shownAs))])),
          );
          const lapsFit = lapSums.every((sums, k) =>
            sums.includes(Math.round(joint.laps[k]! * 1000 * unit)),
          );
          const totals = sumsOf(lapSums).map((x) => x + joint.remainderMs * unit);
          ok = lapsFit && totals.some((x) => Math.abs(x - target) <= half);
        } else {
          // The time on track as the sum of the true sectors.
          const lapCandidates = choices.map((lap) => sumsOf(lap));
          const onTrack = sumsOf(lapCandidates);
          ok = onTrack.some((t) => Math.abs((joint.remainderMs + t * g) * unit - target) <= half);
        }
        if (!ok) continue;
      }
      out.push(g);
    }
    return out;
  }

  it('a seat cannot work the factor out of a reading: on the millisecond grid factors from all over the range fit it, and read with the sectors the laps and the total rule out none that the sectors allow', () => {
    const report: string[] = [];
    let readings = 0;
    for (const test of distinct(withData())) {
      const f = test.shown_factor as number;
      expect(Math.abs(f * 1e6 - Math.round(f * 1e6)), `factor ${f} has six decimals`).toBeLessThan(
        1e-6,
      );
      const seen = shown[test.test]!;
      const truth = truthOf[test.test]!;
      // Every duration shown that is not a sum: sectors, the planned lap, the corners.
      const shownAll = durations({ result: seen.result, telemetry: seen.telemetry });
      const parts = Object.entries(shownAll).filter(([p, v]) => !IS_SUM.test(p) && v > 0);
      const values = parts.map(([, v]) => v);
      // A dozen durations and more are shown, and every one is read below: the parts one by
      // one, the laps and the total as their sums. On the ring a reading holds fewer parts than
      // that (nine sectors and the planned lap), the sums making up the rest.
      expect(
        Object.keys(shownAll).length,
        `test ${test.test}: a dozen durations and more`,
      ).toBeGreaterThanOrEqual(12);
      expect(
        values.length,
        `test ${test.test}: the parts, every sector among them`,
      ).toBeGreaterThanOrEqual(9);
      // The true times at the same places lie on the millisecond grid: the premise of the
      // attack. (Incident times are true durations the reading leaves out: they are not here.)
      const trueBoth = { result: test.result, telemetry: truth.telemetry };
      const trueValues = parts.map(([p]) => at(trueBoth, p) as number);
      for (const [k, v] of trueValues.entries())
        expect(v, `true ${parts[k]![0]}`).toBeTypeOf('number');
      for (const v of trueValues) expect(onMsGrid(v), `true ${v}`).toBe(true);
      expect(Object.keys(shownAll).some((p) => /incidents/.test(p))).toBe(false);
      // The control: the same true times shown to the microsecond leave the true factor alone.
      const toTheMicrosecond = trueValues.map((v) => Math.round(v * f * 1e6) / 1e6);
      expect(
        factorsThatFit(toTheMicrosecond, 'micro'),
        `test ${test.test}, to the microsecond`,
      ).toEqual([f]);
      // What the seat is shown, one duration at a time: the true factor fits, and so do nine
      // in ten of all there are.
      const each = factorsThatFit(values, 'hundredth');
      expect(each, `test ${test.test}`).toContain(f);
      expect(each.length, `test ${test.test}: factors that fit`).toBeGreaterThan(6001 * 0.9);

      // The sectors, laps and total read together, the seat knowing the remainder to the
      // millisecond (it does: the shown total minus the shown laps). Every factor the sectors
      // alone allow still fits. The sums rule out none.
      const sectors = (seen.telemetry.laps as Json[]).map((l) => l.sectors_s as number[]);
      const joint: Joint = {
        sectors,
        laps: seen.result.lap_times_s as number[],
        total: seen.result.total_time_s as number,
        remainderMs: shownRestMs(test.result),
        rule: 'laps-as-shown',
      };
      const sectorsAlone = factorsThatFit(sectors.flat(), 'hundredth');
      expect(sectorsAlone, `test ${test.test}`).toContain(f);
      expect(
        factorsThatFit(sectors.flat(), 'hundredth', joint),
        `test ${test.test}: the sectors with the laps and the total`,
      ).toEqual(sectorsAlone);
      // The same with every other duration of the reading beside them.
      const together = factorsThatFit(values, 'hundredth', joint);
      expect(together, `test ${test.test}: the whole reading with its sums`).toEqual(each);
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

      // The control for the search itself: a reading that does narrow the factor, worked out
      // here for the same true result. The sectors as the rule before showed them, to the
      // millisecond, with a total scaled once (the time on track, as the sum of its true
      // sectors, times the factor, plus the remainder, rounded to the millisecond). A search
      // that could not tell would prove nothing above. (On the 10 ms grid such a total says
      // next to nothing: the grid itself is the reason for the rule.)
      const msSectors = (test.result.sectors_s as number[][]).map((lap) =>
        lap.map((x) => shownTime(x, f, 1)),
      );
      const restTrue = restMs(test.result);
      const onTrackMs = sum((test.result.sectors_s as number[][]).flat().map(ms));
      const scaledOnce = Math.round(onTrackMs * f + restTrue) / 1000;
      const msAlone = factorsThatFit(msSectors.flat(), 'milli');
      const underOldRule = factorsThatFit(msSectors.flat(), 'milli', {
        sectors: msSectors,
        laps: msSectors.map((lap) => sum(lap.map(ms)) / 1000),
        total: scaledOnce,
        remainderMs: restTrue,
        rule: 'scaled-once',
      });
      expect(underOldRule, `test ${test.test}: the old total, true factor`).toContain(f);
      expect(
        underOldRule.length,
        `test ${test.test}: the old total rules out a quarter of what the sectors allow, or more`,
      ).toBeLessThan(msAlone.length * 0.75);
      report.push(
        `${test.test}: ${sectorsAlone.length}, ${together.length}, ${underOldRule.length}`,
      );
      readings++;
    }
    expect(readings, 'distinct results with data').toBeGreaterThanOrEqual(12);
    console.log(
      'gate 8 noisy penalty: factors of 6001 that fit each distinct reading (test: the sectors ' +
        'alone, the whole reading with its sums, and the sectors with the total of the old rule): ' +
        report.join('; '),
    );
  }, 300_000);

  it('the cost of every change is computed from the true results, penalty included', async () => {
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
    const totals = await Promise.all((record.states as Json[]).map((s) => total(s.design)));
    const start = totals[0]!;
    const finalState = record.signoff.design_state as number;
    expect(finalState).toBe(record.states.length - 1);
    const final = totals[finalState]!;
    expect(record.baseline.total_time_s).toBe(start);
    expect(record.final.total_time_s).toBe(final);
    expect(record.decisions).toHaveLength(record.states.length - 1);
    expect(record.decisions[0].seat).toBe('chassis');
    (record.decisions as Json[]).forEach((d, k) =>
      expect(d.when_made.delta_s, `decision ${k + 1} when made`).toBe(
        round3(totals[k + 1]! - totals[k]!),
      ),
    );
    // The long wheelbase in the signed-off car: the final car against the same car with the
    // wheelbase put back. On the ring it costs its slower laps and the penalties, unscaled.
    const without = structuredClone(record.states[finalState].design);
    without.chassis.wheelbase_m = record.states[0].design.chassis.wheelbase_m;
    expect(record.decisions[0].in_final_car.delta_s).toBe(round3(final - (await total(without))));
    const ring = record.decisions[0].in_final_car.tracks.find((t: Json) => t.track_id === RING);
    const longRun = await trial(record.states[finalState].design, RING, laps, seed);
    const shortRun = await trial(without, RING, laps, seed);
    expect(ring.with_s).toBe(longRun.total_time_s);
    expect(ring.without_s).toBe(shortRun.total_time_s);
    expect(ring.delta_s).toBeGreaterThan(longRun.penalty_s);
  }, 300_000);
});
