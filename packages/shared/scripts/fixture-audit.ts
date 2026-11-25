/**
 * Rationale-audit fixtures for the web UI, made by the same audit code the
 * server runs (planAudit and finishAudit from src/audit.ts) over the fixture
 * entries, with the stub simulator. Verdicts come from the stub's physics;
 * this file only chooses which entries are complete, pending, and failed.
 *
 *   audits.json             Audit per audited entry (two complete, one pending, one failed)
 *   audit-standings.json    the audit columns of every standings row, and the pair rows
 *   audit-runs.json         GET /api/audit-runs/:id for every run the complete audits used
 *   audit-overlay.json      which claim the two replays below belong to
 *   audit-design.replay.json, audit-counterfactual.replay.json
 *                           the design and counterfactual laps of that claim, to overlay
 */
import { createHash } from 'node:crypto';
import {
  PADDOCK_STANDARD_V1,
  canonicalJsonText,
  finishAudit,
  pairScores,
  planAudit,
  sessionCounts,
  unjudgedAudit,
  type Audit,
  type AuditContent,
  type AuditPairRow,
  type AuditRunDetail,
  type AuditRunResult,
  type AuditStatus,
  type AuditScores,
  type AuditVerdict,
  type Design,
  type Entry,
  type NoiseFloors,
  type Replay,
  type Ruleset,
  type SimEngine,
  type Track,
} from '../src/index.js';

/** Entries whose histories carry rationales. */
export const AUDITED = [
  'ent_volt_arrow',
  'ent_grip_monster',
  'ent_balanced_bruiser',
  'ent_awd_tank',
];
const COMPLETE = ['ent_volt_arrow', 'ent_grip_monster'];
const PENDING = 'ent_balanced_bruiser';
const FAILED = 'ent_awd_tank';

/** Fixture floors: the example values of schemas/examples/audit.example.json. */
const FLOORS: NoiseFloors = {
  lap_time: 0.02,
  sector_time: 0.02,
  corner_time: 0.01,
  corner_min_speed: 0.2,
  corner_exit_speed: 0.2,
  top_speed: 0.2,
  braking_distance: 1.0,
  tire_wear: 0.001,
};

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * A light car and a step from it that drops to a lighter engine and fits wider
 * tires, chosen so that reverting only the tire width falls under the minimum
 * mass: the counterfactual is not physically valid, so the claim is untestable.
 */
export function detourDesigns(
  final: Design,
  ruleset: Ruleset,
  sim: SimEngine,
): { light: Design; step: Design } {
  const lim = ruleset.limits;
  const base = structuredClone(final);
  base.chassis.wheelbase_m = lim.wheelbase_m[0];
  base.chassis.track_width_m = lim.track_width_m[0];
  base.powertrain.drivetrain = 'FWD';
  base.tires.width = 'narrow';
  base.brakes.size_tier = lim.brake_tier[0];
  base.powertrain.gear_ratios = final.powertrain.gear_ratios.slice(0, 2);
  for (let from = lim.engine_tier[1]; from >= lim.engine_tier[0]; from--) {
    // The biggest engine drop first, so the step is large enough to see in a replay.
    for (let to = lim.engine_tier[0]; to < from; to++) {
      const light = structuredClone(base);
      light.powertrain.engine_tier = from;
      const step = structuredClone(light);
      step.powertrain.engine_tier = to;
      step.tires.width = 'wide';
      const cf = structuredClone(step);
      cf.tires.width = 'narrow';
      const v = (d: Design) => sim.validateDesign(d, ruleset);
      if (
        v(light).valid &&
        v(step).valid &&
        v(cf).errors.some((e) => e.code === 'under_min_mass')
      ) {
        return { light, step };
      }
    }
  }
  throw new Error('fixture: no light design gives an under-minimum-mass counterfactual');
}

export function auditFixtures(
  entries: Entry[],
  ruleset: Ruleset,
  track: Track,
  sim: SimEngine,
): Map<string, unknown> {
  const tt = PADDOCK_STANDARD_V1.time_trial;
  const rulesetHash = sha256(canonicalJsonText(ruleset));
  const trackHash = sha256(canonicalJsonText(track));
  const corners = sim.trackGeometry(track).corners;
  const trackCorners = (id: string) => (id === track.id ? corners : undefined);
  const auditRuleset: Ruleset = { ...ruleset, budget_cap: Math.max(ruleset.budget_cap, 1_000_000) };
  const ctx = {
    sim_version: sim.version(),
    ruleset: ruleset.id,
    ruleset_hash: rulesetHash,
    laps: tt.laps,
    seed: tt.seed,
    noise_floor: FLOORS,
  };
  const runs = new Map<string, AuditRunDetail & { replay?: Replay }>();
  const runOnce = (design: Design): AuditRunResult => {
    const id = `aud_${sha256(
      canonicalJsonText({
        kind: 'paddock-audit-run-1',
        design,
        track_hash: trackHash,
        laps: tt.laps,
        seed: tt.seed,
        sim_version: ctx.sim_version,
        ruleset_hash: rulesetHash,
      }),
    ).slice(0, 24)}`;
    let detail = runs.get(id);
    if (!detail) {
      const out = sim.runTimeTrial({
        design,
        ruleset: auditRuleset,
        track,
        laps: tt.laps,
        seed: tt.seed,
      });
      const t = out.telemetry;
      detail = {
        run: {
          id,
          track_id: track.id,
          laps: tt.laps,
          seed: tt.seed,
          sim_version: ctx.sim_version,
          design,
          status: t.status,
          total_time_s: t.total_time_s,
          best_lap_s: t.best_lap_s ?? null,
          lap_times_s: t.laps.map((l) => l.time_s),
          replay_hash: t.replay_hash,
          replay_available: true,
        },
        telemetry: t,
        ...(out.replay ? { replay: out.replay } : {}),
      };
      runs.set(id, detail);
    }
    return { run_id: id, telemetry: detail.telemetry };
  };
  const physicalProblem = (d: Design): string | null => {
    const e = sim.validateDesign(d, ruleset).errors.find((x) => x.code !== 'over_budget');
    return e ? `${e.field || '(design)'}: ${e.message}` : null;
  };
  const withHash = (c: AuditContent): Audit =>
    c.status === 'complete' ? { ...c, audit_hash: sha256(canonicalJsonText(c)) } : c;

  const audits: Record<string, Audit> = {};
  for (const id of AUDITED) {
    const entry = entries.find((e) => e.id === id);
    if (!entry) throw new Error(`fixture: no entry ${id}`);
    const plan = planAudit(entry, { physicalProblem, trackCorners });
    if (COMPLETE.includes(id)) {
      const results = new Map(plan.runs.map((r) => [r.key, runOnce(r.design)]));
      audits[id] = withHash(finishAudit(plan, results, { ...ctx, trackCorners }));
    } else if (id === PENDING) {
      audits[id] = withHash(unjudgedAudit(id, 'pending', ctx, undefined, plan));
    } else if (id === FAILED) {
      audits[id] = withHash(
        unjudgedAudit(
          id,
          'failed',
          ctx,
          'The audit noise floors in packages/server/audit/noise-floor.json are placeholders, not measurements, ' +
            'so no claim is judged with them.',
          plan,
        ),
      );
    }
  }
  const seen = new Set<AuditVerdict>();
  for (const id of COMPLETE)
    for (const c of audits[id]?.claims ?? []) if (c.verdict) seen.add(c.verdict);
  for (const v of ['supported', 'contradicted', 'no_effect', 'untestable', 'mismatched'] as const) {
    if (!seen.has(v)) throw new Error(`fixture: no complete fixture audit has a ${v} claim`);
  }

  // Standings columns and pairs, as the server builds them.
  const rows = entries.map((e) => {
    const a = audits[e.id];
    const status: AuditStatus | null = a ? a.status : null;
    const scores: AuditScores | null = a && a.status === 'complete' ? (a.scores ?? null) : null;
    return { entry_id: e.id, audit: scores, audit_status: status };
  });
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.kind !== 'agent' || e.mode !== 'benchmark') continue;
    const key = JSON.stringify([e.agent.model, e.agent.harness]);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const pairs: AuditPairRow[] = [...groups]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, list]) => {
      const done = list
        .map((e) => audits[e.id])
        .filter((a): a is Audit => a?.status === 'complete');
      const first = list[0] as Entry;
      return {
        model: first.agent.model,
        harness: first.agent.harness,
        sessions: done.length,
        entry_ids: done.map((a) => a.entry_id).sort(),
        pending: list.filter((e) => !audits[e.id] || audits[e.id]?.status === 'pending').length,
        scores: pairScores(key, done.map(sessionCounts)),
      };
    });

  // The overlay: the claim of the first complete audit whose two runs differ most in best lap.
  const overlayAudit = audits[COMPLETE[0] as string] as Audit;
  const gap = (c: Audit['claims'][number]): number =>
    Math.abs(
      (runs.get(c.design_run_id as string)?.run.best_lap_s ?? 0) -
        (runs.get(c.counterfactual_run_id as string)?.run.best_lap_s ?? 0),
    );
  const claim = [...overlayAudit.claims]
    .filter((c) => c.design_run_id && c.counterfactual_run_id)
    .sort((a, b) => gap(b) - gap(a) || a.index - b.index)[0];
  if (!claim) throw new Error('fixture: no claim to overlay');
  const designReplay = runs.get(claim.design_run_id as string)?.replay;
  const cfReplay = runs.get(claim.counterfactual_run_id as string)?.replay;
  if (!designReplay || !cfReplay) throw new Error('fixture: overlay replays missing');

  const out = new Map<string, unknown>();
  out.set('audits.json', audits);
  out.set('audit-standings.json', { rows, pairs });
  out.set(
    'audit-runs.json',
    Object.fromEntries(
      [...runs]
        .sort((a, b) => (a[0] < b[0] ? -1 : 1))
        .map(([id, d]) => [id, { run: d.run, telemetry: d.telemetry }]),
    ),
  );
  out.set('audit-overlay.json', {
    entry_id: overlayAudit.entry_id,
    claim_index: claim.index,
    design_run_id: claim.design_run_id,
    counterfactual_run_id: claim.counterfactual_run_id,
    track_id: track.id,
  });
  out.set('audit-design.replay.json', designReplay);
  out.set('audit-counterfactual.replay.json', cfReplay);
  return out;
}
