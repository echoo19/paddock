/**
 * Design validation and the toy car model. Everything numeric is read from the
 * ruleset (limits, costs, components); allowed keys and cosmetic rules are read
 * from the embedded design schema.
 */
import { designSchema } from '../generated/schemas.js';
import type { Design, Ruleset, ValidationResult } from '../generated/types.js';
import type { CostLine, DesignError, DesignErrorCode } from '../types.js';
import { isRecord, round } from './util.js';

type Limits = Ruleset['limits'];
type Range = [number, number];

// ---------------------------------------------------------------------------
// Reading the design schema

interface SchemaNode {
  properties?: Record<string, SchemaNode>;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  $ref?: string;
}

const designRoot = designSchema as unknown as SchemaNode & { $defs: Record<string, SchemaNode> };

function schemaAt(...path: string[]): SchemaNode {
  let node: SchemaNode = designRoot;
  for (const p of path) {
    const next = node.properties?.[p];
    if (!next) throw new Error(`design schema has no /${path.join('/')}`);
    node = next;
  }
  if (node.$ref?.startsWith('#/$defs/')) {
    const def = designRoot.$defs[node.$ref.slice('#/$defs/'.length)];
    if (def) return def;
  }
  return node;
}

function allowedKeys(...path: string[]): string[] {
  return Object.keys(schemaAt(...path).properties ?? {});
}

// ---------------------------------------------------------------------------
// Validation

class Checker {
  readonly errors: DesignError[] = [];

  add(field: string, code: DesignErrorCode, message: string): void {
    this.errors.push({ field, code, message });
  }

  /** Returns the object at `obj[key]`, or undefined after recording why not. */
  object(
    obj: Record<string, unknown>,
    key: string,
    field: string,
    required: boolean,
  ): Record<string, unknown> | undefined {
    const v = obj[key];
    if (v === undefined) {
      if (required) this.add(field, 'missing', `${key} is required.`);
      return undefined;
    }
    if (!isRecord(v)) {
      this.add(field, 'wrong_type', `${key} must be an object.`);
      return undefined;
    }
    return v;
  }

  unknownKeys(obj: Record<string, unknown>, allowed: string[], base: string): void {
    for (const k of Object.keys(obj)) {
      if (!allowed.includes(k)) {
        this.add(
          `${base}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`,
          'unknown_field',
          `Unknown field "${k}". Allowed here: ${allowed.join(', ')}.`,
        );
      }
    }
  }

  /** A number inside `range`. Returns the value only if it is fully valid. */
  number(
    obj: Record<string, unknown>,
    key: string,
    field: string,
    range: Range,
    opts: { integer?: boolean; unit?: string } = {},
  ): number | undefined {
    const v = obj[key];
    if (v === undefined) {
      this.add(field, 'missing', `${key} is required.`);
      return undefined;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      this.add(field, 'wrong_type', `${key} must be a finite number, got ${JSON.stringify(v)}.`);
      return undefined;
    }
    if (opts.integer && !Number.isInteger(v)) {
      this.add(field, 'wrong_type', `${key} must be an integer, got ${v}.`);
      return undefined;
    }
    const [lo, hi] = range;
    if (v < lo || v > hi) {
      const unit = opts.unit ? ` ${opts.unit}` : '';
      this.add(field, 'out_of_range', `${key} must be between ${lo} and ${hi}${unit}, got ${v}.`);
      return undefined;
    }
    return v;
  }

  choice(
    obj: Record<string, unknown>,
    key: string,
    field: string,
    allowed: readonly string[],
  ): string | undefined {
    const v = obj[key];
    if (v === undefined) {
      this.add(field, 'missing', `${key} is required.`);
      return undefined;
    }
    if (typeof v !== 'string') {
      this.add(field, 'wrong_type', `${key} must be a string, got ${JSON.stringify(v)}.`);
      return undefined;
    }
    if (!allowed.includes(v)) {
      this.add(field, 'not_allowed', `${key} must be one of ${allowed.join(', ')}, got "${v}".`);
      return undefined;
    }
    return v;
  }
}

function range(limits: Limits, key: keyof Limits): Range {
  return limits[key];
}

/** The parts of a design needed to cost it and build the car model. */
interface Parsed {
  wheelbase?: number;
  trackWidth?: number;
  weightFront?: number;
  rollFront?: number;
  engineTier?: number;
  drivetrain?: string;
  gears?: number[];
  finalDrive?: number;
  frontWing?: number;
  rearWing?: number;
  compound?: string;
  tireWidth?: string;
  brakeTier?: number;
  brakeBias?: number;
}

function checkDesign(design: unknown, ruleset: Ruleset, c: Checker): Parsed {
  const p: Parsed = {};
  if (!isRecord(design)) {
    c.add('', 'wrong_type', `The design must be a JSON object, got ${JSON.stringify(design)}.`);
    return p;
  }
  const L = ruleset.limits;
  c.unknownKeys(design, allowedKeys(), '');

  const rs = design.ruleset;
  if (rs === undefined) c.add('/ruleset', 'missing', `ruleset is required ("${ruleset.id}").`);
  else if (typeof rs !== 'string')
    c.add('/ruleset', 'wrong_type', `ruleset must be a string, got ${JSON.stringify(rs)}.`);
  else if (rs !== ruleset.id)
    c.add(
      '/ruleset',
      'wrong_ruleset',
      `This design targets "${rs}", but the ruleset is "${ruleset.id}".`,
    );

  const chassis = c.object(design, 'chassis', '/chassis', true);
  if (chassis) {
    c.unknownKeys(chassis, allowedKeys('chassis'), '/chassis');
    p.wheelbase = c.number(
      chassis,
      'wheelbase_m',
      '/chassis/wheelbase_m',
      range(L, 'wheelbase_m'),
      { unit: 'm' },
    );
    p.trackWidth = c.number(
      chassis,
      'track_width_m',
      '/chassis/track_width_m',
      range(L, 'track_width_m'),
      { unit: 'm' },
    );
    p.weightFront = c.number(
      chassis,
      'weight_dist_front_pct',
      '/chassis/weight_dist_front_pct',
      range(L, 'weight_dist_front_pct'),
      { unit: '%' },
    );
    p.rollFront = c.number(
      chassis,
      'roll_stiffness_front_pct',
      '/chassis/roll_stiffness_front_pct',
      range(L, 'roll_stiffness_front_pct'),
      { unit: '%' },
    );
  }

  const pt = c.object(design, 'powertrain', '/powertrain', true);
  if (pt) {
    c.unknownKeys(pt, allowedKeys('powertrain'), '/powertrain');
    p.engineTier = c.number(pt, 'engine_tier', '/powertrain/engine_tier', range(L, 'engine_tier'), {
      integer: true,
    });
    if (p.engineTier !== undefined && !ruleset.components.engines[p.engineTier - 1]) {
      c.add(
        '/powertrain/engine_tier',
        'out_of_range',
        `No engine tier ${p.engineTier} in ruleset ${ruleset.id}.`,
      );
      p.engineTier = undefined;
    }
    p.drivetrain = c.choice(
      pt,
      'drivetrain',
      '/powertrain/drivetrain',
      Object.keys(ruleset.costs.drivetrain),
    );
    p.finalDrive = c.number(pt, 'final_drive', '/powertrain/final_drive', range(L, 'final_drive'));
    p.gears = checkGears(pt.gear_ratios, L, c);
  }

  const aero = c.object(design, 'aero', '/aero', true);
  if (aero) {
    c.unknownKeys(aero, allowedKeys('aero'), '/aero');
    p.frontWing = c.number(
      aero,
      'front_wing_pct',
      '/aero/front_wing_pct',
      range(L, 'front_wing_pct'),
      { unit: '%' },
    );
    p.rearWing = c.number(aero, 'rear_wing_pct', '/aero/rear_wing_pct', range(L, 'rear_wing_pct'), {
      unit: '%',
    });
  }

  const tires = c.object(design, 'tires', '/tires', true);
  if (tires) {
    c.unknownKeys(tires, allowedKeys('tires'), '/tires');
    p.compound = c.choice(
      tires,
      'compound',
      '/tires/compound',
      Object.keys(ruleset.costs.tire_compound),
    );
    p.tireWidth = c.choice(tires, 'width', '/tires/width', Object.keys(ruleset.costs.tire_width));
  }

  const brakes = c.object(design, 'brakes', '/brakes', true);
  if (brakes) {
    c.unknownKeys(brakes, allowedKeys('brakes'), '/brakes');
    p.brakeTier = c.number(brakes, 'size_tier', '/brakes/size_tier', range(L, 'brake_tier'), {
      integer: true,
    });
    if (p.brakeTier !== undefined && !ruleset.components.brakes[p.brakeTier - 1]) {
      c.add(
        '/brakes/size_tier',
        'out_of_range',
        `No brake tier ${p.brakeTier} in ruleset ${ruleset.id}.`,
      );
      p.brakeTier = undefined;
    }
    p.brakeBias = c.number(
      brakes,
      'bias_front_pct',
      '/brakes/bias_front_pct',
      range(L, 'brake_bias_front_pct'),
      { unit: '%' },
    );
  }

  const cosmetic = c.object(design, 'cosmetic', '/cosmetic', false);
  if (cosmetic) checkCosmetic(cosmetic, c);
  return p;
}

function checkGears(value: unknown, L: Limits, c: Checker): number[] | undefined {
  const field = '/powertrain/gear_ratios';
  if (value === undefined) {
    c.add(field, 'missing', 'gear_ratios is required.');
    return undefined;
  }
  if (!Array.isArray(value)) {
    c.add(field, 'wrong_type', 'gear_ratios must be an array of numbers, first gear first.');
    return undefined;
  }
  const [minCount, maxCount] = L.gear_count;
  let ok = true;
  if (value.length < minCount || value.length > maxCount) {
    c.add(
      field,
      'out_of_range',
      `gear_ratios must have ${minCount} to ${maxCount} gears, got ${value.length}.`,
    );
    ok = false;
  }
  const [lo, hi] = L.gear_ratio;
  const ratios: number[] = [];
  value.forEach((g: unknown, i) => {
    const f = `${field}/${i}`;
    if (typeof g !== 'number' || !Number.isFinite(g)) {
      c.add(f, 'wrong_type', `gear ${i + 1} must be a finite number, got ${JSON.stringify(g)}.`);
      ok = false;
      return;
    }
    if (g < lo || g > hi) {
      c.add(f, 'out_of_range', `gear ${i + 1} ratio must be between ${lo} and ${hi}, got ${g}.`);
      ok = false;
    }
    const prev = ratios[i - 1];
    if (prev !== undefined && !(g < prev)) {
      c.add(
        f,
        'gear_order',
        `gear_ratios must be strictly descending: gear ${i + 1} (${g}) is not lower than gear ${i} (${prev}).`,
      );
      ok = false;
    }
    ratios.push(g);
  });
  return ok ? ratios : undefined;
}

function checkCosmetic(cosmetic: Record<string, unknown>, c: Checker): void {
  c.unknownKeys(cosmetic, allowedKeys('cosmetic'), '/cosmetic');
  for (const [key, value] of Object.entries(cosmetic)) {
    const field = `/cosmetic/${key}`;
    if (!allowedKeys('cosmetic').includes(key)) continue;
    const rule = schemaAt('cosmetic', key);
    if (rule.enum) {
      c.choice(cosmetic, key, field, rule.enum);
    } else if (rule.pattern !== undefined || rule.minLength !== undefined) {
      if (typeof value !== 'string') {
        c.add(field, 'wrong_type', `${key} must be a string, got ${JSON.stringify(value)}.`);
      } else if (rule.pattern !== undefined && !new RegExp(rule.pattern).test(value)) {
        c.add(field, 'not_allowed', `${key} must be a hex color like #22d3ee, got "${value}".`);
      } else if (
        (rule.minLength !== undefined && value.length < rule.minLength) ||
        (rule.maxLength !== undefined && value.length > rule.maxLength)
      ) {
        c.add(
          field,
          'out_of_range',
          `${key} must be ${rule.minLength ?? 0} to ${rule.maxLength ?? '∞'} characters long.`,
        );
      }
    } else if (rule.minimum !== undefined && rule.maximum !== undefined) {
      c.number(cosmetic, key, field, [rule.minimum, rule.maximum], { integer: true });
    }
  }
}

// ---------------------------------------------------------------------------
// Cost and mass

function costLines(p: Parsed, ruleset: Ruleset): CostLine[] {
  const k = ruleset.costs;
  const lines: CostLine[] = [];
  const add = (item: string, choice: string, points: number | undefined): void => {
    if (points !== undefined) lines.push({ item, choice, points: round(points, 4) });
  };
  if (p.engineTier !== undefined)
    add('engine_tier', String(p.engineTier), k.engine_tier[p.engineTier - 1]);
  if (p.drivetrain !== undefined)
    add(
      'drivetrain',
      p.drivetrain,
      k.drivetrain[p.drivetrain as Design['powertrain']['drivetrain']],
    );
  if (p.compound !== undefined)
    add('tire_compound', p.compound, k.tire_compound[p.compound as Design['tires']['compound']]);
  if (p.tireWidth !== undefined)
    add('tire_width', p.tireWidth, k.tire_width[p.tireWidth as Design['tires']['width']]);
  if (p.brakeTier !== undefined)
    add('brake_tier', String(p.brakeTier), k.brake_tier[p.brakeTier - 1]);
  if (p.frontWing !== undefined)
    add('front_wing', String(p.frontWing), p.frontWing * k.front_wing_per_pct);
  if (p.rearWing !== undefined)
    add('rear_wing', String(p.rearWing), p.rearWing * k.rear_wing_per_pct);
  return lines;
}

function massOf(p: Parsed, ruleset: Ruleset): number | undefined {
  const { wheelbase, trackWidth, engineTier, drivetrain, tireWidth, brakeTier, gears } = p;
  if (
    gears === undefined ||
    wheelbase === undefined ||
    trackWidth === undefined ||
    engineTier === undefined ||
    drivetrain === undefined ||
    tireWidth === undefined ||
    brakeTier === undefined
  )
    return undefined;
  const c = ruleset.components;
  const engine = c.engines[engineTier - 1];
  const brake = c.brakes[brakeTier - 1];
  if (!engine || !brake) return undefined;
  return (
    c.chassis.base_mass_kg +
    wheelbase * c.chassis.mass_per_m_wheelbase_kg +
    trackWidth * c.chassis.mass_per_m_track_width_kg +
    engine.mass_kg +
    c.drivetrains[drivetrain as Design['powertrain']['drivetrain']].mass_kg +
    c.tire_widths[tireWidth as Design['tires']['width']].mass_kg +
    brake.mass_kg +
    gears.length * c.gearbox.mass_per_gear_kg
  );
}

export function validateDesignStub(design: unknown, ruleset: Ruleset): ValidationResult {
  const c = new Checker();
  const p = checkDesign(design, ruleset, c);
  const structural = c.errors.length === 0;

  const breakdown = costLines(p, ruleset);
  const total = round(
    breakdown.reduce((sum, l) => sum + l.points, 0),
    4,
  );
  const cap = ruleset.budget_cap;
  if (total > cap) {
    const largest = [...breakdown]
      .sort((a, b) => b.points - a.points)
      .slice(0, 2)
      .map((l) => `${l.item} ${l.points}`)
      .join(', ');
    c.add(
      '',
      'over_budget',
      `Design costs ${total} points, ${round(total - cap, 4)} over the ${cap} point cap. Largest lines: ${largest}.`,
    );
  }

  const mass = massOf(p, ruleset);
  if (mass !== undefined && mass < ruleset.min_mass_kg) {
    c.add(
      '',
      'under_min_mass',
      `Car mass is ${round(mass, 2)} kg, ${round(ruleset.min_mass_kg - mass, 2)} kg under the ${ruleset.min_mass_kg} kg minimum. Add mass with a longer wheelbase, wider track, or heavier components.`,
    );
  }

  const result: ValidationResult = {
    valid: c.errors.length === 0,
    errors: c.errors,
    cost: { total, cap, remaining: round(cap - total, 4), breakdown },
  };
  if (mass !== undefined) result.mass_kg = round(mass, 3);
  result.min_mass_kg = ruleset.min_mass_kg;
  if (structural) {
    const car = buildCarModel(design as Design, ruleset);
    result.derived = {
      peak_power_kw: round(car.peakPowerW / 1000, 1),
      power_to_weight_kw_per_tonne: round(car.peakPowerW / car.mass, 1),
      drag_area_m2: round(car.cdA, 4),
      downforce_area_m2: round(car.clA, 4),
      aero_balance_front_pct: round(car.aeroBalanceFrontPct, 1),
      theoretical_top_speed_kph: round(car.topSpeed() * 3.6, 1),
    };
  }
  return result;
}

// ---------------------------------------------------------------------------
// Toy car model
//
// Not physically right, only plausible and monotone: more engine tier means more
// thrust, more wing means more downforce and more drag, mass divides every
// force, and softer or wider tires have a higher friction coefficient, all with
// the numbers taken from the ruleset.

const ROLLING_COEF = 0.012;

export interface CarModel {
  mass: number;
  g: number;
  cdA: number;
  clA: number;
  aeroBalanceFrontPct: number;
  peakPowerW: number;
  wheelbase: number;
  gearCount: number;
  wearRate: number;
  /** Seconds without drive during each gear change. */
  shiftTime: number;
  frontWeight: number;
  /** Fraction of driven load: 1 for all-wheel drive. */
  drivenFrac: number;
  frontDriveFrac: number;
  brakeFrontFrac: number;
  maxBrakeForce: number;
  /** Friction coefficient at speed v (m/s) and mean tire wear (0-1). */
  mu(v: number, wear: number): number;
  /** Engine thrust at the wheels and the gear that gives it. */
  thrust(v: number): { force: number; gear: number };
  drag(v: number): number;
  downforce(v: number): number;
  /** Drag plus rolling resistance (N). */
  resist(v: number): number;
  /** Max forward acceleration (m/s^2) on a path of curvature kappa. */
  accel(v: number, kappa: number, wear: number): number;
  /** Max deceleration (positive m/s^2) on a path of curvature kappa. */
  decel(v: number, kappa: number, wear: number): number;
  /** Highest speed with lateral grip for |kappa|. */
  cornerSpeed(kappa: number, wear: number): number;
  /** Drag- and gearing-limited top speed (m/s). */
  topSpeed(): number;
}

function interpTorque(curve: number[][], rpm: number): number {
  const first = curve[0];
  const last = curve[curve.length - 1];
  if (!first || !last) return 0;
  if (rpm <= (first[0] ?? 0)) return first[1] ?? 0;
  if (rpm >= (last[0] ?? 0)) return last[1] ?? 0;
  for (let i = 1; i < curve.length; i++) {
    const a = curve[i - 1];
    const b = curve[i];
    if (!a || !b) continue;
    const [r0 = 0, t0 = 0] = a;
    const [r1 = 0, t1 = 0] = b;
    if (rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
  }
  return last[1] ?? 0;
}

export function buildCarModel(design: Design, ruleset: Ruleset): CarModel {
  const comp = ruleset.components;
  const g = comp.environment.gravity_ms2;
  const rho = comp.environment.air_density_kgm3;
  const engine = comp.engines[design.powertrain.engine_tier - 1];
  const brake = comp.brakes[design.brakes.size_tier - 1];
  if (!engine || !brake) throw new Error('design must be validated before building a car model');
  const drivetrain = comp.drivetrains[design.powertrain.drivetrain];
  const compound = comp.tire_compounds[design.tires.compound];
  const width = comp.tire_widths[design.tires.width];
  const aero = comp.aero;
  const ch = design.chassis;

  const mass =
    comp.chassis.base_mass_kg +
    ch.wheelbase_m * comp.chassis.mass_per_m_wheelbase_kg +
    ch.track_width_m * comp.chassis.mass_per_m_track_width_kg +
    engine.mass_kg +
    drivetrain.mass_kg +
    width.mass_kg +
    brake.mass_kg +
    design.powertrain.gear_ratios.length * comp.gearbox.mass_per_gear_kg;

  const fw = design.aero.front_wing_pct / 100;
  const rw = design.aero.rear_wing_pct / 100;
  const cdA =
    aero.body_cd_a +
    Math.max(0, ch.track_width_m - ruleset.limits.track_width_m[0]) *
      aero.body_cd_a_per_m_track_width +
    fw * aero.front_wing_cd_a_max +
    rw * aero.rear_wing_cd_a_max +
    width.cd_a;
  const clFront = aero.body_cl_a * (aero.body_cop_front_pct / 100) + fw * aero.front_wing_cl_a_max;
  const clA = aero.body_cl_a + fw * aero.front_wing_cl_a_max + rw * aero.rear_wing_cl_a_max;
  const aeroBalanceFrontPct = clA > 0 ? (100 * clFront) / clA : aero.body_cop_front_pct;

  // Small chassis effects: a balanced car and a wider track grip a little more.
  const chassisFactor =
    1 -
    0.0012 * Math.abs(ch.weight_dist_front_pct - 46) -
    0.0008 * Math.abs(ch.roll_stiffness_front_pct - 50) -
    0.02 * Math.abs(ch.wheelbase_m - 2.7) +
    0.03 * (ch.track_width_m - ruleset.limits.track_width_m[0]);
  const muBase = compound.mu_peak * width.mu_scale * chassisFactor;

  const frontWeight = ch.weight_dist_front_pct / 100;
  const frontDriveFrac = drivetrain.front_torque_pct / 100;
  const drivenFrac =
    frontDriveFrac >= 0.999
      ? frontWeight - 0.05
      : frontDriveFrac <= 0.001
        ? 1 - frontWeight + 0.05
        : 0.98;
  const idealBias = Math.min(75, Math.max(50, ch.weight_dist_front_pct + 14));
  const brakeEff = 1 - 0.008 * Math.abs(design.brakes.bias_front_pct - idealBias);

  const gears = design.powertrain.gear_ratios;
  const fd = design.powertrain.final_drive;
  const r = comp.chassis.wheel_radius_m;
  const radPerRpm = (2 * Math.PI) / 60;

  let peakPowerW = 0;
  for (let rpm = engine.idle_rpm; rpm <= engine.redline_rpm; rpm += 10) {
    peakPowerW = Math.max(peakPowerW, interpTorque(engine.torque_curve, rpm) * rpm * radPerRpm);
  }

  const q = (v: number): number => 0.5 * rho * v * v;
  const downforce = (v: number): number => clA * q(v);
  const drag = (v: number): number => cdA * q(v);

  // Load sensitivity per tire: mu falls above nominal_load_n and rises below it.
  const nominalKn = width.nominal_load_n / 1000;
  const mu = (v: number, wear: number): number => {
    const loadKn = (mass * g + downforce(v)) / 4000;
    const loadFactor = Math.min(
      1.3,
      Math.max(0.5, 1 - width.load_sensitivity * (loadKn - nominalKn)),
    );
    const wearLoss = compound.grip_loss_at_full_wear * Math.min(1, Math.max(0, wear));
    return muBase * loadFactor * (1 - wearLoss);
  };

  const thrust = (v: number): { force: number; gear: number } => {
    let best = 0;
    let bestGear = gears.length;
    for (let i = 0; i < gears.length; i++) {
      const ratio = (gears[i] ?? 1) * fd;
      const rpm = (v / r) * ratio * (1 / radPerRpm);
      if (rpm > engine.redline_rpm) continue;
      const torque = interpTorque(engine.torque_curve, Math.max(rpm, engine.idle_rpm));
      const force = (torque * ratio * drivetrain.efficiency) / r;
      if (force > best) {
        best = force;
        bestGear = i + 1;
      }
    }
    return { force: best, gear: bestGear };
  };

  /** Share of tire grip left for longitudinal force after cornering. */
  const longitudinalShare = (v: number, kappa: number, wear: number): number => {
    const grip = mu(v, wear) * (mass * g + downforce(v));
    const lateral = mass * v * v * Math.abs(kappa);
    const ratio = Math.min(1, lateral / grip);
    return Math.sqrt(1 - ratio * ratio);
  };

  const resist = (v: number): number => drag(v) + ROLLING_COEF * (mass * g + downforce(v));

  const accel = (v: number, kappa: number, wear: number): number => {
    const share = longitudinalShare(v, kappa, wear);
    const traction = mu(v, wear) * drivenFrac * (mass * g + downforce(v)) * share;
    const force = Math.min(thrust(v).force, traction);
    return (force - resist(v)) / mass;
  };

  const decel = (v: number, kappa: number, wear: number): number => {
    const share = longitudinalShare(v, kappa, wear);
    const grip = mu(v, wear) * (mass * g + downforce(v)) * share;
    const force = Math.min(brake.max_force_n, grip) * brakeEff;
    return (force + resist(v)) / mass;
  };

  let topSpeedCache: number | undefined;
  const topSpeed = (): number => {
    if (topSpeedCache === undefined) {
      let v = 0;
      while (v < 150 && accel(v, 0, 0) > 0) v += 0.05;
      topSpeedCache = v;
    }
    return topSpeedCache;
  };

  const cornerSpeed = (kappa: number, wear: number): number => {
    const k = Math.abs(kappa);
    const vMax = topSpeed();
    if (k < 1e-9) return vMax;
    const c = (0.5 * rho * clA) / mass;
    let v = Math.sqrt((mu(0, wear) * g) / k);
    for (let i = 0; i < 6; i++) {
      const m = mu(v, wear);
      const denom = k - m * c;
      if (denom <= 0) return vMax;
      v = Math.sqrt((m * g) / denom);
    }
    return Math.min(v, vMax);
  };

  return {
    mass,
    g,
    cdA,
    clA,
    aeroBalanceFrontPct,
    peakPowerW,
    wheelbase: ch.wheelbase_m,
    gearCount: gears.length,
    wearRate: compound.wear_rate,
    shiftTime: comp.gearbox.shift_time_s,
    frontWeight,
    drivenFrac,
    frontDriveFrac,
    brakeFrontFrac: design.brakes.bias_front_pct / 100,
    maxBrakeForce: brake.max_force_n * brakeEff,
    mu,
    thrust,
    drag,
    downforce,
    resist,
    accel,
    decel,
    cornerSpeed,
    topSpeed,
  };
}
