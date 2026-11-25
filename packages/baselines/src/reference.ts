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
  aero: { front_wing_pct: 35, rear_wing_pct: 35 },
  tires: { compound: 'medium', width: 'standard' },
  brakes: { size_tier: 3, bias_front_pct: 58 },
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
  'Wings at 35% front and rear (balanced aero). Tier 3 brakes, half a point dearer than tier 2, with',
  '58% front bias: enough rear brake to hold the car at full throttle from rest, and more stopping',
  'power when the wings load the tires. Front roll stiffness at 60% settles the rear under power.',
  'It leaves about 17 of 100 points unspent on purpose: every single change from it, including a',
  'tier 5 engine, stays legal, which makes it the base of the sensitivity sweep.',
].join(' ');
