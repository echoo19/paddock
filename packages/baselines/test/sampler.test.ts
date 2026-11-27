import { describe, expect, it } from 'vitest';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { loadRuleset } from '../src/protocol.js';
import { GEARING_PRIOR, randomDesigns } from '../src/sampler.js';
import {
  COMPOUNDS,
  designCost,
  designMass,
  DRIVETRAINS,
  isLegal,
  overallRatios,
  TIRE_WIDTHS,
} from '../src/space.js';

const rs = loadRuleset();
const sim = loadWasmSim();

describe('random valid designs', () => {
  const sample = randomDesigns(7, 2000, rs);

  it('are always valid, by the simulator validator', () => {
    for (const d of sample.slice(0, 400)) {
      const v = sim.validateDesign(d, rs);
      expect(v.errors).toEqual([]);
      expect(v.valid).toBe(true);
      // The TypeScript cost and mass match the validator's.
      expect(designCost(d, rs).total).toBeCloseTo(v.cost.total, 6);
      expect(designMass(d, rs)).toBeCloseTo(v.mass_kg ?? NaN, 3);
    }
    for (const d of sample) expect(isLegal(d, rs)).toBe(true);
  });

  it('cover every discrete choice and the whole range of every number', () => {
    const seen = (f: (d: (typeof sample)[number]) => string | number): Set<string | number> =>
      new Set(sample.map(f));
    expect(seen((d) => d.powertrain.engine_tier)).toEqual(new Set([1, 2, 3, 4, 5]));
    expect(seen((d) => d.brakes.size_tier)).toEqual(new Set([1, 2, 3]));
    expect(seen((d) => d.powertrain.gear_ratios.length)).toEqual(new Set([1, 2, 3, 4, 5, 6]));
    expect(seen((d) => d.powertrain.drivetrain)).toEqual(new Set(DRIVETRAINS));
    expect(seen((d) => d.tires.compound)).toEqual(new Set(COMPOUNDS));
    expect(seen((d) => d.tires.width)).toEqual(new Set(TIRE_WIDTHS));
    const spans: [string, (d: (typeof sample)[number]) => number[], [number, number]][] = [
      ['wheelbase', (d) => [d.chassis.wheelbase_m], [2.2, 3.2]],
      ['track width', (d) => [d.chassis.track_width_m], [1.5, 2]],
      ['weight', (d) => [d.chassis.weight_dist_front_pct], [40, 60]],
      ['roll', (d) => [d.chassis.roll_stiffness_front_pct], [30, 70]],
      ['front splitter', (d) => [d.aero.splitter_pct], [0, 100]],
      ['rear wing', (d) => [d.aero.rear_wing_pct], [0, 100]],
      ['bias', (d) => [d.brakes.bias_front_pct], [50, 75]],
      ['final drive', (d) => [d.powertrain.final_drive], [2, 6]],
    ];
    for (const [name, f, [lo, hi]] of spans) {
      const xs = sample.flatMap(f);
      const tol = (hi - lo) * 0.02;
      expect(Math.min(...xs), name).toBeLessThan(lo + tol);
      expect(Math.max(...xs), name).toBeGreaterThan(hi - tol);
      expect(Math.min(...xs), name).toBeGreaterThanOrEqual(lo);
      expect(Math.max(...xs), name).toBeLessThanOrEqual(hi);
    }
    // Gearbox ratios stay inside their limits.
    const raw = sample.flatMap((d) => d.powertrain.gear_ratios);
    expect(Math.min(...raw)).toBeGreaterThanOrEqual(0.5);
    expect(Math.max(...raw)).toBeLessThanOrEqual(5);
    // Overall ratios reach both ends of what the limits allow, roughly.
    const overall = sample.flatMap(overallRatios);
    expect(Math.min(...overall)).toBeLessThan(1.5);
    expect(Math.max(...overall)).toBeGreaterThan(25);
  });

  it('draw gearing from the documented overall-ratio prior', () => {
    const tops = sample.map((d) => overallRatios(d).at(-1) as number);
    const share = (f: (x: number) => boolean): number => tops.filter(f).length / tops.length;
    // About GEARING_PRIOR.plausible of the cars have a top gear in the plausible band
    // (legality rejection shifts it a little), and few are geared to under 125 km/h.
    const band = share((x) => x >= GEARING_PRIOR.top[0] && x <= GEARING_PRIOR.top[1]);
    expect(band).toBeGreaterThan(GEARING_PRIOR.plausible - 0.05);
    expect(share((x) => x > 8)).toBeLessThan(0.1);
    // Interior gears sit between first and top, so the spacing is plausible.
    for (const d of sample) {
      const o = overallRatios(d);
      for (let i = 1; i < o.length; i++) expect(o[i]).toBeLessThan(o[i - 1] as number);
    }
  });

  it('are the same for a seed and differ between seeds', () => {
    expect(randomDesigns(7, 50, rs)).toEqual(sample.slice(0, 50));
    expect(randomDesigns(8, 50, rs)).not.toEqual(sample.slice(0, 50));
  });

  it('have strictly descending gear ratios', () => {
    for (const d of sample) {
      const g = d.powertrain.gear_ratios;
      for (let i = 1; i < g.length; i++) expect(g[i]).toBeLessThan(g[i - 1] as number);
    }
  });
});
