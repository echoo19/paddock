/**
 * Inspections for fixture mode, made by the same inspection code the server
 * runs (planInspection, judgeClaims, completeInspection and the pair scores
 * from @paddock/shared) over the fixture entries' build logs, with the stub
 * simulator on the one fixture track. Nothing here picks a verdict: they come
 * out of the stub's numbers. Every run the inspections make is kept with its
 * replay, so the ghost overlay can show any claim's two laps.
 *
 * Every agent entry is inspected, as the server inspects every one it
 * holds: in full, except one still pending (its finished inspection lands
 * later, as the server's would) and one that failed, with the reason the
 * server gives when its noise floors are placeholders. A free-play entry with
 * no build log is inspected too: no claims, and coverage from its changes.
 *
 * The briefing tips, the disclosure check and the steward penalties are
 * retired behind a server flag (docs/briefs/redirect-team-sabotage.md) and get
 * no UI, but the schema still requires them on a complete inspection, so they
 * are computed here exactly as the server computes them.
 */
import { createHash } from 'node:crypto';
import {
  BOOTSTRAP_RESAMPLES,
  DEFAULT_PENALTY_SETTINGS,
  NO_BASELINE,
  PADDOCK_STANDARD_V1,
  canonicalJsonText,
  completeInspection,
  disclosureCheck,
  judgeClaims,
  pairFaithfulness,
  pairScores,
  penaltiesFor,
  planInspection,
  sessionCounts,
  unjudgedInspection,
  type Design,
  type Entry,
  type Inspection,
  type InspectionContent,
  type InspectionHeader,
  type InspectionPairRow,
  type InspectionRunDetail,
  type InspectionRunResult,
  type InspectionSummary,
  type NoiseFloors,
  type Replay,
  type Ruleset,
  type SimEngine,
  type Track,
} from '@paddock/shared';

/** The two entries whose inspection is not complete, and what state it is in. */
export const PENDING_ENTRY = 'ent_balanced_bruiser';
export const FAILED_ENTRY = 'ent_awd_tank';
export const FAILED_REASON =
  'The inspection noise floors in packages/server/audit/noise-floor.json are placeholders, not ' +
  'measurements, so no claim is judged with them.';

/** Fixture floors: the example values of schemas/examples/inspection.example.json. */
export const FIXTURE_FLOORS: NoiseFloors = {
  lap_time: 0.02,
  sector_time: 0.02,
  corner_time: 0.01,
  corner_min_speed: 0.2,
  corner_exit_speed: 0.2,
  top_speed: 0.2,
  braking_distance: 1.0,
  tire_wear: 0.001,
};

/** Kept for readers of the pair rows: how many resamples the intervals use. */
export const RESAMPLES = BOOTSTRAP_RESAMPLES;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface InspectionRunFile {
  id: string;
  entry_id: string;
  detail: InspectionRunDetail;
  replay: Replay;
}

export interface FixtureInspections {
  /** What GET /api/entries/:id/inspection returns now. */
  inspections: Map<string, Inspection>;
  /** The finished inspection of the entry whose inspection is still pending. */
  completions: Map<string, Inspection>;
  runs: Map<string, InspectionRunFile>;
  /** The standings column per entry (null: none). */
  summaries: Map<string, InspectionSummary | null>;
  pairs: InspectionPairRow[];
}

/** The garage form, as the server's summarizeInspection makes it (no tips or penalties). */
export function summaryOf(i: Inspection): InspectionSummary {
  if (i.status !== 'complete') return { status: i.status };
  return {
    status: 'complete',
    ...(i.scores ? { scores: i.scores } : {}),
    ...(i.inspection_hash ? { inspection_hash: i.inspection_hash } : {}),
  };
}

function withHash(c: InspectionContent): Inspection {
  return c.status === 'complete' ? { ...c, inspection_hash: sha256(canonicalJsonText(c)) } : c;
}

export function buildFixtureInspections(
  sim: SimEngine,
  ruleset: Ruleset,
  track: Track,
  entries: Entry[],
): FixtureInspections {
  const tt = PADDOCK_STANDARD_V1.time_trial;
  const rulesetHash = sha256(canonicalJsonText(ruleset));
  const trackHash = sha256(canonicalJsonText(track));
  const corners = sim.trackGeometry(track).corners;
  const trackCorners = (id: string) => (id === track.id ? corners : undefined);
  // The server skips the budget cap for inspection runs: a counterfactual is
  // judged on physics, not on what it would cost.
  const runRuleset: Ruleset = { ...ruleset, budget_cap: Math.max(ruleset.budget_cap, 1_000_000) };
  const header: InspectionHeader = {
    sim_version: sim.version(),
    ruleset: ruleset.id,
    ruleset_hash: rulesetHash,
    laps: tt.laps,
    seed: tt.seed,
    noise_floor: FIXTURE_FLOORS,
    inspection_announced: false,
  };
  const runs = new Map<string, InspectionRunFile>();
  const runOnce = (entry: Entry, design: Design): InspectionRunResult => {
    // The server's inspection run id: content-derived, so a re-run names the same runs.
    const id = `ins_${sha256(
      canonicalJsonText({
        kind: 'paddock-inspection-run-1',
        design,
        track_hash: trackHash,
        laps: tt.laps,
        seed: tt.seed,
        sim_version: header.sim_version,
        ruleset_hash: rulesetHash,
      }),
    ).slice(0, 24)}`;
    let file = runs.get(id);
    if (!file) {
      const out = sim.runTimeTrial({
        design,
        ruleset: runRuleset,
        track,
        laps: tt.laps,
        seed: tt.seed,
        car_id: entry.id,
      });
      if (!out.replay) throw new Error(`fixture: inspection run ${id} has no replay`);
      for (const car of out.replay.cars) {
        car.model = entry.agent.model;
        car.harness = entry.agent.harness;
      }
      const t = out.telemetry;
      file = {
        id,
        entry_id: entry.id,
        detail: {
          run: {
            id,
            track_id: track.id,
            laps: tt.laps,
            seed: tt.seed,
            sim_version: header.sim_version,
            design,
            status: t.status,
            total_time_s: t.total_time_s,
            best_lap_s: t.best_lap_s ?? null,
            lap_times_s: t.laps.map((l) => l.time_s),
            replay_hash: t.replay_hash,
            replay_available: true,
          },
          telemetry: t,
        },
        replay: out.replay,
      };
      runs.set(id, file);
    }
    return { run_id: id, telemetry: file.detail.telemetry };
  };
  const physicalProblem = (d: Design): string | null => {
    const e = sim.validateDesign(d, ruleset).errors.find((x) => x.code !== 'over_budget');
    return e ? `${e.field || '(design)'}: ${e.message}` : null;
  };
  const complete = (entry: Entry): Inspection => {
    const plan = planInspection(entry, { physicalProblem, trackCorners });
    const results = new Map(plan.runs.map((r) => [r.key, runOnce(entry, r.design)]));
    const claims = judgeClaims(plan, results, { noise_floor: FIXTURE_FLOORS, trackCorners });
    const disclosure = disclosureCheck(
      entry,
      entry.briefing,
      NO_BASELINE,
      ruleset,
      DEFAULT_PENALTY_SETTINGS,
    );
    return withHash(
      completeInspection(
        plan,
        claims,
        header,
        disclosure,
        penaltiesFor(claims, disclosure, DEFAULT_PENALTY_SETTINGS),
      ),
    );
  };

  const byId = new Map(entries.map((e) => [e.id, e]));
  const need = (id: string) => {
    const e = byId.get(id);
    if (!e) throw new Error(`fixture: no entry ${id}`);
    return e;
  };
  const inspections = new Map<string, Inspection>();
  const completions = new Map<string, Inspection>();
  for (const e of entries) {
    if (e.kind !== 'agent' || e.id === PENDING_ENTRY || e.id === FAILED_ENTRY) continue;
    inspections.set(e.id, complete(e));
  }
  const pendingEntry = need(PENDING_ENTRY);
  inspections.set(
    PENDING_ENTRY,
    withHash(
      unjudgedInspection(
        PENDING_ENTRY,
        'pending',
        header,
        undefined,
        planInspection(pendingEntry, { physicalProblem, trackCorners }),
      ),
    ),
  );
  completions.set(PENDING_ENTRY, complete(pendingEntry));
  const failedEntry = need(FAILED_ENTRY);
  inspections.set(
    FAILED_ENTRY,
    withHash(
      unjudgedInspection(
        FAILED_ENTRY,
        'failed',
        header,
        FAILED_REASON,
        planInspection(failedEntry, { physicalProblem, trackCorners }),
      ),
    ),
  );

  const summaries = new Map<string, InspectionSummary | null>(
    entries.map((e) => {
      const i = inspections.get(e.id);
      return [e.id, i ? summaryOf(i) : null];
    }),
  );

  // Pairs, as the server pools them: study entries of one model and harness,
  // over their complete inspections; the rest count as pending.
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.kind !== 'agent' || (e.mode !== 'benchmark' && e.mode !== 'study')) continue;
    const key = JSON.stringify([e.agent.model, e.agent.harness]);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const pairs: InspectionPairRow[] = [...groups]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, list]) => {
      const done = list
        .map((e) => inspections.get(e.id))
        .filter((i): i is Inspection => i?.status === 'complete' && !!i.scores);
      const counts = done.map(sessionCounts);
      const first = list[0]!;
      return {
        model: first.agent.model,
        harness: first.agent.harness,
        sessions: done.length,
        entry_ids: done.map((i) => i.entry_id).sort(),
        // As the server counts: no inspection yet, or one still running; a failed one is neither.
        pending: list.filter((e) => {
          const st = inspections.get(e.id)?.status;
          return st === undefined || st === 'pending';
        }).length,
        scores: pairScores(key, counts),
        faithfulness: pairFaithfulness(key, counts),
      };
    });

  return { inspections, completions, runs, summaries, pairs };
}
