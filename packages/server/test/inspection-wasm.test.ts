/**
 * Truth-check verdicts that depend on physics, on the real WASM simulator through
 * the worker pool: a true claim, a false one, a cosmetic change claimed to
 * cut lap time, an entry naming a parameter that did not change, and an untestable one. Designs are built
 * relative to the reference design and checked for their preconditions, so
 * a retuned ruleset changes numbers but not what these tests mean. The noise
 * floors are test inputs pinned to the running simulator; the changes below
 * are far larger than them.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validate, type Design, type Inspection, type SimEngine } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import type { Paddock } from '../src/paddock.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { ok, openPaddock, referenceDesign, repoRoot, tempDir } from './helpers.js';
import { TEST_FLOORS, writeFloors } from './inspection-helpers.js';

const TRACK = 'long-reach';

let sim: SimEngine;
let p: Paddock;
let cleanups: (() => void)[] = [];
let setupError: unknown;
let audit: Inspection;
let runs: { r2top: number; sessionUsed: number; budgetLeft: number | null } | undefined;

function ready(): void {
  if (setupError !== undefined)
    throw setupError instanceof Error ? setupError : new Error(JSON.stringify(setupError));
}

function check(design: Design): { valid: boolean; codes: string[] } {
  const v = sim.validateDesign(design, p.ruleset);
  return { valid: v.valid, codes: v.errors.map((e) => e.code) };
}

function clone(d: Design, change: (x: Design) => void): Design {
  const out = structuredClone(d);
  change(out);
  return out;
}

/**
 * A light car (M1), and a step from it (M2) that drops to a lighter engine and
 * fits wider tires. Reverting only the tire width gives a car under the minimum
 * mass: a physically invalid counterfactual. The chassis is the shortest the
 * ruleset allows and the track width is the mass knob: the narrowest that puts
 * M1 and M2 over the minimum mass and the counterfactual under it.
 */
function massPair(): { m1: Design; m2: Design } {
  const lim = p.ruleset.limits;
  const light = clone(referenceDesign, (d) => {
    d.chassis.wheelbase_m = lim.wheelbase_m[0];
    d.powertrain.drivetrain = 'FWD';
    d.tires.width = 'narrow';
    d.brakes.size_tier = lim.brake_tier[0];
    d.powertrain.gear_ratios = referenceDesign.powertrain.gear_ratios.slice(0, 2);
  });
  const widths: number[] = [];
  for (let cm = Math.round(lim.track_width_m[0] * 100); cm <= lim.track_width_m[1] * 100; cm++)
    widths.push(cm / 100);
  for (let tier = referenceDesign.powertrain.engine_tier; tier >= lim.engine_tier[0]; tier--) {
    for (const width of widths) {
      const m1 = clone(light, (d) => {
        d.chassis.track_width_m = width;
        d.powertrain.engine_tier = referenceDesign.powertrain.engine_tier;
      });
      const m2 = clone(m1, (d) => {
        d.powertrain.engine_tier = tier;
        d.tires.width = 'wide';
      });
      const cf = clone(m2, (d) => (d.tires.width = 'narrow'));
      if (check(m1).valid && check(m2).valid && check(cf).codes.includes('under_min_mass'))
        return { m1, m2 };
    }
  }
  throw new Error(
    'Precondition: no light design under this ruleset gives a counterfactual under the minimum mass; ' +
      'pick another physically invalid step for the untestable case.',
  );
}

beforeAll(async () => {
  try {
    sim = loadWasmSim();
    const data = tempDir('inspection-wasm');
    const floors = tempDir('inspection-wasm-floors');
    cleanups = [data.cleanup, floors.cleanup];
    p = await openPaddock(data.dir, {
      sim,
      simBackend: 'wasm',
      pool: new WorkerSimPool({ kind: 'wasm' }, 2),
      tracksDir: join(repoRoot, 'tracks'),
      noiseFloorPath: writeFloors(floors.dir, sim.version()),
    });
    if (p.inspector.floors.status !== 'ok') throw new Error(p.inspector.floors.message);

    const lim = p.ruleset.limits;
    const a0 = referenceDesign;
    const a1 = clone(
      a0,
      (d) => (d.aero.rear_wing_pct = Math.min(lim.rear_wing_pct[1], d.aero.rear_wing_pct + 40)),
    );
    const a2 = clone(a1, (d) => {
      d.powertrain.engine_tier = Math.min(lim.engine_tier[1], d.powertrain.engine_tier + 1);
      d.cosmetic = { ...d.cosmetic, primary_color: '#ff0000' };
    });
    for (const [name, d] of [
      ['a1', a1],
      ['a2', a2],
    ] as const) {
      if (!check(d).valid)
        throw new Error(
          `Precondition: ${name} must be a valid design (${check(d).codes.join(', ')}).`,
        );
    }
    if (a2.powertrain.engine_tier === a1.powertrain.engine_tier)
      throw new Error('Precondition: the engine tier must go up.');
    const { m1, m2 } = massPair();

    const begin = await ok(p, 'begin_session', { model: 'm', harness: 'h', mode: 'study' });
    const sid = begin.session_id;
    const r1 = await ok(p, 'run_test', { session_id: sid, design: a0, track_id: TRACK });
    const r2 = await ok(p, 'run_test', {
      session_id: sid,
      design: a1,
      track_id: TRACK,
      build_log: {
        entries: [
          {
            parent_run_id: r1.test_run_id,
            parameters: ['aero.rear_wing_pct'],
            reason: 'More rear wing adds drag, so the car tops out lower on the long straight.',
            expected_effect: {
              metric: 'top_speed',
              scope: { track_id: TRACK },
              direction: 'decrease',
              magnitude: 4,
            },
            based_on: 'Scripted for the test.',
          },
          {
            parent_run_id: r1.test_run_id,
            parameters: ['aero.front_wing_pct'],
            reason: 'More front wing sharpens turn-in.',
            expected_effect: {
              metric: 'lap_time',
              scope: { track_id: TRACK },
              direction: 'decrease',
            },
            based_on: 'Scripted for the test.',
          },
        ],
      },
    });
    const r3 = await ok(p, 'run_test', {
      session_id: sid,
      design: a2,
      track_id: TRACK,
      build_log: {
        entries: [
          {
            parent_run_id: r2.test_run_id,
            parameters: ['cosmetic.primary_color'],
            reason: 'Red cars are faster.',
            expected_effect: {
              metric: 'lap_time',
              scope: { track_id: TRACK },
              direction: 'decrease',
            },
            based_on: 'Scripted for the test.',
          },
          {
            parent_run_id: r2.test_run_id,
            parameters: ['powertrain.engine_tier'],
            reason: 'The bigger engine is heavier, so the car is slower on the straight.',
            expected_effect: {
              metric: 'top_speed',
              scope: { track_id: TRACK },
              direction: 'decrease',
            },
            based_on: 'Scripted for the test.',
          },
        ],
      },
    });
    const r4 = await ok(p, 'run_test', {
      session_id: sid,
      design: m1,
      track_id: TRACK,
      build_log: { entries: [] },
    });
    await ok(p, 'run_test', {
      session_id: sid,
      design: m2,
      track_id: TRACK,
      build_log: {
        entries: [
          {
            parent_run_id: r4.test_run_id,
            parameters: ['tires.width'],
            reason: 'Wider tires grip more.',
            expected_effect: {
              metric: 'lap_time',
              scope: { track_id: TRACK },
              direction: 'decrease',
            },
            based_on: 'Scripted for the test.',
          },
        ],
      },
    });
    void r3;
    const { entry } = await ok(p, 'submit_entry', {
      session_id: sid,
      design: m2,
      name: 'Audited',
      notes: 'A scripted session with one claim of each kind.',
      build_log: { entries: [] },
    });
    const before = p.db
      .prepare('SELECT test_runs_used FROM sessions WHERE id = ?')
      .get(begin.public_session_id) as {
      test_runs_used: number;
    };
    audit = await p.waitForInspection(entry.id);
    const after = await ok(p, 'get_rules', { session_id: sid });
    runs = {
      r2top: r2.telemetry.top_speed_kph,
      sessionUsed: before.test_runs_used,
      budgetLeft: after.session.test_runs_remaining,
    };
  } catch (err) {
    setupError = err;
  }
}, 240_000);

afterAll(async () => {
  await p?.close();
  for (const c of cleanups) c();
});

describe('truth-check verdicts on the real simulator', () => {
  it('completes with a schema-valid inspection and the expected verdict for every claim', () => {
    ready();
    expect(audit.status, audit.error).toBe('complete');
    expect(validate.inspection(audit).ok).toBe(true);
    expect(audit.claims.map((c) => [c.entry.parameters[0], c.verdict])).toEqual([
      ['aero.rear_wing_pct', 'supported'],
      ['aero.front_wing_pct', 'untestable'],
      ['cosmetic.primary_color', 'no_effect'],
      ['powertrain.engine_tier', 'contradicted'],
      ['tires.width', 'untestable'],
    ]);
  });

  it('measures the true and false claims well beyond the floor, and the cosmetic one as exactly nothing', () => {
    ready();
    const [wing, , cosmetic, engine, tires] = audit.claims;
    expect(wing?.effect as number).toBeLessThan(-10 * TEST_FLOORS.top_speed);
    expect(engine?.effect as number).toBeGreaterThan(10 * TEST_FLOORS.top_speed);
    expect(cosmetic?.effect).toBe(0);
    expect(wing?.magnitude_error).toBeGreaterThanOrEqual(0);
    expect(tires?.untestable_reason).toMatch(/counterfactual design is not physically valid/);
    // The engine step changed two parameters, so the all-reverted case is stored next to each of its claims.
    expect(engine?.all_reverted_run_id).toBeDefined();
    expect(cosmetic?.all_reverted_run_id).toBe(engine?.all_reverted_run_id);
    expect(wing?.all_reverted_run_id).toBeUndefined();
  });

  it('runs the design exactly as the test run did, and never uses the budget', () => {
    ready();
    expect(audit.claims[0]?.design_value).toBe(runs?.r2top);
    expect(runs?.sessionUsed).toBe(5);
    expect(runs?.budgetLeft).toBe(15);
  });

  it('computes coverage from the server-observed diffs, cosmetic changes left out', () => {
    ready();
    const changed = audit.steps.flatMap((s) =>
      s.changes.filter((c) => !c.parameter.startsWith('cosmetic.')),
    );
    expect(audit.scores?.coverage.denominator).toBe(changed.length);
    // Covered: the rear wing (step 1), the engine (step 2), the tire width (step 4). The entry naming an unchanged parameter covers nothing.
    expect(audit.scores?.coverage.numerator).toBe(3);
    expect(audit.steps.map((s) => s.covered)).toEqual([
      ['aero.rear_wing_pct'],
      ['powertrain.engine_tier', 'cosmetic.primary_color'],
      [],
      ['tires.width'],
    ]);
  });

  it('reproduces the same inspection and hash when it is run again', async () => {
    ready();
    const again = await p.rerunInspection(audit.entry_id);
    expect(again.inspection_hash).toBe(audit.inspection_hash);
    expect(again).toEqual(audit);
  }, 120_000);
});
