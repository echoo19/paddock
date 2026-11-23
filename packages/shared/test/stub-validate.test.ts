import { describe, expect, it } from 'vitest';
import { validate, type Design, type Ruleset, type ValidationResult } from '../src/index.js';
import { createStubSim } from '../src/stub-sim/index.js';
import { readJson } from './helpers.js';

const sim = createStubSim();
const ruleset = readJson('rules', 'formula-a-v1.json') as Ruleset;
const reference = readJson('schemas', 'examples', 'design.reference.json') as Design;
const validExample = readJson(
  'schemas',
  'examples',
  'validation-result.valid.json',
) as ValidationResult;

function check(mutate: (d: Record<string, any>) => void, rules: Ruleset = ruleset) {
  const d = structuredClone(reference) as Record<string, any>;
  mutate(d);
  const result = sim.validateDesign(d, rules);
  expect(validate.validationResult(result).ok).toBe(true);
  return result;
}

describe('stub validateDesign', () => {
  it('accepts the reference design with the cost and mass from the example result', () => {
    const result = sim.validateDesign(reference, ruleset);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.cost).toEqual(validExample.cost);
    // validation-result.valid.json still says 678 kg, from before the gearbox mass existed:
    // 678 + 6 gears * 5 kg = 708 kg.
    expect(result.mass_kg).toBe(708);
    expect(result.min_mass_kg).toBe(ruleset.min_mass_kg);
    expect(result.derived?.drag_area_m2).toBe(validExample.derived?.drag_area_m2);
    expect(result.derived?.downforce_area_m2).toBe(validExample.derived?.downforce_area_m2);
    expect(result.derived?.aero_balance_front_pct).toBe(
      validExample.derived?.aero_balance_front_pct,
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
    // 50 + 12 + 14 + 9 + 4 + 5 + 6.6
    expect(r.cost.total).toBe(100.6);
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
    // 300 + 2.2*30 + 1.5*40 + 85 + 35 + 36 + 14 + 1 gear * 5 = 601 kg
    expect(r.mass_kg).toBe(601);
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
    const r = check((d) => {
      d.chassis.wheelbase_m = 2.2;
      d.chassis.track_width_m = 1.5;
      d.powertrain.engine_tier = 1;
      d.powertrain.drivetrain = 'FWD';
      d.tires.width = 'narrow';
      d.brakes.size_tier = 1;
      d.powertrain.gear_ratios = [4, 3, 2.2];
    });
    // Three gears: 596 + 15 = 611 kg, just legal.
    expect(r.mass_kg).toBe(611);
    expect(r.valid).toBe(true);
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
