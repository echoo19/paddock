import { describe, expect, it } from 'vitest';
import { boundOf, boundsCheck, compare, gearingDiffers, percentile } from '../src/analysis.js';
import { setOverall } from '../src/operators.js';
import { loadRuleset } from '../src/protocol.js';
import { REFERENCE_DESIGN } from '../src/reference.js';
import { tidy } from '../src/space.js';

const rs = loadRuleset();
const base = tidy(REFERENCE_DESIGN, rs);

describe('winner comparison', () => {
  it('counts a continuous difference only above 5% of the range', () => {
    const a = structuredClone(base);
    const b = structuredClone(base);
    b.chassis.wheelbase_m = a.chassis.wheelbase_m + 0.04; // 4% of 1 m
    b.aero.front_wing_pct = a.aero.front_wing_pct + 6; // 6% of 100
    const diff = compare(a, b, rs);
    expect(diff.find((d) => d.parameter === 'wheelbase')?.different).toBe(false);
    expect(diff.find((d) => d.parameter === 'front_wing')?.different).toBe(true);
    expect(diff.filter((d) => d.different)).toHaveLength(1);
  });

  it('judges gearing on overall ratios, not on their encoding', () => {
    const a = structuredClone(base);
    const b = structuredClone(base);
    // Same overall ratios, different gearbox / final drive split.
    b.powertrain.final_drive = a.powertrain.final_drive * 1.25;
    b.powertrain.gear_ratios = a.powertrain.gear_ratios.map((r) => r / 1.25);
    expect(gearingDiffers(a, b, rs)).toBe(false);
    const c = structuredClone(base);
    const overall = c.powertrain.gear_ratios.map((r) => r * c.powertrain.final_drive);
    setOverall(
      c,
      overall.map((g) => g * 1.3),
      rs,
    );
    expect(gearingDiffers(a, c, rs)).toBe(true);
    const d = structuredClone(base);
    d.powertrain.gear_ratios = d.powertrain.gear_ratios.slice(0, -1);
    expect(gearingDiffers(a, d, rs)).toBe(true);
    // An interior gear alone, first and top unchanged.
    const e = structuredClone(base);
    const g = e.powertrain.gear_ratios;
    g[2] = ((g[1] as number) + (g[2] as number)) / 2 + 0.2;
    expect(g[2]).toBeLessThan(g[1] as number);
    expect(gearingDiffers(a, e, rs)).toBe(true);
  });

  it('calls a value near a bound within 5% of the range', () => {
    const a = structuredClone(base);
    a.chassis.wheelbase_m = 2.249; // 4.9% of 1 m above the minimum
    a.chassis.track_width_m = 1.526; // 5.2% of 0.5 m above the minimum
    expect(boundOf(a, 'wheelbase', rs)).toBe('min');
    expect(boundOf(a, 'track_width', rs)).toBe(null);
  });
});

describe('bounds check', () => {
  it('flags a parameter at the same bound in every winner, and universal choices', () => {
    const a = structuredClone(base);
    const b = structuredClone(base);
    a.aero.rear_wing_pct = 100;
    b.aero.rear_wing_pct = 99.5;
    a.chassis.track_width_m = 1.5;
    b.chassis.track_width_m = 1.7;
    const rows = boundsCheck([a, b], rs);
    const row = (p: string): (typeof rows)[number] | undefined =>
      rows.find((r) => r.parameter === p);
    expect(row('rear_wing')?.sameBoundEverywhere).toBe(true);
    expect(row('track_width')?.sameBoundEverywhere).toBe(false);
    expect(row('drivetrain')?.universal).toBe(true);
    b.powertrain.drivetrain = a.powertrain.drivetrain === 'AWD' ? 'RWD' : 'AWD';
    expect(boundsCheck([a, b], rs).find((r) => r.parameter === 'drivetrain')?.universal).toBe(
      false,
    );
  });

  it('interpolates percentiles', () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([0, 10], 25)).toBe(2.5);
  });
});
