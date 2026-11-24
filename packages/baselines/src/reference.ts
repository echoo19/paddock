/**
 * The reference car: a sensible hand-tuned design under formula-a-v1, the
 * kind of car an engineer would build from the rules without a search. It is
 * the base of the sensitivity sweep and the `reference` baseline.
 */
import type { Design } from '@paddock/shared';

export const REFERENCE_DESIGN: Design = {
  ruleset: 'formula-a-v1',
  chassis: {
    wheelbase_m: 2.6,
    track_width_m: 1.65,
    weight_dist_front_pct: 46,
    roll_stiffness_front_pct: 55,
  },
  powertrain: {
    engine_tier: 4,
    drivetrain: 'RWD',
    gear_ratios: [3.2, 2.3, 1.75, 1.4, 1.15],
    final_drive: 3.6,
  },
  aero: { front_wing_pct: 50, rear_wing_pct: 55 },
  tires: { compound: 'medium', width: 'standard' },
  brakes: { size_tier: 2, bias_front_pct: 60 },
  cosmetic: {
    name: 'Reference',
    body_style: 'open_wheel',
    primary_color: '#22d3ee',
    secondary_color: '#0f172a',
    accent_color: '#f472b6',
    number: 1,
  },
};

export const REFERENCE_NOTES = 'Hand-tuned reference car (placeholder until the ruleset is tuned).';
