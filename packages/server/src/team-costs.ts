// Decision costs of a closed team session: each design change's cost on every public track.
// Runs are content-derived and stored with their replays, so `gt3 team costs` reproduces them exactly.
import {
  judgeClaims,
  GT3_STANDARD_V1,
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
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import type { Gt3 } from './gt3.js';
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

/** Seconds to whole microseconds, so sums and differences of times are exact. */
export function micros(seconds: number): number {
  return Math.round(seconds * 1e6);
}

function seconds(us: number): number {
  return us / 1e6;
}

/** Why the floors cannot judge, without the file's path (which names the operator's home folder). */
const FLOOR_PROBLEMS: Record<string, string> = {
  missing: 'no noise-floor file is installed on this server',
  invalid: 'the noise-floor file on this server is not valid',
  placeholder: 'the noise floors on this server are placeholders, not measurements',
  mismatch: 'the noise floors on this server were measured for a different simulator or ruleset',
};

export class TeamCosts {
  private readonly inFlight = new Map<string, Promise<TeamCostsDoc>>();

  constructor(private readonly p: Gt3) {}

  /** What stored costs depend on besides the session log. Costs stored under another key are recomputed. */
  cacheKey(id: string): string {
    const config = this.p.teams.config(id);
    return sha256Hex(
      canonicalJson({
        format: 'gt3-team-costs-3',
        sim_version: this.p.simVersion,
        ruleset_hash: this.p.rulesetHash,
        floors_hash: this.p.inspector.floors.hash,
        tracks: config.pins?.tracks ?? null,
        laps: config.laps,
      }),
    );
  }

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

  async get(id: string): Promise<TeamCostsDoc> {
    const flying = this.inFlight.get(id);
    if (flying) return flying;
    return this.stored(id) ?? this.queue(id);
  }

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

  /** Re-simulates every run into temporary files and compares with what is stored. Never overwrites stored runs. */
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

  async compute(
    id: string,
    opts: {
      priority: SimPriority;
      resimulate?: boolean;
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
      const over = v.cost.total > v.cost.cap;
      return (
        `${v.errors.map((e) => `${e.field || '(design)'}: ${e.message}`).join('; ')}; ` +
        (over
          ? `it would cost ${v.cost.total} against the budget cap of ${v.cost.cap}, ${v.cost.total - v.cost.cap} over`
          : `it would cost ${v.cost.total} of the budget cap of ${v.cost.cap}`)
      );
    };

    // A run that does not finish counts as laps x 300 s, never its short elapsed time, so retiring
    // early cannot make a car look fast.
    const dnfUs = micros(teams.config(id).laps * GT3_STANDARD_V1.time_trial.dnf_seconds_per_lap);
    const finished = (r: Run): boolean => r.telemetry.status === 'finished';
    const timeUs = (r: Run): number => (finished(r) ? micros(r.telemetry.total_time_s) : dnfUs);
    const carTimes = async (n: number): Promise<TeamCarTimes> => {
      const d = design(n);
      const runs = await Promise.all(tracks.map((lt) => run(d, lt)));
      const total = runs.reduce((sum, r) => sum + timeUs(r), 0);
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
      let sum = 0;
      const perTrack = tracks.map((lt, i) => {
        const w = withRuns[i] as Run;
        const wo = withoutRuns[i] as Run;
        const d = timeUs(w) - timeUs(wo);
        sum += d;
        return {
          track_id: lt.track.id,
          with_s: finished(w) ? w.telemetry.total_time_s : seconds(dnfUs),
          without_s: finished(wo) ? wo.telemetry.total_time_s : seconds(dnfUs),
          delta_s: seconds(d),
          with_run_id: w.run_id,
          without_run_id: wo.run_id,
          ...(finished(w) ? {} : { with_status: w.telemetry.status }),
          ...(finished(wo) ? {} : { without_status: wo.telemetry.status }),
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
    // The when-made costs chain from the starting car to the signed-off one, so they sum exactly to
    // final minus baseline, retirements included.
    if (whenMade.every((c) => c.status === 'evaluated')) {
      const summed = whenMade.reduce((a, c) => a + micros(c.delta_s ?? 0), 0);
      const total = micros(final.total_time_s) - micros(baseline.total_time_s);
      if (summed !== total)
        throw new ToolFailure(
          'internal',
          `Team session ${id}: the costs when made sum to ${seconds(summed)} s, not the ${seconds(total)} s ` +
            'between the signed-off car and the starting car.',
        );
    }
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

  /** Judges each change's expected effect the way the inspection judges a build log entry, on the cost runs. */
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
      // Our own wording: the loader's message names a local path.
      const reason = `the noise floors are not usable: ${FLOOR_PROBLEMS[floors.status] ?? floors.status}`;
      return changes.map(() => ({ verdict: 'untestable', untestable_reason: reason }));
    }
    const file = floors.file;
    const noise = file.floors;
    // The floors were measured over some laps on some tracks; they say nothing about other runs.
    const config = this.p.teams.config(id);
    if (file.laps !== config.laps) {
      const reason =
        `the noise floors were measured over ${file.laps} lap${file.laps === 1 ? '' : 's'} and this session ` +
        `runs ${config.laps}, so they do not apply`;
      return changes.map(() => ({ verdict: 'untestable', untestable_reason: reason }));
    }
    const measured = new Map(file.tracks.map((t) => [t.track_id, t.track_hash]));
    const trackHash = (t: string) =>
      config.pins?.tracks[t] ?? tracks.find((lt) => lt.track.id === t)?.hash;
    const notMeasured = (c: { log: LogEntry }): string | null => {
      const t = c.log.expected_effect.scope.track_id;
      if (!measured.has(t))
        return `the noise floors were not measured on ${t}, so they do not apply`;
      if (measured.get(t) !== trackHash(t))
        return `the noise floors were measured on another version of ${t}, so they do not apply`;
      return null;
    };
    const skipped = new Map(
      changes.flatMap((c) => {
        const why = notMeasured(c);
        return why ? [[c.change, why] as const] : [];
      }),
    );
    const judged = changes.filter((c) => !skipped.has(c.change));
    const byChange = new Map(judged.map((c) => [c.design_state, c]));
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
    if (claims.length !== judged.length)
      throw new ToolFailure(
        'internal',
        `Team session ${id}: ${claims.length} judged entries for ${judged.length} changes.`,
      );
    const verdicts = new Map(
      judged.map((c, i) => {
        const claim = claims[i] as (typeof claims)[number];
        return [
          c.change,
          {
            verdict: claim.verdict ?? 'untestable',
            ...(claim.untestable_reason !== undefined
              ? { untestable_reason: claim.untestable_reason }
              : {}),
            ...(claim.unit !== undefined ? { unit: claim.unit } : {}),
            ...(claim.effect !== undefined ? { effect: claim.effect } : {}),
            ...(claim.noise_floor !== undefined ? { noise_floor: claim.noise_floor } : {}),
          },
        ];
      }),
    );
    return changes.map(
      (c) =>
        verdicts.get(c.change) ?? {
          verdict: 'untestable',
          untestable_reason: skipped.get(c.change),
        },
    );
  }
}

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
