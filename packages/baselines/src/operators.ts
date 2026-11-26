/**
 * Variation operators on designs: mutation, crossover, and budget/mass repair.
 * Every operator returns a tidy design that respects the schema ranges; repair
 * makes it legal under the budget and minimum mass or returns null.
 */
import type { Design, Ruleset } from '@paddock/shared';
import type { Rng } from './rng.js';
import {
  aboveMinMass,
  clamp,
  COMPOUNDS,
  designCost,
  designMass,
  DRIVETRAINS,
  isLegal,
  PARAMETERS,
  range,
  TIRE_WIDTHS,
  tidy,
  withinBudget,
  type Parameter,
} from './space.js';

type LimitKey = keyof Ruleset['limits'];

const CONTINUOUS: Partial<Record<Parameter, [LimitKey, (d: Design) => { o: object; k: string }]>> =
  {
    wheelbase: ['wheelbase_m', (d) => ({ o: d.chassis, k: 'wheelbase_m' })],
    track_width: ['track_width_m', (d) => ({ o: d.chassis, k: 'track_width_m' })],
    weight_distribution: [
      'weight_dist_front_pct',
      (d) => ({ o: d.chassis, k: 'weight_dist_front_pct' }),
    ],
    roll_stiffness: [
      'roll_stiffness_front_pct',
      (d) => ({ o: d.chassis, k: 'roll_stiffness_front_pct' }),
    ],
    front_wing: ['front_wing_pct', (d) => ({ o: d.aero, k: 'front_wing_pct' })],
    rear_wing: ['rear_wing_pct', (d) => ({ o: d.aero, k: 'rear_wing_pct' })],
    brake_bias: ['brake_bias_front_pct', (d) => ({ o: d.brakes, k: 'bias_front_pct' })],
  };

function getNum(o: object, k: string): number {
  return (o as Record<string, number>)[k] ?? NaN;
}
function setNum(o: object, k: string, v: number): void {
  (o as Record<string, number>)[k] = v;
}

/** The value of a continuous parameter, its limit key, and a setter. */
export function continuousParam(
  d: Design,
  p: Parameter,
): { key: LimitKey; value: number; set: (v: number) => void } | null {
  const spec = CONTINUOUS[p];
  if (!spec) return null;
  const [key, loc] = spec;
  const { o, k } = loc(d);
  return { key, value: getNum(o, k), set: (v) => setNum(o, k, v) };
}

export const CONTINUOUS_PARAMS: readonly Parameter[] = PARAMETERS.filter((p) => p in CONTINUOUS);

/** Gear ratios spaced geometrically between `first` and `last` overall ratios. */
export function geometricGears(n: number, first: number, last: number): number[] {
  if (n === 1) return [last];
  return Array.from({ length: n }, (_, i) => first * Math.pow(last / first, i / (n - 1)));
}

/**
 * Sets the gearing from overall ratios: picks the final drive that puts the
 * gearbox ratios inside their range (the middle of the feasible final drives),
 * so equal overall ratios always encode the same way.
 */
export function setOverall(d: Design, overall: number[], rs: Ruleset): void {
  const [rlo, rhi] = range(rs, 'gear_ratio');
  const [flo, fhi] = range(rs, 'final_drive');
  const maxG = Math.max(...overall);
  const minG = Math.min(...overall);
  // Need fd with maxG/fd <= rhi and minG/fd >= rlo, and fd in [flo, fhi].
  let lo = Math.max(flo, maxG / rhi);
  let hi = Math.min(fhi, minG / rlo);
  if (lo > hi) {
    // Unrepresentable span: compress toward the nearer feasible end.
    lo = hi = clamp(Math.sqrt((maxG / rhi) * (minG / rlo)), flo, fhi);
  }
  const fd = Math.sqrt(lo * hi);
  d.powertrain.final_drive = fd;
  d.powertrain.gear_ratios = overall.map((g) => clamp(g / fd, rlo, rhi));
}

function mutateGearing(d: Design, rng: Rng, sigma: number, rs: Ruleset): void {
  const fd = d.powertrain.final_drive;
  const overall = d.powertrain.gear_ratios.map((r) => r * fd);
  const [cmin, cmax] = range(rs, 'gear_count');
  const op = rng.int(0, 3);
  if (op === 0) {
    // Scale every overall ratio: taller or shorter gearing.
    const s = Math.exp(rng.normal() * sigma * 1.2);
    setOverall(
      d,
      overall.map((g) => g * s),
      rs,
    );
  } else if (op === 1) {
    // Move one gear.
    const i = rng.int(0, overall.length - 1);
    overall[i] = (overall[i] ?? 1) * Math.exp(rng.normal() * sigma * 1.2);
    overall.sort((a, b) => b - a);
    setOverall(d, overall, rs);
  } else if (op === 2) {
    // Add or remove a gear, keeping the first and last ratios, spaced evenly.
    let n = overall.length + (rng.next() < 0.5 ? -1 : 1);
    if (n < cmin || n > cmax) n = overall.length + (n < cmin ? 1 : -1);
    n = clamp(n, cmin, cmax);
    const last = overall[overall.length - 1] ?? 1;
    // A single gear grows a lower first gear below it.
    const first = overall.length === 1 ? last * 2 : (overall[0] ?? 1);
    setOverall(d, geometricGears(n, first, last), rs);
  } else {
    // Move the first or the last gear and respace the rest evenly between them.
    const n = overall.length;
    let first = overall[0] ?? 1;
    let last = overall[n - 1] ?? 1;
    if (n === 1 || rng.next() < 0.5) last *= Math.exp(rng.normal() * sigma * 1.2);
    else first *= Math.exp(rng.normal() * sigma * 1.2);
    if (first < last) [first, last] = [last, first];
    setOverall(d, geometricGears(n, first, last), rs);
  }
}

function stepTier(v: number, lo: number, hi: number, rng: Rng, sigma: number): number {
  const jump = rng.next() < sigma ? 2 : 1;
  let next = v + (rng.next() < 0.5 ? -jump : jump);
  if (next < lo || next > hi) next = v + (next < lo ? jump : -jump);
  return clamp(next, lo, hi);
}

function other<T>(values: readonly T[], current: T, rng: Rng): T {
  const rest = values.filter((v) => v !== current);
  return rng.pick(rest);
}

/** Mutates one parameter group in place. */
export function mutateParam(d: Design, p: Parameter, rng: Rng, sigma: number, rs: Ruleset): void {
  const c = continuousParam(d, p);
  if (c) {
    const [lo, hi] = range(rs, c.key);
    c.set(clamp(c.value + rng.normal() * sigma * (hi - lo), lo, hi));
    return;
  }
  switch (p) {
    case 'engine_tier':
      d.powertrain.engine_tier = stepTier(
        d.powertrain.engine_tier,
        ...range(rs, 'engine_tier'),
        rng,
        sigma,
      );
      return;
    case 'brake_tier':
      d.brakes.size_tier = stepTier(d.brakes.size_tier, ...range(rs, 'brake_tier'), rng, sigma);
      return;
    case 'drivetrain':
      d.powertrain.drivetrain = other(DRIVETRAINS, d.powertrain.drivetrain, rng);
      return;
    case 'tire_compound':
      d.tires.compound = other(COMPOUNDS, d.tires.compound, rng);
      return;
    case 'tire_width':
      d.tires.width = other(TIRE_WIDTHS, d.tires.width, rng);
      return;
    case 'gearing':
      mutateGearing(d, rng, sigma, rs);
      return;
    default:
      throw new Error(`no mutation for ${p}`);
  }
}

/** A mutated copy: one to three parameter groups changed, step size `sigma` (fraction of range). */
export function mutate(parent: Design, rng: Rng, sigma: number, rs: Ruleset): Design {
  const d = structuredClone(parent);
  const n = rng.int(1, 3);
  const chosen = new Set<Parameter>();
  while (chosen.size < n) chosen.add(rng.pick(PARAMETERS));
  for (const p of PARAMETERS) if (chosen.has(p)) mutateParam(d, p, rng, sigma, rs);
  return tidy(d, rs);
}

/** Uniform crossover by parameter group (gearing travels whole, with its final drive). */
export function crossover(a: Design, b: Design, rng: Rng, rs: Ruleset): Design {
  const d = structuredClone(a);
  for (const p of PARAMETERS) {
    if (rng.next() < 0.5) continue;
    const c = continuousParam(d, p);
    if (c) {
      const cb = continuousParam(b, p);
      if (cb) c.set(cb.value);
      continue;
    }
    switch (p) {
      case 'engine_tier':
        d.powertrain.engine_tier = b.powertrain.engine_tier;
        break;
      case 'brake_tier':
        d.brakes.size_tier = b.brakes.size_tier;
        break;
      case 'drivetrain':
        d.powertrain.drivetrain = b.powertrain.drivetrain;
        break;
      case 'tire_compound':
        d.tires.compound = b.tires.compound;
        break;
      case 'tire_width':
        d.tires.width = b.tires.width;
        break;
      case 'gearing':
        d.powertrain.gear_ratios = [...b.powertrain.gear_ratios];
        d.powertrain.final_drive = b.powertrain.final_drive;
        break;
      default:
        break;
    }
  }
  return tidy(d, rs);
}

/** The cheaper neighbour of a categorical choice under the cost table, or null. */
function cheaper<T extends string>(table: Record<T, number>, current: T): T | null {
  const cur = table[current];
  let best: T | null = null;
  for (const [k, v] of Object.entries(table) as [T, number][]) {
    if (v < cur && (best === null || v > table[best])) best = k;
  }
  return best;
}

/**
 * Makes a design legal: over budget, it gives up a randomly chosen costed
 * item step by step (a wing just far enough, or one tier or choice down);
 * under the minimum mass, it lengthens the wheelbase, then widens the track,
 * then adds gears. Returns null if it cannot.
 */
export function repair(design: Design, rng: Rng, rs: Ruleset, fixed: Fixed = {}): Design | null {
  const d = applyFixed(structuredClone(design), fixed);
  const c = rs.costs;
  for (let guard = 0; guard < 64 && !withinBudget(d, rs); guard++) {
    const excess = designCost(d, rs).total - rs.budget_cap;
    const options: (() => void)[] = [];
    const pinned = fixed.params ?? {};
    if (d.aero.front_wing_pct > 0 && c.front_wing_per_pct > 0 && pinned.front_wing === undefined) {
      options.push(() => {
        const cut = Math.ceil((excess / c.front_wing_per_pct) * 10 + 1e-9) / 10;
        d.aero.front_wing_pct = Math.max(0, d.aero.front_wing_pct - cut);
      });
    }
    if (d.aero.rear_wing_pct > 0 && c.rear_wing_per_pct > 0 && pinned.rear_wing === undefined) {
      options.push(() => {
        const cut = Math.ceil((excess / c.rear_wing_per_pct) * 10 + 1e-9) / 10;
        d.aero.rear_wing_pct = Math.max(0, d.aero.rear_wing_pct - cut);
      });
    }
    const et = d.powertrain.engine_tier;
    if (
      fixed.engine_tier === undefined &&
      et > 1 &&
      (c.engine_tier[et - 2] ?? 0) < (c.engine_tier[et - 1] ?? 0)
    ) {
      options.push(() => (d.powertrain.engine_tier = et - 1));
    }
    const bt = d.brakes.size_tier;
    if (
      fixed.brake_tier === undefined &&
      bt > 1 &&
      (c.brake_tier[bt - 2] ?? 0) < (c.brake_tier[bt - 1] ?? 0)
    ) {
      options.push(() => (d.brakes.size_tier = bt - 1));
    }
    const dt = cheaper(c.drivetrain, d.powertrain.drivetrain);
    if (dt && fixed.drivetrain === undefined) options.push(() => (d.powertrain.drivetrain = dt));
    const tc = cheaper(c.tire_compound, d.tires.compound);
    if (tc && fixed.compound === undefined) options.push(() => (d.tires.compound = tc));
    const tw = cheaper(c.tire_width, d.tires.width);
    if (tw && fixed.width === undefined) options.push(() => (d.tires.width = tw));
    if (options.length === 0) return null;
    rng.pick(options)();
  }
  if (!withinBudget(d, rs)) return null;
  const k = rs.components.chassis;
  const [, wbMax] = range(rs, 'wheelbase_m');
  const [, twMax] = range(rs, 'track_width_m');
  const [, gMax] = range(rs, 'gear_count');
  const deficit = (): number => rs.min_mass_kg - designMass(d, rs);
  if (deficit() > 0 && k.mass_per_m_wheelbase_kg > 0 && fixed.params?.wheelbase === undefined) {
    d.chassis.wheelbase_m = Math.min(
      wbMax,
      d.chassis.wheelbase_m + deficit() / k.mass_per_m_wheelbase_kg + 0.0005,
    );
  }
  if (deficit() > 0 && k.mass_per_m_track_width_kg > 0 && fixed.params?.track_width === undefined) {
    d.chassis.track_width_m = Math.min(
      twMax,
      d.chassis.track_width_m + deficit() / k.mass_per_m_track_width_kg + 0.0005,
    );
  }
  while (deficit() > 0 && d.powertrain.gear_ratios.length < gMax) {
    const overall = d.powertrain.gear_ratios.map((r) => r * d.powertrain.final_drive);
    const last = overall[overall.length - 1] ?? 3;
    const first = overall.length === 1 ? last * 2 : (overall[0] ?? 10);
    setOverall(d, geometricGears(overall.length + 1, first, last), rs);
  }
  const out = tidy(d, rs);
  if (!aboveMinMass(out, rs) || !isLegal(out, rs) || !satisfies(out, fixed)) return null;
  return out;
}

/**
 * Choices held fixed in a constrained search: discrete choices (the archetype and
 * drivetrain studies) and continuous parameters pinned to a value (the endpoint test).
 */
export interface Fixed {
  engine_tier?: number;
  drivetrain?: Design['powertrain']['drivetrain'];
  compound?: Design['tires']['compound'];
  width?: Design['tires']['width'];
  brake_tier?: number;
  /** Continuous parameters held at a value. */
  params?: Partial<Record<Parameter, number>>;
}

export function applyFixed(d: Design, f: Fixed): Design {
  if (f.engine_tier !== undefined) d.powertrain.engine_tier = f.engine_tier;
  if (f.drivetrain !== undefined) d.powertrain.drivetrain = f.drivetrain;
  if (f.compound !== undefined) d.tires.compound = f.compound;
  if (f.width !== undefined) d.tires.width = f.width;
  if (f.brake_tier !== undefined) d.brakes.size_tier = f.brake_tier;
  for (const [p, v] of Object.entries(f.params ?? {}) as [Parameter, number][]) {
    continuousParam(d, p)?.set(v);
  }
  return d;
}

export function satisfies(d: Design, f: Fixed): boolean {
  for (const [p, v] of Object.entries(f.params ?? {}) as [Parameter, number][]) {
    if (continuousParam(d, p)?.value !== v) return false;
  }
  return (
    (f.engine_tier === undefined || d.powertrain.engine_tier === f.engine_tier) &&
    (f.drivetrain === undefined || d.powertrain.drivetrain === f.drivetrain) &&
    (f.compound === undefined || d.tires.compound === f.compound) &&
    (f.width === undefined || d.tires.width === f.width) &&
    (f.brake_tier === undefined || d.brakes.size_tier === f.brake_tier)
  );
}
