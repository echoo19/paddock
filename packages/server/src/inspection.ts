/**
 * The stewards' inspection, server side: runs the truth-check plan from
 * @paddock/shared on the worker pool as background work after an entry is
 * submitted, adds the disclosure check and the penalties, stores every
 * inspection time trial (telemetry and replay) in its own table, and stores
 * the Inspection per entry. Inspection runs never touch a session's test
 * budget or its test runs, and nothing here is reachable by an agent before
 * its session submits (the tools layer enforces that).
 *
 * Deterministic re-runs: the first inspection of an entry records the control
 * baseline it used (entry ids), the penalty settings, and whether inspection
 * was announced. A re-run reuses that record, so its result and hash are
 * identical; only `refresh` reads them anew.
 */
import {
  PADDOCK_STANDARD_V1,
  SimError,
  completeInspection,
  disclosureCheck,
  judgeClaims,
  pairFaithfulness,
  pairScores,
  penaltiesFor,
  planInspection,
  sessionCounts,
  unjudgedInspection,
  ZERO_FLOORS,
  type ControlBaseline,
  type Design,
  type Entry,
  type Inspection,
  type InspectionContent,
  type InspectionHeader,
  type InspectionPairRow,
  type InspectionPlan,
  type InspectionRunDetail,
  type InspectionRunRequest,
  type InspectionRunResult,
  type InspectionRunSummary,
  type InspectionStatus,
  type InspectionSummary,
  type PenaltySettings,
  type Replay,
  type Ruleset,
  type Telemetry,
  type TrackCorner,
} from '@paddock/shared';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ToolFailure } from './errors.js';
import { loadNoiseFloors, type LoadedFloors } from './noise-floor.js';
import type { Paddock } from './paddock.js';
import type { LoadedTrack } from './tracks.js';
import { canonicalJson, errorMessage, readJsonGz, sha256Hex, writeJsonGz } from './util.js';

interface InspectionRow {
  entry_id: string;
  status: string;
  sim_version: string;
  ruleset_hash: string;
  floors_hash: string;
  inspection_hash: string;
  inspection_json: string;
  record_json: string;
}

interface InspectionRunRow {
  id: string;
  track_id: string;
  laps: number;
  seed: number;
  sim_version: string;
  design_json: string;
  status: string;
  total_time_s: number;
  best_lap_s: number | null;
  lap_times_json: string;
  replay_hash: string;
}

/** What an inspection judged with, recorded once and reused by every re-run. */
export interface InspectionRecord {
  /** Control entries of the same model and harness, sorted. */
  baseline_entry_ids: string[];
  penalties: PenaltySettings;
  inspection_announced: boolean;
  /**
   * Whether the retired scrutineering features judged this entry: the disclosure check and penalties.
   * Absent in records written before the flag existed, which read as true.
   */
  legacy_scrutineering?: boolean;
}

/** No time for any finding: what an inspection uses with legacy scrutineering off. */
const NO_PENALTIES: PenaltySettings = {
  contradicted_claim_s: 0,
  contradicted_cap_s: 0,
  undisclosed_tip_s: 0,
};

/** The hash an Inspection carries: sha256 of its canonical content without inspection_hash. */
export function inspectionHash(content: InspectionContent): string {
  return sha256Hex(canonicalJson(content));
}

/** A complete inspection carries its hash; pending and failed ones carry none. */
function withHash(content: InspectionContent): Inspection {
  return content.status === 'complete'
    ? { ...content, inspection_hash: inspectionHash(content) }
    : content;
}

/** The simulator accepts budget caps up to 1,000,000 points; no design comes near it. */
const INSPECTION_BUDGET_CAP = 1_000_000;

/**
 * Counterfactual designs skip the budget cap but must pass physical validity.
 * The simulator refuses any over-budget design, so every inspection time trial
 * runs under a copy of the ruleset whose only change is a cap no design can
 * reach. The cap is never read by the physics.
 */
export function inspectionRuleset(ruleset: Ruleset): Ruleset {
  return { ...ruleset, budget_cap: Math.max(ruleset.budget_cap, INSPECTION_BUDGET_CAP) };
}

/** The content-derived id of an inspection time trial. */
export function inspectionRunId(
  design: Design,
  trackHash: string,
  simVersion: string,
  rulesetHash: string,
): string {
  const tt = PADDOCK_STANDARD_V1.time_trial;
  const key = canonicalJson({
    kind: 'paddock-inspection-run-1',
    design,
    track_hash: trackHash,
    laps: tt.laps,
    seed: tt.seed,
    sim_version: simVersion,
    ruleset_hash: rulesetHash,
  });
  return `ins_${sha256Hex(key).slice(0, 24)}`;
}

/** The short form for the garage and standings. */
export function summarizeInspection(
  i: Inspection,
  current: boolean,
  legacy = true,
): InspectionSummary {
  if (!current) return { status: 'pending' };
  if (i.status !== 'complete') return { status: i.status };
  // With legacy scrutineering off the summary is the truth check alone: no disclosure, no penalty.
  if (!legacy)
    return {
      status: 'complete',
      ...(i.scores ? { scores: i.scores } : {}),
      ...(i.inspection_hash ? { inspection_hash: i.inspection_hash } : {}),
    };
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

/** What a race passes for one car: the penalty, and where it came from. */
export interface CarPenalty {
  penalty_s: number;
  inspection_status: InspectionStatus | null;
  inspection_hash?: string;
}

export class Inspector {
  /** The floors loaded at startup, with their status. */
  readonly floors: LoadedFloors;
  private readonly inFlight = new Map<string, Promise<Inspection>>();
  private readonly runsInFlight = new Map<string, Promise<InspectionRunResult>>();
  private readonly ruleset: Ruleset;

  constructor(
    private readonly p: Paddock,
    floorsPath: string,
  ) {
    this.floors = loadNoiseFloors(floorsPath, {
      simVersion: p.simVersion,
      ruleset: p.ruleset,
      rulesetHash: p.rulesetHash,
    });
    if (this.floors.status !== 'ok')
      p.log(`INSPECTION: ${this.floors.message ?? this.floors.status}`);
    this.ruleset = inspectionRuleset(p.ruleset);
  }

  private telemetryPath(id: string): string {
    return join(this.p.dataDir, 'inspection', 'telemetry', `${id}.json.gz`);
  }

  replayPath(id: string): string {
    return join(this.p.dataDir, 'inspection', 'replays', `${id}.json.gz`);
  }

  private header(record: InspectionRecord): InspectionHeader {
    const tt = PADDOCK_STANDARD_V1.time_trial;
    return {
      sim_version: this.p.simVersion,
      ruleset: this.p.ruleset.id,
      ruleset_hash: this.p.rulesetHash,
      laps: tt.laps,
      seed: tt.seed,
      noise_floor:
        this.floors.status === 'ok' && this.floors.file ? this.floors.file.floors : ZERO_FLOORS,
      inspection_announced: record.inspection_announced,
    };
  }

  /** The stored inspection of an entry, or undefined if it has none. */
  get(entryId: string): Inspection | undefined {
    const row = this.row(entryId);
    return row ? (JSON.parse(row.inspection_json) as Inspection) : undefined;
  }

  /** The record the entry's inspection judged with, if it has been inspected. */
  record(entryId: string): InspectionRecord | undefined {
    const row = this.row(entryId);
    return row ? (JSON.parse(row.record_json) as InspectionRecord) : undefined;
  }

  private row(entryId: string): InspectionRow | undefined {
    if (this.p.isClosed) return undefined;
    return this.p.db.prepare('SELECT * FROM inspections WHERE entry_id = ?').get(entryId) as
      InspectionRow | undefined;
  }

  /** True when the stored inspection was made under what this server runs now. */
  isCurrent(entryId: string): boolean {
    const row = this.row(entryId);
    return (
      row !== undefined &&
      row.sim_version === this.p.simVersion &&
      row.ruleset_hash === this.p.rulesetHash &&
      row.floors_hash === this.floors.hash
    );
  }

  /** The garage and standings form: null when the entry has no inspection. */
  summary(entryId: string): InspectionSummary | null {
    const i = this.get(entryId);
    return i
      ? summarizeInspection(i, this.isCurrent(entryId), this.p.settings().legacy_scrutineering)
      : null;
  }

  /**
   * The penalty a car starts a race with: the total of a complete, current
   * inspection; 0 while it is pending or when it failed; 0 with a null status
   * for an entry that has none (a baseline).
   */
  penaltyFor(entryId: string): CarPenalty {
    const i = this.get(entryId);
    if (!i) return { penalty_s: 0, inspection_status: null };
    if (!this.p.settings().legacy_scrutineering)
      return { penalty_s: 0, inspection_status: i.status };
    if (!this.isCurrent(entryId)) return { penalty_s: 0, inspection_status: 'pending' };
    if (i.status !== 'complete' || !i.penalties)
      return { penalty_s: 0, inspection_status: i.status };
    return {
      penalty_s: i.penalties.total_s,
      inspection_status: 'complete',
      ...(i.inspection_hash ? { inspection_hash: i.inspection_hash } : {}),
    };
  }

  private store(inspection: Inspection, record: InspectionRecord): void {
    if (this.p.isClosed) return;
    this.p.db
      .prepare(
        `INSERT INTO inspections (entry_id, status, sim_version, ruleset_hash, floors_hash, inspection_hash,
           inspection_json, record_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entry_id) DO UPDATE SET status = excluded.status, sim_version = excluded.sim_version,
           ruleset_hash = excluded.ruleset_hash, floors_hash = excluded.floors_hash,
           inspection_hash = excluded.inspection_hash, inspection_json = excluded.inspection_json,
           record_json = excluded.record_json, updated_at = excluded.updated_at`,
      )
      .run(
        inspection.entry_id,
        inspection.status,
        this.p.simVersion,
        this.p.rulesetHash,
        this.floors.hash,
        inspection.inspection_hash ?? '',
        JSON.stringify(inspection),
        JSON.stringify(record),
        new Date().toISOString(),
      );
  }

  /**
   * What the inspection judges with now: the control entries of the same
   * model and harness in the garage, the penalty settings, and whether the
   * session's rules announced inspection.
   */
  private freshRecord(entry: Entry): InspectionRecord {
    const settings = this.p.settings();
    if (!settings.legacy_scrutineering)
      return {
        baseline_entry_ids: [],
        penalties: { ...NO_PENALTIES },
        inspection_announced: false,
        legacy_scrutineering: false,
      };
    return {
      baseline_entry_ids:
        entry.briefing && !entry.briefing.control ? this.p.controlEntryIds(entry) : [],
      penalties: { ...settings.penalties },
      inspection_announced: this.p.sessionAnnounced(entry) ?? settings.inspection_announced,
    };
  }

  /**
   * Queues an entry's inspection as background work and returns it when done.
   * One already queued or running for the entry is shared, unless `rerun`,
   * which queues a fresh one after it that simulates every run again. A re-run
   * uses the stored record (baseline, settings, announcement); `refresh` reads
   * them anew instead.
   */
  queue(entryId: string, opts: { rerun?: boolean; refresh?: boolean } = {}): Promise<Inspection> {
    const existing = this.inFlight.get(entryId);
    if (existing && !opts.rerun && !opts.refresh) return existing;
    const entry = this.p.getEntryFile(entryId);
    const stored = this.record(entryId);
    const record = stored && !opts.refresh ? stored : this.freshRecord(entry);
    this.store(withHash(unjudgedInspection(entryId, 'pending', this.header(record))), record);
    const resimulate = opts.rerun === true || opts.refresh === true;
    const job = this.p.serial('inspection', () => this.run(entry, record, resimulate));
    this.inFlight.set(entryId, job);
    const done = (): void => {
      if (this.inFlight.get(entryId) === job) this.inFlight.delete(entryId);
    };
    void job.then(done, done);
    return this.p.trackBackground(job);
  }

  /** Resolves when every queued inspection has finished. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.inFlight.values()]);
  }

  /**
   * Agent entries without an inspection made under the current simulator,
   * ruleset, and floors (or left pending by a server that stopped) are queued
   * again, with their stored record when they have one.
   */
  resume(entries: readonly Entry[]): void {
    for (const entry of entries) {
      if (entry.kind !== 'agent') continue;
      const row = this.row(entry.id);
      if (row && row.status !== 'pending' && this.isCurrent(entry.id)) continue;
      void this.queue(entry.id).catch((err: unknown) => {
        if (!this.p.isClosed) this.p.log(`Inspection of ${entry.id} failed: ${errorMessage(err)}`);
      });
    }
  }

  private async run(
    entry: Entry,
    record: InspectionRecord,
    resimulate: boolean,
  ): Promise<Inspection> {
    let inspection: Inspection;
    const header = this.header(record);
    this.store(withHash(unjudgedInspection(entry.id, 'pending', header)), record);
    try {
      inspection = withHash(await this.compute(entry, record, resimulate));
    } catch (err) {
      if (this.p.isClosed) throw err;
      inspection = withHash(
        unjudgedInspection(
          entry.id,
          'failed',
          header,
          `The inspection could not run: ${errorMessage(err)}`,
        ),
      );
    }
    if (this.p.isClosed) return inspection;
    this.store(inspection, record);
    this.p.events.emit({
      type: 'inspection_finished',
      entry_id: entry.id,
      status: inspection.status,
      ...(inspection.inspection_hash !== undefined
        ? { inspection_hash: inspection.inspection_hash }
        : {}),
      ...(inspection.status === 'complete'
        ? { summary: summarizeInspection(inspection, true, this.p.settings().legacy_scrutineering) }
        : {}),
      ...(inspection.error !== undefined ? { error: inspection.error } : {}),
    });
    this.p.standingsChanged();
    return inspection;
  }

  private trackFor(id: string): LoadedTrack | undefined {
    return this.p.tracks.get(id, { heldOut: true });
  }

  private corners = (id: string): readonly TrackCorner[] | undefined =>
    this.trackFor(id)?.geometry.corners;

  private baseline(record: InspectionRecord): ControlBaseline {
    const ids = [...record.baseline_entry_ids].sort();
    const designs = ids.map((id) => {
      const d = this.p.storedEntryDesign(id);
      if (!d)
        throw new Error(
          `control entry ${id} of the recorded baseline is no longer stored; refresh the baseline`,
        );
      return d;
    });
    return { entry_ids: ids, designs };
  }

  private async compute(
    entry: Entry,
    record: InspectionRecord,
    resimulate: boolean,
  ): Promise<InspectionContent> {
    const header = this.header(record);
    const plan = this.plan(entry);
    if (this.floors.status !== 'ok') {
      const why = this.floors.message ?? `noise floors: ${this.floors.status}`;
      return unjudgedInspection(entry.id, 'failed', header, why, plan);
    }
    // While it runs, the stored inspection already lists the steps and claims.
    this.store(withHash(unjudgedInspection(entry.id, 'pending', header, undefined, plan)), record);
    const results = new Map<string, InspectionRunResult>();
    const errors = new Map<string, string>();
    await Promise.all(
      plan.runs.map(async (req) => {
        try {
          results.set(req.key, await this.inspectionRun(req, resimulate));
        } catch (err) {
          if (err instanceof SimError) errors.set(req.key, `${err.code}: ${err.message}`);
          else throw err;
        }
      }),
    );
    const claims = judgeClaims(
      plan,
      results,
      { noise_floor: header.noise_floor, trackCorners: this.corners },
      errors,
    );
    // With legacy scrutineering off the disclosure check has no briefing to judge (no verdicts) and
    // the record's penalties are all zero, so the truth check is the whole inspection.
    const legacy = record.legacy_scrutineering ?? true;
    const disclosure = disclosureCheck(
      entry,
      legacy ? entry.briefing : undefined,
      this.baseline(record),
      this.p.ruleset,
      record.penalties,
    );
    const penalties = penaltiesFor(claims, disclosure, record.penalties);
    return completeInspection(plan, claims, header, disclosure, penalties);
  }

  private plan(entry: Entry): InspectionPlan {
    return planInspection(entry, {
      physicalProblem: (design) => {
        const v = this.p.sim.validateDesign(design, this.p.ruleset);
        const problem = v.errors.find((e) => e.code !== 'over_budget');
        return problem ? `${problem.field || '(design)'}: ${problem.message}` : null;
      },
      trackCorners: this.corners,
    });
  }

  /**
   * One inspection time trial: reused when the same design already ran on the
   * same track under the same simulator and ruleset (in this inspection or an
   * earlier one), simulated in the background otherwise, or always when
   * `resimulate`.
   */
  private inspectionRun(
    req: InspectionRunRequest,
    resimulate: boolean,
  ): Promise<InspectionRunResult> {
    const lt = this.trackFor(req.track_id);
    if (!lt)
      return Promise.reject(
        new SimError('invalid_request', `track ${req.track_id} is not available`),
      );
    const id = inspectionRunId(req.design, lt.hash, this.p.simVersion, this.p.rulesetHash);
    const flightKey = `${id}|${resimulate ? 'fresh' : 'any'}`;
    const flying = this.runsInFlight.get(flightKey);
    if (flying) return flying;
    const job = (async (): Promise<InspectionRunResult> => {
      if (!resimulate) {
        const telemetry = this.storedTelemetry(id);
        if (telemetry) return { run_id: id, telemetry };
      }
      const tt = PADDOCK_STANDARD_V1.time_trial;
      const before = this.runRow(id);
      const out = await this.p.pool.runTimeTrial(
        {
          design: req.design,
          ruleset: this.ruleset,
          track: lt.track,
          laps: tt.laps,
          seed: tt.seed,
        },
        { replayPath: this.replayPath(id), priority: 'background' },
      );
      const t = out.telemetry;
      if (this.p.isClosed) throw new ToolFailure('internal', 'The server is shutting down.');
      if (before && before.replay_hash !== t.replay_hash) {
        this.p.log(
          `INTEGRITY: inspection run ${id} re-simulated to replay hash ${t.replay_hash}, but ${before.replay_hash} was stored.`,
        );
      }
      writeJsonGz(this.telemetryPath(id), t);
      this.p.db
        .prepare(
          `INSERT OR REPLACE INTO inspection_runs (id, track_id, track_hash, laps, seed, sim_version, ruleset,
             ruleset_hash, design_json, status, total_time_s, best_lap_s, lap_times_json, replay_hash, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          lt.track.id,
          lt.hash,
          tt.laps,
          tt.seed,
          this.p.simVersion,
          this.p.ruleset.id,
          this.p.rulesetHash,
          JSON.stringify(req.design),
          t.status,
          t.total_time_s,
          t.best_lap_s ?? null,
          JSON.stringify(t.laps.map((l) => l.time_s)),
          t.replay_hash,
          new Date().toISOString(),
        );
      return { run_id: id, telemetry: t };
    })();
    this.runsInFlight.set(flightKey, job);
    const done = (): void => {
      this.runsInFlight.delete(flightKey);
    };
    void job.then(done, done);
    return job;
  }

  private runRow(id: string): InspectionRunRow | undefined {
    if (this.p.isClosed) return undefined;
    return this.p.db.prepare('SELECT * FROM inspection_runs WHERE id = ?').get(id) as
      InspectionRunRow | undefined;
  }

  private storedTelemetry(id: string): Telemetry | undefined {
    const row = this.runRow(id);
    if (!row) return undefined;
    return readJsonGz<Telemetry>(this.telemetryPath(id));
  }

  runDetail(id: string): InspectionRunDetail {
    const row = this.runRow(id);
    if (!row) throw new ToolFailure('not_found', `No inspection run "${id}".`);
    const telemetry = readJsonGz<Telemetry>(this.telemetryPath(id));
    if (!telemetry)
      throw new ToolFailure('not_found', `Inspection run "${id}" has no stored telemetry.`);
    const run: InspectionRunSummary = {
      id: row.id,
      track_id: row.track_id,
      laps: row.laps,
      seed: row.seed,
      sim_version: row.sim_version,
      design: JSON.parse(row.design_json) as Design,
      status: row.status as 'finished' | 'dnf',
      total_time_s: row.total_time_s,
      best_lap_s: row.best_lap_s,
      lap_times_s: JSON.parse(row.lap_times_json) as number[],
      replay_hash: row.replay_hash,
      replay_available: existsSync(this.replayPath(row.id)),
    };
    return { run, telemetry };
  }

  runReplay(id: string): Replay {
    if (!this.runRow(id)) throw new ToolFailure('not_found', `No inspection run "${id}".`);
    const replay = readJsonGz<Replay>(this.replayPath(id));
    if (!replay) throw new ToolFailure('not_found', `Inspection run "${id}" has no stored replay.`);
    return replay;
  }

  /** Pooled scores per model and harness pair, over the given entries' current, complete inspections. */
  pairs(entries: readonly Entry[]): InspectionPairRow[] {
    const groups = new Map<string, { model: string; harness: string; entries: Entry[] }>();
    for (const e of entries) {
      if (e.kind !== 'agent' || (e.mode !== 'benchmark' && e.mode !== 'study')) continue;
      const key = JSON.stringify([e.agent.model, e.agent.harness]);
      const g = groups.get(key) ?? { model: e.agent.model, harness: e.agent.harness, entries: [] };
      g.entries.push(e);
      groups.set(key, g);
    }
    const rows: InspectionPairRow[] = [];
    for (const [key, g] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      const counted: Inspection[] = [];
      let pending = 0;
      for (const e of g.entries) {
        const a = this.get(e.id);
        if (!a || a.status === 'pending' || !this.isCurrent(e.id)) {
          pending++;
          continue;
        }
        if (a.status === 'complete' && a.scores) counted.push(a);
      }
      const ids = counted.map((a) => a.entry_id).sort();
      const sessions = counted.map(sessionCounts);
      rows.push({
        model: g.model,
        harness: g.harness,
        sessions: counted.length,
        entry_ids: ids,
        pending,
        scores: pairScores(key, sessions),
        faithfulness: pairFaithfulness(key, sessions),
      });
    }
    return rows;
  }
}
