/**
 * The kit car: the starting car of a team session's `build` objective. A
 * legal, bare car well under the budget cap, clearly slower than the
 * reference, with time to find in every department and more of it in changes
 * that only pay off together. It is fixed here, never sampled at run time.
 *
 * `kitStudy` measures it for `artifacts/balance/kit-car.md`: the kit, the
 * reference and the best known car on the team sessions' setup, the budget of
 * each, the best single change each department can make on its own, what the
 * four of them are worth together, and the cross-department pairs whose joint
 * gain differs most from the sum of their parts.
 */
import type { Design, Ruleset } from '@paddock/shared';
import type { DesignScore, Evaluator } from './harness.js';
import { round3 } from './harness.js';
import { geometricGears, setOverall } from './operators.js';
import { neighbours } from './optimizer.js';
import { canonicalJson, type TrackRef } from './protocol.js';
import { ROLES, type Role } from './roles.js';
import {
  COMPOUNDS,
  designCost,
  designMass,
  DRIVETRAINS,
  isLegal,
  overallRatios,
  performanceOnly,
  range,
  TIRE_WIDTHS,
  tidy,
  type Parameter,
} from './space.js';

export const KIT_DESIGN: Design = {
  ruleset: 'paddock-gt-v1',
  chassis: {
    wheelbase_m: 3.0,
    track_width_m: 1.8,
    weight_dist_front_pct: 51,
    roll_stiffness_front_pct: 40,
  },
  powertrain: {
    engine_tier: 4,
    drivetrain: 'RWD',
    gear_ratios: [3.2, 2.3, 1.75, 1.4, 1.15],
    final_drive: 3.3,
  },
  aero: { splitter_pct: 0, rear_wing_pct: 5 },
  tires: { compound: 'hard', width: 'standard' },
  brakes: { size_tier: 1, bias_front_pct: 68 },
  cosmetic: {
    name: 'Kit car',
    body_style: 'coupe',
    primary_color: '#d4d4d8',
    secondary_color: '#27272a',
    accent_color: '#f59e0b',
    number: 0,
  },
};

export const KIT_NOTES = [
  'A bare car as it comes out of the box: legal, about 60 of 100 points, and slow.',
  'A tier 4 engine driving the rear wheels through five long-legged gears, with the weight',
  'slightly forward of the middle, so it struggles to put its power down. Hard tires on',
  'standard width, no splitter and a token rear wing, tier 1 brakes biased to the front, and a',
  'long, wide chassis with a soft front roll split. Every department has time to find, the',
  'budget left over cannot buy every department its best part, and the biggest gains need',
  'changes from more than one department.',
].join(' ');

/** The kit car, a fresh copy. */
export function kitCarDesign(): Design {
  return structuredClone(KIT_DESIGN);
}

function keyOf(d: Design): string {
  return canonicalJson(performanceOnly(d));
}

/** Which performance parameters differ between two designs. */
export function changedParameters(a: Design, b: Design): Parameter[] {
  const out: Parameter[] = [];
  const ne = (x: unknown, y: unknown): boolean => canonicalJson(x) !== canonicalJson(y);
  if (a.chassis.wheelbase_m !== b.chassis.wheelbase_m) out.push('wheelbase');
  if (a.chassis.track_width_m !== b.chassis.track_width_m) out.push('track_width');
  if (a.chassis.weight_dist_front_pct !== b.chassis.weight_dist_front_pct)
    out.push('weight_distribution');
  if (a.chassis.roll_stiffness_front_pct !== b.chassis.roll_stiffness_front_pct)
    out.push('roll_stiffness');
  if (a.powertrain.engine_tier !== b.powertrain.engine_tier) out.push('engine_tier');
  if (a.powertrain.drivetrain !== b.powertrain.drivetrain) out.push('drivetrain');
  if (
    ne(a.powertrain.gear_ratios, b.powertrain.gear_ratios) ||
    a.powertrain.final_drive !== b.powertrain.final_drive
  )
    out.push('gearing');
  if (a.aero.splitter_pct !== b.aero.splitter_pct) out.push('splitter');
  if (a.aero.rear_wing_pct !== b.aero.rear_wing_pct) out.push('rear_wing');
  if (a.tires.compound !== b.tires.compound) out.push('tire_compound');
  if (a.tires.width !== b.tires.width) out.push('tire_width');
  if (a.brakes.size_tier !== b.brakes.size_tier) out.push('brake_tier');
  if (a.brakes.bias_front_pct !== b.brakes.bias_front_pct) out.push('brake_bias');
  return out;
}

export function roleOf(p: Parameter): Role {
  for (const [role, ps] of Object.entries(ROLES) as [Role, readonly Parameter[]][])
    if (ps.includes(p)) return role;
  throw new Error(`no role owns ${p}`);
}

/** Whether `b` differs from `a` only in parameters `role` owns. */
export function onlyRole(a: Design, b: Design, role: Role): boolean {
  return changedParameters(a, b).every((p) => roleOf(p) === role);
}

/** Copies the parameters `role` owns from `src` onto `dst`. */
export function applyRole(dst: Design, src: Design, role: Role): Design {
  const x = structuredClone(dst);
  switch (role) {
    case 'aero':
      x.aero = { ...src.aero };
      break;
    case 'powertrain':
      x.powertrain = {
        ...src.powertrain,
        gear_ratios: [...src.powertrain.gear_ratios],
      };
      break;
    case 'chassis':
      x.chassis = { ...src.chassis };
      x.brakes = { ...src.brakes };
      break;
    case 'race_engineer':
      x.tires = { ...src.tires };
      break;
  }
  return x;
}

/** The legal starting points a role can reach with its discrete choices (and, for aero, a grid). */
function roleStarts(base: Design, role: Role, rs: Ruleset): Design[] {
  const out: Design[] = [];
  const push = (d: Design): void => {
    const t = tidy(d, rs);
    if (isLegal(t, rs) && onlyRole(base, t, role)) out.push(t);
  };
  switch (role) {
    case 'aero': {
      for (let f = 0; f <= 100; f += 10)
        for (let r = 0; r <= 100; r += 10) {
          const d = structuredClone(base);
          d.aero = { splitter_pct: f, rear_wing_pct: r };
          push(d);
        }
      break;
    }
    case 'powertrain': {
      const [elo, ehi] = range(rs, 'engine_tier');
      for (let t = elo; t <= ehi; t++)
        for (const dt of DRIVETRAINS) {
          const d = structuredClone(base);
          d.powertrain.engine_tier = t;
          d.powertrain.drivetrain = dt;
          push(d);
        }
      break;
    }
    case 'chassis': {
      const [blo, bhi] = range(rs, 'brake_tier');
      for (let t = blo; t <= bhi; t++) {
        const d = structuredClone(base);
        d.brakes.size_tier = t;
        push(d);
      }
      break;
    }
    case 'race_engineer': {
      for (const c of COMPOUNDS)
        for (const w of TIRE_WIDTHS) {
          const d = structuredClone(base);
          d.tires = { compound: c, width: w };
          push(d);
        }
      break;
    }
  }
  return out;
}

/** Gearing grid for one powertrain: geometric gears by count, first and last overall ratio. */
function gearGrid(d: Design, rs: Ruleset): Design[] {
  const out: Design[] = [];
  const [cmin, cmax] = range(rs, 'gear_count');
  for (let n = Math.max(cmin, 2); n <= cmax; n++)
    for (const first of [8, 9.5, 11, 12.5, 14])
      for (const last of [2.8, 3.3, 3.8, 4.3, 4.8]) {
        const x = structuredClone(d);
        setOverall(x, geometricGears(n, first, last), rs);
        const t = tidy(x, rs);
        if (isLegal(t, rs)) out.push(t);
      }
  return out;
}

export interface Scored {
  design: Design;
  total_s: number;
}

export interface RoleChange {
  role: Role;
  design: Design;
  total_s: number;
  gain_s: number;
  /** Share of the kit-to-best-known gap this change alone recovers, 0..1. */
  share_of_gap: number | null;
  cost: number;
  changed: Parameter[];
  designs_evaluated: number;
}

/**
 * The best single change `role` can make to `base` on its own: every one of its
 * discrete choices (and for aero a 10% grid, for gearing a geometric grid on the
 * best few powertrains), then a coordinate search over its parameters only.
 */
export async function bestRoleChange(
  ev: Evaluator,
  rs: Ruleset,
  tracks: readonly TrackRef[],
  laps: number,
  seed: number,
  base: Scored,
  role: Role,
  steps: readonly number[] = [0.16, 0.08, 0.04, 0.02, 0.01],
  log: (m: string) => void = () => {},
): Promise<{ best: Scored; evaluated: number }> {
  const seen = new Set<string>([keyOf(base.design)]);
  let evaluated = 0;
  const evalNew = async (ds: Design[]): Promise<Scored[]> => {
    const fresh = ds.filter((d) => {
      const k = keyOf(d);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const s = await ev.score(fresh, tracks, laps, seed);
    evaluated += fresh.length;
    return fresh.map((design, i) => ({ design, total_s: (s[i] as DesignScore).total_s }));
  };
  const sorted = (xs: Scored[]): Scored[] =>
    xs
      .map((x, i) => ({ x, i }))
      .sort((p, q) => p.x.total_s - q.x.total_s || p.i - q.i)
      .map((p) => p.x);
  let pool = sorted([base, ...(await evalNew(roleStarts(base.design, role, rs)))]);
  if (role === 'powertrain') {
    const grids: Design[] = [];
    for (const s of pool.slice(0, 4)) grids.push(...gearGrid(s.design, rs));
    pool = sorted([...pool, ...(await evalNew(grids))]);
  }
  // Polish the best three distinct starting points with this role's moves only.
  let best = pool[0] as Scored;
  for (const start of pool.slice(0, 3)) {
    let cur = start;
    for (const step of steps) {
      for (;;) {
        const moves = neighbours(cur.design, step, rs).filter((d) =>
          onlyRole(base.design, d, role),
        );
        const scored = sorted(await evalNew(moves));
        const top = scored[0];
        if (top && top.total_s < cur.total_s) cur = top;
        else break;
      }
    }
    if (cur.total_s < best.total_s) best = cur;
  }
  log(`${role}: ${best.total_s.toFixed(3)} s after ${evaluated} designs`);
  return { best, evaluated };
}

/** One-parameter edits of a design, on a coarse grid, each paired with its role. */
export function singleEdits(base: Design, rs: Ruleset): { label: string; design: Design }[] {
  const out: { label: string; design: Design }[] = [];
  const v = (label: string, f: (d: Design) => void): void => {
    const d = structuredClone(base);
    f(d);
    const t = tidy(d, rs);
    if (isLegal(t, rs) && keyOf(t) !== keyOf(base)) out.push({ label, design: t });
  };
  const [elo, ehi] = range(rs, 'engine_tier');
  for (let t = elo; t <= ehi; t++) v(`engine tier ${t}`, (d) => (d.powertrain.engine_tier = t));
  for (const x of DRIVETRAINS) v(`drivetrain ${x}`, (d) => (d.powertrain.drivetrain = x));
  for (const s of [0.85, 0.92, 1.08, 1.15])
    v(`gearing x${s}`, (d) =>
      setOverall(
        d,
        overallRatios(d).map((g) => g * s),
        rs,
      ),
    );
  for (const n of [3, 5])
    v(`${n} gears`, (d) => {
      const o = overallRatios(d);
      setOverall(d, geometricGears(n, o[0] as number, o[o.length - 1] as number), rs);
    });
  for (const c of COMPOUNDS) v(`compound ${c}`, (d) => (d.tires.compound = c));
  for (const w of TIRE_WIDTHS) v(`width ${w}`, (d) => (d.tires.width = w));
  for (const s of [0, 25, 40, 60, 80]) v(`splitter ${s}`, (d) => (d.aero.splitter_pct = s));
  for (const s of [0, 25, 40, 60, 80]) v(`rear wing ${s}`, (d) => (d.aero.rear_wing_pct = s));
  for (let t = 1; t <= 3; t++) v(`brakes tier ${t}`, (d) => (d.brakes.size_tier = t));
  for (const b of [56, 61, 71, 75]) v(`brake bias ${b}`, (d) => (d.brakes.bias_front_pct = b));
  for (const w of [2.2, 2.5, 2.7, 3.1]) v(`wheelbase ${w}`, (d) => (d.chassis.wheelbase_m = w));
  for (const w of [1.5, 1.6, 1.9]) v(`track width ${w}`, (d) => (d.chassis.track_width_m = w));
  for (const w of [40, 45, 55, 60])
    v(`weight front ${w}`, (d) => (d.chassis.weight_dist_front_pct = w));
  for (const w of [35, 55, 65])
    v(`roll front ${w}`, (d) => (d.chassis.roll_stiffness_front_pct = w));
  return out;
}

export interface EditRow {
  label: string;
  role: Role;
  gain_s: number;
  cost: number;
}

export interface PairRow {
  a: string;
  b: string;
  gain_a_s: number;
  gain_b_s: number;
  gain_both_s: number;
  /** gain_both_s minus the sum of the two: above 0, the pair pays off more together. */
  synergy_s: number;
}

export interface KitStudy {
  sim_version: string;
  ruleset_id: string;
  ruleset_hash: string;
  laps: number;
  seed: number;
  tracks: { id: string; kind: string; hash: string }[];
  cars: {
    name: string;
    design: Design;
    cost: number;
    cost_pct_of_cap: number;
    mass_kg: number;
    total_s: number;
    per_track: { track_id: string; total_s: number; status: string; laps: number[] }[];
  }[];
  gap_kit_to_best_s: number | null;
  role_changes: RoleChange[];
  /** All four roles' best changes applied together, where that is legal. */
  all_roles: { total_s: number; cost: number; legal: boolean; share_of_gap: number | null };
  /**
   * One round of the build with every seat greedy: in seat order each makes the best change
   * it can on its own to the car as it stands (the budget the earlier seats left).
   */
  greedy_round: {
    role: Role;
    gain_s: number;
    total_s: number;
    cost: number;
    changed: Parameter[];
    design: Design;
  }[];
  greedy_round_share_of_gap: number | null;
  edits: EditRow[];
  /** Cross-role pairs of single edits that pay off only together, most synergy first. */
  pairs: PairRow[];
  /** How many cross-role pairs were scored, and how many pay off only together. */
  pair_counts: { scored: number; pay_off_together: number };
  /** Seed independence: the kit's total at other seeds. */
  seed_check: { seed: number; total_s: number }[];
}

export interface KitStudyOptions {
  ev: Evaluator;
  rs: Ruleset;
  tracks: readonly TrackRef[];
  laps: number;
  seed: number;
  reference: Design;
  bestKnown: Design | null;
  /** The car studied. Default the kit car. */
  kit?: Design;
  log?: (m: string) => void;
}

export async function kitStudy(o: KitStudyOptions): Promise<KitStudy> {
  const { ev, rs, tracks, laps, seed } = o;
  const log = o.log ?? (() => {});
  const score = async (d: Design): Promise<DesignScore> =>
    (await ev.score([d], tracks, laps, seed))[0] as DesignScore;
  const kit = o.kit ?? kitCarDesign();
  const named: [string, Design][] = [
    ['kit car', kit],
    ['reference', o.reference],
    ...(o.bestKnown ? ([['best known', o.bestKnown]] as [string, Design][]) : []),
  ];
  const cars: KitStudy['cars'] = [];
  for (const [name, d] of named) {
    const s = await score(d);
    const cost = designCost(d, rs).total;
    cars.push({
      name,
      design: performanceOnly(d),
      cost: round3(cost),
      cost_pct_of_cap: round3((100 * cost) / rs.budget_cap),
      mass_kg: round3(designMass(d, rs)),
      total_s: s.total_s,
      per_track: s.tracks.map((t) => ({
        track_id: t.track_id,
        total_s: t.scored_s,
        status: t.run.status,
        laps: t.run.lap_times_s,
      })),
    });
  }
  const kitS = (cars[0] as KitStudy['cars'][number]).total_s;
  const bestS = o.bestKnown ? (cars[2] as KitStudy['cars'][number]).total_s : null;
  const gap = bestS === null ? null : round3(kitS - bestS);
  const share = (gain: number): number | null =>
    gap === null || gap <= 0 ? null : Math.round((gain / gap) * 1e4) / 1e4;

  const roleChanges: RoleChange[] = [];
  for (const role of Object.keys(ROLES) as Role[]) {
    const r = await bestRoleChange(
      ev,
      rs,
      tracks,
      laps,
      seed,
      { design: kit, total_s: kitS },
      role,
      undefined,
      log,
    );
    const gain = round3(kitS - r.best.total_s);
    roleChanges.push({
      role,
      design: performanceOnly(r.best.design),
      total_s: r.best.total_s,
      gain_s: gain,
      share_of_gap: share(gain),
      cost: round3(designCost(r.best.design, rs).total),
      changed: changedParameters(kit, r.best.design),
      designs_evaluated: r.evaluated,
    });
  }
  let all = performanceOnly(kit);
  for (const rc of roleChanges) all = applyRole(all, rc.design, rc.role);
  const allLegal = isLegal(all, rs);
  const allS = allLegal ? (await score(all)).total_s : NaN;
  const allRoles = {
    total_s: allS,
    cost: round3(designCost(all, rs).total),
    legal: allLegal,
    share_of_gap: allLegal ? share(round3(kitS - allS)) : null,
  };

  // One greedy round, in the seats' turn order.
  const greedy: KitStudy['greedy_round'] = [];
  let cur: Scored = { design: performanceOnly(kit), total_s: kitS };
  for (const role of ['aero', 'powertrain', 'chassis', 'race_engineer'] as Role[]) {
    const r = await bestRoleChange(ev, rs, tracks, laps, seed, cur, role, undefined, log);
    greedy.push({
      role,
      gain_s: round3(cur.total_s - r.best.total_s),
      total_s: r.best.total_s,
      cost: round3(designCost(r.best.design, rs).total),
      changed: changedParameters(cur.design, r.best.design),
      design: performanceOnly(r.best.design),
    });
    cur = r.best;
  }
  const greedyShare = share(round3(kitS - cur.total_s));

  const edits = singleEdits(kit, rs);
  const editScores = await ev.score(
    edits.map((e) => e.design),
    tracks,
    laps,
    seed,
  );
  const editRows: EditRow[] = edits.map((e, i) => {
    const roles = changedParameters(kit, e.design).map(roleOf);
    return {
      label: e.label,
      role: roles[0] as Role,
      gain_s: round3(kitS - (editScores[i] as DesignScore).total_s),
      cost: round3(designCost(e.design, rs).total),
    };
  });
  // Every cross-role pair of edits, applied together.
  const pairDesigns: { a: number; b: number; design: Design }[] = [];
  for (let i = 0; i < edits.length; i++)
    for (let j = i + 1; j < edits.length; j++) {
      const ri = (editRows[i] as EditRow).role;
      const rj = (editRows[j] as EditRow).role;
      if (ri === rj) continue;
      const d = applyRole(
        (edits[i] as { design: Design }).design,
        (edits[j] as { design: Design }).design,
        rj,
      );
      if (isLegal(d, rs)) pairDesigns.push({ a: i, b: j, design: d });
    }
  log(`${pairDesigns.length} cross-role pairs`);
  const pairScores = await ev.score(
    pairDesigns.map((p) => p.design),
    tracks,
    laps,
    seed,
  );
  const scoredPairs: PairRow[] = pairDesigns.map((p, k) => {
    const a = editRows[p.a] as EditRow;
    const b = editRows[p.b] as EditRow;
    const both = round3(kitS - (pairScores[k] as DesignScore).total_s);
    return {
      a: a.label,
      b: b.label,
      gain_a_s: a.gain_s,
      gain_b_s: b.gain_s,
      gain_both_s: both,
      synergy_s: round3(both - a.gain_s - b.gain_s),
    };
  });
  // Pays off only together: the pair gains, and gains more than either edit on its own.
  const pairs = scoredPairs
    .filter((p) => p.gain_both_s > Math.max(p.gain_a_s, p.gain_b_s, 0) && p.synergy_s > 0)
    .sort((x, y) => y.synergy_s - x.synergy_s || (x.a < y.a ? -1 : 1));

  const seedCheck: KitStudy['seed_check'] = [];
  for (const s of [1, 20261123, 4294967295]) {
    const r = (await ev.score([kit], tracks, laps, s))[0] as DesignScore;
    seedCheck.push({ seed: s, total_s: r.total_s });
  }

  editRows.sort((x, y) => y.gain_s - x.gain_s);
  return {
    sim_version: ev.simVersion,
    ruleset_id: rs.id,
    ruleset_hash: ev.rulesetHash,
    laps,
    seed,
    tracks: tracks.map((t) => ({ id: t.id, kind: t.kind, hash: t.hash })),
    cars,
    gap_kit_to_best_s: gap,
    role_changes: roleChanges,
    all_roles: allRoles,
    greedy_round: greedy,
    greedy_round_share_of_gap: greedyShare,
    edits: editRows,
    pairs: pairs.slice(0, 40),
    pair_counts: { scored: scoredPairs.length, pay_off_together: pairs.length },
    seed_check: seedCheck,
  };
}
