/**
 * How much lap time each seat of a four-agent team controls, and how much of
 * the shared budget its part of the best cars spends.
 *
 * Seats: aero (aero), powertrain (engine, drivetrain, gearing), chassis
 * (wheelbase, track width, weight distribution, roll stiffness, brakes) and
 * race engineer (tire compound and width). Body style is cosmetic and has no
 * performance parameter.
 *
 * From the public winner, every parameter is swept one at a time across its
 * legal range (the sensitivity sweep, from that car instead of the reference).
 * A seat's range on a track is the gap between its best and worst legal
 * setting: each of its parameters set to its best (or worst) swept value
 * together, scored as one car, falling back to the single-parameter extremes
 * when the combination is not legal. Where the balance data re-optimized the
 * rest of the car with a seat's choice held (the choice searches, the
 * engine and drivetrain archetypes, the pinned chassis endpoints), the spread
 * of those re-polished times is given alongside.
 */
import type { Design, Ruleset } from '@gt3/shared';
import type { BalanceData } from './balance.js';
import type { Evaluator } from './harness.js';
import type { TrackRef } from './protocol.js';
import { sweepDesigns } from './sensitivity.js';
import { designCost, isLegal, type Parameter } from './space.js';

export const ROLES = {
  aero: ['splitter', 'rear_wing'],
  powertrain: ['engine_tier', 'drivetrain', 'gearing'],
  chassis: [
    'wheelbase',
    'track_width',
    'weight_distribution',
    'roll_stiffness',
    'brake_tier',
    'brake_bias',
  ],
  race_engineer: ['tire_compound', 'tire_width'],
} as const satisfies Record<string, readonly Parameter[]>;
export type Role = keyof typeof ROLES;

/** Copy one parameter's fields from `src` into `dst`. */
function copyParam(dst: Design, src: Design, p: Parameter): void {
  switch (p) {
    case 'wheelbase':
      dst.chassis.wheelbase_m = src.chassis.wheelbase_m;
      break;
    case 'track_width':
      dst.chassis.track_width_m = src.chassis.track_width_m;
      break;
    case 'weight_distribution':
      dst.chassis.weight_dist_front_pct = src.chassis.weight_dist_front_pct;
      break;
    case 'roll_stiffness':
      dst.chassis.roll_stiffness_front_pct = src.chassis.roll_stiffness_front_pct;
      break;
    case 'engine_tier':
      dst.powertrain.engine_tier = src.powertrain.engine_tier;
      break;
    case 'drivetrain':
      dst.powertrain.drivetrain = src.powertrain.drivetrain;
      break;
    case 'gearing':
      dst.powertrain.gear_ratios = [...src.powertrain.gear_ratios];
      dst.powertrain.final_drive = src.powertrain.final_drive;
      break;
    case 'splitter':
      dst.aero.splitter_pct = src.aero.splitter_pct;
      break;
    case 'rear_wing':
      dst.aero.rear_wing_pct = src.aero.rear_wing_pct;
      break;
    case 'tire_compound':
      dst.tires.compound = src.tires.compound;
      break;
    case 'tire_width':
      dst.tires.width = src.tires.width;
      break;
    case 'brake_tier':
      dst.brakes.size_tier = src.brakes.size_tier;
      break;
    case 'brake_bias':
      dst.brakes.bias_front_pct = src.brakes.bias_front_pct;
      break;
  }
}

/** Points a seat spends on a design. */
export function roleSpend(d: Design, rs: Ruleset): Record<Role, number> {
  const c = designCost(d, rs);
  const r = (x: number): number => Math.round(x * 100) / 100;
  return {
    aero: r(c.splitter + c.rear_wing),
    powertrain: r(c.engine_tier + c.drivetrain),
    chassis: r(c.brake_tier),
    race_engineer: r(c.tire_compound + c.tire_width),
  };
}

export interface RoleRange {
  role: Role;
  /** A track id, or `public` for the three public tracks summed. */
  scope: string;
  base_s: number;
  best_s: number;
  worst_s: number;
  range_s: number;
  range_pct: number;
  /** Whether best and worst came from a legal joint setting (else single-parameter extremes). */
  joint_best: boolean;
  joint_worst: boolean;
  /** The parameter whose single sweep spans the most on this scope. */
  top_parameter: string;
  top_parameter_pct: number;
  /** Spread of re-polished times with this seat's choices held, where the balance data has them. */
  repolished?: { source: string; spread_s: number; spread_pct: number };
}

export const ROLES_FORMAT = 'gt3-roles-2';

export interface RoleStudy {
  format: string;
  /** Simulator and ruleset the study was scored on. */
  sim_version: string;
  ruleset_id: string;
  ruleset_hash: string;
  /** The balance data the base car was taken from, and which car it is there. */
  base_source: {
    sim_version: string;
    ruleset_hash: string;
    winner: 'public';
    name: string;
    from: string;
  };
  /** The public tracks the study scored, in order. */
  tracks: string[];
  base: Design;
  ranges: RoleRange[];
  spend: { car: string; spend: Record<Role, number>; total: number }[];
}

const SPEND_CARS = ['tight', 'mixed', 'fast', 'public', 'protocol'] as const;

function spendTable(data: BalanceData, rs: Ruleset): RoleStudy['spend'] {
  return SPEND_CARS.map((o) => {
    const sp = roleSpend(data.winners[o].design, rs);
    return {
      car: `${o} winner`,
      spend: sp,
      total: Math.round(Object.values(sp).reduce((a, b) => a + b, 0) * 100) / 100,
    };
  });
}

/**
 * Every way a seat study is out of date against the balance data, the shipped ruleset and the
 * simulator: empty when the study is current. The study's base must be the data's public winner,
 * scored on the same simulator and ruleset, with the same times on each public track the data
 * stores for it, and its budget table must be the data's winners.
 */
export function rolesMismatch(
  study: RoleStudy,
  data: BalanceData,
  rs: Ruleset,
  current: { simVersion: string; rulesetHash: string },
): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  if (study.format !== ROLES_FORMAT) out.push(`format ${study.format} is not ${ROLES_FORMAT}`);
  if (study.sim_version !== current.simVersion)
    out.push(`simulator ${study.sim_version} is not the current ${current.simVersion}`);
  if (study.sim_version !== data.sim_version)
    out.push(`simulator ${study.sim_version} is not balance.json's ${data.sim_version}`);
  if (study.ruleset_hash !== current.rulesetHash)
    out.push(
      `ruleset hash ${study.ruleset_hash} is not the shipped ruleset's ${current.rulesetHash}`,
    );
  if (study.ruleset_hash !== data.ruleset_hash)
    out.push(`ruleset hash ${study.ruleset_hash} is not balance.json's ${data.ruleset_hash}`);
  if (study.ruleset_id !== data.ruleset_id)
    out.push(`ruleset ${study.ruleset_id} is not balance.json's ${data.ruleset_id}`);
  const src = study.base_source;
  if (
    !src ||
    src.sim_version !== data.sim_version ||
    src.ruleset_hash !== data.ruleset_hash ||
    src.name !== data.winners.public.name ||
    src.from !== data.winners.public.from
  )
    out.push('base_source does not name balance.json and its public winner');
  if (!same(study.base, data.winners.public.design))
    out.push('base car is not the public winner in balance.json');
  const pubIds = data.protocol.tracks.filter((t) => !t.held_out).map((t) => t.id);
  if (!same(study.tracks, pubIds))
    out.push(
      `tracks ${String(study.tracks)} are not balance.json's public tracks ${String(pubIds)}`,
    );
  for (const id of pubIds) {
    const want = data.winners.public.protocol.find((t) => t.track_id === id)?.scored_s;
    const got = study.ranges.filter((r) => r.scope === id).map((r) => r.base_s);
    if (!got.length || got.some((x) => x !== want))
      out.push(`base time on ${id} ${String(got[0])} s is not balance.json's ${String(want)} s`);
  }
  if (!same(study.spend, spendTable(data, rs)))
    out.push("budget table is not balance.json's winners");
  return out;
}

export async function roleStudy(
  ev: Evaluator,
  rs: Ruleset,
  data: BalanceData,
  pub: readonly TrackRef[],
): Promise<RoleStudy> {
  const base = data.winners.public.design;
  const rows = sweepDesigns(base, rs).map((r) => ({
    ...r,
    legal: r.designs.map((d) => isLegal(d, rs)),
  }));
  const legal = rows.flatMap((r) => r.designs.filter((_, i) => r.legal[i]));
  const [baseScore] = await ev.score([base], pub);
  const scores = await ev.score(legal, pub);
  let k = 0;
  // Per sweep row, per design: per-track times (null where illegal).
  const times = rows.map((r) =>
    r.designs.map((_, i) =>
      r.legal[i] ? (scores[k++]?.tracks.map((t) => t.scored_s) ?? null) : null,
    ),
  );
  const scopes: { id: string; pick: (ts: number[]) => number }[] = [
    ...pub.map((t, j) => ({ id: t.id, pick: (ts: number[]) => ts[j] as number })),
    { id: 'public', pick: (ts: number[]) => ts.reduce((a, b) => a + b, 0) },
  ];
  const baseTs = baseScore?.tracks.map((t) => t.scored_s) ?? [];

  const ranges: RoleRange[] = [];
  const joint: { role: Role; scope: string; kind: 'best' | 'worst'; design: Design }[] = [];
  const pending: Omit<
    RoleRange,
    'best_s' | 'worst_s' | 'range_s' | 'range_pct' | 'joint_best' | 'joint_worst'
  >[] = [];
  const singles = new Map<string, { best: number; worst: number }>();
  for (const role of Object.keys(ROLES) as Role[]) {
    const params = ROLES[role] as readonly Parameter[];
    for (const scope of scopes) {
      const best = structuredClone(base);
      const worst = structuredClone(base);
      let lo = scope.pick(baseTs);
      let hi = lo;
      let top = { name: '', pct: -1 };
      for (const p of params) {
        // Gearing has two sweep rows (count and ratio scale); use the one with the widest span.
        let pBest: { s: number; d: Design } | null = null;
        let pWorst: { s: number; d: Design } | null = null;
        rows.forEach((r, ri) => {
          if (r.parameter !== p) return;
          let rlo = Infinity;
          let rhi = -Infinity;
          r.designs.forEach((d, i) => {
            const ts = times[ri]?.[i];
            if (!ts) return;
            const s = scope.pick(ts);
            rlo = Math.min(rlo, s);
            rhi = Math.max(rhi, s);
            if (!pBest || s < pBest.s) pBest = { s, d };
            if (!pWorst || s > pWorst.s) pWorst = { s, d };
          });
          const pct = ((rhi - rlo) / rlo) * 100;
          if (pct > top.pct) top = { name: r.name, pct };
        });
        const b = pBest as { s: number; d: Design } | null;
        const w = pWorst as { s: number; d: Design } | null;
        if (b) {
          copyParam(best, b.d, p);
          lo = Math.min(lo, b.s);
        }
        if (w) {
          copyParam(worst, w.d, p);
          hi = Math.max(hi, w.s);
        }
      }
      singles.set(`${role}|${scope.id}`, { best: lo, worst: hi });
      joint.push({ role, scope: scope.id, kind: 'best', design: best });
      joint.push({ role, scope: scope.id, kind: 'worst', design: worst });
      pending.push({
        role,
        scope: scope.id,
        base_s: scope.pick(baseTs),
        top_parameter: top.name,
        top_parameter_pct: Math.round(top.pct * 100) / 100,
      });
    }
  }
  const jointLegal = joint.filter((j) => isLegal(j.design, rs));
  const jointScores = await ev.score(
    jointLegal.map((j) => j.design),
    pub,
  );
  const jointTime = new Map<string, number>();
  jointLegal.forEach((j, i) => {
    const ts = jointScores[i]?.tracks.map((t) => t.scored_s) ?? [];
    const scope = scopes.find((s) => s.id === j.scope);
    if (scope) jointTime.set(`${j.role}|${j.scope}|${j.kind}`, scope.pick(ts));
  });
  for (const p of pending) {
    const s = singles.get(`${p.role}|${p.scope}`) as { best: number; worst: number };
    const jb = jointTime.get(`${p.role}|${p.scope}|best`);
    const jw = jointTime.get(`${p.role}|${p.scope}|worst`);
    const best = Math.min(s.best, jb ?? Infinity);
    const worst = Math.max(s.worst, jw ?? -Infinity);
    const r3 = (x: number): number => Math.round(x * 1000) / 1000;
    ranges.push({
      ...p,
      best_s: r3(best),
      worst_s: r3(worst),
      range_s: r3(worst - best),
      range_pct: Math.round(((worst - best) / best) * 10000) / 100,
      joint_best: jb !== undefined && jb <= s.best,
      joint_worst: jw !== undefined && jw >= s.worst,
      repolished: repolished(data, p.role, p.scope, pub),
    });
  }

  return {
    format: ROLES_FORMAT,
    sim_version: ev.simVersion,
    ruleset_id: rs.id,
    ruleset_hash: ev.rulesetHash,
    base_source: {
      sim_version: data.sim_version,
      ruleset_hash: data.ruleset_hash,
      winner: 'public',
      name: data.winners.public.name,
      from: data.winners.public.from,
    },
    tracks: pub.map((t) => t.id),
    base,
    ranges,
    spend: spendTable(data, rs),
  };
}

/** Spread of the re-polished studies that hold this seat's choices, on one scope. */
function repolished(
  data: BalanceData,
  role: Role,
  scope: string,
  pub: readonly TrackRef[],
): RoleRange['repolished'] {
  const kind = pub.find((t) => t.id === scope)?.kind;
  const groups: Record<Role, string[]> = {
    aero: [],
    powertrain: ['drivetrain'],
    chassis: ['brake_tier'],
    race_engineer: ['compound', 'width'],
  };
  const xs: number[] = [];
  const sources: string[] = [];
  if (kind) {
    for (const g of groups[role]) {
      const rows = data.choices.filter((c) => c.group === g && c.objective === kind);
      if (rows.length > 1) {
        xs.push(...rows.map((c) => c.total_s));
        sources.push(`${g} choice searches`);
      }
    }
    const own = ROLES[role] as readonly Parameter[];
    const e = data.endpoint.filter((r) => r.objective === kind && own.includes(r.parameter));
    if (e.length) {
      xs.push(...e.flatMap((r) => [r.winner_s, r.pinned_s]));
      sources.push(`pinned endpoints (${[...new Set(e.map((r) => r.parameter))].join(', ')})`);
    }
  } else if (role === 'powertrain' && data.archetypes.length) {
    xs.push(...data.archetypes.filter((a) => a.objective === 'public').map((a) => a.total_s));
    sources.push('engine x drivetrain archetypes');
  }
  if (xs.length < 2) return undefined;
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  return {
    source: sources.join(', '),
    spread_s: Math.round((hi - lo) * 1000) / 1000,
    spread_pct: Math.round(((hi - lo) / lo) * 10000) / 100,
  };
}

const ROLE_NAMES: Record<Role, string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
};

export function rolesMarkdown(study: RoleStudy, pub: readonly TrackRef[], rs: Ruleset): string {
  const out: string[] = [];
  out.push('## Seats: how much each one controls');
  out.push('');
  out.push(
    'For a four-agent team (aero: aero; powertrain: engine, drivetrain, gears; chassis: wheelbase, ' +
      'track width, weight distribution, roll stiffness, brakes; race engineer: tires). From the ' +
      'public winner, each seat’s range is its worst legal setting minus its best, with the rest ' +
      'of the car fixed: every parameter of the seat swept one at a time, then the per-parameter best ' +
      '(and worst) values combined into one car and scored (marked * when that combination was ' +
      'illegal or not the extreme, so the single-parameter extreme is used). Re-polished spread: the ' +
      'balance searches that held this seat’s choice and re-optimized the rest of the car ' +
      '(choice searches per track, engine and drivetrain archetypes on the public total, aero and ' +
      'chassis endpoint tests per track). Produced by `node packages/baselines/dist/cli.js roles`.',
  );
  out.push('');
  const b = study.base;
  const baseTotal = study.ranges.find((r) => r.scope === 'public')?.base_s;
  out.push(
    `Base car: the public winner in \`balance.json\` (\`${study.base_source.name}\`, polished from ` +
      `${study.base_source.from}): engine tier ${b.powertrain.engine_tier} ${b.powertrain.drivetrain}, ` +
      `${b.powertrain.gear_ratios.length} gears, ${b.tires.compound} ${b.tires.width} tires, brake tier ` +
      `${b.brakes.size_tier}, aero ${b.aero.splitter_pct} / ${b.aero.rear_wing_pct}, public total ` +
      `${baseTotal === undefined ? '-' : baseTotal.toFixed(3)} s. Scored on simulator ` +
      `${study.sim_version}, ruleset \`${study.ruleset_id}\` with content hash \`${study.ruleset_hash}\`.`,
  );
  out.push('');
  const scopes = [
    ...pub.map((t) => ({ id: t.id, label: `${t.name} (${t.kind})` })),
    { id: 'public', label: 'Public total' },
  ];
  out.push(`| Seat | ${scopes.map((s) => s.label).join(' | ')} | Largest single parameter |`);
  out.push(`| --- | ${scopes.map(() => '---:').join(' | ')} | --- |`);
  for (const role of Object.keys(ROLES) as Role[]) {
    const cells = scopes.map((s) => {
      const r = study.ranges.find((x) => x.role === role && x.scope === s.id);
      if (!r) return '';
      const star = r.joint_best && r.joint_worst ? '' : '*';
      const rp = r.repolished ? ` (re-polished ${r.repolished.spread_s.toFixed(2)} s)` : '';
      return `${r.range_s.toFixed(2)} s, ${r.range_pct.toFixed(1)}%${star}${rp}`;
    });
    const pubRow = study.ranges.find((x) => x.role === role && x.scope === 'public');
    out.push(
      `| ${ROLE_NAMES[role]} | ${cells.join(' | ')} | ${pubRow ? `${pubRow.top_parameter} (${pubRow.top_parameter_pct.toFixed(1)}% on the public total)` : ''} |`,
    );
  }
  out.push('');
  out.push(
    `Budget each seat spends in the best cars (cap ${rs.budget_cap} points; chassis pays only for brakes):`,
  );
  out.push('');
  out.push(
    `| Car | ${(Object.keys(ROLES) as Role[]).map((r) => ROLE_NAMES[r]).join(' | ')} | Total |`,
  );
  out.push(`| --- | ${(Object.keys(ROLES) as Role[]).map(() => '---:').join(' | ')} | ---: |`);
  for (const s of study.spend) {
    out.push(
      `| ${s.car} | ${(Object.keys(ROLES) as Role[]).map((r) => s.spend[r].toFixed(1)).join(' | ')} | ${s.total.toFixed(1)} |`,
    );
  }
  out.push('');
  const pubRanges = study.ranges
    .filter((r) => r.scope === 'public')
    .sort((a, b) => b.range_s - a.range_s);
  const share = (role: Role): number => {
    const xs = study.spend.map((s) => s.spend[role] / s.total);
    return (xs.reduce((a, b) => a + b, 0) / xs.length) * 100;
  };
  const byShare = (Object.keys(ROLES) as Role[])
    .map((r) => ({ r, pct: share(r) }))
    .sort((a, b) => b.pct - a.pct);
  const top = pubRanges[0];
  const low = pubRanges[pubRanges.length - 1];
  const most = byShare[0];
  const least = byShare[byShare.length - 1];
  const name = (r: Role): string => ROLE_NAMES[r].toLowerCase();
  if (top && low && most && least) {
    const pubTop = top.top_parameter_pct;
    out.push(
      `On the public total, from each seat's best legal setting to its worst: ` +
        `${pubRanges.map((r) => `${name(r.role)} ${r.range_pct.toFixed(1)}%`).join(', ')}. ` +
        `${ROLE_NAMES[top.role]} controls the most lap time and ${name(low.role)} the least` +
        (pubTop >= top.range_pct / 2
          ? `; most of the ${name(top.role)} range is one parameter, ${top.top_parameter} ` +
            `(${pubTop.toFixed(1)}% on its own)`
          : '') +
        `. Mean share of the budget across these ${study.spend.length} winners: ` +
        `${byShare.map((x) => `${name(x.r)} ${x.pct.toFixed(0)}%`).join(', ')}, so ` +
        `${name(most.r)} spends the most and ${name(least.r)} the least.` +
        (top.range_pct >= 2 * low.range_pct
          ? ' The table is uneven; that is a property of this ruleset, stated here and not tuned for.'
          : ''),
    );
    out.push('');
  }
  return out.join('\n');
}
