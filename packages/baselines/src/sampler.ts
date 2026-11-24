/**
 * Seeded random valid designs over the whole legal space: every continuous
 * parameter uniform in its range, every discrete choice uniform, gear count
 * uniform in its range, and gear ratios drawn uniformly and sorted. Designs
 * over the budget or under the minimum mass are rejected and redrawn, so the
 * result is uniform over the legal space.
 */
import type { Design, Ruleset } from '@paddock/shared';
import { Rng } from './rng.js';
import { COMPOUNDS, DRIVETRAINS, isLegal, range, TIRE_WIDTHS, tidy } from './space.js';

/** One uniform draw from the box of parameter ranges (may be over budget or too light). */
export function drawUnconstrained(rng: Rng, rs: Ruleset): Design {
  const u = (k: keyof Ruleset['limits']): number => rng.uniform(...range(rs, k));
  const i = (k: keyof Ruleset['limits']): number => rng.int(...range(rs, k));
  const n = i('gear_count');
  const ratios = Array.from({ length: n }, () => u('gear_ratio')).sort((a, b) => b - a);
  return {
    ruleset: rs.id as Design['ruleset'],
    chassis: {
      wheelbase_m: u('wheelbase_m'),
      track_width_m: u('track_width_m'),
      weight_dist_front_pct: u('weight_dist_front_pct'),
      roll_stiffness_front_pct: u('roll_stiffness_front_pct'),
    },
    powertrain: {
      engine_tier: i('engine_tier'),
      drivetrain: rng.pick(DRIVETRAINS),
      gear_ratios: ratios,
      final_drive: u('final_drive'),
    },
    aero: { front_wing_pct: u('front_wing_pct'), rear_wing_pct: u('rear_wing_pct') },
    tires: { compound: rng.pick(COMPOUNDS), width: rng.pick(TIRE_WIDTHS) },
    brakes: { size_tier: i('brake_tier'), bias_front_pct: u('brake_bias_front_pct') },
  };
}

/** A legal design, by rejection. Throws if the ruleset leaves almost nothing legal. */
export function randomDesign(rng: Rng, rs: Ruleset): Design {
  for (let attempt = 0; attempt < 10_000; attempt++) {
    const d = tidy(drawUnconstrained(rng, rs), rs);
    if (isLegal(d, rs)) return d;
  }
  throw new Error('no legal design found in 10,000 draws');
}

/** `count` legal designs from one seed. */
export function randomDesigns(seed: number, count: number, rs: Ruleset): Design[] {
  const rng = new Rng(seed);
  return Array.from({ length: count }, () => randomDesign(rng, rs));
}
