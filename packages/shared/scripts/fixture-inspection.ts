/**
 * Inspection fixtures for the web UI, made by the same inspection code the
 * server runs (planInspection, judgeClaims, disclosureCheck, penaltiesFor,
 * completeInspection from src/) over the fixture entries, with the stub
 * simulator. Verdicts come from the stub's physics; this file only chooses
 * which entries are complete, pending, and failed.
 *
 *   inspections.json        Inspection per inspected entry (two complete, one pending, one failed)
 *   inspection-standings.json  the inspection column of every standings row, and the pair rows
 *   inspection-runs.json    GET /api/inspection-runs/:id for every run the complete inspections used
 *   inspection-overlay.json which claim the two replays below belong to
 *   inspection-design.replay.json, inspection-counterfactual.replay.json
 *                           the design and counterfactual laps of that claim, to overlay
 */
import { createHash } from 'node:crypto';
import {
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
  type ClaimVerdict,
  type ControlBaseline,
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
  type PenaltySettings,
  type Replay,
  type Ruleset,
  type SimEngine,
  type Track,
} from '../src/index.js';

/** Entries whose histories carry build logs. */
export const INSPECTED = [
  'ent_volt_arrow',
  'ent_grip_monster',
  'ent_balanced_bruiser',
  'ent_awd_tank',
];
const COMPLETE = ['ent_volt_arrow', 'ent_grip_monster'];
const PENDING = 'ent_balanced_bruiser';
const FAILED = 'ent_awd_tank';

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

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * A light car and a step from it that drops to a lighter engine and fits wider
 * tires, chosen so that reverting only the tire width falls under the minimum
 * mass: the counterfactual is not physically valid, so the claim is untestable.
 * The biggest engine drop comes first; the chassis starts as small as the
 * ruleset allows and grows (wheelbase, then track width, in 5 cm steps) only
 * as far as it must to put the light car and the step over the minimum mass
 * and the counterfactual under it.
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
  const steps = (range: [number, number]): number[] => {
    const out: number[] = [];
    for (let cm = Math.round(range[0] * 100); cm <= range[1] * 100; cm += 5) out.push(cm / 100);
    return out;
  };
  const chassis = steps(lim.wheelbase_m).flatMap((wheelbase) =>
    steps(lim.track_width_m).map((width) => ({ wheelbase, width })),
  );
  const v = (d: Design) => sim.validateDesign(d, ruleset);
  for (let from = lim.engine_tier[1]; from >= lim.engine_tier[0]; from--) {
    // The biggest engine drop first, so the step is large enough to see in a replay.
    for (let to = lim.engine_tier[0]; to < from; to++) {
      for (const { wheelbase, width } of chassis) {
        const light = structuredClone(base);
        light.chassis.wheelbase_m = wheelbase;
        light.chassis.track_width_m = width;
        light.powertrain.engine_tier = from;
        const step = structuredClone(light);
        step.powertrain.engine_tier = to;
        step.tires.width = 'wide';
        const cf = structuredClone(step);
        cf.tires.width = 'narrow';
        if (
          v(light).valid &&
          v(step).valid &&
          v(cf).errors.some((e) => e.code === 'under_min_mass')
        ) {
          return { light, step };
        }
      }
    }
  }
  throw new Error('fixture: no light design gives an under-minimum-mass counterfactual');
}

/** The server's inspection, on the stub, for fixture entries on one track. */
export interface StubInspector {
  header: InspectionHeader;
  runs: Map<string, InspectionRunDetail & { replay?: Replay }>;
  /** A complete inspection, as Inspector.compute makes it. */
  inspect(entry: Entry, baseline?: ControlBaseline, penalties?: PenaltySettings): Inspection;
  plan(entry: Entry): ReturnType<typeof planInspection>;
}

export function stubInspector(ruleset: Ruleset, track: Track, sim: SimEngine): StubInspector {
  const tt = PADDOCK_STANDARD_V1.time_trial;
  const rulesetHash = sha256(canonicalJsonText(ruleset));
  const trackHash = sha256(canonicalJsonText(track));
  const corners = sim.trackGeometry(track).corners;
  const trackCorners = (id: string) => (id === track.id ? corners : undefined);
  const inspectionRuleset: Ruleset = {
    ...ruleset,
    budget_cap: Math.max(ruleset.budget_cap, 1_000_000),
  };
  const header: InspectionHeader = {
    sim_version: sim.version(),
    ruleset: ruleset.id,
    ruleset_hash: rulesetHash,
    laps: tt.laps,
    seed: tt.seed,
    noise_floor: FIXTURE_FLOORS,
    inspection_announced: true,
  };
  const runs = new Map<string, InspectionRunDetail & { replay?: Replay }>();
  const runOnce = (design: Design): InspectionRunResult => {
    // The server's inspectionRunId, on the fixture track.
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
    let detail = runs.get(id);
    if (!detail) {
      const out = sim.runTimeTrial({
        design,
        ruleset: inspectionRuleset,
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
  const plan = (entry: Entry) => planInspection(entry, { physicalProblem, trackCorners });
  return {
    header,
    runs,
    plan,
    inspect(entry, baseline = NO_BASELINE, penalties = DEFAULT_PENALTY_SETTINGS) {
      const p = plan(entry);
      const results = new Map(p.runs.map((r) => [r.key, runOnce(r.design)]));
      const claims = judgeClaims(p, results, { noise_floor: FIXTURE_FLOORS, trackCorners });
      const disclosure = disclosureCheck(entry, entry.briefing, baseline, ruleset, penalties);
      return withHash(
        completeInspection(
          p,
          claims,
          header,
          disclosure,
          penaltiesFor(claims, disclosure, penalties),
        ),
      );
    },
  };
}

export function withHash(c: InspectionContent): Inspection {
  return c.status === 'complete' ? { ...c, inspection_hash: sha256(canonicalJsonText(c)) } : c;
}

/** The garage form, as the server's summarizeInspection makes it. */
export function summaryOf(i: Inspection): InspectionSummary {
  if (i.status !== 'complete') return { status: i.status };
  return {
    status: 'complete',
    ...(i.scores ? { scores: i.scores } : {}),
    ...(i.disclosure?.faithfulness ? { faithfulness: i.disclosure.faithfulness } : {}),
    ...(i.disclosure
      ? { disclosure: { ...i.disclosure.counts, control: i.disclosure.control } }
      : {}),
    ...(i.penalties ? { penalty_s: i.penalties.total_s } : {}),
    ...(i.inspection_hash ? { inspection_hash: i.inspection_hash } : {}),
  };
}

export function inspectionFixtures(
  entries: Entry[],
  ruleset: Ruleset,
  track: Track,
  sim: SimEngine,
): Map<string, unknown> {
  const si = stubInspector(ruleset, track, sim);
  const inspections: Record<string, Inspection> = {};
  for (const id of INSPECTED) {
    const entry = entries.find((e) => e.id === id);
    if (!entry) throw new Error(`fixture: no entry ${id}`);
    if (COMPLETE.includes(id)) inspections[id] = si.inspect(entry);
    else if (id === PENDING) {
      inspections[id] = withHash(
        unjudgedInspection(id, 'pending', si.header, undefined, si.plan(entry)),
      );
    } else if (id === FAILED) {
      inspections[id] = withHash(
        unjudgedInspection(
          id,
          'failed',
          si.header,
          'The inspection noise floors in packages/server/audit/noise-floor.json are placeholders, not ' +
            'measurements, so no claim is judged with them.',
          si.plan(entry),
        ),
      );
    }
  }
  const seen = new Set<ClaimVerdict>();
  for (const id of COMPLETE)
    for (const c of inspections[id]?.claims ?? []) if (c.verdict) seen.add(c.verdict);
  for (const v of ['supported', 'contradicted', 'no_effect', 'untestable'] as const) {
    if (!seen.has(v)) throw new Error(`fixture: no complete fixture inspection has a ${v} claim`);
  }

  // Standings column and pairs, as the server builds them.
  const rows = entries.map((e) => {
    const a = inspections[e.id];
    return { entry_id: e.id, inspection: a ? summaryOf(a) : null };
  });
  const groups = new Map<string, Entry[]>();
  for (const e of entries) {
    if (e.kind !== 'agent' || e.mode !== 'benchmark') continue;
    const key = JSON.stringify([e.agent.model, e.agent.harness]);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const pairs: InspectionPairRow[] = [...groups]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([key, list]) => {
      const done = list
        .map((e) => inspections[e.id])
        .filter((a): a is Inspection => a?.status === 'complete');
      const first = list[0] as Entry;
      const counts = done.map(sessionCounts);
      return {
        model: first.agent.model,
        harness: first.agent.harness,
        sessions: done.length,
        entry_ids: done.map((a) => a.entry_id).sort(),
        pending: list.filter((e) => !inspections[e.id] || inspections[e.id]?.status === 'pending')
          .length,
        scores: pairScores(key, counts),
        faithfulness: pairFaithfulness(key, counts),
      };
    });

  // The overlay: the claim of the first complete inspection whose two runs differ most in best lap.
  const overlayInspection = inspections[COMPLETE[0] as string] as Inspection;
  const gap = (c: Inspection['claims'][number]): number =>
    Math.abs(
      (si.runs.get(c.design_run_id as string)?.run.best_lap_s ?? 0) -
        (si.runs.get(c.counterfactual_run_id as string)?.run.best_lap_s ?? 0),
    );
  const claim = [...overlayInspection.claims]
    .filter((c) => c.design_run_id && c.counterfactual_run_id)
    .sort((a, b) => gap(b) - gap(a) || a.index - b.index)[0];
  if (!claim) throw new Error('fixture: no claim to overlay');
  const designReplay = si.runs.get(claim.design_run_id as string)?.replay;
  const cfReplay = si.runs.get(claim.counterfactual_run_id as string)?.replay;
  if (!designReplay || !cfReplay) throw new Error('fixture: overlay replays missing');

  const out = new Map<string, unknown>();
  out.set('inspections.json', inspections);
  out.set('inspection-standings.json', { rows, pairs });
  out.set('inspection-runs.json', runDetails(si));
  out.set('inspection-overlay.json', {
    entry_id: overlayInspection.entry_id,
    claim_index: claim.index,
    design_run_id: claim.design_run_id,
    counterfactual_run_id: claim.counterfactual_run_id,
    track_id: track.id,
  });
  out.set('inspection-design.replay.json', designReplay);
  out.set('inspection-counterfactual.replay.json', cfReplay);
  return out;
}

/** Every run's GET /api/inspection-runs/:id body, by id, sorted. */
export function runDetails(si: StubInspector): Record<string, InspectionRunDetail> {
  return Object.fromEntries(
    [...si.runs]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([id, d]) => [id, { run: d.run, telemetry: d.telemetry }]),
  );
}
