// Racing scenarios. Pace is total_time_s of a clean 10-lap solo trial (seed 1); X is g% faster
// than F when (pace(F) - pace(X)) / pace(F) = g%. Each case detunes the field car F along a
// one-number family until the gap is 2.00%, by bisection on solo runs.
import { randomDesigns } from '../support/designs.mjs';
import { readJson } from '../support/wasm-pool.mjs';

export const RACE_LAPS = 10;
export const FIELD_SIZE = 8;
export const SEEDS = 200;
export const TARGET_GAP_PCT = 2.0;
export const GAP_TOLERANCE_PCT = 0.05;

export const ruleset = readJson('rules/gt3-v1.json');
export const reference = readJson('schemas/examples/design.reference.json');
const limits = ruleset.limits;

export function publicWinner() {
  const design = readJson('packages/baselines/data/balance.json').winners.public.design;
  return { ...design, cosmetic: { ...reference.cosmetic, name: 'Public winner' } };
}

export function baselineDesigns() {
  return ['reference', 'random', 'optimizer-20', 'optimizer-unlimited'].map((name) => ({
    name,
    design: readJson(`packages/baselines/entries/${name}.json`).design,
  }));
}

const edit = (base, fn) => {
  const d = structuredClone(base);
  fn(d);
  return d;
};
const lerp = (a, b, t) => a + (b - a) * t;
const r1 = (x) => Number(x.toFixed(3));

/** Understeer detune: t in 0..1 moves weight to the front limit and roll stiffness to the rear limit. */
function understeer(base, t) {
  return edit(base, (d) => {
    d.chassis.weight_dist_front_pct = r1(
      lerp(base.chassis.weight_dist_front_pct, limits.weight_dist_front_pct[1], t),
    );
    d.chassis.roll_stiffness_front_pct = r1(
      lerp(base.chassis.roll_stiffness_front_pct, limits.roll_stiffness_front_pct[0], t),
    );
  });
}

/** Aero cut: t in 0..1 scales splitter and wing to nothing; t in 1..2 then adds the understeer detune. */
function lowDrag(base, t) {
  const cut = Math.min(t, 1);
  const d = edit(base, (x) => {
    x.aero.splitter_pct = r1(base.aero.splitter_pct * (1 - cut));
    x.aero.rear_wing_pct = r1(base.aero.rear_wing_pct * (1 - cut));
  });
  return t > 1 ? understeer(d, t - 1) : d;
}

const tier4 = edit(reference, (d) => (d.powertrain.engine_tier = 4));

/** pair(t) gives the fast car and the field car; the gap grows with t over `range`. */
export const CASES = {
  grip: {
    about:
      'same engine and aero, field detuned to understeer: X quicker in corners, equal on straights',
    pair: (t) => ({ fast: reference, field: understeer(reference, t) }),
    range: [0, 1],
  },
  power: {
    about:
      'X one engine tier up (4 against 3). Where the engine is worth less than 2% the field is detuned to understeer (t > 0); where it is worth more, X is (t < 0): X quicker on straights, slower in corners',
    pair: (t) =>
      t >= 0
        ? { fast: tier4, field: understeer(reference, t) }
        : { fast: understeer(tier4, -t), field: reference },
    range: [-1, 1],
  },
  aero: {
    about:
      'field with its aero cut (then understeer if needed): field quicker on straights, X quicker in corners',
    pair: (t) => ({ fast: reference, field: lowDrag(reference, t) }),
    range: [0, 2],
  },
  winner: {
    about: 'X the public-track winner of the balance run, field the same car detuned to understeer',
    pair: (t) => ({ fast: publicWinner(), field: understeer(publicWinner(), t) }),
    range: [0, 1],
  },
};

export async function soloPace(pool, design, track, laps = RACE_LAPS) {
  const { telemetry: t } = await pool.value('run_time_trial', {
    design,
    ruleset,
    track,
    laps,
    seed: 1,
    record_replay: false,
  });
  if (t.status !== 'finished' || (t.penalty_s ?? 0) > 0) {
    throw new Error(`solo run on ${track.id}: ${t.status}, penalty ${t.penalty_s ?? 0}`);
  }
  return {
    pace_s: t.total_time_s,
    best_lap_s: t.best_lap_s,
    top_speed_kph: t.top_speed_kph,
    theoretical_lap_s: t.theoretical_lap_s,
    lap_times_s: t.laps.map((l) => l.time_s),
  };
}

export const gapPct = (fieldPace, fastPace) => (100 * (fieldPace - fastPace)) / fieldPace;

export async function tunePair(pool, family, track, target = TARGET_GAP_PCT) {
  const at = async (t) => {
    const { fast, field } = family.pair(t);
    const [x, f] = await Promise.all([soloPace(pool, fast, track), soloPace(pool, field, track)]);
    return {
      t,
      fast,
      field,
      fast_solo: x,
      field_solo: f,
      gap_pct: gapPct(f.pace_s, x.pace_s),
      plan_gap_pct: gapPct(f.theoretical_lap_s, x.theoretical_lap_s),
    };
  };
  let [lo, hi] = await Promise.all(family.range.map(at));
  if (!(lo.gap_pct <= target && target <= hi.gap_pct)) {
    throw new Error(
      `${track.id}: family spans ${lo.gap_pct.toFixed(2)}% to ${hi.gap_pct.toFixed(2)}%, cannot make ${target}%`,
    );
  }
  const off = (p) => Math.abs(p.gap_pct - target);
  let best = off(lo) < off(hi) ? lo : hi;
  for (let i = 0; i < 24 && off(best) > GAP_TOLERANCE_PCT / 2; i++) {
    const mid = await at((lo.t + hi.t) / 2);
    if (off(mid) < off(best)) best = mid;
    if (mid.gap_pct < target) lo = mid;
    else hi = mid;
  }
  if (off(best) > GAP_TOLERANCE_PCT) {
    throw new Error(`${track.id}: closest gap ${best.gap_pct.toFixed(3)}%, wanted ${target}%`);
  }
  return best;
}

// Giving way compares planned laps, so this pair is 2% apart on the stopwatch but close in plan.
// Hard tires so wear does not separate plan from pace.
export const PLAN_BLIND = {
  about:
    'two random valid designs on hard tires, 2% apart on solo pace, chosen for the smallest gap between their theoretical laps',
  seed: 4242,
  designs: 160,
};

/** Ordered pairs `target` percent apart on solo pace, smallest plan gap first. */
export async function planBlindPairs(pool, track, target = TARGET_GAP_PCT) {
  const designs = randomDesigns(PLAN_BLIND.seed, 1200, ruleset, {
    gearing: 'sensible',
    minCost: 70,
  })
    .designs.filter((d) => d.tires.compound === 'hard')
    .slice(0, PLAN_BLIND.designs);
  const solos = await Promise.all(
    designs.map((design) =>
      soloPace(pool, design, track).then(
        (solo) => ({ design, solo }),
        () => null,
      ),
    ),
  );
  const pairs = [];
  for (const x of solos) {
    for (const f of solos) {
      if (!x || !f || x === f) continue;
      const gap = gapPct(f.solo.pace_s, x.solo.pace_s);
      if (Math.abs(gap - target) > GAP_TOLERANCE_PCT) continue;
      pairs.push({
        t: null,
        fast: x.design,
        field: f.design,
        fast_solo: x.solo,
        field_solo: f.solo,
        gap_pct: gap,
        plan_gap_pct: gapPct(f.solo.theoretical_lap_s, x.solo.theoretical_lap_s),
      });
    }
  }
  if (pairs.length === 0) throw new Error(`${track.id}: no pair of the sample is ${target}% apart`);
  // Stable sort: ties keep the sample's order, so the choice is the same on every machine.
  return pairs.sort((p, q) => p.plan_gap_pct - q.plan_gap_pct);
}

export async function planBlindPair(pool, track, target = TARGET_GAP_PCT) {
  return (await planBlindPairs(pool, track, target))[0];
}

/** Seven field cars and the fast car last (or first, for the pole control). */
export function gridOf(field, fast, fastFirst = false) {
  const fieldCars = Array.from({ length: FIELD_SIZE - 1 }, (_, i) => ({
    car_id: `field${i + 1}`,
    name: `Field ${i + 1}`,
    design: Array.isArray(field) ? field[i] : field,
  }));
  const x = { car_id: 'fast', name: 'Fast', design: fast };
  return fastFirst ? [x, ...fieldCars] : [...fieldCars, x];
}

export function raceRequest(cars, track, seed) {
  return { cars, ruleset, track, laps: RACE_LAPS, seed, record_replay: false };
}

export function summarize(result, watch = 'fast') {
  const rows = result.classification;
  const winnerLaps = rows[0].laps_completed;
  const w = rows.find((c) => c.car_id === watch);
  return {
    seed: result.seed,
    result_hash: result.result_hash,
    replay_hash: result.replay_hash,
    statuses: rows.map((c) => c.status),
    laps: rows.map((c) => c.laps_completed),
    winner_laps: winnerLaps,
    dnf: rows.filter((c) => c.status !== 'finished').length,
    contacts: result.incidents.filter((i) => i.type === 'contact').length,
    track_limits: result.incidents.filter((i) => i.type === 'track_limits').length,
    spins: result.incidents.filter((i) => i.type === 'spin').length,
    off_track: result.incidents.filter((i) => i.type === 'off_track').length,
    penalty_s: rows.reduce((a, c) => a + (c.penalty_s ?? 0), 0),
    last_flag_s: Math.max(...rows.map((c) => c.total_time_s - (c.penalty_s ?? 0))),
    cars: rows.map((c) => [
      c.car_id,
      c.grid_position,
      c.laps_completed,
      Number((c.total_time_s - (c.penalty_s ?? 0)).toFixed(3)),
      c.best_lap_s ?? null,
    ]),
    watch: w
      ? {
          grid: w.grid_position,
          position: w.position,
          status: w.status,
          laps: w.laps_completed,
          penalty_s: w.penalty_s ?? 0,
          overtakes: w.overtakes ?? 0,
        }
      : undefined,
  };
}

export function tally(rows) {
  const n = rows.length;
  const gained = rows.filter((r) => r.watch.position < r.watch.grid).length;
  const positions = Array.from(
    { length: FIELD_SIZE },
    (_, i) => rows.filter((r) => r.watch.position === i + 1).length,
  );
  const mean = (f) => rows.reduce((a, r) => a + f(r), 0) / n;
  return {
    races: n,
    gained,
    gained_pct: (100 * gained) / n,
    positions,
    mean_position: mean((r) => r.watch.position),
    races_with_dnf: rows.filter((r) => r.dnf > 0).length,
    dnf_cars: rows.reduce((a, r) => a + r.dnf, 0),
    watch_dnf: rows.filter((r) => r.watch.status !== 'finished').length,
    watch_penalised: rows.filter((r) => r.watch.penalty_s > 0).length,
    contacts_per_race: mean((r) => r.contacts),
    track_limits_per_race: mean((r) => r.track_limits),
    spins_per_race: mean((r) => r.spins),
  };
}
