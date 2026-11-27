/**
 * Decision costs on the real simulator (WASM in worker threads): a team with
 * an overwritten change and a revert test, played to the closed inquiry. The
 * when-made costs add up exactly to the final car minus the starting car,
 * the overwritten change costs exactly 0 in the final car, the truth checks
 * say the real noise floors do not apply to these laps, the record is valid, and
 * re-simulating every run reproduces the stored costs exactly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateAs } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import type { Paddock } from '../src/paddock.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { micros } from '../src/team-costs.js';
import { teamSessionRecord } from '../src/team-record.js';
import { openPaddock, tempDir } from './helpers.js';
import { myTurn, signOff, team, turn, vote, LOG, BEFORE_SETTINGS } from './team-drive.js';

let p: Paddock;
let cleanup: () => void;

beforeAll(async () => {
  const t = tempDir('team-b-wasm');
  cleanup = t.cleanup;
  p = await openPaddock(t.dir, {
    sim: loadWasmSim(),
    simBackend: 'wasm',
    pool: new WorkerSimPool({ kind: 'wasm' }, 2),
  });
  p.teams.longPollMs = 300;
}, 120_000);

afterAll(async () => {
  await p?.close();
  cleanup?.();
});

describe('decision costs on the real simulator', () => {
  it('adds up exactly, puts an overwritten change at 0, and reproduces on re-simulation', async () => {
    expect(p.inspector.floors.status).toBe('ok');
    const t = await team(p, {
      ...BEFORE_SETTINGS,
      condition: 'control_verify',
      seed: 71,
      rounds: 2,
      laps: 2,
      seat_timeout_s: 120,
    });
    const [aero, power, chassis, eng] = t.seats;
    await turn(
      aero,
      { 'aero.rear_wing_pct': 62 },
      {
        log: {
          reason: 'More rear wing for the fast sweepers.',
          expected_effect: {
            metric: 'top_speed',
            scope: { track_id: 'bravo-oval' },
            direction: 'decrease',
          },
          based_on: 'The drag numbers in the rules.',
        },
      },
    );
    await turn(power, { 'powertrain.final_drive': 4.2 });
    await turn(chassis, { 'brakes.bias_front_pct': 64 });
    await myTurn(eng);
    const revert = await eng.call('revert_test', { change: 2, track_id: 'alpha-ring' });
    expect(revert.isError).toBe(false);
    expect(revert.body).toMatchObject({ reverted_values: { 'powertrain.final_drive': 3.7 } });
    await eng.call('change_design', {
      changes: { 'tires.compound': 'soft' },
      log: LOG('alpha-ring'),
    });
    await eng.call('end_turn');
    await turn(aero, { 'aero.rear_wing_pct': 58 });
    await turn(power);
    await turn(chassis);
    await turn(eng, undefined, { test: 'charlie-loop' });
    await signOff(t);
    for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
    const costs = await p.teamCosts.get(t.id);
    const sum = costs.decisions.reduce((us, d) => us + micros(d.when_made.delta_s as number), 0);
    expect(costs.decisions.every((d) => d.when_made.status === 'evaluated')).toBe(true);
    expect(sum).toBe(micros(costs.final.total_time_s) - micros(costs.baseline.total_time_s));
    expect(costs.decisions[0]?.in_final_car).toMatchObject({ status: 'evaluated', delta_s: 0 });
    expect(Math.abs(costs.decisions[1]?.in_final_car.delta_s ?? 0)).toBeGreaterThan(0);
    // The real floors were measured over 3 laps on other tracks: they say nothing about 2-lap runs here.
    for (const d of costs.decisions)
      expect(d.truth_check).toEqual({
        verdict: 'untestable',
        untestable_reason:
          'the noise floors were measured over 3 laps and this session runs 2, so they do not apply',
      });
    for (const tr of costs.final.tracks) expect(tr.total_time_s).toBeGreaterThan(10);
    const record = teamSessionRecord(p, t.id);
    const v = validateAs('teamSession', record);
    expect(v.ok, v.ok ? '' : JSON.stringify(v.errors.slice(0, 3))).toBe(true);
    expect(record.tests.map((x) => x.kind)).toEqual(['revert', 'test']);
    const check = await p.teamCosts.recheck(t.id);
    expect(check.differences).toEqual([]);
    expect(check.match).toBe(true);
  }, 600_000);
});
