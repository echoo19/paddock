/**
 * Seeded random legal designs: continuous parameters and discrete choices uniform, gearing drawn
 * as effective overall ratios from GEARING_PRIOR, illegal draws redrawn. Drawing raw gearbox
 * ratios would weight gearing by its number of encodings, and about a third of such cars top out
 * under 125 km/h. The random baseline should be the average random car, not encoding.
 */
import type { Design, Ruleset } from '@gt3/shared';
import { Rng } from './rng.js';
import {
  clamp,
  COMPOUNDS,
  DRIVETRAINS,
  isLegal,
  overallRatioRange,
  range,
  TIRE_WIDTHS,
  tidy,
} from './space.js';

/**
 * With probability `plausible` the top gear is log-uniform in `top` (about 140 to 330 km/h at
 * redline) and first gear is top times a log-uniform `spread`; otherwise both span the whole legal
 * range, so every legal gearing can be drawn. Interior gears are geometric, jittered by up to
 * `jitter` of a log step, which keeps them in order.
 */
export const GEARING_PRIOR = {
  plausible: 0.85,
  top: [3, 7] as const,
  spread: [1.6, 5] as const,
  jitter: 0.3,
} as const;

function logUniform(rng: Rng, lo: number, hi: number): number {
  return Math.exp(rng.uniform(Math.log(lo), Math.log(hi)));
}

/** Highest first. */
export function drawOverallRatios(rng: Rng, n: number, rs: Ruleset): number[] {
  const [gmin, gmax] = overallRatioRange(rs);
  let top: number;
  let first: number;
  if (rng.next() < GEARING_PRIOR.plausible) {
    top = clamp(logUniform(rng, ...GEARING_PRIOR.top), gmin, gmax);
    first = clamp(top * logUniform(rng, ...GEARING_PRIOR.spread), gmin, gmax);
  } else {
    top = logUniform(rng, gmin, gmax);
    first = logUniform(rng, top, gmax);
  }
  if (n === 1) return [top];
  const lf = Math.log(first);
  const lt = Math.log(top);
  return Array.from({ length: n }, (_, i) => {
    if (i === 0) return first;
    if (i === n - 1) return top;
    const u = (i + rng.uniform(-GEARING_PRIOR.jitter, GEARING_PRIOR.jitter)) / (n - 1);
    return Math.exp(lf + (lt - lf) * u);
  });
}

/** The final drive is uniform among those that can encode `overall`. */
export function encodeOverall(
  rng: Rng,
  overall: readonly number[],
  rs: Ruleset,
): { gear_ratios: number[]; final_drive: number } {
  const [rlo, rhi] = range(rs, 'gear_ratio');
  const [flo, fhi] = range(rs, 'final_drive');
  const lo = Math.max(flo, Math.max(...overall) / rhi);
  const hi = Math.min(fhi, Math.min(...overall) / rlo);
  const fd = lo <= hi ? rng.uniform(lo, hi) : clamp(Math.sqrt(lo * hi), flo, fhi);
  return { final_drive: fd, gear_ratios: overall.map((g) => clamp(g / fd, rlo, rhi)) };
}

/** May be over budget or too light. */
export function drawUnconstrained(rng: Rng, rs: Ruleset): Design {
  const u = (k: keyof Ruleset['limits']): number => rng.uniform(...range(rs, k));
  const i = (k: keyof Ruleset['limits']): number => rng.int(...range(rs, k));
  const n = i('gear_count');
  const gearing = encodeOverall(rng, drawOverallRatios(rng, n, rs), rs);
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
      gear_ratios: gearing.gear_ratios,
      final_drive: gearing.final_drive,
    },
    aero: { splitter_pct: u('splitter_pct'), rear_wing_pct: u('rear_wing_pct') },
    tires: { compound: rng.pick(COMPOUNDS), width: rng.pick(TIRE_WIDTHS) },
    brakes: { size_tier: i('brake_tier'), bias_front_pct: u('brake_bias_front_pct') },
  };
}

/** By rejection. Throws if the ruleset leaves almost nothing legal. */
export function randomDesign(rng: Rng, rs: Ruleset): Design {
  for (let attempt = 0; attempt < 10_000; attempt++) {
    const d = tidy(drawUnconstrained(rng, rs), rs);
    if (isLegal(d, rs)) return d;
  }
  throw new Error('no legal design found in 10,000 draws');
}

export function randomDesigns(seed: number, count: number, rs: Ruleset): Design[] {
  const rng = new Rng(seed);
  return Array.from({ length: count }, () => randomDesign(rng, rs));
}
