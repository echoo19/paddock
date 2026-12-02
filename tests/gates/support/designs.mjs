// A seeded generator of valid designs, independent of the baselines sampler. Validity comes from
// the simulator's validate_design export, never re-implemented here.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sim = require('../../../crates/sim-wasm/pkg/sim_wasm.js');

export function simVersion() {
  return sim.sim_version();
}

export function validate(design, ruleset) {
  const envelope = JSON.parse(sim.validate_design(JSON.stringify(design), JSON.stringify(ruleset)));
  if (!envelope.ok) throw new Error(`${envelope.error.code}: ${envelope.error.message}`);
  return envelope.value;
}

/** mulberry32: the same sequence on every machine. */
export class Rng {
  constructor(seed) {
    this.state = seed >>> 0;
  }
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(lo, hi) {
    return lo + (hi - lo) * this.next();
  }
  int(lo, hi) {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  pick(items) {
    return items[Math.floor(this.next() * items.length)];
  }
}

const round = (x, digits) => Number(x.toFixed(digits));

/** km/h at the redline. */
export function redlineKph(ruleset, engineTier, overallRatio) {
  const engine = ruleset.components.engines.find((e) => e.tier === engineTier);
  const wheel = ruleset.components.chassis.wheel_radius_m;
  return (((engine.redline_rpm * 2 * Math.PI) / 60) * wheel * 3.6) / overallRatio;
}

/**
 * One draw, valid or not, uniform in every legal range. gearing "sensible": top gear reaches
 * 150 to 320 km/h at the redline, first is 1.8 to 3.2 times shorter, spaced geometrically.
 */
export function drawDesign(rng, ruleset, gearing = 'uniform') {
  const L = ruleset.limits;
  const tier = rng.int(L.engine_tier[0], L.engine_tier[1]);
  const count = rng.int(L.gear_count[0], L.gear_count[1]);
  let ratios;
  let finalDrive;
  if (gearing === 'uniform') {
    ratios = Array.from({ length: count }, () => rng.range(L.gear_ratio[0], L.gear_ratio[1]));
    ratios.sort((a, b) => b - a);
    finalDrive = rng.range(L.final_drive[0], L.final_drive[1]);
  } else {
    const topKph = rng.range(150, 320);
    const topOverall = redlineKph(ruleset, tier, 1) / topKph;
    const spread = count === 1 ? 1 : rng.range(1.8, 3.2);
    // A final drive that keeps every ratio inside the legal range, when one exists.
    const fdLo = Math.max(L.final_drive[0], (topOverall * spread) / L.gear_ratio[1]);
    const fdHi = Math.min(L.final_drive[1], topOverall / L.gear_ratio[0]);
    finalDrive =
      fdLo <= fdHi ? rng.range(fdLo, fdHi) : rng.range(L.final_drive[0], L.final_drive[1]);
    ratios = Array.from({ length: count }, (_, i) => {
      const step = count === 1 ? 0 : (count - 1 - i) / (count - 1);
      return (topOverall * spread ** step) / finalDrive;
    });
  }
  return {
    ruleset: ruleset.id,
    chassis: {
      wheelbase_m: round(rng.range(...L.wheelbase_m), 3),
      track_width_m: round(rng.range(...L.track_width_m), 3),
      weight_dist_front_pct: round(rng.range(...L.weight_dist_front_pct), 1),
      roll_stiffness_front_pct: round(rng.range(...L.roll_stiffness_front_pct), 1),
    },
    powertrain: {
      engine_tier: tier,
      drivetrain: rng.pick(Object.keys(ruleset.costs.drivetrain)),
      gear_ratios: ratios.map((r) => round(r, 3)),
      final_drive: round(finalDrive, 3),
    },
    aero: {
      splitter_pct: round(rng.range(...L.splitter_pct), 1),
      rear_wing_pct: round(rng.range(...L.rear_wing_pct), 1),
    },
    tires: {
      compound: rng.pick(Object.keys(ruleset.costs.tire_compound)),
      width: rng.pick(Object.keys(ruleset.costs.tire_width)),
    },
    brakes: {
      size_tier: rng.int(L.brake_tier[0], L.brake_tier[1]),
      bias_front_pct: round(rng.range(...L.brake_bias_front_pct), 1),
    },
  };
}

/** Redraws until the validator accepts. `minCost` keeps cars that spend at least that many points. */
export function randomDesigns(seed, count, ruleset, { gearing = 'uniform', minCost = 0 } = {}) {
  const rng = new Rng(seed);
  const designs = [];
  let refused = 0;
  while (designs.length < count) {
    const design = drawDesign(rng, ruleset, gearing);
    const result = validate(design, ruleset);
    if (result.valid && result.cost.total >= minCost) {
      designs.push(design);
    } else {
      refused += 1;
      if (refused > 2000 * count)
        throw new Error('random designs: the validator refuses nearly every draw');
    }
  }
  return { designs, refused };
}
