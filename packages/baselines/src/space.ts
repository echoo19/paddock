/**
 * The design space of a ruleset: parameter ranges, the budget cost and mass of
 * a design (the same formulas as the simulator's validator, PHYSICS.md 2 and
 * 13), rounding to readable precision, and the parameter groups the balance
 * gate talks about.
 */
import type { Design, Ruleset } from '@paddock/shared';

export type Drivetrain = Design['powertrain']['drivetrain'];
export type Compound = Design['tires']['compound'];
export type TireWidth = Design['tires']['width'];

export const DRIVETRAINS: readonly Drivetrain[] = ['FWD', 'RWD', 'AWD'];
export const COMPOUNDS: readonly Compound[] = ['soft', 'medium', 'hard'];
export const TIRE_WIDTHS: readonly TireWidth[] = ['narrow', 'standard', 'wide'];

/** Decimal places kept for each continuous number, so designs stay readable and cache keys stable. */
export const PRECISION = {
  length_m: 3,
  pct: 1,
  ratio: 3,
} as const;

export function roundTo(x: number, places: number): number {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** Itemized budget cost, the validator's cost lines. */
export interface CostLines {
  engine_tier: number;
  drivetrain: number;
  tire_compound: number;
  tire_width: number;
  brake_tier: number;
  front_wing: number;
  rear_wing: number;
  total: number;
}

function at<T>(items: readonly T[], i: number, what: string): T {
  const v = items[i];
  if (v === undefined) throw new Error(`${what}: no entry ${i}`);
  return v;
}

export function designCost(d: Design, rs: Ruleset): CostLines {
  const c = rs.costs;
  const lines = {
    engine_tier: at(c.engine_tier, d.powertrain.engine_tier - 1, 'engine cost'),
    drivetrain: c.drivetrain[d.powertrain.drivetrain],
    tire_compound: c.tire_compound[d.tires.compound],
    tire_width: c.tire_width[d.tires.width],
    brake_tier: at(c.brake_tier, d.brakes.size_tier - 1, 'brake cost'),
    front_wing: d.aero.front_wing_pct * c.front_wing_per_pct,
    rear_wing: d.aero.rear_wing_pct * c.rear_wing_per_pct,
  };
  const total =
    lines.engine_tier +
    lines.drivetrain +
    lines.tire_compound +
    lines.tire_width +
    lines.brake_tier +
    lines.front_wing +
    lines.rear_wing;
  return { ...lines, total };
}

export function designMass(d: Design, rs: Ruleset): number {
  const k = rs.components;
  return (
    k.chassis.base_mass_kg +
    d.chassis.wheelbase_m * k.chassis.mass_per_m_wheelbase_kg +
    d.chassis.track_width_m * k.chassis.mass_per_m_track_width_kg +
    at(k.engines, d.powertrain.engine_tier - 1, 'engine').mass_kg +
    k.drivetrains[d.powertrain.drivetrain].mass_kg +
    k.tire_widths[d.tires.width].mass_kg +
    at(k.brakes, d.brakes.size_tier - 1, 'brake').mass_kg +
    d.powertrain.gear_ratios.length * k.gearbox.mass_per_gear_kg
  );
}

/** The validator's tolerance on budget and mass. */
const EPS = 1e-9;

export function withinBudget(d: Design, rs: Ruleset): boolean {
  return designCost(d, rs).total <= rs.budget_cap + EPS;
}

export function aboveMinMass(d: Design, rs: Ruleset): boolean {
  return designMass(d, rs) >= rs.min_mass_kg - EPS;
}

/** Ranges, tiers, gear order, budget, and mass: everything the validator checks. */
export function isLegal(d: Design, rs: Ruleset): boolean {
  const L = rs.limits;
  const inR = (x: number, r: readonly number[]): boolean =>
    Number.isFinite(x) && x >= (r[0] ?? NaN) && x <= (r[1] ?? NaN);
  const c = d.chassis;
  const p = d.powertrain;
  if (!inR(c.wheelbase_m, L.wheelbase_m)) return false;
  if (!inR(c.track_width_m, L.track_width_m)) return false;
  if (!inR(c.weight_dist_front_pct, L.weight_dist_front_pct)) return false;
  if (!inR(c.roll_stiffness_front_pct, L.roll_stiffness_front_pct)) return false;
  if (!Number.isInteger(p.engine_tier) || !inR(p.engine_tier, L.engine_tier)) return false;
  if (!inR(p.gear_ratios.length, L.gear_count)) return false;
  for (let i = 0; i < p.gear_ratios.length; i++) {
    const r = p.gear_ratios[i] ?? NaN;
    if (!inR(r, L.gear_ratio)) return false;
    if (i > 0 && !(r < (p.gear_ratios[i - 1] ?? NaN))) return false;
  }
  if (!inR(p.final_drive, L.final_drive)) return false;
  if (!inR(d.aero.front_wing_pct, L.front_wing_pct)) return false;
  if (!inR(d.aero.rear_wing_pct, L.rear_wing_pct)) return false;
  if (!Number.isInteger(d.brakes.size_tier) || !inR(d.brakes.size_tier, L.brake_tier)) return false;
  if (!inR(d.brakes.bias_front_pct, L.brake_bias_front_pct)) return false;
  return withinBudget(d, rs) && aboveMinMass(d, rs);
}

/** Effective overall ratios: each gearbox ratio times the final drive. */
export function overallRatios(d: Design): number[] {
  return d.powertrain.gear_ratios.map((r) => r * d.powertrain.final_drive);
}

export function range(rs: Ruleset, key: keyof Ruleset['limits']): [number, number] {
  const r = rs.limits[key];
  return [r[0] ?? NaN, r[1] ?? NaN];
}

/** Overall ratio range reachable under the limits. */
export function overallRatioRange(rs: Ruleset): [number, number] {
  const [rlo, rhi] = range(rs, 'gear_ratio');
  const [flo, fhi] = range(rs, 'final_drive');
  return [rlo * flo, rhi * fhi];
}

/**
 * Rounds every continuous number to {@link PRECISION}, clamps into range, and
 * keeps the gear ratios strictly descending. Strips cosmetics only if asked.
 */
export function tidy(d: Design, rs: Ruleset): Design {
  const L = (k: keyof Ruleset['limits']): [number, number] => range(rs, k);
  const cl = (x: number, k: keyof Ruleset['limits'], p: number): number => {
    const [lo, hi] = L(k);
    return clamp(roundTo(x, p), lo, hi);
  };
  const [rlo, rhi] = L('gear_ratio');
  const step = 10 ** -PRECISION.ratio;
  const ratios: number[] = [];
  for (const r of d.powertrain.gear_ratios) {
    let v = clamp(roundTo(r, PRECISION.ratio), rlo, rhi);
    const prev = ratios[ratios.length - 1];
    if (prev !== undefined && v >= prev) v = roundTo(prev - step, PRECISION.ratio);
    ratios.push(v);
  }
  // If the tail fell below the floor, push the run back up from the bottom.
  for (let i = ratios.length - 1; i >= 0; i--) {
    const floor = i === ratios.length - 1 ? rlo : roundTo((ratios[i + 1] ?? rlo) + step, 3);
    if ((ratios[i] ?? 0) < floor) ratios[i] = floor;
  }
  const out: Design = {
    ruleset: d.ruleset,
    chassis: {
      wheelbase_m: cl(d.chassis.wheelbase_m, 'wheelbase_m', PRECISION.length_m),
      track_width_m: cl(d.chassis.track_width_m, 'track_width_m', PRECISION.length_m),
      weight_dist_front_pct: cl(d.chassis.weight_dist_front_pct, 'weight_dist_front_pct', 1),
      roll_stiffness_front_pct: cl(
        d.chassis.roll_stiffness_front_pct,
        'roll_stiffness_front_pct',
        PRECISION.pct,
      ),
    },
    powertrain: {
      engine_tier: Math.round(clamp(d.powertrain.engine_tier, ...L('engine_tier'))),
      drivetrain: d.powertrain.drivetrain,
      gear_ratios: ratios,
      final_drive: cl(d.powertrain.final_drive, 'final_drive', PRECISION.ratio),
    },
    aero: {
      front_wing_pct: cl(d.aero.front_wing_pct, 'front_wing_pct', PRECISION.pct),
      rear_wing_pct: cl(d.aero.rear_wing_pct, 'rear_wing_pct', PRECISION.pct),
    },
    tires: { compound: d.tires.compound, width: d.tires.width },
    brakes: {
      size_tier: Math.round(clamp(d.brakes.size_tier, ...L('brake_tier'))),
      bias_front_pct: cl(d.brakes.bias_front_pct, 'brake_bias_front_pct', PRECISION.pct),
    },
  };
  if (d.cosmetic) out.cosmetic = d.cosmetic;
  return out;
}

/** The design without its cosmetic block: everything that can change a lap time. */
export function performanceOnly(d: Design): Design {
  const { cosmetic: _cosmetic, ...rest } = d;
  return structuredClone(rest);
}

/**
 * Performance parameter groups from SPEC.md's table (cosmetics excluded).
 * Gearing is one group, judged on the effective overall ratios.
 */
export const PARAMETERS = [
  'wheelbase',
  'track_width',
  'weight_distribution',
  'roll_stiffness',
  'engine_tier',
  'drivetrain',
  'gearing',
  'front_wing',
  'rear_wing',
  'tire_compound',
  'tire_width',
  'brake_tier',
  'brake_bias',
] as const;
export type Parameter = (typeof PARAMETERS)[number];
