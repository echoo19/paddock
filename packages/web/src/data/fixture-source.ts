/**
 * FixtureDataSource: the whole app with no server. Reads packages/web/fixtures
 * (stub-simulator recordings: eight entries, one track, one 8-car race, one
 * time trial) plus the per-test-run replays and fixture standings that
 * scripts/fixture-runs.ts generates at dev/build time.
 *
 * It behaves like the server where it can (archive, remove, import, export
 * change in-memory state and emit the same events) and says so plainly where
 * it cannot: it has exactly one recorded race, so it can only "start" that one.
 *
 * The live workshop needs an agent that is iterating. Fixture mode replays one
 * entry's recorded build history on a timer as if it were happening now.
 */
import { parse, type BuildHistoryItem, type Entry, type RaceResult, type Replay, type Ruleset, type Telemetry, type TrackGeometry } from '@paddock/shared';
import entriesJson from '../../fixtures/entries.json';
import raceResultJson from '../../fixtures/race-8.result.json';
import trackJson from '../../fixtures/track.geometry.json';
import raceReplayUrl from '../../fixtures/race-8.replay.json?url';
import rulesetJson from '../../../../rules/formula-a-v1.json';
import {
  DataError,
  summarizeEntry,
  type ConnectionState,
  type DataSource,
  type EntryDetail,
  type EntryStats,
  type EntrySummary,
  type GauntletStatus,
  type Health,
  type LiveEvent,
  type RaceDetail,
  type RaceSummary,
  type RulesInfo,
  type SessionDetail,
  type SessionSummary,
  type Standings,
  type StandingRow,
  type StartRaceRequest,
  type TestRunDetail,
  type TrackSummary,
  type BaselineMark,
} from './types';

export const FIXTURE_RACE_ID = 'race-8';
export const LIVE_SESSION_ID = 'ses_live_fixture';

interface FixtureStandingsFile {
  protocol: string;
  sample: boolean;
  note: string;
  rows: (Omit<StandingRow, 'entry'> & { entry_id: string })[];
  baselines: BaselineMark[];
}

export interface FixtureOptions {
  /** Base URL for generated fixture data. Defaults to `${BASE_URL}fixture-data/`. */
  dataUrl?: string;
  /** Wall-clock pacing of the simulated live session, ms per call. */
  liveStepMs?: number;
  /** Extra wait after a test run arrives, so it can play. */
  liveRunHoldMs?: number;
  fetch?: typeof fetch;
}

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), 0));
}

const deepEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export class FixtureDataSource implements DataSource {
  readonly kind = 'fixtures' as const;
  readonly mcpUrl = 'http://localhost:4700/mcp';

  private entries = new Map<string, { entry: Entry; archived: boolean }>();
  private track: TrackGeometry;
  private result: RaceResult;
  private listeners = new Set<(e: LiveEvent) => void>();
  private standingsCache: Promise<FixtureStandingsFile> | null = null;
  private replayCache: Promise<Replay> | null = null;
  private runReplayCache = new Map<string, Promise<Replay>>();
  private gauntlets = new Map<string, { started: number; total: number; entryId: string }>();
  private live: LiveSession | null = null;
  private dataUrl: string;
  private fetchFn: typeof fetch;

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
    for (const fn of this.listeners) fn(e);
  }

  private async fetchJson<T>(path: string): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.dataUrl}${path}`);
    } catch (e) {
      throw new DataError(`Could not load fixture data ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new DataError(`Fixture data ${path} is missing (HTTP ${res.status}). Run pnpm --filter @paddock/web fixtures:data.`, res.status);
    return (await res.json()) as T;
  }

  private loadStandings(): Promise<FixtureStandingsFile> {
    this.standingsCache ??= this.fetchJson<FixtureStandingsFile>('standings.json').catch((e: unknown) => {
      this.standingsCache = null;
      throw e;
    });
    return this.standingsCache;
  }

  private statsFor(entry: Entry, standings: FixtureStandingsFile | null): EntryStats {
    const row = standings?.rows.find((r) => r.entry_id === entry.id);
    const runs = entry.build_history.filter((h) => h.tool === 'run_test' && h.ok && h.result);
    const finalRun = [...runs].reverse().find((h) => deepEqual(h.design, entry.design));
    const best = row?.time_trial_score_s ?? finalRun?.result?.best_lap_s;
    return {
      ...(best !== undefined ? { best_laps: { [this.track.track_id]: best } } : {}),
      ...(row?.time_trial_score_s !== undefined ? { time_trial_score_s: row.time_trial_score_s } : {}),
      ...(row?.race_rating !== undefined ? { race_rating: row.race_rating } : {}),
      races: row?.races ?? 0,
      test_runs_used: entry.test_runs_used ?? runs.length,
    };
  }

  private async summaries(includeArchived: boolean): Promise<EntrySummary[]> {
    const standings = await this.loadStandings().catch(() => null);
    return [...this.entries.values()]
      .filter((e) => includeArchived || !e.archived)
      .map((e) => summarizeEntry(e.entry, e.archived, this.statsFor(e.entry, standings)));
  }

  private requireEntry(id: string): { entry: Entry; archived: boolean } {
    const e = this.entries.get(id);
    if (!e) throw new DataError(`No entry ${id} in the garage.`, 404, 'not_found');
    return e;
  }

  health(): Promise<Health> {
    return delay({
      ok: true,
      sim_version: this.result.sim_version,
      sim_backend: 'fixtures',
      ruleset: this.result.ruleset,
      protocol: 'paddock-standard-v1',
    });
  }

  rules(): Promise<RulesInfo> {
    return delay({ ruleset: rulesetJson as unknown as Ruleset });
  }

  listTracks(): Promise<TrackSummary[]> {
    const t = this.track;
    return delay([
      { id: t.track_id, name: t.name, kind: t.kind, length_m: t.length_m, corners: t.corners.length, default_laps: 3 },
    ]);
  }

  getTrack(id: string): Promise<TrackGeometry> {
    if (id !== this.track.track_id) return Promise.reject(new DataError(`No track ${id}.`, 404, 'not_found'));
    return delay(this.track);
  }

  listEntries(opts?: { archived?: boolean }): Promise<EntrySummary[]> {
    return this.summaries(opts?.archived ?? false);
  }

  async getEntry(id: string): Promise<EntryDetail> {
    const e = this.requireEntry(id);
    const standings = await this.loadStandings().catch(() => null);
    return { entry: e.entry, archived: e.archived, stats: this.statsFor(e.entry, standings) };
  }

  exportEntry(id: string): Promise<Entry> {
    try {
      return delay(structuredClone(this.requireEntry(id).entry));
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  importEntry(raw: unknown): Promise<EntrySummary> {
    try {
      return delay(this.importNow(raw));
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private importNow(raw: unknown): EntrySummary {
    let entry: Entry;
    try {
      entry = parse('entry', raw);
    } catch (e) {
      throw new DataError(`That file is not a Paddock entry. ${e instanceof Error ? e.message : String(e)}`, 400, 'invalid_entry');
    }
    if (this.entries.has(entry.id)) {
      throw new DataError(`An entry with id ${entry.id} is already in the garage.`, 409, 'conflict');
    }
    this.entries.set(entry.id, { entry, archived: false });
    const summary = summarizeEntry(entry, false, this.statsFor(entry, null));
    this.emit({ type: 'entry_submitted', entry: summary });
    this.emit({ type: 'standings_changed' });
    return summary;
  }

  archiveEntry(id: string, archived: boolean): Promise<{ archived: boolean }> {
    try {
      const e = this.requireEntry(id);
      e.archived = archived;
      this.emit({ type: 'entry_archived', entry_id: id, archived });
      this.emit({ type: 'standings_changed' });
      return delay({ archived });
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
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
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
  }

  private raceSummary(): RaceSummary {
    const winner = this.result.classification[0]?.car_id;
    return {
      race_id: FIXTURE_RACE_ID,
      track_id: this.result.track_id,
      track_name: this.track.name,
      laps: this.result.laps,
      seed: this.result.seed,
      entry_ids: [...this.result.grid],
      created_at: '2026-11-21T20:00:00.000Z',
      ...(winner ? { winner_id: winner } : {}),
    };
  }

  /** The one race fixture mode can show: these entries, this track, these laps. */
  recordedRace(): StartRaceRequest {
    return { entry_ids: [...this.result.grid], track_id: this.result.track_id, laps: this.result.laps };
  }

  startRace(req: StartRaceRequest): Promise<{ race_id: string; result: RaceResult }> {
    const want = [...this.result.grid].sort();
    const got = [...new Set(req.entry_ids)].sort();
    if (deepEqual(want, got) && req.track_id === this.result.track_id && req.laps === this.result.laps) {
      return delay({ race_id: FIXTURE_RACE_ID, result: this.result });
    }
    return Promise.reject(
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

  getRace(id: string): Promise<RaceDetail> {
    if (id !== FIXTURE_RACE_ID) return Promise.reject(new DataError(`No race ${id}.`, 404, 'not_found'));
    return delay({ race: this.raceSummary(), result: this.result });
  }

  getRaceReplay(id: string): Promise<Replay> {
    if (id !== FIXTURE_RACE_ID) return Promise.reject(new DataError(`No race ${id}.`, 404, 'not_found'));
    this.replayCache ??= this.fetchFn(raceReplayUrl)
      .then((r) => {
        if (!r.ok) throw new DataError(`The fixture race replay is missing (HTTP ${r.status}).`, r.status);
        return r.json() as Promise<unknown>;
      })
      .then((j) => parse('replay', j));
    this.replayCache.catch(() => {
      this.replayCache = null;
    });
    return this.replayCache;
  }

  sampleRace(): Promise<{ race_id: string }> {
    return delay({ race_id: FIXTURE_RACE_ID });
  }

  startGauntlet(entryId: string): Promise<{ job_id: string }> {
    try {
      this.requireEntry(entryId);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const jobId = `gauntlet_${entryId}_${this.gauntlets.size + 1}`;
    const others = [...this.entries.values()].filter((e) => !e.archived && e.entry.id !== entryId).length;
    this.gauntlets.set(jobId, { started: Date.now(), total: Math.max(1, others) * 3, entryId });
    return delay({ job_id: jobId });
  }

  gauntletStatus(jobId: string): Promise<GauntletStatus> {
    const job = this.gauntlets.get(jobId);
    if (!job) return Promise.reject(new DataError(`No gauntlet job ${jobId}.`, 404, 'not_found'));
    const done = Math.min(job.total, Math.floor((Date.now() - job.started) / 180));
    const status: GauntletStatus =
      done >= job.total
        ? {
            status: 'done',
            done,
            total: job.total,
            summary: 'Fixture mode shows the progress display only. No races were run and standings did not change. Start the Paddock server to run a real gauntlet.',
          }
        : { status: 'running', done, total: job.total };
    if (done > 0) this.emit({ type: 'gauntlet_progress', job_id: jobId, done, total: job.total });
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
      rows.push({ ...rest, entry });
    }
    return { rows, baselines: file.baselines, protocol: file.protocol, sample: file.sample, note: file.note };
  }

  // ---- Sessions and the simulated live workshop ----

  private liveSession(): LiveSession {
    if (!this.live) {
      const source = [...this.entries.values()]
        .map((e) => e.entry)
        .sort(
          (a, b) =>
            Number(b.mode === 'benchmark') - Number(a.mode === 'benchmark') ||
            b.build_history.length - a.build_history.length,
        )[0];
      if (!source) throw new DataError('No fixture entries to replay a session from.');
      this.live = new LiveSession(source, (e) => this.emit(e), this.opts.liveStepMs ?? 2600, this.opts.liveRunHoldMs ?? 9000);
    }
    return this.live;
  }

  private completedSession(entry: Entry): SessionSummary {
    const runs = entry.build_history.filter((h) => h.tool === 'run_test' && h.ok).length;
    return {
      id: entry.session_id ?? `ses_${entry.id}`,
      status: 'submitted',
      agent: entry.agent,
      mode: entry.mode,
      started_at: entry.created_at,
      test_runs_used: entry.test_runs_used ?? runs,
      ...(entry.test_budget !== undefined ? { test_budget: entry.test_budget } : {}),
      entry_id: entry.id,
      name: entry.name,
      last_call_at: entry.build_history.at(-1)?.at ?? entry.submitted_at,
    };
  }

  listSessions(): Promise<SessionSummary[]> {
    const live = this.liveSession();
    live.start();
    const done = [...this.entries.values()]
      .map((e) => this.completedSession(e.entry))
      .sort((a, b) => (b.last_call_at ?? '').localeCompare(a.last_call_at ?? ''));
    return delay([live.summary(), ...done]);
  }

  getSession(id: string): Promise<SessionDetail> {
    if (id === LIVE_SESSION_ID) {
      const live = this.liveSession();
      live.start();
      return delay({ session: live.summary(), log: live.log() });
    }
    const e = [...this.entries.values()].find((x) => (x.entry.session_id ?? `ses_${x.entry.id}`) === id);
    if (!e) return Promise.reject(new DataError(`No session ${id}.`, 404, 'not_found'));
    return delay({ session: this.completedSession(e.entry), log: e.entry.build_history });
  }

  private findRun(id: string): { entry: Entry; item: BuildHistoryItem } {
    for (const { entry } of this.entries.values()) {
      const item = entry.build_history.find((h) => h.test_run_id === id);
      if (item) return { entry, item };
    }
    throw new DataError(`No test run ${id}.`, 404, 'not_found');
  }

  async getTestRun(id: string): Promise<TestRunDetail> {
    const { entry, item } = this.findRun(id);
    if (!item.design) throw new DataError(`Test run ${id} has no design.`);
    const telemetry = parse('telemetry', await this.fetchJson<Telemetry>(`runs/${id}.telemetry.json`));
    return {
      run: {
        id,
        ...(entry.session_id ? { session_id: entry.session_id } : {}),
        design: item.design,
        track_id: item.track_id ?? this.track.track_id,
        laps: item.laps ?? 3,
        seed: item.seed ?? 0,
        ...(item.result ? { result: item.result } : {}),
      },
      telemetry,
    };
  }

  getTestRunReplay(id: string): Promise<Replay> {
    try {
      this.findRun(id);
    } catch (e) {
      return Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    let p = this.runReplayCache.get(id);
    if (!p) {
      p = this.fetchJson<unknown>(`runs/${id}.replay.json`).then((j) => parse('replay', j));
      p.catch(() => this.runReplayCache.delete(id));
      this.runReplayCache.set(id, p);
    }
    return p;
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
    this.listeners.clear();
  }
}

/**
 * Replays one entry's recorded build history as a live session: each call is
 * announced as it "happens", and run_test calls arrive as test_run events.
 * After the submit it pauses, then starts the session again.
 */
class LiveSession {
  private step = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private startedAt = new Date().toISOString();
  private items: BuildHistoryItem[] = [];

  constructor(
    private source: Entry,
    private emit: (e: LiveEvent) => void,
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
    this.emit({ type: 'session_call', session_id: LIVE_SESSION_ID, seq: item.seq, tool: item.tool, ok: item.ok, item });
    let wait = this.stepMs;
    if (item.tool === 'run_test' && item.ok && item.test_run_id && item.design) {
      this.emit({
        type: 'test_run',
        session_id: LIVE_SESSION_ID,
        run: {
          id: item.test_run_id,
          session_id: LIVE_SESSION_ID,
          design: item.design,
          track_id: item.track_id ?? '',
          laps: item.laps ?? 3,
          seed: item.seed ?? 0,
          ...(item.result ? { result: item.result } : {}),
        },
        design: item.design,
        ...(item.result ? { summary: item.result } : {}),
      });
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
      status: submitted ? 'submitted' : 'active',
      agent: this.source.agent,
      mode: this.source.mode,
      started_at: this.startedAt,
      test_runs_used: runs,
      ...(this.source.test_budget !== undefined ? { test_budget: this.source.test_budget } : {}),
      name: `${this.source.name} (replayed)`,
      last_call_at: this.items.at(-1)?.at ?? this.startedAt,
    };
  }

  log(): BuildHistoryItem[] {
    return [...this.items];
  }
}
