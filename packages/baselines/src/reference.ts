/**
 * The reference car: a sensible hand-tuned design under formula-a-v1, the
 * kind of car an engineer would build from the rules without a search. It is
 * the base of the sensitivity sweep and the `reference` baseline, so it keeps
 * enough budget in hand that every single-parameter change from it is legal.
 */
import type { Design } from '@paddock/shared';

export const REFERENCE_DESIGN: Design = {
  ruleset: 'formula-a-v1',
  chassis: {
    wheelbase_m: 2.5,
    track_width_m: 1.6,
    weight_dist_front_pct: 44,
    roll_stiffness_front_pct: 60,
  },
  powertrain: {
    engine_tier: 4,
    drivetrain: 'RWD',
    gear_ratios: [3.2, 2.3, 1.75, 1.4, 1.15],
    final_drive: 3.6,
  },
  aero: { front_wing_pct: 50, rear_wing_pct: 50 },
  tires: { compound: 'medium', width: 'standard' },
  brakes: { size_tier: 2, bias_front_pct: 62 },
  cosmetic: {
    name: 'Reference',
    body_style: 'open_wheel',
    primary_color: '#22d3ee',
    secondary_color: '#0f172a',
    accent_color: '#f472b6',
    number: 1,
  },
};

export const REFERENCE_NOTES = [
  'A middle-of-the-road car built from the rules, not from a search.',
  'Tier 4 engine with rear-wheel drive: most of the power of tier 5 for 16 fewer points, and RWD',
  'traction with 44% of the weight on the front. Five gears spaced from 11.5 to 4.1 overall so slow',
  'corners exit in second and the top gear reaches about 240 km/h. Medium compound on standard width:',
  'enough grip for three laps without the wear and points of soft, without the drag of wide.',
  'Half wings front and rear (balanced aero), tier 2 brakes with 62% front bias, and front roll',
  'stiffness at 60% to settle the rear under power. It spends 81.5 of 100 points on purpose: every',
  'single change from it stays legal, which makes it the base of the sensitivity sweep.',
].join(' ');
