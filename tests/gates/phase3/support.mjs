// Balance rules and helpers. packages/baselines/data/balance.json is a claim to check, never a result.
import { createHash } from 'node:crypto';
import { readJson, publicTracks } from '../support/wasm-pool.mjs';
import { validate } from '../support/designs.mjs';

export const ruleset = readJson('rules/gt3-v1.json');
export const schemaReference = readJson('schemas/examples/design.reference.json');
export const BALANCE_PATH = 'packages/baselines/data/balance.json';
export const REPORT_PATH = 'artifacts/balance-report.md';
export const loadBalance = () => readJson(BALANCE_PATH);
const limits = ruleset.limits;

// The balance data's protocol: 3 laps from a standing start, one seed, and a DNF scored as the
// 300 s per lap time limit so it ranks behind every finisher (schemas/SIM_API.md).
export const SCORE_LAPS = 3;
export const SCORE_SEED = 20261123;
export const DNF_SCORE_S = 300 * SCORE_LAPS;
export const HELD_OUT_SEEDS = [271828, 314159, 141421, 173205, 223606];

export const MIN_DIFFERING_PARAMETERS = 3;
export const ALIVE_PCT = 0.5;
export const MIN_RANDOM_SPREAD_PCT = 8;
export const MAX_REFERENCE_GAP_PCT = 5;
/** "Differ" and "at a bound" for a continuous number: 5% of its legal range. */
export const RANGE_FRACTION = 0.05;

/** SHA-256 of the JSON with keys sorted at every level (the report's "content hash"). */
export function contentHash(value) {
  const sort = (v) =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sort(v[k])]),
          )
        : v;
  return createHash('sha256')
    .update(JSON.stringify(sort(value)), 'utf8')
    .digest('hex');
}

/** Three public tracks then five generated ones, in the data's order. */
export async function protocolTracks(pool) {
  const generated = await Promise.all(HELD_OUT_SEEDS.map((s) => pool.value('generate_track', s)));
  return [...publicTracks(), ...generated];
}

export async function score(pool, design, track, laps = SCORE_LAPS) {
  const { telemetry: t } = await pool.value('run_time_trial', {
    design,
    ruleset,
    track,
    laps,
    seed: SCORE_SEED,
    record_replay: false,
  });
  const finished = t.status === 'finished';
  return {
    scored_s: finished ? t.total_time_s : 300 * laps,
    status: t.status,
    total_time_s: t.total_time_s,
    penalty_s: t.penalty_s ?? 0,
    best_lap_s: t.best_lap_s,
    theoretical_lap_s: t.theoretical_lap_s,
    top_speed_kph: t.top_speed_kph,
    lap_times_s: t.laps.map((l) => l.time_s),
    lap_penalties_s: t.laps.map((l) => l.penalty_s ?? 0),
    peak: t.peak,
    // Grass drag is not tire grip, so these runs skip the grip checks.
    excursions: t.incidents.filter((i) => ['off_track', 'track_limits', 'spin'].includes(i.type))
      .length,
  };
}

// The thirteen performance parameters. Cosmetics have no tradeoff.

const overall = (d) => d.powertrain.gear_ratios.map((g) => g * d.powertrain.final_drive);
const continuous = (name, limit, get, set) => ({ name, kind: 'continuous', limit, get, set });
const ordered = (name, scale, get, set) => ({ name, kind: 'ordered', scale, get, set });

export const PARAMETERS = [
  continuous(
    'wheelbase',
    limits.wheelbase_m,
    (d) => d.chassis.wheelbase_m,
    (d, v) => (d.chassis.wheelbase_m = v),
  ),
  continuous(
    'track_width',
    limits.track_width_m,
    (d) => d.chassis.track_width_m,
    (d, v) => (d.chassis.track_width_m = v),
  ),
  continuous(
    'weight_distribution',
    limits.weight_dist_front_pct,
    (d) => d.chassis.weight_dist_front_pct,
    (d, v) => (d.chassis.weight_dist_front_pct = v),
  ),
  continuous(
    'roll_stiffness',
    limits.roll_stiffness_front_pct,
    (d) => d.chassis.roll_stiffness_front_pct,
    (d, v) => (d.chassis.roll_stiffness_front_pct = v),
  ),
  ordered(
    'engine_tier',
    [1, 2, 3, 4, 5],
    (d) => d.powertrain.engine_tier,
    (d, v) => (d.powertrain.engine_tier = v),
  ),
  {
    name: 'drivetrain',
    kind: 'choice',
    scale: ['FWD', 'RWD', 'AWD'],
    get: (d) => d.powertrain.drivetrain,
    set: (d, v) => (d.powertrain.drivetrain = v),
  },
  {
    name: 'gearing',
    kind: 'gearing',
    get: (d) =>
      `${overall(d).length} gears, overall ${overall(d)
        .map((g) => g.toFixed(2))
        .join('/')}`,
  },
  continuous(
    'splitter',
    limits.splitter_pct,
    (d) => d.aero.splitter_pct,
    (d, v) => (d.aero.splitter_pct = v),
  ),
  continuous(
    'rear_wing',
    limits.rear_wing_pct,
    (d) => d.aero.rear_wing_pct,
    (d, v) => (d.aero.rear_wing_pct = v),
  ),
  ordered(
    'tire_compound',
    ['soft', 'medium', 'hard'],
    (d) => d.tires.compound,
    (d, v) => (d.tires.compound = v),
  ),
  ordered(
    'tire_width',
    ['narrow', 'standard', 'wide'],
    (d) => d.tires.width,
    (d, v) => (d.tires.width = v),
  ),
  ordered(
    'brake_tier',
    [1, 2, 3],
    (d) => d.brakes.size_tier,
    (d, v) => (d.brakes.size_tier = v),
  ),
  continuous(
    'brake_bias',
    limits.brake_bias_front_pct,
    (d) => d.brakes.bias_front_pct,
    (d, v) => (d.brakes.bias_front_pct = v),
  ),
];

// Continuous: more than 5% of the legal range apart. Gearing: a different gear count, or the
// first or top overall ratio more than 5% apart.
export function differs(p, a, b) {
  if (p.kind === 'continuous') {
    return Math.abs(p.get(a) - p.get(b)) > RANGE_FRACTION * (p.limit[1] - p.limit[0]);
  }
  if (p.kind === 'gearing') {
    const [x, y] = [overall(a), overall(b)];
    const far = (u, v) => Math.abs(Math.log(u / v)) > Math.log(1 + RANGE_FRACTION);
    return x.length !== y.length || far(x[0], y[0]) || far(x.at(-1), y.at(-1));
  }
  return p.get(a) !== p.get(b);
}

// 'min', 'max' or null. Continuous: within 5% of the range of a limit. Scales: the first or last
// step. Gearing: gear count at a limit, or final drive within 5% of a limit. Drivetrain has no
// order, so no bound.
export function boundOf(p, d) {
  if (p.kind === 'continuous') {
    const span = p.limit[1] - p.limit[0];
    if (p.get(d) - p.limit[0] <= RANGE_FRACTION * span) return 'min';
    if (p.limit[1] - p.get(d) <= RANGE_FRACTION * span) return 'max';
    return null;
  }
  if (p.kind === 'ordered') {
    if (p.get(d) === p.scale[0]) return 'min';
    if (p.get(d) === p.scale.at(-1)) return 'max';
    return null;
  }
  if (p.kind === 'gearing') {
    const n = d.powertrain.gear_ratios.length;
    const fd = d.powertrain.final_drive;
    const span = limits.final_drive[1] - limits.final_drive[0];
    if (n === limits.gear_count[0]) return 'min gears';
    if (n === limits.gear_count[1]) return 'max gears';
    if (fd - limits.final_drive[0] <= RANGE_FRACTION * span) return 'min final drive';
    if (limits.final_drive[1] - fd <= RANGE_FRACTION * span) return 'max final drive';
    return null;
  }
  return null;
}

const r3 = (x) => Number(x.toFixed(3));

// One parameter at a time from a base car. Gear count sweeps keep the base's first and top
// overall ratios and space the rest geometrically. Illegal points are left out and counted.
export function sweepsOf(base) {
  const out = [];
  const add = (parameter, name, entries) => {
    const points = [];
    let refused = 0;
    for (const [label, design] of entries) {
      if (validate(design, ruleset).valid) points.push({ label, design });
      else refused += 1;
    }
    out.push({ parameter, name, points, refused });
  };
  const variant = (fn) => {
    const d = structuredClone(base);
    fn(d);
    return d;
  };
  for (const p of PARAMETERS) {
    if (p.kind === 'continuous') {
      const values = Array.from({ length: 11 }, (_, i) =>
        r3(p.limit[0] + ((p.limit[1] - p.limit[0]) * i) / 10),
      );
      add(
        p.name,
        p.name,
        values.map((v) => [String(v), variant((d) => p.set(d, v))]),
      );
    } else if (p.kind === 'gearing') {
      const fds = Array.from({ length: 11 }, (_, i) =>
        r3(limits.final_drive[0] + ((limits.final_drive[1] - limits.final_drive[0]) * i) / 10),
      );
      add(
        'gearing',
        'gearing: final drive',
        fds.map((v) => [String(v), variant((d) => (d.powertrain.final_drive = v))]),
      );
      const ratios = base.powertrain.gear_ratios;
      const [first, top] = [ratios[0], ratios.at(-1)];
      const counts = [];
      for (let n = limits.gear_count[0]; n <= limits.gear_count[1]; n++) {
        const gears =
          n === 1
            ? [Math.sqrt(first * top)]
            : Array.from({ length: n }, (_, i) => first * (top / first) ** (i / (n - 1)));
        counts.push([`${n} gears`, variant((d) => (d.powertrain.gear_ratios = gears.map(r3)))]);
      }
      add('gearing', 'gearing: gear count', counts);
    } else {
      add(
        p.name,
        p.name,
        p.scale.map((v) => [String(v), variant((d) => p.set(d, v))]),
      );
    }
  }
  return out;
}

/** Change per row and track is (slowest - fastest) / fastest. */
export async function runSweeps(pool, base, tracks) {
  const rows = sweepsOf(base);
  return Promise.all(
    rows.map(async (row) => {
      const perTrack = await Promise.all(
        tracks.map(async (track) => {
          const scores = await Promise.all(row.points.map((pt) => score(pool, pt.design, track)));
          const times = scores.map((s) => s.scored_s);
          const fastest = Math.min(...times);
          return {
            track_id: track.id,
            times,
            dnf: scores.filter((s) => s.status !== 'finished').length,
            change_pct: (100 * (Math.max(...times) - fastest)) / fastest,
            best: row.points[times.indexOf(fastest)].label,
          };
        }),
      );
      return {
        parameter: row.parameter,
        name: row.name,
        labels: row.points.map((p) => p.label),
        refused: row.refused,
        tracks: perTrack,
        largest_pct: Math.max(...perTrack.map((t) => t.change_pct)),
      };
    }),
  );
}

export function aliveness(sweepRows) {
  return PARAMETERS.map((p) => {
    const rows = sweepRows.filter((r) => r.parameter === p.name);
    const largest = Math.max(...rows.map((r) => r.largest_pct));
    return { parameter: p.name, largest_pct: largest, alive: largest >= ALIVE_PCT };
  });
}

/**
 * Upper bound on tire force in g (crates/sim-core/PHYSICS.md: mu = mu_peak * mu_scale *
 * max(floor, 1 - k * (Fz - nominal)), capacity mu * Fz per wheel). Capacity is concave in load,
 * so an even split of weight plus downforce at top speed is the most any load transfer allows.
 * Braking may add `drag_g`.
 */
export function gripLimitG(design) {
  const v = validate(design, ruleset);
  const c = ruleset.components;
  const width = c.tire_widths[design.tires.width];
  const mu0 = c.tire_compounds[design.tires.compound].mu_peak * width.mu_scale;
  const k = width.load_sensitivity / 1000;
  const g = c.environment.gravity_ms2;
  const rho = c.environment.air_density_kgm3;
  const weight = v.mass_kg * g;
  const top = dragLimitedKph(design) / 3.6;
  let grip = 0;
  for (let speed = 0; speed <= top + 0.25; speed += 0.25) {
    const fz = (weight + 0.5 * rho * v.derived.downforce_area_m2 * speed * speed) / 4;
    const capacity =
      4 * mu0 * Math.max(c.tire_model.load_factor_floor, 1 - k * (fz - width.nominal_load_n)) * fz;
    grip = Math.max(grip, capacity / weight);
  }
  return { grip_g: grip, drag_g: (0.5 * rho * v.derived.drag_area_m2 * top * top) / weight };
}

/** Drag-limited top speed in km/h, ignoring rolling resistance, so an upper bound. */
export function dragLimitedKph(design) {
  const v = validate(design, ruleset);
  const efficiency = ruleset.components.drivetrains[design.powertrain.drivetrain].efficiency;
  const rho = ruleset.components.environment.air_density_kgm3;
  const power = v.derived.peak_power_kw * 1000 * efficiency;
  return 3.6 * Math.cbrt((2 * power) / (rho * v.derived.drag_area_m2));
}
