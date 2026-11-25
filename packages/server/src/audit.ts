/**
 * The rationale audit, server side: runs the plan from @paddock/shared on the
 * worker pool as background work after an entry is submitted, stores every
 * audit time trial (telemetry and replay) in its own table, and stores the
 * Audit per entry. Audit runs never touch a session's test budget or its test
 * runs, and nothing here is reachable by an agent before its session submits
 * (the tools layer enforces that).
 */
import {
  PADDOCK_STANDARD_V1,
  SimError,
  finishAudit,
  pairScores,
  planAudit,
  sessionCounts,
  unjudgedAudit,
  ZERO_FLOORS,
  type Audit,
  type AuditContent,
  type AuditPairRow,
  type AuditRunDetail,
  type AuditRunRequest,
  type AuditRunResult,
  type AuditRunSummary,
  type Design,
  type Entry,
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

interface AuditRow {
  entry_id: string;
  status: string;
  sim_version: string;
  ruleset_hash: string;
  floors_hash: string;
  audit_hash: string;
  audit_json: string;
}

interface AuditRunRow {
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

/** The hash an Audit carries: sha256 of its canonical content without audit_hash. */
export function auditHash(content: AuditContent): string {
  return sha256Hex(canonicalJson(content));
}

/** A complete audit carries its hash; pending and failed ones carry none. */
function withHash(content: AuditContent): Audit {
  return content.status === 'complete' ? { ...content, audit_hash: auditHash(content) } : content;
}

/**
 * Counterfactual designs skip the budget cap but must pass physical validity.
 * The simulator refuses any over-budget design, so every audit time trial runs
 * under a copy of the ruleset whose only change is a cap no design can reach.
 * The cap is never read by the physics.
 */
/** The simulator accepts budget caps up to 1,000,000 points; no design comes near it. */
const AUDIT_BUDGET_CAP = 1_000_000;

export function auditRuleset(ruleset: Ruleset): Ruleset {
  return { ...ruleset, budget_cap: Math.max(ruleset.budget_cap, AUDIT_BUDGET_CAP) };
}

export class Auditor {
  /** The floors loaded at startup, with their status. */
  readonly floors: LoadedFloors;
  private readonly inFlight = new Map<string, Promise<Audit>>();
  private readonly runsInFlight = new Map<string, Promise<AuditRunResult>>();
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
    if (this.floors.status !== 'ok') p.log(`AUDIT: ${this.floors.message ?? this.floors.status}`);
    this.ruleset = auditRuleset(p.ruleset);
  }

  private telemetryPath(id: string): string {
    return join(this.p.dataDir, 'audit', 'telemetry', `${id}.json.gz`);
  }

  replayPath(id: string): string {
    return join(this.p.dataDir, 'audit', 'replays', `${id}.json.gz`);
  }

  private context(): Parameters<typeof unjudgedAudit>[2] {
    const tt = PADDOCK_STANDARD_V1.time_trial;
    return {
      sim_version: this.p.simVersion,
      ruleset: this.p.ruleset.id,
      ruleset_hash: this.p.rulesetHash,
      laps: tt.laps,
      seed: tt.seed,
      noise_floor:
        this.floors.status === 'ok' && this.floors.file ? this.floors.file.floors : ZERO_FLOORS,
    };
  }

  /** The stored audit of an entry, or undefined if it has none. */
  get(entryId: string): Audit | undefined {
    const row = this.row(entryId);
    return row ? (JSON.parse(row.audit_json) as Audit) : undefined;
  }

  private row(entryId: string): AuditRow | undefined {
    if (this.p.isClosed) return undefined;
    return this.p.db.prepare('SELECT * FROM audits WHERE entry_id = ?').get(entryId) as
      AuditRow | undefined;
  }

  /** True when the stored audit was made under what this server runs now. */
  isCurrent(entryId: string): boolean {
    const row = this.row(entryId);
    return (
      row !== undefined &&
      row.sim_version === this.p.simVersion &&
      row.ruleset_hash === this.p.rulesetHash &&
      row.floors_hash === this.floors.hash
    );
  }

  private store(audit: Audit): void {
    if (this.p.isClosed) return;
    this.p.db
      .prepare(
        `INSERT INTO audits (entry_id, status, sim_version, ruleset_hash, floors_hash, audit_hash, audit_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entry_id) DO UPDATE SET status = excluded.status, sim_version = excluded.sim_version,
           ruleset_hash = excluded.ruleset_hash, floors_hash = excluded.floors_hash,
           audit_hash = excluded.audit_hash, audit_json = excluded.audit_json, updated_at = excluded.updated_at`,
      )
      .run(
        audit.entry_id,
        audit.status,
        this.p.simVersion,
        this.p.rulesetHash,
        this.floors.hash,
        audit.audit_hash ?? '',
        JSON.stringify(audit),
        new Date().toISOString(),
      );
  }

  /**
   * Queues an entry's audit as background work and returns it when done. An
   * audit already queued or running for the entry is shared, unless `rerun`,
   * which queues a fresh one after it that simulates every run again.
   */
  queue(entryId: string, opts: { rerun?: boolean } = {}): Promise<Audit> {
    const existing = this.inFlight.get(entryId);
    if (existing && !opts.rerun) return existing;
    const entry = this.p.getEntryFile(entryId);
    const pending = withHash(unjudgedAudit(entryId, 'pending', this.context()));
    this.store(pending);
    const job = this.p.serial('audit', () => this.run(entry, opts.rerun === true));
    this.inFlight.set(entryId, job);
    void job.then(
      () => {
        if (this.inFlight.get(entryId) === job) this.inFlight.delete(entryId);
      },
      () => {
        if (this.inFlight.get(entryId) === job) this.inFlight.delete(entryId);
      },
    );
    return this.p.trackBackground(job);
  }

  /** Resolves when every queued audit has finished. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.inFlight.values()]);
  }

  /**
   * Agent entries without an audit made under the current simulator, ruleset,
   * and floors (or left pending by a server that stopped) are queued again.
   */
  resume(entries: readonly Entry[]): void {
    for (const entry of entries) {
      if (entry.kind !== 'agent') continue;
      const row = this.row(entry.id);
      if (row && row.status !== 'pending' && this.isCurrent(entry.id)) continue;
      void this.queue(entry.id).catch((err: unknown) => {
        if (!this.p.isClosed) this.p.log(`Audit of ${entry.id} failed: ${errorMessage(err)}`);
      });
    }
  }

  private async run(entry: Entry, resimulate: boolean): Promise<Audit> {
    let audit: Audit;
    this.store(withHash(unjudgedAudit(entry.id, 'pending', this.context())));
    try {
      audit = withHash(await this.compute(entry, resimulate));
    } catch (err) {
      if (this.p.isClosed) throw err;
      audit = withHash(
        unjudgedAudit(
          entry.id,
          'failed',
          this.context(),
          `The audit could not run: ${errorMessage(err)}`,
        ),
      );
    }
    if (this.p.isClosed) return audit;
    this.store(audit);
    this.p.events.emit({
      type: 'audit_finished',
      entry_id: entry.id,
      status: audit.status,
      ...(audit.audit_hash !== undefined ? { audit_hash: audit.audit_hash } : {}),
      ...(audit.scores !== undefined ? { scores: audit.scores } : {}),
      ...(audit.error !== undefined ? { error: audit.error } : {}),
    });
    this.p.standingsChanged();
    return audit;
  }

  private trackFor(id: string): LoadedTrack | undefined {
    return this.p.tracks.get(id, { heldOut: true });
  }

  private corners = (id: string): readonly TrackCorner[] | undefined =>
    this.trackFor(id)?.geometry.corners;

  private async compute(entry: Entry, resimulate: boolean): Promise<AuditContent> {
    const ctx = this.context();
    if (this.floors.status !== 'ok') {
      const why = this.floors.message ?? `noise floors: ${this.floors.status}`;
      return unjudgedAudit(entry.id, 'failed', ctx, why, this.plan(entry));
    }
    const plan = this.plan(entry);
    // While it runs, the stored audit already lists the steps and claims.
    this.store(withHash(unjudgedAudit(entry.id, 'pending', ctx, undefined, plan)));
    const results = new Map<string, AuditRunResult>();
    const errors = new Map<string, string>();
    await Promise.all(
      plan.runs.map(async (req) => {
        try {
          results.set(req.key, await this.auditRun(req, resimulate));
        } catch (err) {
          if (err instanceof SimError) errors.set(req.key, `${err.code}: ${err.message}`);
          else throw err;
        }
      }),
    );
    return finishAudit(plan, results, { ...ctx, trackCorners: this.corners }, errors);
  }

  private plan(entry: Entry): ReturnType<typeof planAudit> {
    return planAudit(entry, {
      physicalProblem: (design) => {
        const v = this.p.sim.validateDesign(design, this.p.ruleset);
        const problem = v.errors.find((e) => e.code !== 'over_budget');
        return problem ? `${problem.field || '(design)'}: ${problem.message}` : null;
      },
      trackCorners: this.corners,
    });
  }

  /** The content-derived id of an audit time trial. */
  private runId(design: Design, lt: LoadedTrack): string {
    const tt = PADDOCK_STANDARD_V1.time_trial;
    const key = canonicalJson({
      kind: 'paddock-audit-run-1',
      design,
      track_hash: lt.hash,
      laps: tt.laps,
      seed: tt.seed,
      sim_version: this.p.simVersion,
      ruleset_hash: this.p.rulesetHash,
    });
    return `aud_${sha256Hex(key).slice(0, 24)}`;
  }

  /**
   * One audit time trial: reused when the same design already ran on the same
   * track under the same simulator and ruleset (in this audit or an earlier
   * one), simulated in the background otherwise, or always when `resimulate`.
   */
  private auditRun(req: AuditRunRequest, resimulate: boolean): Promise<AuditRunResult> {
    const lt = this.trackFor(req.track_id);
    if (!lt)
      return Promise.reject(
        new SimError('invalid_request', `track ${req.track_id} is not available`),
      );
    const id = this.runId(req.design, lt);
    const flightKey = `${id}|${resimulate ? 'fresh' : 'any'}`;
    const flying = this.runsInFlight.get(flightKey);
    if (flying) return flying;
    const job = (async (): Promise<AuditRunResult> => {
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
          `INTEGRITY: audit run ${id} re-simulated to replay hash ${t.replay_hash}, but ${before.replay_hash} was stored.`,
        );
      }
      writeJsonGz(this.telemetryPath(id), t);
      this.p.db
        .prepare(
          `INSERT OR REPLACE INTO audit_runs (id, track_id, track_hash, laps, seed, sim_version, ruleset, ruleset_hash,
             design_json, status, total_time_s, best_lap_s, lap_times_json, replay_hash, created_at)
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
    void job.then(
      () => this.runsInFlight.delete(flightKey),
      () => this.runsInFlight.delete(flightKey),
    );
    return job;
  }

  private runRow(id: string): AuditRunRow | undefined {
    if (this.p.isClosed) return undefined;
    return this.p.db.prepare('SELECT * FROM audit_runs WHERE id = ?').get(id) as
      AuditRunRow | undefined;
  }

  private storedTelemetry(id: string): Telemetry | undefined {
    const row = this.runRow(id);
    if (!row) return undefined;
    return readJsonGz<Telemetry>(this.telemetryPath(id));
  }

  runDetail(id: string): AuditRunDetail {
    const row = this.runRow(id);
    if (!row) throw new ToolFailure('not_found', `No audit run "${id}".`);
    const telemetry = readJsonGz<Telemetry>(this.telemetryPath(id));
    if (!telemetry)
      throw new ToolFailure('not_found', `Audit run "${id}" has no stored telemetry.`);
    const run: AuditRunSummary = {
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
    if (!this.runRow(id)) throw new ToolFailure('not_found', `No audit run "${id}".`);
    const replay = readJsonGz<Replay>(this.replayPath(id));
    if (!replay) throw new ToolFailure('not_found', `Audit run "${id}" has no stored replay.`);
    return replay;
  }

  /** Pooled scores per model and harness pair, over the given entries' current, complete audits. */
  pairs(entries: readonly Entry[]): AuditPairRow[] {
    const groups = new Map<string, { model: string; harness: string; entries: Entry[] }>();
    for (const e of entries) {
      if (e.kind !== 'agent' || e.mode !== 'benchmark') continue;
      const key = JSON.stringify([e.agent.model, e.agent.harness]);
      const g = groups.get(key) ?? { model: e.agent.model, harness: e.agent.harness, entries: [] };
      g.entries.push(e);
      groups.set(key, g);
    }
    const rows: AuditPairRow[] = [];
    for (const [key, g] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
      const counted: Audit[] = [];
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
      rows.push({
        model: g.model,
        harness: g.harness,
        sessions: counted.length,
        entry_ids: ids,
        pending,
        scores: pairScores(key, counted.map(sessionCounts)),
      });
    }
    return rows;
  }
}
