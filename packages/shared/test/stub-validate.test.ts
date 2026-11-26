import { describe, expect, it } from 'vitest';
import { validate, type Design, type Ruleset, type ValidationResult } from '../src/index.js';
import { createStubSim } from '../src/stub-sim/index.js';
import { loadWasmSim } from '../src/wasm-sim.js';
import { readJson } from './helpers.js';

const sim = createStubSim();
const ruleset = readJson('rules', 'formula-a-v1.json') as Ruleset;
const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;
const validExample = readJson(
  'schemas',
  'examples',
  'validation-result.valid.json',
) as ValidationResult;

/**
 * The cost lines of a design, priced by hand from the ruleset's cost table
 * (SPEC "Budget"), in the order validate_design reports them.
 */
function priced(d: Design, rules: Ruleset = ruleset): { item: string; points: number }[] {
  const k = rules.costs;
  return [
    { item: 'engine_tier', points: k.engine_tier[d.powertrain.engine_tier - 1] ?? NaN },
    { item: 'drivetrain', points: k.drivetrain[d.powertrain.drivetrain] },
    { item: 'tire_compound', points: k.tire_compound[d.tires.compound] },
    { item: 'tire_width', points: k.tire_width[d.tires.width] },
    { item: 'brake_tier', points: k.brake_tier[d.brakes.size_tier - 1] ?? NaN },
    { item: 'front_wing', points: d.aero.front_wing_pct * k.front_wing_per_pct },
    { item: 'rear_wing', points: d.aero.rear_wing_pct * k.rear_wing_per_pct },
  ];
}
const totalOf = (d: Design): number => priced(d).reduce((a, l) => a + l.points, 0);

/** A design's mass, added up by hand from the ruleset's component masses. */
function massOf(d: Design, rules: Ruleset = ruleset): number {
  const c = rules.components;
  return (
    c.chassis.base_mass_kg +
    d.chassis.wheelbase_m * c.chassis.mass_per_m_wheelbase_kg +
    d.chassis.track_width_m * c.chassis.mass_per_m_track_width_kg +
    (c.engines[d.powertrain.engine_tier - 1]?.mass_kg ?? NaN) +
    c.drivetrains[d.powertrain.drivetrain].mass_kg +
    c.tire_widths[d.tires.width].mass_kg +
    (c.brakes[d.brakes.size_tier - 1]?.mass_kg ?? NaN) +
    d.powertrain.gear_ratios.length * c.gearbox.mass_per_gear_kg
  );
}

const changed = (mutate: (d: Design) => void): Design => {
  const d = structuredClone(reference);
  mutate(d);
  return d;
};

function check(mutate: (d: Record<string, any>) => void, rules: Ruleset = ruleset) {
  const d = structuredClone(reference) as Record<string, any>;
  mutate(d);
  const result = sim.validateDesign(d, rules);
  expect(validate.validationResult(result).ok).toBe(true);
  return result;
}

describe('stub validateDesign', () => {
  it('accepts the reference design with the cost and mass the ruleset gives it', () => {
    const result = sim.validateDesign(reference, ruleset);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    const lines = priced(reference);
    expect(result.cost.breakdown.map((l) => l.item)).toEqual(lines.map((l) => l.item));
    for (const [i, l] of lines.entries())
      expect(result.cost.breakdown[i]?.points, l.item).toBeCloseTo(l.points, 9);
    expect(result.cost.total).toBeCloseTo(totalOf(reference), 9);
    expect(result.cost.cap).toBe(ruleset.budget_cap);
    expect(result.cost.remaining).toBeCloseTo(ruleset.budget_cap - totalOf(reference), 9);
    expect(result.mass_kg).toBeCloseTo(massOf(reference), 9);
    expect(result.min_mass_kg).toBe(ruleset.min_mass_kg);
    // The example result's breakdown names the same lines in the same order
    // (its points are from an earlier ruleset).
    expect(result.cost.breakdown.map((l) => [l.item, l.choice])).toEqual(
      validExample.cost.breakdown.map((l) => [l.item, l.choice]),
    );
  });

  it('agrees with the canonical simulator on the reference design', () => {
    // The WASM build is the simulator results come from; the stub stands in for it in tests.
    const real = loadWasmSim().validateDesign(reference, ruleset);
    const stub = sim.validateDesign(reference, ruleset);
    expect(stub.valid).toBe(real.valid);
    expect(stub.cost).toEqual(real.cost);
    expect(stub.mass_kg).toBe(real.mass_kg);
    expect(stub.min_mass_kg).toBe(real.min_mass_kg);
    expect(stub.derived?.drag_area_m2).toBe(real.derived?.drag_area_m2);
    expect(stub.derived?.downforce_area_m2).toBe(real.derived?.downforce_area_m2);
    expect(stub.derived?.aero_balance_front_pct).toBeCloseTo(
      real.derived?.aero_balance_front_pct ?? NaN,
      1,
    );
  });

  it('accepts every example design', () => {
    for (const file of ['design.minimal.json', 'design.reference.json']) {
      expect(sim.validateDesign(readJson('schemas', 'examples', file), ruleset).valid).toBe(true);
    }
  });

  it('rejects a non-object', () => {
    const result = sim.validateDesign('a fast car', ruleset);
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([expect.objectContaining({ field: '', code: 'wrong_type' })]);
    expect(validate.validationResult(result).ok).toBe(true);
  });

  it('reports a missing section', () => {
    const r = check((d) => delete d.aero);
    expect(r.errors).toEqual([expect.objectContaining({ field: '/aero', code: 'missing' })]);
  });

  it('reports a missing number inside a section', () => {
    const r = check((d) => delete d.brakes.bias_front_pct);
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/brakes/bias_front_pct', code: 'missing' }),
    ]);
  });

  it('reports unknown fields at any depth', () => {
    const r = check((d) => {
      d.nitro = true;
      d.aero.flap = 3;
    });
    expect(r.errors.map((e) => [e.field, e.code])).toEqual([
      ['/nitro', 'unknown_field'],
      ['/aero/flap', 'unknown_field'],
    ]);
  });

  it('reports wrong types', () => {
    const r = check((d) => {
      d.chassis.wheelbase_m = '2.7';
      d.powertrain.engine_tier = 2.5;
    });
    expect(r.errors.map((e) => [e.field, e.code])).toEqual([
      ['/chassis/wheelbase_m', 'wrong_type'],
      ['/powertrain/engine_tier', 'wrong_type'],
    ]);
  });

  it('reports out-of-range values using the ruleset limits', () => {
    const r = check((d) => (d.brakes.bias_front_pct = 80));
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/brakes/bias_front_pct', code: 'out_of_range' }),
    ]);
    expect(r.errors[0]?.message).toContain('between 50 and 75');
  });

  it('reads limits from the ruleset, not from constants', () => {
    const tight = structuredClone(ruleset);
    tight.limits.wheelbase_m = [2.2, 2.6];
    const r = check(() => undefined, tight);
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/chassis/wheelbase_m', code: 'out_of_range' }),
    ]);
  });

  it('requires strictly descending gears and names the offending gear', () => {
    const r = check((d) => (d.powertrain.gear_ratios = [3.1, 2.2, 2.4, 1.3]));
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/powertrain/gear_ratios/2', code: 'gear_order' }),
    ]);
    const equal = check((d) => (d.powertrain.gear_ratios = [3.1, 3.1]));
    expect(equal.errors[0]).toMatchObject({
      field: '/powertrain/gear_ratios/1',
      code: 'gear_order',
    });
  });

  it('limits the number of gears', () => {
    const r = check((d) => (d.powertrain.gear_ratios = [4, 3.5, 3, 2.5, 2, 1.5, 1]));
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/powertrain/gear_ratios', code: 'out_of_range' }),
    ]);
  });

  it('rejects choices that are not in the ruleset cost table', () => {
    const r = check((d) => (d.tires.compound = 'slick'));
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/tires/compound', code: 'not_allowed' }),
    ]);
  });

  it('rejects a bad cosmetic color', () => {
    const r = check((d) => (d.cosmetic.primary_color = 'red'));
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/cosmetic/primary_color', code: 'not_allowed' }),
    ]);
  });

  it('flags a design for another ruleset', () => {
    const r = check((d) => (d.ruleset = 'formula-b-v9'));
    expect(r.errors).toEqual([
      expect.objectContaining({ field: '/ruleset', code: 'wrong_ruleset' }),
    ]);
  });

  it('rejects an over-budget design and still returns the full breakdown', () => {
    const r = check((d) => {
      d.powertrain.engine_tier = 5;
      d.powertrain.drivetrain = 'AWD';
      d.tires.compound = 'soft';
      d.tires.width = 'wide';
    });
    expect(r.valid).toBe(false);
    expect(r.errors).toEqual([expect.objectContaining({ field: '', code: 'over_budget' })]);
    const d = changed((x) => {
      x.powertrain.engine_tier = 5;
      x.powertrain.drivetrain = 'AWD';
      x.tires.compound = 'soft';
      x.tires.width = 'wide';
    });
    expect(totalOf(d)).toBeGreaterThan(ruleset.budget_cap);
    expect(r.cost.total).toBeCloseTo(totalOf(d), 9);
    expect(r.cost.remaining).toBeLessThan(0);
    expect(r.cost.breakdown.map((l) => l.item)).toEqual([
      'engine_tier',
      'drivetrain',
      'tire_compound',
      'tire_width',
      'brake_tier',
      'front_wing',
      'rear_wing',
    ]);
  });

  it('rejects a car under the minimum mass', () => {
    const r = check((d) => {
      d.chassis.wheelbase_m = 2.2;
      d.chassis.track_width_m = 1.5;
      d.powertrain.engine_tier = 1;
      d.powertrain.drivetrain = 'FWD';
      d.tires.width = 'narrow';
      d.brakes.size_tier = 1;
      d.powertrain.gear_ratios = [2.4];
    });
    // The lightest chassis, engine, drivetrain, tires, brakes and gearbox the ruleset has.
    const d = changed((x) => {
      x.chassis.wheelbase_m = 2.2;
      x.chassis.track_width_m = 1.5;
      x.powertrain.engine_tier = 1;
      x.powertrain.drivetrain = 'FWD';
      x.tires.width = 'narrow';
      x.brakes.size_tier = 1;
      x.powertrain.gear_ratios = [2.4];
    });
    expect(massOf(d)).toBeLessThan(ruleset.min_mass_kg);
    expect(r.mass_kg).toBeCloseTo(massOf(d), 9);
    expect(r.errors).toEqual([expect.objectContaining({ field: '', code: 'under_min_mass' })]);
  });

  it('counts gearbox mass per gear from the ruleset', () => {
    const six = check(() => undefined);
    const two = check((d) => (d.powertrain.gear_ratios = [3.1, 2.2]));
    expect((six.mass_kg ?? 0) - (two.mass_kg ?? 0)).toBe(
      4 * ruleset.components.gearbox.mass_per_gear_kg,
    );
    const heavy = structuredClone(ruleset);
    heavy.components.gearbox.mass_per_gear_kg = 10;
    expect(check(() => undefined, heavy).mass_kg).toBe((six.mass_kg ?? 0) + 30);
  });

  it('applies the minimum mass after the gearbox', () => {
    // A light car whose wheelbase puts it under the minimum with one gear and over it with three.
    const light = (gears: number[]) =>
      changed((x) => {
        x.chassis.wheelbase_m = 2.9;
        x.chassis.track_width_m = 1.5;
        x.powertrain.engine_tier = 1;
        x.powertrain.drivetrain = 'FWD';
        x.tires.width = 'narrow';
        x.brakes.size_tier = 1;
        x.powertrain.gear_ratios = gears;
      });
    const one = light([2.4]);
    const three = light([4, 3, 2.2]);
    expect(massOf(one)).toBeLessThan(ruleset.min_mass_kg);
    expect(massOf(three)).toBeGreaterThanOrEqual(ruleset.min_mass_kg);
    const r1 = sim.validateDesign(one, ruleset);
    expect(r1.mass_kg).toBeCloseTo(massOf(one), 9);
    expect(r1.errors).toEqual([expect.objectContaining({ field: '', code: 'under_min_mass' })]);
    const r3 = check((d) => {
      Object.assign(d, structuredClone(three));
    });
    expect(r3.mass_kg).toBeCloseTo(massOf(three), 9);
    expect(r3.valid).toBe(true);
  });

  it('names a field for every error except whole-design ones', () => {
    const r = check((d) => {
      d.chassis.wheelbase_m = 1;
      d.powertrain.drivetrain = 7;
      d.aero.front_wing_pct = -5;
      d.tires.width = 'huge';
      d.extra = {};
    });
    expect(r.errors.length).toBe(5);
    for (const e of r.errors) {
      expect(e.field).toMatch(/^\/[a-z_]+(\/[a-z_0-9]+)*$/);
      expect(e.message.length).toBeGreaterThan(10);
    }
  });
});
