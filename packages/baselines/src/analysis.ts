/**
 * The balance gate's comparisons, computed from designs: which parameters
 * differ meaningfully between two winners, and which sit at a bound.
 */
import type { Design, Ruleset } from '@paddock/shared';
import { continuousParam } from './operators.js';
import { overallRatioRange, overallRatios, PARAMETERS, range, type Parameter } from './space.js';

/** A continuous difference counts when it is more than this fraction of the range. */
export const MEANINGFUL = 0.05;
/**
 * A continuous value is near a bound when it is within this fraction of the range of it: the
 * same 5% that makes two winners different, so a value counts as interior only when it is
 * meaningfully away from the bound. (An interior winner must also beat the bound itself with
 * everything else re-optimized: the endpoint test in balance.ts.)
 */
export const AT_BOUND = 0.05;

export interface ParamDiff {
  parameter: Parameter;
  a: string;
  b: string;
  different: boolean;
  /** How the difference was judged. */
  rule: string;
}

function fmt(x: number): string {
  return String(Math.round(x * 1000) / 1000);
}

export function describeValue(d: Design, p: Parameter): string {
  const c = continuousParam(d, p);
  if (c) return fmt(c.value);
  switch (p) {
    case 'engine_tier':
      return String(d.powertrain.engine_tier);
    case 'brake_tier':
      return String(d.brakes.size_tier);
    case 'drivetrain':
      return d.powertrain.drivetrain;
    case 'tire_compound':
      return d.tires.compound;
    case 'tire_width':
      return d.tires.width;
    case 'gearing':
      return `${d.powertrain.gear_ratios.length} gears, overall ${overallRatios(d)
        .map((g) => g.toFixed(2))
        .join('/')}`;
    default:
      return '?';
  }
}

/**
 * Gearing differs when the gear count differs, or when any effective overall
 * ratio (first, interior or top gear, compared gear by gear) differs by more
 * than 5% of the overall-ratio range measured on a log scale (ratios act
 * multiplicatively: equal steps in log ratio are equal steps in road speed per
 * rpm).
 */
export function gearingDiffers(a: Design, b: Design, rs: Ruleset): boolean {
  if (a.powertrain.gear_ratios.length !== b.powertrain.gear_ratios.length) return true;
  const [gmin, gmax] = overallRatioRange(rs);
  const span = Math.log(gmax / gmin);
  const ga = overallRatios(a);
  const gb = overallRatios(b);
  return ga.some((x, i) => Math.abs(Math.log(x / (gb[i] ?? x))) > MEANINGFUL * span);
}

export function compare(a: Design, b: Design, rs: Ruleset): ParamDiff[] {
  return PARAMETERS.map((p) => {
    const va = describeValue(a, p);
    const vb = describeValue(b, p);
    const ca = continuousParam(a, p);
    const cb = continuousParam(b, p);
    if (ca && cb) {
      const [lo, hi] = range(rs, ca.key);
      const different = Math.abs(ca.value - cb.value) > MEANINGFUL * (hi - lo);
      return { parameter: p, a: va, b: vb, different, rule: '> 5% of range' };
    }
    if (p === 'gearing') {
      return {
        parameter: p,
        a: va,
        b: vb,
        different: gearingDiffers(a, b, rs),
        rule: 'count, or any overall ratio > 5% of log range',
      };
    }
    return { parameter: p, a: va, b: vb, different: va !== vb, rule: 'different choice' };
  });
}

/** Which bound a parameter sits at in a design, if any. Categorical choices have no bound. */
export function boundOf(d: Design, p: Parameter, rs: Ruleset): 'min' | 'max' | null {
  const c = continuousParam(d, p);
  const near = (x: number, lo: number, hi: number): 'min' | 'max' | null => {
    const tol = AT_BOUND * (hi - lo);
    if (x <= lo + tol) return 'min';
    if (x >= hi - tol) return 'max';
    return null;
  };
  if (c) return near(c.value, ...range(rs, c.key));
  switch (p) {
    case 'engine_tier':
      return near(d.powertrain.engine_tier, ...range(rs, 'engine_tier'));
    case 'brake_tier':
      return near(d.brakes.size_tier, ...range(rs, 'brake_tier'));
    case 'tire_compound':
      return d.tires.compound === 'soft' ? 'min' : d.tires.compound === 'hard' ? 'max' : null;
    case 'tire_width':
      return d.tires.width === 'narrow' ? 'min' : d.tires.width === 'wide' ? 'max' : null;
    case 'gearing': {
      const n = d.powertrain.gear_ratios.length;
      const [cmin, cmax] = range(rs, 'gear_count');
      if (n === cmin) return 'min';
      if (n === cmax) return 'max';
      return null;
    }
    default:
      return null;
  }
}

export interface BoundRow {
  parameter: Parameter;
  values: string[];
  bounds: ('min' | 'max' | null)[];
  /** Every winner at the same bound: the gate fails for this parameter. */
  sameBoundEverywhere: boolean;
  /** Every winner made the same choice (discrete parameters only). */
  universal: boolean;
}

const DISCRETE: readonly Parameter[] = [
  'engine_tier',
  'drivetrain',
  'tire_compound',
  'tire_width',
  'brake_tier',
];

export function boundsCheck(winners: readonly Design[], rs: Ruleset): BoundRow[] {
  return PARAMETERS.map((p) => {
    const bounds = winners.map((w) => boundOf(w, p, rs));
    const values = winners.map((w) => describeValue(w, p));
    const first = bounds[0] ?? null;
    return {
      parameter: p,
      values,
      bounds,
      sameBoundEverywhere: first !== null && bounds.every((b) => b === first),
      universal: DISCRETE.includes(p) && values.every((v) => v === values[0]),
    };
  });
}

/** Percentile by linear interpolation, p in [0, 100]. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const i = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (i - lo);
}
