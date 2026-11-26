/**
 * Gate 2 regression checks for the driver defects found before the Phase 2 verdict, on the
 * canonical WASM build. Each one is written from what the spec requires, not from the fix:
 *
 * - SPEC "Standard driver": differences in results come from design. A car with one short gear
 *   is limited by its redline on Long Reach, so the drivetrain may change its lap only as much
 *   as it changes its own theoretical lap (mass, efficiency, traction). The planner must not
 *   add a gap of its own (the earlier planner coasted above redline and made AWD time out).
 * - More engine torque, everything else equal (same mass, same ruleset otherwise), must never
 *   make a car slower. Checked with test-only rulesets that scale one engine's torque curve.
 * - Design #298 of the gate's random set (one tall gear, low thrust) was trapped at walking
 *   pace by a steering limit cycle; it must now finish clean on every public track. It is
 *   pinned by value: under the frozen ruleset's prices the generator draws a different design
 *   at that index, and the defect is about this car, not about an index.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Design, Ruleset, Telemetry, Track } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import {
  SimPool,
  describeDesign,
  fmt,
  pctOff,
  publicTracks,
  referenceDesign,
  ruleset,
  uncleanReasons,
} from './support.js';

const LAPS = 3;
const sim = loadWasmSim();
const tracks = publicTracks();
const longReach = tracks.find((t) => t.id === 'long-reach')!;
let pool: SimPool;

beforeAll(() => {
  pool = new SimPool();
});
afterAll(async () => {
  await pool?.close();
});

const shortSingleGear = (drivetrain: string): Design => ({
  ...referenceDesign,
  powertrain: {
    ...referenceDesign.powertrain,
    drivetrain: drivetrain as Design['powertrain']['drivetrain'],
    gear_ratios: [5.0],
    final_drive: 6.0,
  },
});

async function run(design: Design, track: Track, rules: Ruleset = ruleset): Promise<Telemetry> {
  const r = await pool.call<{ telemetry: Telemetry }>('runTimeTrial', {
    design,
    ruleset: rules,
    track,
    laps: LAPS,
    seed: 1,
    record_replay: false,
  });
  return r.value.telemetry;
}

const flying = (t: Telemetry) => Math.min(...t.laps.slice(1).map((l) => l.time_s));
const unclean = (t: Telemetry) =>
  Array.from({ length: LAPS }, (_, i) => uncleanReasons(t, i + 1)).flat();

describe('gate 2 defects: short single-gear cars on Long Reach', () => {
  it('finish clean with every drivetrain, and the planner adds no drivetrain gap of its own', async () => {
    const runs = new Map<string, Telemetry>();
    for (const dt of ['FWD', 'RWD', 'AWD']) {
      const d = shortSingleGear(dt);
      expect(sim.validateDesign(d, ruleset).valid, dt).toBe(true);
      runs.set(dt, await run(d, longReach));
    }
    const lines = [...runs.entries()].map(
      ([dt, t]) =>
        `${dt}: ${t.status}, laps ${t.laps.map((l) => l.time_s).join(' ')}, flying ${fmt(flying(t), 3)} s, ` +
        `theoretical ${t.theoretical_lap_s} s (${fmt(pctOff(flying(t), t.theoretical_lap_s!))}%), ` +
        `penalty ${t.penalty_s ?? 0}, incidents ${t.incidents.map((i) => i.type).join(',') || 'none'}`,
    );
    console.log(`short single gear [5.0] fd 6.0 on Long Reach:\n  ${lines.join('\n  ')}`);
    for (const [dt, t] of runs) {
      expect(t.status, dt).toBe('finished');
      expect(t.laps_completed, dt).toBe(LAPS);
      expect(unclean(t), dt).toEqual([]);
      expect(Math.abs(pctOff(flying(t), t.theoretical_lap_s!)), dt).toBeLessThan(3);
    }
    // The real-lap ratio AWD/RWD must follow the theoretical ratio (within 1%).
    const awd = runs.get('AWD')!;
    const rwd = runs.get('RWD')!;
    const realRatio = flying(awd) / flying(rwd);
    const theoryRatio = awd.theoretical_lap_s! / rwd.theoretical_lap_s!;
    console.log(
      `AWD/RWD flying ${fmt(realRatio, 4)}, theoretical ${fmt(theoryRatio, 4)} ` +
        `(planner gap ${fmt(100 * (realRatio / theoryRatio - 1), 3)}%)`,
    );
    expect(Math.abs(realRatio / theoryRatio - 1)).toBeLessThan(0.01);
  }, 600_000);

  it('more engine torque never makes the car slower, at the limiter or not', async () => {
    // Overall ratios 30 (at the limiter almost everywhere), 10 and 3 (torque-limited).
    const gearings: [number[], number][] = [
      [[5.0], 6.0],
      [[2.5], 4.0],
      [[1.0], 3.0],
    ];
    const scales = [0.2, 0.5, 0.8, 1.0];
    const tier = referenceDesign.powertrain.engine_tier;
    const rulesFor = (scale: number) => {
      const rules = structuredClone<Ruleset>(ruleset);
      for (const e of rules.components.engines) {
        if (e.tier === tier) {
          e.torque_curve = e.torque_curve.map(([rpm, nm]): [number, number] => [rpm, nm * scale]);
        }
      }
      // The design schema fixes the ruleset id, so the test-only rulesets keep it.
      return rules;
    };
    const cases = ['FWD', 'RWD', 'AWD'].flatMap((dt) =>
      gearings.map(([gears, fd]) => {
        const base = shortSingleGear(dt);
        const d: Design = {
          ...base,
          powertrain: { ...base.powertrain, gear_ratios: gears, final_drive: fd },
        };
        return { label: `${dt} [${gears.join(',')}] fd ${fd}`, d };
      }),
    );
    const runs = await Promise.all(
      cases.map((c) => Promise.all(scales.map((s) => run(c.d, longReach, rulesFor(s))))),
    );
    const report: string[] = [];
    cases.forEach((c, i) => {
      const ts = runs[i]!;
      report.push(
        `${c.label}: ` +
          ts
            .map(
              (t, j) =>
                `x${scales[j]} ${t.status} flying ${fmt(flying(t), 3)} theory ${fmt(t.theoretical_lap_s!, 3)}`,
            )
            .join('; '),
      );
      ts.forEach((t, j) => {
        expect(t.status, `${c.label} torque x${scales[j]}`).toBe('finished');
        if (j === 0) return;
        const lo = ts[j - 1]!;
        const what = `${c.label}: x${scales[j]} vs x${scales[j - 1]}`;
        expect(flying(t), `${what} flying`).toBeLessThanOrEqual(flying(lo) * 1.001);
        expect(t.theoretical_lap_s!, `${what} theory`).toBeLessThanOrEqual(
          lo.theoretical_lap_s! * 1.001,
        );
      });
    });
    console.log(`single-gear cars on Long Reach, engine torque scaled:\n  ${report.join('\n  ')}`);
  }, 900_000);
});

/**
 * Design #298 as the generator drew it under the ruleset of 2026-11-24 (commit c7999b8, when
 * the defect was found): tier 2 AWD on one 0.5 gear and the minimum final drive, the longest
 * wheelbase, no front wing. Still legal under the frozen formula-a-v1.
 */
const TRAPPED: { label: string; design: Design } = {
  label: 'T2 AWD 1g',
  design: {
    ruleset: 'formula-a-v1',
    chassis: {
      wheelbase_m: 3.2,
      track_width_m: 1.719,
      weight_dist_front_pct: 45.588,
      roll_stiffness_front_pct: 46.861,
    },
    powertrain: { engine_tier: 2, drivetrain: 'AWD', gear_ratios: [0.5], final_drive: 2 },
    aero: { front_wing_pct: 0, rear_wing_pct: 78.119 },
    tires: { compound: 'soft', width: 'wide' },
    brakes: { size_tier: 1, bias_front_pct: 71.201 },
  } as Design,
};

describe('gate 2 defects: the design trapped at walking pace', () => {
  it('design #298 of the gate random set finishes clean on every public track', async () => {
    const d = TRAPPED;
    expect(sim.validateDesign(d.design, ruleset).valid).toBe(true);
    const lines: string[] = [];
    for (const track of tracks) {
      const t = await run(d.design, track);
      lines.push(
        `${track.id}: ${t.status}, laps ${t.laps.map((l) => l.time_s).join(' ')}, ` +
          `theoretical ${t.theoretical_lap_s} s, flying ${fmt(pctOff(flying(t), t.theoretical_lap_s!))}% off`,
      );
      expect(t.status, track.id).toBe('finished');
      expect(unclean(t), track.id).toEqual([]);
    }
    console.log(`#298 ${d.label}: ${describeDesign(d.design)}\n  ${lines.join('\n  ')}`);
  }, 600_000);
});
