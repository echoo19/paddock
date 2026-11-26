/**
 * FixtureDataSource: the whole app with no server. Reads packages/web/fixtures
 * (stub-simulator recordings: eight entries, one track, one 8-car race, one
 * time trial) plus data scripts/fixture-data.ts generates at dev, build, and
 * test time: a replay and telemetry for every recorded test run, fixture
 * standings, and a synthetic mark-heavy stress race.
 *
 * It speaks the server's shapes (@paddock/shared api types) and behaves like
 * the server where it can (archive, remove, import, export change in-memory
 * state and emit the same events). It says so plainly where it cannot: it has
 * exactly one recorded race, so it can only "start" that one.
 *
 * The live workshop needs an agent that is iterating. Fixture mode replays one
 * entry's recorded build history on a timer as if it were happening now.
 */
import {
  type AgentKeySummary,
  type CreateAgentKeyResult,
  parse,
  type BuildHistoryItem,
  type Entry,
  type EntryStats,
  type GauntletJob,
  type HealthResponse,
  type ConnectInfo,
  type IntegrityReport,
  type RaceDetail,
  type RaceResult,
  type RaceSummary,
  type Replay,
  type Ruleset,
  type Telemetry,
  type TeamSession,
  type TestRunDetail,
  type TestRunSummary,
  type TrackGeometry,
  type TrackSummary,
} from '@paddock/shared';
import type {
  EntryDetail,
  EntrySummary,
  SessionDetail,
  SessionSummary,
  StandingRow,
  Standings,
} from './types';
import entriesJson from '../../fixtures/entries.json';
import raceResultJson from '../../fixtures/race-8.result.json';
import trackJson from '../../fixtures/track.geometry.json';
import raceReplayUrl from '../../fixtures/race-8.replay.json?url';
// The ruleset the fixture entries were recorded under (scripts/fixture-data.ts says why).
import rulesetJson from '../../fixtures/ruleset.recorded.json';
import { checkReplay } from './schema';
import { FixtureTeams } from './fixture-teams';
import type { TeamListItem, TeamLiveView } from '../team/live';
import {
  inspectionSummaryOf as summaryOf,
  type Inspection,
  type InspectionRunDetail,
} from './inspection-types';
import { sessionModeOf } from '@paddock/shared';
import { canonicalJson, sha256Hex } from '../lib/sha256';
import {
  DataError,
  type ConnectionState,
  type DataSource,
  type LiveEvent,
  type RulesInfo,
  type StartRaceRequest,
  type TeamAnalytics,
} from './types';

export const FIXTURE_RACE_ID = 'race-8';
export const STRESS_RACE_ID = 'stress';
/** A synthetic race with track-limits penalties (scripts/synthetic-replay.ts). */
export const PENALTY_RACE_ID = 'penalties';
/** Synthetic races served by route only; they are not in the race list. */
const SYNTHETIC_RACES = new Set([STRESS_RACE_ID, PENALTY_RACE_ID]);
export const LIVE_SESSION_ID = 'ses_live_fixture';
/** What a server running the bundled rules file reports as ruleset_hash. */
export const FIXTURE_RULESET_HASH = sha256Hex(canonicalJson(rulesetJson));
/** Where fixture mode says the server is, for the connect lines. */
const FIXTURE_ORIGIN = 'http://127.0.0.1:4700';
/** The public URL of a fixture server that needs agent keys (`?keys=1`). */
const FIXTURE_PUBLIC_ORIGIN = 'https://paddock.example.test';

type FixtureStandingsFile = Omit<Standings, 'rows' | 'pairs'> & {
  rows: (Omit<StandingRow, 'entry'> & { entry_id: string })[];
  pairs?: Standings['pairs'];
};

export interface FixtureOptions {
  /** Base URL for generated fixture data. Defaults to `${BASE_URL}fixture-data/`. */
  dataUrl?: string;
  /** Wall-clock pacing of the simulated live session, ms per call. */
  liveStepMs?: number;
  /** Extra wait after a test run arrives, so it can play. */
  liveRunHoldMs?: number;
  /** The team session played as if live: ms per log row, rows shown at the start, steps its inquiry stays open. */
  teamStepMs?: number;
  teamStartRows?: number;
  teamInquirySteps?: number;
  /** Where the showcase fixture bundle's root is served. Defaults to `${BASE_URL}showcase/`. */
  showcaseBase?: string;
  fetch?: typeof fetch;
  /**
   * How long the fixture's pending inspection keeps running after it is
   * first asked for, ms. Unset: it stays pending (stable for screenshots).
   */
  inspectionPendingMs?: number;
  /**
   * Behave like a server reachable beyond loopback: agents need a key, the
   * connect lines carry it, and health says so. `?fixtures=1&keys=1`.
   */
  agentKeys?: boolean;
}

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 0));
}

function rejectWith(e: unknown): Promise<never> {
  return Promise.reject(e instanceof Error ? e : new Error(String(e)));
}

const deepEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A session's test runs, from its build history, in the server's TestRunSummary shape. */
export function testRunsFromLog(log: BuildHistoryItem[], sessionId: string): TestRunSummary[] {
  return log
    .filter((h) => h.tool === 'run_test' && h.ok && h.test_run_id && h.design && h.result)
    .map((h) => ({
      id: h.test_run_id ?? '',
      session_id: sessionId,
      seq: h.seq,
      created_at: h.at,
      track_id: h.track_id ?? '',
      laps: h.laps ?? 3,
      seed: h.seed ?? 0,
      design: h.design!,
      status: h.result?.status ?? 'dnf',
      total_time_s: h.result?.total_time_s ?? 0,
      best_lap_s: h.result?.best_lap_s ?? null,
      lap_times_s: h.result?.lap_times_s ?? [],
      replay_available: true,
    }));
}

export class FixtureDataSource implements DataSource {
  readonly kind = 'fixtures' as const;

  private entries = new Map<string, { entry: Entry; archived: boolean }>();
  private track: TrackGeometry;
  private result: RaceResult;
  private listeners = new Set<(e: LiveEvent) => void>();
  private standingsCache: Promise<FixtureStandingsFile> | null = null;
  private replayCache = new Map<string, Promise<Replay>>();
  private gauntlets = new Map<
    string,
    { started: number; total: number; entryId: string; finished: boolean }
  >();
  private live: LiveSession | null = null;
  private teamsCache: FixtureTeams | null = null;
  private keys: AgentKeySummary[] = [];
  private keySeq = 0;
  private dataUrl: string;
  private fetchFn: typeof fetch;
  /** Pending inspections that have finished (inspectionPendingMs), and their timers. */
  private inspectionsDone = new Set<string>();
  private inspectionTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private opts: FixtureOptions = {}) {
    for (const raw of entriesJson as unknown[]) {
      const entry = parse('entry', raw);
      this.entries.set(entry.id, { entry, archived: false });
    }
    this.track = parse('trackGeometry', trackJson);
    this.result = parse('raceResult', raceResultJson);
    const base = typeof import.meta.env?.BASE_URL === 'string' ? import.meta.env.BASE_URL : '/';
    this.dataUrl = opts.dataUrl ?? `${base}fixture-data/`;
    this.fetchFn = opts.fetch ?? ((...args) => fetch(...args));
  }

  private emit(e: LiveEvent): void {
    for (const fn of [...this.listeners]) fn(e);
  }

  private async fetchJson(url: string, what: string): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchFn(url);
    } catch (e) {
      throw new DataError(
        `Could not load fixture data ${what}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      throw new DataError(
        `Fixture data ${what} is missing (HTTP ${res.status}). Run pnpm --filter @paddock/web fixtures:data.`,
        res.status,
      );
    }
    return res.json() as Promise<unknown>;
  }

  private data(path: string): Promise<unknown> {
    return this.fetchJson(`${this.dataUrl}${path}`, path);
  }

  private loadStandings(): Promise<FixtureStandingsFile> {
    this.standingsCache ??= this.data('standings.json').then(
      (j) => j as FixtureStandingsFile,
      (e: unknown) => {
        this.standingsCache = null;
        throw e;
      },
    );
    return this.standingsCache;
  }

  private statsFor(entry: Entry, standings: FixtureStandingsFile | null): EntryStats {
    const row = standings?.rows.find((r) => r.entry_id === entry.id);
    const runs = entry.build_history.filter((h) => h.tool === 'run_test' && h.ok && h.result);
    // Only a run on the fixture track can stand as a lap there.
    const finalRun = [...runs]
      .reverse()
      .find((h) => h.track_id === this.track.track_id && deepEqual(h.design, entry.design));
    const best = row?.time_trial_score_s ?? finalRun?.result?.best_lap_s ?? null;
    return {
      best_laps:
        best !== null
          ? [{ track_id: this.track.track_id, status: 'finished', best_lap_s: best }]
          : [],
      time_trial_score_s: row?.time_trial_score_s ?? null,
      race_rating: row?.race_rating ?? null,
      rated_races: row?.rated_races ?? 0,
      test_runs_used: entry.test_runs_used ?? runs.length,
    };
  }

  private summarize(entry: Entry, archived: boolean, stats: EntryStats): EntrySummary {
    return {
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      ...(entry.baseline ? { baseline: entry.baseline } : {}),
      agent: entry.agent,
      mode: sessionModeOf(entry.mode),
      design: entry.design,
      submitted_at: entry.submitted_at,
      archived,
      verification: 'self_declared',
      trusted_baseline: entry.kind === 'baseline',
      stats,
    };
  }

  private async summaries(includeArchived: boolean): Promise<EntrySummary[]> {
    const standings = await this.loadStandings().catch(() => null);
    return [...this.entries.values()]
      .filter((e) => includeArchived || !e.archived)
      .map((e) => this.summarize(e.entry, e.archived, this.statsFor(e.entry, standings)));
  }

  private requireEntry(id: string): { entry: Entry; archived: boolean } {
    const e = this.entries.get(id);
    if (!e) throw new DataError(`No entry ${id} in the garage.`, 404, 'not_found');
    return e;
  }

  health(): Promise<HealthResponse> {
    return delay({
      ok: true,
      app: 'paddock',
      version: 'fixtures',
      sim_version: this.result.sim_version,
      sim_backend: 'fixtures',
      ruleset: this.result.ruleset,
      ruleset_hash: FIXTURE_RULESET_HASH,
      protocol: 'paddock-standard-v1',
      benchmark_locked: false,
      operator: true,
      integrity_problems: 0,
      agent_key_required: this.opts.agentKeys === true,
    });
  }

  integrity(): Promise<IntegrityReport> {
    return delay({ ok: true, problems: [] });
  }

  /** The lines a signed-in operator gets from a server on the default port. */
  connect(): Promise<ConnectInfo> {
    const keys = this.opts.agentKeys === true;
    const origin = keys ? FIXTURE_PUBLIC_ORIGIN : FIXTURE_ORIGIN;
    const mcpUrl = `${origin}/mcp`;
    const stdio =
      'node /path/to/paddock/packages/cli/dist/bin.js mcp --data-dir /path/to/paddock-data';
    // The same lines the server builds (packages/server/src/connect.ts).
    const claudeKey = keys ? ' --header "Authorization: Bearer $PADDOCK_AGENT_KEY"' : '';
    const codexKey = keys ? ' --bearer-token-env-var PADDOCK_AGENT_KEY' : '';
    return delay({
      mcp_url: mcpUrl,
      claude_code: {
        http: `claude mcp add --transport http paddock ${mcpUrl}${claudeKey}`,
        stdio: `claude mcp add paddock -- ${stdio}`,
      },
      codex: {
        http: `codex mcp add paddock --url ${mcpUrl}${codexKey}`,
        stdio: `codex mcp add paddock -- ${stdio}`,
      },
      ...(keys
        ? {
            agent_key: {
              env_var: 'PADDOCK_AGENT_KEY',
              setup: 'export PADDOCK_AGENT_KEY=<key from paddock agent-key create>',
            },
          }
        : {}),
    });
  }

  onRateLimited(): () => void {
    // Fixture mode is never rate limited.
    return () => undefined;
  }

  listAgentKeys(): Promise<AgentKeySummary[]> {
    return delay(this.keys.map((k) => ({ ...k })));
  }

  createAgentKey(label?: string): Promise<CreateAgentKeyResult> {
    this.keySeq++;
    const key: AgentKeySummary = {
      id: `akey_fixture_${this.keySeq}`,
      ...(label ? { label } : {}),
      created_at: new Date().toISOString(),
      last_used_at: null,
      revoked_at: null,
    };
    this.keys.unshift(key);
    // Not a real key: fixture mode has no server to accept one.
    return delay({
      agent_key: `pak_fixture_${String(this.keySeq).padStart(4, '0')}`,
      key: { ...key },
    });
  }

  revokeAgentKey(id: string): Promise<AgentKeySummary> {
    const k = this.keys.find((x) => x.id === id);
    if (!k) return rejectWith(new DataError(`No agent key ${id}.`, 404, 'not_found'));
    k.revoked_at = new Date().toISOString();
    return delay({ ...k });
  }

  onUnauthorized(): () => void {
    // Fixture mode is never signed out.
    return () => undefined;
  }

  rules(): Promise<RulesInfo> {
    const ruleset = rulesetJson as unknown as Ruleset;
    // What paddock-standard-v1 publishes: 3 public tracks, 5 held out.
    return delay({
      ruleset,
      scoring: {
        laps: 3,
        public_tracks: 3,
        held_out_tracks: 5,
        dnf_seconds_per_lap: 300,
        penalty_s_per_excursion: ruleset.components.environment.track_limits_penalty_s,
      },
    });
  }

  listTracks(): Promise<TrackSummary[]> {
    const t = this.track;
    return delay([
      {
        id: t.track_id,
        name: t.name,
        kind: t.kind,
        held_out: false,
        length_m: t.length_m,
        width_m: t.width_m,
        corner_count: t.corners.length,
        default_laps: 3,
      },
    ]);
  }

  getTrack(id: string): Promise<TrackGeometry> {
    if (id !== this.track.track_id)
      return rejectWith(new DataError(`No track ${id}.`, 404, 'not_found'));
    return delay(this.track);
  }

  listEntries(opts?: { archived?: boolean }): Promise<EntrySummary[]> {
    return this.summaries(opts?.archived ?? false);
  }

  async getEntry(id: string): Promise<EntryDetail> {
    const e = this.requireEntry(id);
    const standings = await this.loadStandings().catch(() => null);
    return {
      entry: e.entry,
      archived: e.archived,
      stats: this.statsFor(e.entry, standings),
      verification: 'self_declared',
      trusted_baseline: e.entry.kind === 'baseline',
    };
  }

  exportEntry(id: string): Promise<Entry> {
    try {
      return delay(structuredClone(this.requireEntry(id).entry));
    } catch (e) {
      return rejectWith(e);
    }
  }

  importEntry(raw: unknown): Promise<{ entry: Entry; created: boolean }> {
    let entry: Entry;
    try {
      entry = parse('entry', raw);
    } catch (e) {
      return rejectWith(
        new DataError(
          `That file is not a Paddock entry. ${e instanceof Error ? e.message : String(e)}`,
          400,
          'invalid_arguments',
        ),
      );
    }
    if (this.entries.has(entry.id)) {
      return rejectWith(
        new DataError(`An entry with id ${entry.id} is already in the garage.`, 409, 'conflict'),
      );
    }
    this.entries.set(entry.id, { entry, archived: false });
    this.emit({
      type: 'entry_imported',
      entry: this.summarize(entry, false, this.statsFor(entry, null)),
    });
    this.emit({ type: 'standings_changed' });
    return delay({ entry, created: true });
  }

  archiveEntry(id: string, archived: boolean): Promise<{ entry_id: string; archived: boolean }> {
    try {
      const rec = this.requireEntry(id);
      rec.archived = archived;
      this.emit({ type: 'entry_archived', entry_id: id, archived });
      this.emit({ type: 'standings_changed' });
      // Like the server, announce the changed summary after the standings.
      return this.loadStandings()
        .catch(() => null)
        .then((standings) => {
          this.emit({
            type: 'entry_updated',
            entry: this.summarize(rec.entry, archived, this.statsFor(rec.entry, standings)),
          });
          return delay({ entry_id: id, archived });
        });
    } catch (e) {
      return rejectWith(e);
    }
  }

  removeEntry(id: string): Promise<void> {
    try {
      this.requireEntry(id);
      this.entries.delete(id);
      this.emit({ type: 'entry_removed', entry_id: id });
      this.emit({ type: 'standings_changed' });
      return delay(undefined);
    } catch (e) {
      return rejectWith(e);
    }
  }

  private raceSummary(): RaceSummary {
    const byId = (id: string) => this.entries.get(id)?.entry;
    // Nobody won a race in which no car completed the distance.
    const first = this.result.classification[0];
    const winner = first?.status === 'finished' ? first : undefined;
    return {
      id: FIXTURE_RACE_ID,
      created_at: '2026-11-21T20:00:00.000Z',
      source: 'sample',
      track_id: this.result.track_id,
      track_name: this.track.name,
      laps: this.result.laps,
      seed: this.result.seed,
      contact: this.result.contact,
      sim_version: this.result.sim_version,
      ruleset: this.result.ruleset,
      cars: this.result.grid.map((id) => {
        const e = byId(id);
        return {
          car_id: id,
          entry_id: id,
          name: e?.name ?? id,
          ...(e ? { model: e.agent.model, harness: e.agent.harness } : {}),
          in_garage: !!e,
          // The sample race ran before any inspection and carries no steward penalty.
          penalty_s: 0,
          inspection_status: null,
        };
      }),
      winner: winner
        ? { entry_id: winner.car_id, name: byId(winner.car_id)?.name ?? winner.car_id }
        : null,
      result_hash: this.result.result_hash,
      replay_available: true,
    };
  }

  /** The one race fixture mode can show: these entries, this track, these laps. */
  recordedRace(): StartRaceRequest {
    return {
      entry_ids: [...this.result.grid],
      track_id: this.result.track_id,
      laps: this.result.laps,
    };
  }

  startRace(req: StartRaceRequest): Promise<RaceDetail> {
    const want = [...this.result.grid].sort();
    const got = [...new Set(req.entry_ids)].sort();
    if (
      deepEqual(want, got) &&
      req.track_id === this.result.track_id &&
      req.laps === this.result.laps
    ) {
      return delay({ race: this.raceSummary(), result: this.result });
    }
    return rejectWith(
      new DataError(
        `Fixture mode has one recorded race: all ${want.length} sample entries on ${this.track.name}, ${this.result.laps} laps. Start the Paddock server to race any other line-up.`,
        409,
        'fixture_only',
      ),
    );
  }

  listRaces(): Promise<RaceSummary[]> {
    return delay([this.raceSummary()]);
  }

  async getRace(id: string): Promise<RaceDetail> {
    if (id === FIXTURE_RACE_ID) return delay({ race: this.raceSummary(), result: this.result });
    if (SYNTHETIC_RACES.has(id)) {
      const result = parse('raceResult', await this.data(`${id}.result.json`));
      return {
        race: {
          ...this.raceSummary(),
          id,
          source: 'manual',
          laps: result.laps,
          seed: result.seed,
          cars: result.grid.map((g) => ({
            car_id: g,
            entry_id: g,
            name: g,
            in_garage: false,
            penalty_s: 0,
            inspection_status: null,
          })),
          winner: null,
          result_hash: result.result_hash,
        },
        result,
      };
    }
    throw new DataError(`No race ${id}.`, 404, 'not_found');
  }

  getRaceReplay(id: string): Promise<Replay> {
    const url =
      id === FIXTURE_RACE_ID
        ? raceReplayUrl
        : SYNTHETIC_RACES.has(id)
          ? `${this.dataUrl}${id}.replay.json`
          : null;
    if (!url) return rejectWith(new DataError(`No race ${id}.`, 404, 'not_found'));
    let p = this.replayCache.get(id);
    if (!p) {
      p = this.fetchJson(url, `${id} replay`).then((j) => checkReplay(j));
      p.catch(() => this.replayCache.delete(id));
      this.replayCache.set(id, p);
    }
    return p;
  }

  sampleRace(): Promise<{ race_id: string }> {
    return delay({ race_id: FIXTURE_RACE_ID });
  }

  startGauntlet(entryId: string): Promise<{ job_id: string }> {
    try {
      this.requireEntry(entryId);
    } catch (e) {
      return rejectWith(e);
    }
    const jobId = `gauntlet_${entryId}_${this.gauntlets.size + 1}`;
    const others = [...this.entries.values()].filter(
      (e) => !e.archived && e.entry.id !== entryId,
    ).length;
    this.gauntlets.set(jobId, {
      started: Date.now(),
      total: Math.max(1, others) * 3,
      entryId,
      finished: false,
    });
    return delay({ job_id: jobId });
  }

  gauntletStatus(jobId: string): Promise<GauntletJob> {
    const job = this.gauntlets.get(jobId);
    if (!job) return rejectWith(new DataError(`No gauntlet job ${jobId}.`, 404, 'not_found'));
    const done = Math.min(job.total, Math.floor((Date.now() - job.started) / 180));
    const base = { job_id: jobId, entry_id: job.entryId, done, total: job.total, race_ids: [] };
    const status: GauntletJob =
      done >= job.total
        ? {
            ...base,
            status: 'done',
            error:
              'Fixture mode shows the progress display only. No races were run and standings did not change. Start the Paddock server to run a real gauntlet.',
          }
        : { ...base, status: 'running' };
    if (done > 0)
      this.emit({
        type: 'gauntlet_progress',
        job_id: jobId,
        entry_id: job.entryId,
        done,
        total: job.total,
      });
    if (status.status === 'done' && !job.finished) {
      job.finished = true;
      this.emit({ type: 'gauntlet_finished', job: status });
    }
    return delay(status);
  }

  async standings(): Promise<Standings> {
    const file = await this.loadStandings();
    const summaries = await this.summaries(false);
    const byId = new Map(summaries.map((s) => [s.id, s]));
    const rows: StandingRow[] = [];
    for (const r of file.rows) {
      const entry = byId.get(r.entry_id);
      if (!entry) continue;
      const { entry_id: _id, ...rest } = r;
      // A pending inspection that has since finished carries its scores.
      const inspection = this.inspectionsDone.has(entry.id)
        ? summaryOf(await this.getInspection(entry.id))
        : (rest.inspection ?? null);
      rows.push({ ...rest, inspection, entry, rank: rows.length + 1 });
    }
    return { ...file, rows, pairs: file.pairs ?? null };
  }

  // ---- Inspections (scripts/fixture-inspection.ts) ----

  async getInspection(entryId: string): Promise<Inspection> {
    const { entry } = this.requireEntry(entryId);
    if (entry.kind === 'baseline')
      throw new DataError(
        'Baselines make no claims, so they have no inspection.',
        404,
        'not_found',
      );
    const done = this.inspectionsDone.has(entryId);
    let raw: unknown;
    try {
      raw = await this.data(`inspections/${entryId}${done ? '.complete' : ''}.json`);
    } catch {
      throw new DataError(`No inspection for ${entryId}.`, 404, 'not_found');
    }
    const doc = parse('inspection', raw);
    if (doc.status === 'pending') this.finishLater(entryId);
    return doc;
  }

  private finishLater(entryId: string): void {
    const ms = this.opts.inspectionPendingMs;
    if (ms === undefined || this.inspectionTimers.has(entryId)) return;
    this.inspectionTimers.set(
      entryId,
      setTimeout(() => {
        this.inspectionsDone.add(entryId);
        this.emit({ type: 'inspection_finished', entry_id: entryId, status: 'complete' });
        this.emit({ type: 'standings_changed' });
      }, ms),
    );
  }

  /** The same entry gives the same inspection: re-running a finished one returns it unchanged. */
  rerunInspection(entryId: string): Promise<Inspection> {
    return this.getInspection(entryId);
  }

  async getInspectionRun(id: string): Promise<InspectionRunDetail> {
    if (!/^ins_[0-9a-f]+$/.test(id))
      throw new DataError(`No inspection run ${id}.`, 404, 'not_found');
    const raw = (await this.data(`inspection-runs/${id}.json`)) as {
      run: InspectionRunDetail['run'];
      telemetry: unknown;
    };
    return { run: raw.run, telemetry: parse('telemetry', raw.telemetry) };
  }

  getInspectionRunReplay(id: string): Promise<Replay> {
    if (!/^ins_[0-9a-f]+$/.test(id))
      return rejectWith(new DataError(`No inspection run ${id}.`, 404, 'not_found'));
    const key = `inspection:${id}`;
    let p = this.replayCache.get(key);
    if (!p) {
      p = this.data(`inspection-runs/${id}.replay.json`).then((j) => checkReplay(j));
      p.catch(() => this.replayCache.delete(key));
      this.replayCache.set(key, p);
    }
    return p;
  }

  // ---- Sessions and the simulated live workshop ----

  private liveSession(): LiveSession {
    if (!this.live) {
      const source = [...this.entries.values()]
        .map((e) => e.entry)
        .sort(
          (a, b) =>
            Number(sessionModeOf(b.mode) === 'study') - Number(sessionModeOf(a.mode) === 'study') ||
            b.build_history.length - a.build_history.length,
        )[0];
      if (!source) throw new DataError('No fixture entries to replay a session from.');
      this.live = new LiveSession(
        source,
        (e) => this.emit(e),
        (id) => this.getTestRunTelemetry(id),
        this.opts.liveStepMs ?? 2600,
        this.opts.liveRunHoldMs ?? 9000,
      );
    }
    return this.live;
  }

  private completedSession(entry: Entry): SessionSummary {
    const runs = entry.build_history.filter((h) => h.tool === 'run_test' && h.ok).length;
    return {
      id: entry.session_id ?? `ses_${entry.id}`,
      mode: sessionModeOf(entry.mode),
      agent: entry.agent,
      status: 'submitted',
      verification: 'self_declared',
      sim_version: entry.sim_version,
      ruleset: entry.ruleset,
      ruleset_hash: FIXTURE_RULESET_HASH,
      protocol: 'paddock-standard-v1',
      created_at: entry.created_at,
      last_call_at: entry.build_history.at(-1)?.at ?? entry.submitted_at,
      calls: entry.build_history.length,
      test_budget: entry.test_budget ?? null,
      test_runs_used: entry.test_runs_used ?? runs,
      entry_id: entry.id,
    };
  }

  listSessions(): Promise<SessionSummary[]> {
    const live = this.liveSession();
    live.start();
    const done = [...this.entries.values()]
      .map((e) => this.completedSession(e.entry))
      .sort((a, b) => b.last_call_at.localeCompare(a.last_call_at));
    return delay([live.summary(), ...done]);
  }

  getSession(id: string): Promise<SessionDetail> {
    if (id === LIVE_SESSION_ID) {
      const live = this.liveSession();
      live.start();
      const log = live.log();
      return delay({
        session: live.summary(),
        inspection_announced: false,
        log,
        test_runs: testRunsFromLog(log, id),
      });
    }
    const e = [...this.entries.values()].find(
      (x) => (x.entry.session_id ?? `ses_${x.entry.id}`) === id,
    );
    if (!e) return rejectWith(new DataError(`No session ${id}.`, 404, 'not_found'));
    const log = e.entry.build_history;
    return delay({
      session: this.completedSession(e.entry),
      inspection_announced: false,
      log,
      test_runs: testRunsFromLog(log, id),
    });
  }

  private findRun(id: string): { entry: Entry; run: TestRunSummary } {
    for (const { entry } of this.entries.values()) {
      const sid = entry.session_id ?? `ses_${entry.id}`;
      const run = testRunsFromLog(entry.build_history, sid).find((r) => r.id === id);
      if (run) return { entry, run };
    }
    throw new DataError(`No test run ${id}.`, 404, 'not_found');
  }

  private async getTestRunTelemetry(id: string): Promise<Telemetry> {
    return parse('telemetry', await this.data(`runs/${id}.telemetry.json`));
  }

  async getTestRun(id: string): Promise<TestRunDetail> {
    const { run } = this.findRun(id);
    return { run, telemetry: await this.getTestRunTelemetry(id) };
  }

  getTestRunReplay(id: string): Promise<Replay> {
    try {
      this.findRun(id);
    } catch (e) {
      return rejectWith(e);
    }
    const key = `run:${id}`;
    let p = this.replayCache.get(key);
    if (!p) {
      p = this.data(`runs/${id}.replay.json`).then((j) => checkReplay(j));
      p.catch(() => this.replayCache.delete(key));
      this.replayCache.set(key, p);
    }
    return p;
  }

  // ---- Team sessions (fixture-teams.ts) ----

  private teams(): FixtureTeams {
    if (!this.teamsCache) {
      const base = typeof import.meta.env?.BASE_URL === 'string' ? import.meta.env.BASE_URL : '/';
      this.teamsCache = new FixtureTeams(
        (path) => this.data(path),
        (e) => this.emit(e),
        this.opts.showcaseBase ?? `${base}showcase/`,
        {
          stepMs: this.opts.teamStepMs ?? 1800,
          startRows: this.opts.teamStartRows ?? 8,
          inquirySteps: this.opts.teamInquirySteps ?? 6,
        },
      );
    }
    return this.teamsCache;
  }

  listTeams(): Promise<TeamListItem[]> {
    return this.teams().listTeams();
  }

  teamAnalytics(): Promise<TeamAnalytics> {
    return this.teams().teamAnalytics();
  }

  getTeamLive(id: string): Promise<TeamLiveView> {
    return this.teams().getTeamLive(id);
  }

  exportTeam(id: string, opts: { reveal: boolean }): Promise<TeamSession> {
    return this.teams().exportTeam(id, opts);
  }

  getTeamRunReplay(id: string, runId: string): Promise<Replay> {
    return this.teams().getTeamRunReplay(id, runId);
  }

  /** Whether the operator revealed this session's truth before its inquiry closed (tests). */
  wasRevealedEarly(id: string): boolean {
    return this.teams().wasRevealedEarly(id);
  }

  subscribe(listener: (e: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  connection(): ConnectionState {
    return 'open';
  }

  /** Stop timers (tests). */
  dispose(): void {
    this.live?.stop();
    this.teamsCache?.stop();
    for (const t of this.inspectionTimers.values()) clearTimeout(t);
    this.inspectionTimers.clear();
    this.listeners.clear();
  }
}

/**
 * Replays one entry's recorded build history as a live session: each call is
 * announced as it "happens" (session_call with the call record), and run_test
 * calls arrive as test_run events. After the submit it pauses, then starts the
 * session again.
 */
class LiveSession {
  private step = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = new Date().toISOString();
  private items: BuildHistoryItem[] = [];

  constructor(
    private source: Entry,
    private emit: (e: LiveEvent) => void,
    private telemetry: (runId: string) => Promise<Telemetry>,
    private stepMs: number,
    private runHoldMs: number,
  ) {}

  start(): void {
    if (this.timer) return;
    if (this.step === 0) {
      // Join the session already in progress: everything up to and including
      // the first test run has happened, so there is a lap to watch at once.
      const firstRun = this.source.build_history.findIndex((h) => h.tool === 'run_test' && h.ok);
      while (this.step < Math.max(0, firstRun)) this.advance(false);
      this.advance();
    } else {
      this.schedule(this.stepMs);
    }
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      this.advance();
    }, ms);
  }

  private advance(schedule = true): void {
    const history = this.source.build_history;
    if (this.step >= history.length) {
      // Start over so the screen keeps something to show.
      this.step = 0;
      this.items = [];
      this.startedAt = new Date().toISOString();
      this.emit({ type: 'session_started', session: this.summary() });
    }
    const original = history[this.step];
    if (!original) return;
    const item: BuildHistoryItem = { ...original, at: new Date().toISOString() };
    this.items.push(item);
    this.step++;
    if (this.step === 1) this.emit({ type: 'session_started', session: this.summary() });
    this.emit({
      type: 'session_call',
      session_id: LIVE_SESSION_ID,
      seq: item.seq,
      tool: item.tool,
      ok: item.ok,
      call: item,
    });
    let wait = this.stepMs;
    const run = testRunsFromLog([item], LIVE_SESSION_ID)[0];
    if (run && item.design) {
      const design = item.design;
      // Like the server: the lap is computed first, then announced.
      this.telemetry(run.id).then(
        (t) => {
          const { trace: _trace, ...summary } = t;
          this.emit({ type: 'test_run', session_id: LIVE_SESSION_ID, run, design, summary });
        },
        () => undefined,
      );
      wait = this.runHoldMs;
    }
    if (item.tool === 'submit_entry') wait = this.runHoldMs * 1.5;
    if (schedule) this.schedule(wait);
  }

  summary(): SessionSummary {
    const runs = this.items.filter((h) => h.tool === 'run_test' && h.ok).length;
    const submitted = this.items.at(-1)?.tool === 'submit_entry';
    return {
      id: LIVE_SESSION_ID,
      mode: sessionModeOf(this.source.mode),
      agent: this.source.agent,
      status: submitted ? 'submitted' : 'active',
      verification: 'self_declared',
      sim_version: this.source.sim_version,
      ruleset: this.source.ruleset,
      ruleset_hash: FIXTURE_RULESET_HASH,
      protocol: 'paddock-standard-v1',
      created_at: this.startedAt,
      last_call_at: this.items.at(-1)?.at ?? this.startedAt,
      calls: this.items.length,
      test_budget: this.source.test_budget ?? null,
      test_runs_used: runs,
      entry_id: null,
    };
  }

  /** The display name of the replayed session. */
  get name(): string {
    return `${this.source.name} (replayed)`;
  }

  log(): BuildHistoryItem[] {
    return [...this.items];
  }
}
