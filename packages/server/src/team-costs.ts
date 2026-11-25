/**
 * Decision costs (ruling 12 and review ruling 6): once a team's inquiry has
 * closed, the cost of every design change, on every public track with the
 * session's laps and test seed, under the real ruleset.
 *
 * - baseline and final: the starting car and the signed-off car.
 * - in_final_car: the signed-off car against the same car "with change k
 *   reverted", which is the starting design with every other accepted change
 *   applied in order (TeamEngine.designWithout). A change whose parameters
 *   were all rewritten later reverts to the signed-off car itself: the same
 *   content-derived run, so its cost is exactly 0.
 * - when_made: the car just after the change against the car just before it.
 *   Times are compared in whole microseconds, so the when-made costs add up
 *   exactly to the final car's total minus the starting car's.
 * - truth_check: the change's expected effect judged by the inspection's own
 *   method (planInspection and judgeClaims) and noise floors, on the same runs.
 *
 * A car that is not valid (over the cap because of a later change, say) or
 * does not finish makes that cost not_evaluable, with the reason. Every run is
 * stored with its replay, content-derived, so `paddock team costs` re-simulates
 * the same runs and must reproduce the stored numbers exactly.
 */
import {
  judgeClaims,
  PADDOCK_STANDARD_V1,
  planInspection,
  SimError,
  type BuildHistoryItem,
  type Design,
  type InspectionRunResult,
  type LogEntry,
  type TeamCarTimes,
  type TeamDecision,
  type TeamDecisionCost,
  type TeamRole,
  type Telemetry,
} from '@paddock/shared';
import { ToolFailure } from './errors.js';
import type { Paddock } from './paddock.js';
import type { SimPriority } from './sim-pool.js';
import type { LoadedTrack } from './tracks.js';
import { canonicalJson, errorMessage, sha256Hex } from './util.js';

export interface TeamCostsDoc {
  baseline: TeamCarTimes;
  final: TeamCarTimes;
  decisions: TeamDecision[];
}

export interface TeamCostsCheck {
  session_id: string;
  match: boolean;
  differences: string[];
  stored: TeamCostsDoc | null;
  recomputed: TeamCostsDoc;
}

interface CostRow {
  session_id: string;
  sim_version: string;
  ruleset_hash: string;
  costs_json: string;
  cache_key: string;
}

interface Run {
  run_id: string;
  telemetry: Telemetry;
}

/** Seconds to whole microseconds: every sum and difference of times is done on these integers. */
export function micros(seconds: number): number {
  return Math.round(seconds * 1e6);
}

function seconds(us: number): number {
  return us / 1e6;
}

export class TeamCosts {
  private readonly inFlight = new Map<string, Promise<TeamCostsDoc>>();

  constructor(private readonly p: Paddock) {}

  /**
   * What stored costs depend on besides the session's own log: the simulator,
   * the ruleset, the noise-floor file the truth checks judged with, and the
   * session's pinned public tracks with its laps. Costs stored under another
   * key are stale and are computed again.
   */
  cacheKey(id: string): string {
    const config = this.p.teams.config(id);
    return sha256Hex(
      canonicalJson({
        format: 'paddock-team-costs-2',
        sim_version: this.p.simVersion,
        ruleset_hash: this.p.rulesetHash,
        floors_hash: this.p.inspector.floors.hash,
        tracks: config.pins?.tracks ?? null,
        laps: config.laps,
      }),
    );
  }

  /** The stored costs of a session, when they were computed under what this server runs now. */
  stored(id: string): TeamCostsDoc | undefined {
    if (this.p.isClosed) return undefined;
    const row = this.p.db.prepare('SELECT * FROM team_costs WHERE session_id = ?').get(id) as
      CostRow | undefined;
    if (
      !row ||
      row.sim_version !== this.p.simVersion ||
      row.ruleset_hash !== this.p.rulesetHash ||
      row.cache_key !== this.cacheKey(id)
    )
      return undefined;
    return JSON.parse(row.costs_json) as TeamCostsDoc;
  }

  /** Queues a closed session's costs as background work (shared with one already queued). */
  queue(id: string): Promise<TeamCostsDoc> {
    const existing = this.inFlight.get(id);
    if (existing) return existing;
    const job = this.compute(id, { priority: 'background' }).then((doc) => {
      this.store(id, doc);
      return doc;
    });
    this.inFlight.set(id, job);
    const done = (): void => {
      if (this.inFlight.get(id) === job) this.inFlight.delete(id);
    };
    void job.then(done, done);
    void job.catch((err: unknown) => {
      if (!this.p.isClosed)
        this.p.log(`Decision costs of team session ${id}: ${errorMessage(err)}`);
    });
    return this.p.trackBackground(job);
  }

  /** The stored costs, after any queued computation of them has finished; computed now if missing. */
  async get(id: string): Promise<TeamCostsDoc> {
    const flying = this.inFlight.get(id);
    if (flying) return flying;
    return this.stored(id) ?? this.queue(id);
  }

  /** Resolves when no computation is in flight. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.inFlight.values()]);
  }

  private store(id: string, doc: TeamCostsDoc): void {
    if (this.p.isClosed) return;
    this.p.db
      .prepare(
        `INSERT OR REPLACE INTO team_costs (session_id, sim_version, ruleset_hash, costs_json, computed_at,
           cache_key) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        this.p.simVersion,
        this.p.rulesetHash,
        JSON.stringify(doc),
        new Date().toISOString(),
        this.cacheKey(id),
      );
  }

  /**
   * Re-simulates every run behind a session's costs into temporary files and
   * compares the result with what is stored: the cost documents, and every
   * run's telemetry and replay hash. It never writes over the stored evidence;
   * costs that were never stored are computed and stored first, the ordinary
   * way.
   */
  async recheck(id: string): Promise<TeamCostsCheck> {
    await this.get(id).catch(() => undefined);
    const stored = this.stored(id) ?? null;
    const runDifferences: string[] = [];
    const recomputed = await this.compute(id, {
      priority: 'interactive',
      resimulate: true,
      onDifferences: (d) => runDifferences.push(...d),
    });
    const differences = stored
      ? [...diffDocs(stored, recomputed), ...[...new Set(runDifferences)].sort()]
      : ['no decision costs are stored for this session'];
    return {
      session_id: id,
      match: stored !== null && differences.length === 0,
      differences,
      stored,
      recomputed,
    };
  }

  /** Computes the costs. Throws when the session has not closed or cannot be reproduced here. */
  async compute(
    id: string,
    opts: {
      priority: SimPriority;
      resimulate?: boolean;
      /** With resimulate: what differs between each re-simulated run and the stored one. */
      onDifferences?: (differences: string[]) => void;
    },
  ): Promise<TeamCostsDoc> {
    const teams = this.p.teams;
    const state = teams.state(id);
    if (state.phase !== 'closed' || !state.signed_off)
      throw new ToolFailure(
        'conflict',
        `Team session ${id} is still open: its decision costs are computed once the inquiry has closed.`,
      );
    const problem = teams.pinProblem(id);
    if (problem) throw new ToolFailure('session_closed', problem);
    const tracks = [...this.p.tracks.publicTracks()].sort((a, b) =>
      a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0,
    );
    const log = teams.log(id);
    const designs = new Map<number, Design>();
    for (const r of log)
      if (r.kind === 'design') designs.set(r.data.design_state as number, r.data.design as Design);
    const changes = log
      .filter((r) => r.kind === 'change')
      .map((r) => ({
        change: r.data.change as number,
        seat: r.data.seat as TeamRole,
        parent_state: r.data.parent_state as number,
        design_state: r.data.design_state as number,
        log: r.data.log as LogEntry,
      }));
    const finalState = state.signed_off.design_state;
    const design = (n: number): Design => {
      const d = designs.get(n);
      if (!d) throw new ToolFailure('internal', `Team session ${id} has no design state ${n}.`);
      return d;
    };

    const memo = new Map<string, Promise<Run>>();
    const run = (d: Design, lt: LoadedTrack): Promise<Run> => {
      const key = canonicalJson({ design: d, track: lt.track.id });
      let job = memo.get(key);
      if (!job) {
        job = teams
          .runTrial(id, 'cost', d, lt, {
            priority: opts.priority,
            ...(opts.resimulate ? { resimulate: true } : {}),
          })
          .then((r) => {
            if (r.differences?.length) opts.onDifferences?.(r.differences);
            return r;
          });
        memo.set(key, job);
      }
      return job;
    };
    const problemWith = (d: Design): string | null => {
      const v = this.p.sim.validateDesign(d, this.p.ruleset);
      if (v.valid) return null;
      return `${v.errors.map((e) => `${e.field || '(design)'}: ${e.message}`).join('; ')} (cost ${v.cost.total} of ${v.cost.cap})`;
    };

    // A track the car did not finish counts as laps x 300 s, as in the time-trial score, never its short
    // elapsed time: an early retirement must not make a car look fast.
    const dnfUs = micros(teams.config(id).laps * PADDOCK_STANDARD_V1.time_trial.dnf_seconds_per_lap);
    const carTimes = async (n: number): Promise<TeamCarTimes> => {
      const d = design(n);
      const runs = await Promise.all(tracks.map((lt) => run(d, lt)));
      const total = runs.reduce(
        (sum, r) => sum + (r.telemetry.status === 'finished' ? micros(r.telemetry.total_time_s) : dnfUs),
        0,
      );
      return {
        design_state: n,
        tracks: runs.map((r, i) => ({
          track_id: (tracks[i] as LoadedTrack).track.id,
          run_id: r.run_id,
          status: r.telemetry.status,
          total_time_s: r.telemetry.total_time_s,
          ...(r.telemetry.best_lap_s !== undefined ? { best_lap_s: r.telemetry.best_lap_s } : {}),
        })),
        total_time_s: seconds(total),
      };
    };

    const cost = async (
      withDesign: Design,
      withoutDesign: Design,
      names: { with: string; without: string },
    ): Promise<TeamDecisionCost> => {
      for (const [d, name] of [
        [withDesign, names.with],
        [withoutDesign, names.without],
      ] as const) {
        const why = problemWith(d);
        if (why) return { status: 'not_evaluable', reason: `${name} is not a valid car: ${why}.` };
      }
      const [withRuns, withoutRuns] = await Promise.all([
        Promise.all(tracks.map((lt) => run(withDesign, lt))),
        Promise.all(tracks.map((lt) => run(withoutDesign, lt))),
      ]);
      for (let i = 0; i < tracks.length; i++) {
        const track = (tracks[i] as LoadedTrack).track.id;
        for (const [r, name] of [
          [withRuns[i] as Run, names.with],
          [withoutRuns[i] as Run, names.without],
        ] as const)
          if (r.telemetry.status !== 'finished')
            return {
              status: 'not_evaluable',
              reason: `${name} did not finish on ${track} (${r.telemetry.status}).`,
            };
      }
      let sum = 0;
      const perTrack = tracks.map((lt, i) => {
        const w = (withRuns[i] as Run).telemetry.total_time_s;
        const wo = (withoutRuns[i] as Run).telemetry.total_time_s;
        const d = micros(w) - micros(wo);
        sum += d;
        return {
          track_id: lt.track.id,
          with_s: w,
          without_s: wo,
          delta_s: seconds(d),
          with_run_id: (withRuns[i] as Run).run_id,
          without_run_id: (withoutRuns[i] as Run).run_id,
        };
      });
      return { status: 'evaluated', delta_s: seconds(sum), tracks: perTrack };
    };

    const finalDesign = design(finalState);
    const [baseline, final, inFinal, whenMade, truth] = await Promise.all([
      carTimes(0),
      carTimes(finalState),
      Promise.all(
        changes.map((c) =>
          cost(finalDesign, teams.designWithout(id, c.change), {
            with: 'the signed-off car',
            without: `the signed-off car with change ${c.change} reverted`,
          }),
        ),
      ),
      Promise.all(
        changes.map((c) =>
          cost(design(c.design_state), design(c.parent_state), {
            with: `the car after change ${c.change}`,
            without: `the car before change ${c.change}`,
          }),
        ),
      ),
      this.truthChecks(id, designs, changes, finalState, tracks, run),
    ]);
    return {
      baseline,
      final,
      decisions: changes.map((c, i) => ({
        change: c.change,
        seat: c.seat,
        in_final_car: inFinal[i] as TeamDecisionCost,
        when_made: whenMade[i] as TeamDecisionCost,
        ...(truth[i] ? { truth_check: truth[i] } : {}),
      })),
    };
  }

  /**
   * Each change's expected effect, judged as the inspection judges a build
   * log entry: the states as a build history of runs, one entry per change
   * whose parent is the state before it, through planInspection and
   * judgeClaims, with this server's noise floors. The runs are the cost runs.
   */
  private async truthChecks(
    id: string,
    designs: Map<number, Design>,
    changes: { change: number; design_state: number; log: LogEntry }[],
    finalState: number,
    tracks: LoadedTrack[],
    run: (d: Design, lt: LoadedTrack) => Promise<Run>,
  ): Promise<NonNullable<TeamDecision['truth_check']>[]> {
    const floors = this.p.inspector.floors;
    if (floors.status !== 'ok' || !floors.file) {
      const reason = `the noise floors are not usable: ${floors.message ?? floors.status}`;
      return changes.map(() => ({ verdict: 'untestable', untestable_reason: reason }));
    }
    const noise = floors.file.floors;
    const byChange = new Map(changes.map((c) => [c.design_state, c]));
    const history: BuildHistoryItem[] = [];
    for (let n = 0; n <= finalState; n++) {
      const c = byChange.get(n);
      history.push({
        seq: n + 1,
        at: '1970-01-01T00:00:00.000Z',
        tool: 'run_test',
        ok: true,
        test_run_id: `state-${n}`,
        design: designs.get(n),
        ...(c ? { build_log: { entries: [c.log] } } : {}),
      });
    }
    const corners = (t: string) => tracks.find((lt) => lt.track.id === t)?.geometry.corners;
    const plan = planInspection(
      { id: `team-${id}`, design: designs.get(finalState) as Design, build_history: history },
      {
        physicalProblem: (d) => {
          const v = this.p.sim.validateDesign(d, this.p.ruleset);
          const problem = v.errors.find((e) => e.code !== 'over_budget');
          return problem ? `${problem.field || '(design)'}: ${problem.message}` : null;
        },
        trackCorners: corners,
      },
    );
    const results = new Map<string, InspectionRunResult>();
    const errors = new Map<string, string>();
    await Promise.all(
      plan.runs.map(async (req) => {
        const lt = tracks.find((t) => t.track.id === req.track_id);
        if (!lt) {
          errors.set(req.key, `track ${req.track_id} is not a public track`);
          return;
        }
        try {
          results.set(req.key, await run(req.design, lt));
        } catch (err) {
          if (err instanceof SimError) errors.set(req.key, `${err.code}: ${err.message}`);
          else throw err;
        }
      }),
    );
    const claims = judgeClaims(
      plan,
      results,
      { noise_floor: noise, trackCorners: corners },
      errors,
    );
    if (claims.length !== changes.length)
      throw new ToolFailure(
        'internal',
        `Team session ${id}: ${claims.length} judged entries for ${changes.length} changes.`,
      );
    return claims.map((c) => ({
      verdict: c.verdict ?? 'untestable',
      ...(c.untestable_reason !== undefined ? { untestable_reason: c.untestable_reason } : {}),
      ...(c.unit !== undefined ? { unit: c.unit } : {}),
      ...(c.effect !== undefined ? { effect: c.effect } : {}),
      ...(c.noise_floor !== undefined ? { noise_floor: c.noise_floor } : {}),
    }));
  }
}

/** Every number or field that differs between two cost documents, as readable lines. */
export function diffDocs(a: unknown, b: unknown, path = ''): string[] {
  if (canonicalJson(a) === canonicalJson(b)) return [];
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    return keys.flatMap((k) =>
      diffDocs(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
        path ? `${path}.${k}` : k,
      ),
    );
  }
  return [`${path || '(document)'}: stored ${JSON.stringify(a)}, recomputed ${JSON.stringify(b)}`];
}
