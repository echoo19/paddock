/**
 * Reading designs for people: grouped fields, the budget breakdown (a lookup
 * against the ruleset's published cost table, the same table validate_design
 * uses), and what changed between two designs.
 */
import type { Design, Ruleset } from '@paddock/shared';
import { titleCase } from './format';

export interface DesignRow {
  path: string;
  label: string;
  value: string;
}

export interface DesignGroup {
  area: string;
  rows: DesignRow[];
}

const pct = (v: number) => `${round(v)}%`;
function round(v: number, d = 2): string {
  return String(Math.round(v * 10 ** d) / 10 ** d);
}

export function designGroups(d: Design): DesignGroup[] {
  return [
    {
      area: 'Chassis',
      rows: [
        {
          path: 'chassis.wheelbase_m',
          label: 'Wheelbase',
          value: `${round(d.chassis.wheelbase_m)} m`,
        },
        {
          path: 'chassis.track_width_m',
          label: 'Track width',
          value: `${round(d.chassis.track_width_m)} m`,
        },
        {
          path: 'chassis.weight_dist_front_pct',
          label: 'Weight on front',
          value: pct(d.chassis.weight_dist_front_pct),
        },
        {
          path: 'chassis.roll_stiffness_front_pct',
          label: 'Roll stiffness front',
          value: pct(d.chassis.roll_stiffness_front_pct),
        },
      ],
    },
    {
      area: 'Powertrain',
      rows: [
        {
          path: 'powertrain.engine_tier',
          label: 'Engine tier',
          value: `${d.powertrain.engine_tier} of 5`,
        },
        { path: 'powertrain.drivetrain', label: 'Drivetrain', value: d.powertrain.drivetrain },
        {
          path: 'powertrain.gear_ratios',
          label: `Gears (${d.powertrain.gear_ratios.length})`,
          value: d.powertrain.gear_ratios.map((g) => round(g)).join(' / '),
        },
        {
          path: 'powertrain.final_drive',
          label: 'Final drive',
          value: round(d.powertrain.final_drive),
        },
      ],
    },
    {
      area: 'Aero',
      rows: [
        { path: 'aero.front_wing_pct', label: 'Front wing', value: pct(d.aero.front_wing_pct) },
        { path: 'aero.rear_wing_pct', label: 'Rear wing', value: pct(d.aero.rear_wing_pct) },
      ],
    },
    {
      area: 'Tires',
      rows: [
        { path: 'tires.compound', label: 'Compound', value: titleCase(d.tires.compound) },
        { path: 'tires.width', label: 'Width', value: titleCase(d.tires.width) },
      ],
    },
    {
      area: 'Brakes',
      rows: [
        { path: 'brakes.size_tier', label: 'Size tier', value: `${d.brakes.size_tier} of 3` },
        { path: 'brakes.bias_front_pct', label: 'Bias front', value: pct(d.brakes.bias_front_pct) },
      ],
    },
  ];
}

export interface CostLine {
  item: string;
  label: string;
  choice: string;
  points: number;
}

export function costBreakdown(
  d: Design,
  ruleset: Ruleset,
): { lines: CostLine[]; total: number; cap: number } {
  const c = ruleset.costs;
  const lines: CostLine[] = [
    {
      item: 'engine_tier',
      label: 'Engine',
      choice: `Tier ${d.powertrain.engine_tier}`,
      points: c.engine_tier[d.powertrain.engine_tier - 1] ?? 0,
    },
    {
      item: 'drivetrain',
      label: 'Drivetrain',
      choice: d.powertrain.drivetrain,
      points: c.drivetrain[d.powertrain.drivetrain],
    },
    {
      item: 'tire_compound',
      label: 'Tire compound',
      choice: titleCase(d.tires.compound),
      points: c.tire_compound[d.tires.compound],
    },
    {
      item: 'tire_width',
      label: 'Tire width',
      choice: titleCase(d.tires.width),
      points: c.tire_width[d.tires.width],
    },
    {
      item: 'brake_tier',
      label: 'Brakes',
      choice: `Tier ${d.brakes.size_tier}`,
      points: c.brake_tier[d.brakes.size_tier - 1] ?? 0,
    },
    {
      item: 'front_wing',
      label: 'Front wing',
      choice: `${round(d.aero.front_wing_pct)}%`,
      points: c.front_wing_per_pct * d.aero.front_wing_pct,
    },
    {
      item: 'rear_wing',
      label: 'Rear wing',
      choice: `${round(d.aero.rear_wing_pct)}%`,
      points: c.rear_wing_per_pct * d.aero.rear_wing_pct,
    },
  ].map((l) => ({ ...l, points: Math.round(l.points * 100) / 100 }));
  const total = Math.round(lines.reduce((s, l) => s + l.points, 0) * 100) / 100;
  return { lines, total, cap: ruleset.budget_cap };
}

export interface DesignChange {
  path: string;
  label: string;
  from: string;
  to: string;
}

/** Field-level differences between two designs, in design order. Cosmetics are ignored. */
export function designDiff(prev: Design | undefined, next: Design): DesignChange[] {
  if (!prev) return [];
  const a = designGroups(prev).flatMap((g) => g.rows.map((r) => ({ ...r, area: g.area })));
  const b = designGroups(next).flatMap((g) => g.rows.map((r) => ({ ...r, area: g.area })));
  const out: DesignChange[] = [];
  b.forEach((row, i) => {
    const before = a[i];
    if (before && before.value !== row.value) {
      out.push({
        path: row.path,
        label: `${row.area}: ${row.label.replace(/ \(\d+\)$/, '')}`,
        from: before.value,
        to: row.value,
      });
    }
  });
  return out;
}

/** The headline traits that make a car what it is, for cards. */
export function designHeadline(d: Design): string[] {
  return [
    `Tier ${d.powertrain.engine_tier} ${d.powertrain.drivetrain}`,
    `Wings ${round(d.aero.front_wing_pct, 0)}/${round(d.aero.rear_wing_pct, 0)}`,
    `${titleCase(d.tires.compound)} ${d.tires.width}`,
    `${round(d.chassis.wheelbase_m)} m base`,
  ];
}
