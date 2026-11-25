/**
 * A hand-written team build for the changing car's test page and tests: the
 * reference car, then two rounds of turns, one change per seat per turn.
 * Livery colors are design data, so they live here as hex.
 */
import type { Design } from '@paddock/shared';
import type { ChangeStep } from '../lib/car-change';

const START: Design = {
  ruleset: 'formula-a-v1',
  chassis: {
    wheelbase_m: 2.7,
    track_width_m: 1.75,
    weight_dist_front_pct: 47,
    roll_stiffness_front_pct: 52,
  },
  powertrain: {
    engine_tier: 2,
    drivetrain: 'RWD',
    gear_ratios: [3.1, 2.2, 1.65, 1.3, 1.05, 0.88],
    final_drive: 3.7,
  },
  aero: { front_wing_pct: 40, rear_wing_pct: 45 },
  tires: { compound: 'medium', width: 'standard' },
  brakes: { size_tier: 2, bias_front_pct: 60 },
  cosmetic: {
    name: 'Team Kestrel',
    body_style: 'open_wheel',
    primary_color: '#d9dde3',
    secondary_color: '#1f3a5f',
    accent_color: '#e0563b',
    number: 27,
  },
};

type Edit = (d: Design) => Design;
const turn = (role: ChangeStep['role'], note: string, edit: Edit) => ({ role, note, edit });

const TURNS = [
  turn('aero', 'More rear wing for the long corners', (d) => ({
    ...d,
    aero: { front_wing_pct: 55, rear_wing_pct: 70 },
  })),
  turn('powertrain', 'Engine up a tier, paid from the budget', (d) => ({
    ...d,
    powertrain: { ...d.powertrain, engine_tier: 3 },
  })),
  turn('chassis', 'Longer wheelbase for stability', (d) => ({
    ...d,
    chassis: { ...d.chassis, wheelbase_m: 2.85 },
  })),
  turn('race_engineer', 'Softer, wider tires for grip', (d) => ({
    ...d,
    tires: { compound: 'soft', width: 'wide' },
  })),
  turn('aero', 'Prototype body', (d) => ({
    ...d,
    cosmetic: { ...d.cosmetic, body_style: 'prototype' },
  })),
  turn('powertrain', 'All-wheel drive out of slow corners', (d) => ({
    ...d,
    powertrain: { ...d.powertrain, drivetrain: 'AWD', final_drive: 3.9 },
  })),
  turn('chassis', 'Wider track, more front roll stiffness, bigger brakes', (d) => ({
    ...d,
    chassis: { ...d.chassis, track_width_m: 1.9, roll_stiffness_front_pct: 58 },
    brakes: { size_tier: 3, bias_front_pct: 57 },
  })),
  turn('race_engineer', 'Back to medium for wear', (d) => ({
    ...d,
    tires: { ...d.tires, compound: 'medium' },
  })),
  turn('aero', 'Trim the rear wing for top speed', (d) => ({
    ...d,
    aero: { ...d.aero, rear_wing_pct: 20 },
  })),
  turn('chassis', 'Weight forward', (d) => ({
    ...d,
    chassis: { ...d.chassis, weight_dist_front_pct: 52 },
  })),
] as const;

export const LAB_STEPS: ChangeStep[] = (() => {
  const steps: ChangeStep[] = [{ design: START, role: null }];
  for (const t of TURNS) {
    const prev = steps[steps.length - 1]!.design;
    steps.push({ design: t.edit(prev), role: t.role, note: t.note });
  }
  return steps;
})();
