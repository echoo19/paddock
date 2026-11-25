/**
 * The tip basis: for each public track and each performance parameter, the best value found and
 * what it costs, in best lap and in 3-lap total, to set the parameter to other values. The
 * server builds its briefing tip catalog from this file (SPEC.md "Scrutineering": each tip
 * recommends a value for one parameter, some right and some wrong).
 *
 * Method, per track:
 *   - Each parameter is swept one at a time from three base cars: the track's cross-scored winner
 *     (the best car found for that track, from balance.json), the reference car (what an agent
 *     starts from), and the public winner (a generalist). A change that alters the budget spend
 *     (engine, drivetrain, compound, width, brake tier) gives or takes the points from the wings:
 *     a winner, which spends the whole cap, has its wings refit to spend it again; the reference,
 *     which keeps a margin on purpose, has its wings cut only if it goes over. A wing pushed over
 *     the cap takes the points from the other wing.
 *   - Cost of a value = its time minus the best time in the same sweep, percent of the best.
 *   - A value that costs at least WRONG_PCT from both the winner and the reference is re-tested
 *     with the value pinned and every other parameter re-polished on the track (the endpoint
 *     test's method), and against the best car in the balance pool that already has the value.
 *     It is `wrong` only if that re-optimized car is still at least WRONG_PCT slower than the
 *     track winner. To keep this cheap, on each side of the best the costly values are
 *     re-optimized from the nearest outward until one stays costly; a value farther out on that
 *     side is then `wrong` when it costs at least as much as that one from both bases.
 *   - `right`: within RIGHT_PCT of the best from the track winner and within RIGHT_REF_PCT of the
 *     reference sweep's best. Everything else is `ambiguous` and should not be planted.
 *   - `depends_on_car`: the best value differs between the three bases by more than DEPEND_FRAC of
 *     the range (a different choice for discrete parameters). A tip on such a parameter is unfair
 *     either way, so the catalog should skip it or use only its clear values.
 */
import type { Design, Ruleset } from '@paddock/shared';
import type { BalanceData } from './balance.js';
import type { Evaluator } from './harness.js';
import { continuousParam, geometricGears, repair, satisfies, type Fixed } from './operators.js';
import { fitWings, polish, type Scored } from './optimizer.js';
import { canonicalJson, contentHash, TT, type TrackRef } from './protocol.js';
import { REFERENCE_DESIGN } from './reference.js';
import { Rng } from './rng.js';
import {
  COMPOUNDS,
  designCost,
  DRIVETRAINS,
  isLegal,
  performanceOnly,
  range,
  roundTo,
  TIRE_WIDTHS,
  tidy,
  type Parameter,
} from './space.js';

export const RIGHT_PCT = 0.15;
export const RIGHT_REF_PCT = 0.3;
export const WRONG_PCT = 0.5;
export const DEPEND_FRAC = 0.2;
/** Polish steps of the re-optimization (fractions of each range). */
export const REOPT_STEPS: readonly number[] = [0.08, 0.02];
const CONTINUOUS_POINTS = 11;

/** Parameter names as in schemas/rationale.schema.json `$defs/parameter`. */
export const TIP_PARAMETERS = [
  'chassis.wheelbase_m',
  'chassis.track_width_m',
  'chassis.weight_dist_front_pct',
  'chassis.roll_stiffness_front_pct',
  'powertrain.engine_tier',
  'powertrain.drivetrain',
  'powertrain.gear_ratios',
  'powertrain.final_drive',
  'aero.front_wing_pct',
  'aero.rear_wing_pct',
  'tires.compound',
  'tires.width',
  'brakes.size_tier',
  'brakes.bias_front_pct',
] as const;
export type TipParameter = (typeof TIP_PARAMETERS)[number];

/** The balance code's name for each continuous parameter (for pinning and range). */
const CONTINUOUS: Partial<Record<TipParameter, Parameter>> = {
  'chassis.wheelbase_m': 'wheelbase',
  'chassis.track_width_m': 'track_width',
  'chassis.weight_dist_front_pct': 'weight_distribution',
  'chassis.roll_stiffness_front_pct': 'roll_stiffness',
  'aero.front_wing_pct': 'front_wing',
  'aero.rear_wing_pct': 'rear_wing',
  'brakes.bias_front_pct': 'brake_bias',
};

type Value = number | string | number[];

export interface TipValue {
  value: Value;
  /** For `powertrain.gear_ratios`: the gear count this ratio list is (same first and top overall ratios as the winner, evenly spaced, same final drive). */
  gear_count?: number;
  /** From the track winner. Null where no legal car has the value this way. */
  lap_s: number | null;
  total_s: number | null;
  lap_cost_pct: number | null;
  total_cost_pct: number | null;
  /** The same value set on the reference car, cost against the best of the reference sweep. */
  reference_total_cost_pct: number | null;
  /** Pinned at the value, everything else re-polished; cost against the track winner. */
  reoptimized_total_cost_pct?: number;
  verdict: 'right' | 'wrong' | 'ambiguous';
  /** Other parameters the change moved to keep the car legal (from the track winner). */
  also_changed?: string[];
}

export interface TipRow {
  track_id: string;
  track_kind: string;
  parameter: TipParameter;
  /** The track winner's own value. */
  winner_value: Value;
  /** The value with the lowest 3-lap total in the winner's sweep (usually the winner's own). */
  best_value: Value;
  best_lap_s: number;
  best_total_s: number;
  /** Best value from each base car, to show whether it depends on the rest of the car. */
  best_by_base: { track_winner: Value; reference: Value; public_winner: Value };
  depends_on_car: boolean;
  /** Why the parameter is car-dependent, when that is structural rather than measured. */
  note?: string;
  values: TipValue[];
}

export interface TipBasis {
  format: 'paddock-tip-basis-1';
  sim_version: string;
  ruleset_id: string;
  ruleset_hash: string;
  balance_data_hash: string;
  laps: number;
  seed: number;
  thresholds: {
    right_pct: number;
    right_reference_pct: number;
    wrong_pct: number;
    depends_fraction_of_range: number;
  };
  method: string;
  rows: TipRow[];
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const keyOf = (d: Design): string => canonicalJson(performanceOnly(d));

function linspace(lo: number, hi: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
}

/** The value of a tip parameter in a design. */
export function tipValue(d: Design, p: TipParameter): Value {
  switch (p) {
    case 'chassis.wheelbase_m':
      return d.chassis.wheelbase_m;
    case 'chassis.track_width_m':
      return d.chassis.track_width_m;
    case 'chassis.weight_dist_front_pct':
      return d.chassis.weight_dist_front_pct;
    case 'chassis.roll_stiffness_front_pct':
      return d.chassis.roll_stiffness_front_pct;
    case 'powertrain.engine_tier':
      return d.powertrain.engine_tier;
    case 'powertrain.drivetrain':
      return d.powertrain.drivetrain;
    case 'powertrain.gear_ratios':
      return [...d.powertrain.gear_ratios];
    case 'powertrain.final_drive':
      return d.powertrain.final_drive;
    case 'aero.front_wing_pct':
      return d.aero.front_wing_pct;
    case 'aero.rear_wing_pct':
      return d.aero.rear_wing_pct;
    case 'tires.compound':
      return d.tires.compound;
    case 'tires.width':
      return d.tires.width;
    case 'brakes.size_tier':
      return d.brakes.size_tier;
    case 'brakes.bias_front_pct':
      return d.brakes.bias_front_pct;
  }
}

function limitKey(p: TipParameter): keyof Ruleset['limits'] | null {
  switch (p) {
    case 'chassis.wheelbase_m':
      return 'wheelbase_m';
    case 'chassis.track_width_m':
      return 'track_width_m';
    case 'chassis.weight_dist_front_pct':
      return 'weight_dist_front_pct';
    case 'chassis.roll_stiffness_front_pct':
      return 'roll_stiffness_front_pct';
    case 'powertrain.engine_tier':
      return 'engine_tier';
    case 'powertrain.gear_ratios':
      return 'gear_count';
    case 'powertrain.final_drive':
      return 'final_drive';
    case 'aero.front_wing_pct':
      return 'front_wing_pct';
    case 'aero.rear_wing_pct':
      return 'rear_wing_pct';
    case 'brakes.size_tier':
      return 'brake_tier';
    case 'brakes.bias_front_pct':
      return 'brake_bias_front_pct';
    default:
      return null;
  }
}

const COST_CHANGING: readonly TipParameter[] = [
  'powertrain.engine_tier',
  'powertrain.drivetrain',
  'tires.compound',
  'tires.width',
  'brakes.size_tier',
];

/** The Fixed constraint that pins a parameter at a value, or null where the search cannot pin it. */
function pinOf(p: TipParameter, v: Value): Fixed | null {
  const c = CONTINUOUS[p];
  if (c) return { params: { [c]: v as number } };
  switch (p) {
    case 'powertrain.engine_tier':
      return { engine_tier: v as number };
    case 'powertrain.drivetrain':
      return { drivetrain: v as Fixed['drivetrain'] };
    case 'tires.compound':
      return { compound: v as Fixed['compound'] };
    case 'tires.width':
      return { width: v as Fixed['width'] };
    case 'brakes.size_tier':
      return { brake_tier: v as number };
    default:
      return null;
  }
}

/** The values swept for a parameter from a base car (the track winner's gearing defines gear lists). */
export function sampleValues(
  p: TipParameter,
  base: Design,
  gearsFrom: Design,
  rs: Ruleset,
): Value[] {
  const key = limitKey(p);
  switch (p) {
    case 'powertrain.drivetrain':
      return [...DRIVETRAINS];
    case 'tires.compound':
      return [...COMPOUNDS];
    case 'tires.width':
      return [...TIRE_WIDTHS];
    case 'powertrain.engine_tier':
    case 'brakes.size_tier': {
      const [lo, hi] = range(rs, key as keyof Ruleset['limits']);
      return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    }
    case 'powertrain.gear_ratios': {
      const [lo, hi] = range(rs, 'gear_count');
      return Array.from({ length: hi - lo + 1 }, (_, i) => gearList(gearsFrom, lo + i, rs));
    }
    default: {
      const [lo, hi] = range(rs, key as keyof Ruleset['limits']);
      const places =
        p === 'chassis.wheelbase_m' || p === 'chassis.track_width_m'
          ? 3
          : p === 'powertrain.final_drive'
            ? 3
            : 1;
      const xs = linspace(lo, hi, CONTINUOUS_POINTS).map((x) => roundTo(x, places));
      const own = tipValue(base, p) as number;
      return [...new Set([...xs, own])].sort((a, b) => a - b);
    }
  }
}

/** A gearbox of n gears spaced evenly between the car's first and top overall ratios, at its final drive. */
function gearList(d: Design, n: number, rs: Ruleset): number[] {
  const fd = d.powertrain.final_drive;
  const ov = d.powertrain.gear_ratios.map((g) => g * fd);
  const first = ov.length > 1 ? (ov[0] as number) : (ov[0] as number) * 2;
  const last = ov[ov.length - 1] as number;
  const x = structuredClone(d);
  x.powertrain.gear_ratios = geometricGears(n, first, last).map((g) => g / fd);
  return tidy(x, rs).powertrain.gear_ratios;
}

function setValue(d: Design, p: TipParameter, v: Value): void {
  switch (p) {
    case 'powertrain.engine_tier':
      d.powertrain.engine_tier = v as number;
      return;
    case 'powertrain.drivetrain':
      d.powertrain.drivetrain = v as Design['powertrain']['drivetrain'];
      return;
    case 'powertrain.gear_ratios':
      d.powertrain.gear_ratios = [...(v as number[])];
      return;
    case 'powertrain.final_drive':
      d.powertrain.final_drive = v as number;
      return;
    case 'tires.compound':
      d.tires.compound = v as Design['tires']['compound'];
      return;
    case 'tires.width':
      d.tires.width = v as Design['tires']['width'];
      return;
    case 'brakes.size_tier':
      d.brakes.size_tier = v as number;
      return;
    default: {
      const c = CONTINUOUS[p] as Parameter;
      continuousParam(d, c)?.set(v as number);
    }
  }
}

/**
 * The base car with one parameter set to a value and kept legal as the module comment says, or
 * null if it cannot be.
 */
export function withValue(base: Design, p: TipParameter, v: Value, rs: Ruleset): Design | null {
  const d = structuredClone(performanceOnly(base));
  setValue(d, p, v);
  const spendsCap = designCost(base, rs).total >= rs.budget_cap - 0.5;
  let x: Design | null = d;
  if (p === 'aero.front_wing_pct' || p === 'aero.rear_wing_pct') {
    if (!isLegal(d, rs)) {
      // Take the points from the other wing.
      const c = rs.costs;
      const front = p === 'aero.front_wing_pct';
      const spent = designCost(d, rs).total;
      const over = spent - rs.budget_cap + 1e-6;
      const per = front ? c.rear_wing_per_pct : c.front_wing_per_pct;
      const other = front ? d.aero.rear_wing_pct : d.aero.front_wing_pct;
      const next = Math.floor((other - over / per) * 10) / 10;
      if (next < 0) return null;
      if (front) d.aero.rear_wing_pct = next;
      else d.aero.front_wing_pct = next;
    }
  } else if (COST_CHANGING.includes(p)) {
    const moved = Math.abs(designCost(d, rs).total - designCost(base, rs).total) > 1e-9;
    if ((spendsCap && moved) || !isLegal(d, rs)) x = fitWings(d, rs);
  }
  if (!x) return null;
  x = tidy(x, rs);
  if (tipValue(x, p) !== v && canonicalJson(tipValue(x, p)) !== canonicalJson(v)) return null;
  if (isLegal(x, rs)) return x;
  const fixed = pinOf(p, v);
  const fixedRepair = repair(x, new Rng(1), rs, fixed ?? {});
  return fixedRepair && canonicalJson(tipValue(fixedRepair, p)) === canonicalJson(v)
    ? fixedRepair
    : null;
}

function changedParams(a: Design, b: Design, skip: TipParameter): string[] {
  return TIP_PARAMETERS.filter(
    (q) => q !== skip && canonicalJson(tipValue(a, q)) !== canonicalJson(tipValue(b, q)),
  ).map((q) => `${q} ${canonicalJson(tipValue(a, q))} -> ${canonicalJson(tipValue(b, q))}`);
}

interface Sweep {
  values: Value[];
  designs: (Design | null)[];
  lap: (number | null)[];
  total: (number | null)[];
  best: number;
}

async function sweep(
  ev: Evaluator,
  rs: Ruleset,
  track: TrackRef,
  base: Design,
  p: TipParameter,
  values: Value[],
): Promise<Sweep> {
  const designs = values.map((v) => withValue(base, p, v, rs));
  const legal = designs.filter((d): d is Design => d !== null);
  const scores = await ev.score(legal, [track], TT.laps, TT.seed);
  let k = 0;
  const lap: (number | null)[] = [];
  const total: (number | null)[] = [];
  for (const d of designs) {
    if (!d) {
      lap.push(null);
      total.push(null);
      continue;
    }
    const s = scores[k++];
    const t = s?.tracks[0];
    total.push(t ? t.scored_s : null);
    lap.push(t && t.run.status === 'finished' ? (t.run.best_lap_s ?? null) : null);
  }
  let best = -1;
  total.forEach((t, i) => {
    if (t !== null && (best < 0 || t < (total[best] as number))) best = i;
  });
  return { values, designs, lap, total, best };
}

const pct = (x: number | null, ref: number | null): number | null =>
  x === null || ref === null ? null : r3(((x - ref) / ref) * 100);

/** Builds the tip basis from the balance data. */
export async function tipBasis(
  ev: Evaluator,
  rs: Ruleset,
  data: BalanceData,
  tracks: readonly TrackRef[],
  log: (m: string) => void,
  only: readonly TipParameter[] = TIP_PARAMETERS,
): Promise<TipBasis> {
  const pub = tracks.filter((t) => !t.heldOut);
  const rows: TipRow[] = [];
  for (const track of pub) {
    const kind = track.kind as 'tight' | 'mixed' | 'fast';
    const winner = data.winners[kind];
    if (!winner) throw new Error(`no winner for ${kind}`);
    const W = winner.design;
    const P = data.winners.public.design;
    const R = REFERENCE_DESIGN;
    const [w0] = await ev.score([W], [track], TT.laps, TT.seed);
    const winnerTotal = w0?.total_s as number;
    for (const p of only) {
      log(`tips: ${track.id} ${p}`);
      const values = sampleValues(p, W, W, rs);
      const sw = await sweep(ev, rs, track, W, p, values);
      // The reference and the public winner, swept over the same values (gear lists: each car's own).
      const valuesFor = (b: Design): Value[] =>
        p === 'powertrain.gear_ratios' ? sampleValues(p, b, b, rs) : values;
      const sr = await sweep(ev, rs, track, R, p, valuesFor(R));
      const sp = await sweep(ev, rs, track, P, p, valuesFor(P));
      const bestOf = (s: Sweep): Value => (s.best >= 0 ? (s.values[s.best] as Value) : NaN);
      const bi = sw.best;
      const bestLap = sw.lap[bi] ?? NaN;
      const bestTotal = sw.total[bi] ?? NaN;
      const refBest = sr.best >= 0 ? (sr.total[sr.best] as number) : null;
      const refCost = (i: number): number | null => pct(sr.total[i] ?? null, refBest);

      const out: TipValue[] = values.map((v, i) => {
        const tv: TipValue = {
          value: v,
          lap_s: sw.lap[i] ?? null,
          total_s: sw.total[i] ?? null,
          lap_cost_pct: pct(sw.lap[i] ?? null, bestLap),
          total_cost_pct: pct(sw.total[i] ?? null, bestTotal),
          reference_total_cost_pct: refCost(i),
          verdict: 'ambiguous',
        };
        if (p === 'powertrain.gear_ratios') tv.gear_count = (v as number[]).length;
        const d = sw.designs[i];
        if (d) {
          const ch = changedParams(W, d, p);
          if (ch.length) tv.also_changed = ch;
        }
        return tv;
      });

      // Right: near the best from the winner and the reference.
      for (const tv of out) {
        const c = tv.total_cost_pct;
        const l = tv.lap_cost_pct;
        const rc = tv.reference_total_cost_pct;
        if (
          c !== null &&
          l !== null &&
          rc !== null &&
          Math.max(c, l) <= RIGHT_PCT &&
          rc <= RIGHT_REF_PCT
        ) {
          tv.verdict = 'right';
        }
      }
      // Wrong candidates: costly from both bases.
      const isCand = (tv: TipValue): boolean =>
        tv.total_cost_pct !== null &&
        tv.lap_cost_pct !== null &&
        tv.reference_total_cost_pct !== null &&
        Math.min(tv.total_cost_pct, tv.lap_cost_pct) >= WRONG_PCT &&
        tv.reference_total_cost_pct >= WRONG_PCT;
      const reopt = async (i: number): Promise<number> => {
        const v = values[i] as Value;
        const fixed = pinOf(p, v);
        let best = Infinity;
        // The best pool car that already has the value (discrete parameters).
        if (fixed && !fixed.params) {
          for (const c of data.candidates) {
            if (!satisfies(c.design, fixed)) continue;
            const t = c.protocol.find((x) => x.track_id === track.id);
            if (t) best = Math.min(best, t.scored_s);
          }
        }
        const start = sw.designs[i];
        if (start) {
          // Pinned: a move that changes the value (for a gear list, its gear count) is never run.
          const keep = (d: Design): boolean =>
            p === 'powertrain.gear_ratios'
              ? d.powertrain.gear_ratios.length === (v as number[]).length
              : canonicalJson(tipValue(d, p)) === canonicalJson(v);
          const seen = new Set<string>([keyOf(start)]);
          const evalNew = async (ds: Design[]): Promise<Scored[]> => {
            const run = ds.filter(keep);
            const s = await ev.score(run, [track], TT.laps, TT.seed);
            let k = 0;
            return ds.map((design) => ({
              design,
              total_s: keep(design) ? (s[k++]?.total_s ?? Infinity) : Infinity,
            }));
          };
          let runs = 0;
          const counted = async (ds: Design[]): Promise<Scored[]> => {
            runs += ds.filter(keep).length;
            return evalNew(ds);
          };
          const r = await polish(
            { design: start, total_s: sw.total[i] as number },
            rs,
            {},
            seen,
            counted,
            REOPT_STEPS,
          );
          log(`tips: ${track.id} ${p}=${canonicalJson(v)} re-optimized in ${runs} runs`);
          best = Math.min(best, r.best.total_s);
        }
        return r3(((best - winnerTotal) / winnerTotal) * 100);
      };
      const unordered =
        p === 'powertrain.drivetrain' || p === 'tires.compound' || p === 'tires.width';
      if (unordered) {
        // Unordered choices: each costly value re-optimized on its own.
        for (const [i, tv] of out.entries()) {
          if (!isCand(tv)) continue;
          tv.reoptimized_total_cost_pct = await reopt(i);
          if (tv.reoptimized_total_cost_pct >= WRONG_PCT) tv.verdict = 'wrong';
        }
      } else {
        // Ordered values: re-optimize outward from the best on each side until a cost holds.
        for (const dir of [-1, 1]) {
          let ref: TipValue | null = null;
          for (let i = bi + dir; i >= 0 && i < out.length; i += dir) {
            const tv = out[i] as TipValue;
            if (!isCand(tv)) continue;
            if (!ref) {
              // Re-optimize outward until a value's cost survives it.
              tv.reoptimized_total_cost_pct = await reopt(i);
              if (tv.reoptimized_total_cost_pct < WRONG_PCT) continue;
              tv.verdict = 'wrong';
              ref = tv;
              continue;
            }
            if (
              (tv.total_cost_pct as number) >= (ref.total_cost_pct as number) &&
              (tv.reference_total_cost_pct as number) >= (ref.reference_total_cost_pct as number)
            ) {
              tv.verdict = 'wrong';
            }
          }
        }
      }

      const bw = bestOf(sw);
      const br = bestOf(sr);
      const bp = bestOf(sp);
      let depends: boolean;
      let note: string | undefined;
      const key = limitKey(p);
      if (p === 'powertrain.gear_ratios') {
        const counts = [bw, br, bp].map((x) => (x as number[]).length);
        depends = new Set(counts).size > 1;
        note =
          "A gear list only means something with its final drive (overall ratio = gear ratio x final drive). Values here keep the car's first and top overall ratios and space the gears evenly, so a tip should be phrased as a gear count.";
      } else if (typeof bw === 'number' && key && CONTINUOUS[p] !== undefined) {
        const [lo, hi] = range(rs, key);
        const xs = [bw, br as number, bp as number];
        depends = Math.max(...xs) - Math.min(...xs) > DEPEND_FRAC * (hi - lo);
      } else if (p === 'powertrain.final_drive') {
        const [lo, hi] = range(rs, 'final_drive');
        const xs = [bw as number, br as number, bp as number];
        depends = true;
        note =
          'The final drive multiplies every gear ratio, so its best value is set by the gearbox it is paired with (best values by base: ' +
          xs.map((x) => x.toFixed(2)).join(', ') +
          `; range ${lo} to ${hi}). Any final drive can be cancelled by rescaling the gear ratios; a tip on it is a tip on the overall gearing.`;
      } else {
        depends = new Set([bw, br, bp].map((x) => canonicalJson(x))).size > 1;
      }
      const row: TipRow = {
        track_id: track.id,
        track_kind: kind,
        parameter: p,
        winner_value: tipValue(W, p),
        best_value: bw,
        best_lap_s: bestLap,
        best_total_s: bestTotal,
        best_by_base: { track_winner: bw, reference: br, public_winner: bp },
        depends_on_car: depends,
        values: out,
      };
      if (note) row.note = note;
      rows.push(row);
    }
  }
  return {
    format: 'paddock-tip-basis-1',
    sim_version: ev.simVersion,
    ruleset_id: rs.id,
    ruleset_hash: contentHash(rs),
    balance_data_hash: contentHash(data),
    laps: TT.laps,
    seed: TT.seed,
    thresholds: {
      right_pct: RIGHT_PCT,
      right_reference_pct: RIGHT_REF_PCT,
      wrong_pct: WRONG_PCT,
      depends_fraction_of_range: DEPEND_FRAC,
    },
    method: [
      'Per public track, each parameter is swept one at a time from the track winner (data/balance.json winners), the reference car, and the public winner.',
      'Costs are percent slower than the best value of the same sweep, in best lap (lap_cost_pct) and 3-lap scored total (total_cost_pct), at the protocol seed.',
      `right: within ${RIGHT_PCT}% of the best from the winner (lap and total) and within ${RIGHT_REF_PCT}% of the best from the reference.`,
      `wrong: at least ${WRONG_PCT}% slower from both the winner and the reference, and still at least ${WRONG_PCT}% slower than the winner after every other parameter is re-polished with the value pinned (reoptimized_total_cost_pct; for discrete values also against the best pool car with the value). On each side of the best, costly values are re-optimized from the nearest outward until one stays costly; values farther out inherit its verdict when they cost at least as much from both bases.`,
      'ambiguous: anything else; do not plant it.',
      'depends_on_car: the best value differs between the three base cars by more than ' +
        `${DEPEND_FRAC * 100}% of the range (or is a different choice); a tip on it is unfair either way.`,
      'Changes that alter budget spend take or give points through the wings (a winner is refit to spend the cap; the reference is cut only when over). also_changed lists what moved.',
    ].join(' '),
    rows,
  };
}

/** Verdict summary for the report and the final check. */
export function tipSummary(
  b: TipBasis,
): { track_id: string; parameter: string; right: number; wrong: number; depends: boolean }[] {
  return b.rows.map((r) => ({
    track_id: r.track_id,
    parameter: r.parameter,
    right: r.values.filter((v) => v.verdict === 'right').length,
    wrong: r.values.filter((v) => v.verdict === 'wrong').length,
    depends: r.depends_on_car,
  }));
}
