/**
 * HttpDataSource: the local Project: GT3 server, written to
 * docs/briefs/api-sketch.md (HTTP on one port, server-to-client events on
 * WS /ws). Responses are passed through as the sketch describes them; replays
 * and telemetry are schema-checked before the UI draws them.
 */
import {
  parse,
  type Entry,
  type Replay,
  type TeamSession,
  type TrackGeometry,
} from '@gt3/shared';
import type { TeamListItem, TeamLiveView } from '../team/live';
import type { Inspection, InspectionRunDetail } from './inspection-types';
import * as v from './schema';
import { liveEvent as parseLiveEvent } from './schema';
import type {
  AgentKeySummary,
  ConnectInfo,
  CreateAgentKeyResult,
  GauntletJob,
  HealthResponse,
  IntegrityReport,
  RaceDetail,
  RaceSummary,
  TestRunDetail,
  TrackSummary,
} from '@gt3/shared';
import {
  DataError,
  type EntryDetail,
  type EntrySummary,
  type SessionDetail,
  type SessionSummary,
  type Standings,
  type ConnectionState,
  type DataSource,
  type LiveEvent,
  type RulesInfo,
  type StartRaceRequest,
  type TeamAnalytics,
} from './types';

export interface HttpOptions {
  /** Origin of the server, e.g. http://localhost:4700. Defaults to the page origin. */
  baseUrl?: string;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** Reconnect delay bounds for the event socket, ms. */
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
}

interface ErrorBody {
  error?: { code?: string; message?: string } | string;
  message?: string;
}

export class HttpDataSource implements DataSource {
  readonly kind = 'server' as const;
  private base: string;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket | undefined;
  private listeners = new Set<(e: LiveEvent) => void>();
  private authListeners = new Set<() => void>();
  private rateListeners = new Set<(retryAt: number) => void>();
  /** Set by a 429: when this address may try again (ms since the epoch). */
  private limitedUntil = 0;
  /** Set by a 401, cleared by the next accepted operator call. */
  private refused = false;
  private socket: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private opts: HttpOptions = {}) {
    const origin =
      opts.baseUrl ?? (typeof location !== 'undefined' ? location.origin : 'http://localhost:4700');
    this.base = origin.replace(/\/$/, '');
    this.fetchFn = opts.fetch ?? ((...args) => fetch(...args));
    this.WS = opts.WebSocket ?? (typeof WebSocket !== 'undefined' ? WebSocket : undefined);
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}${path}`, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new DataError(
        `Cannot reach the Project: GT3 server at ${this.base}. Is it running? (${e instanceof Error ? e.message : String(e)})`,
        undefined,
        'unreachable',
      );
    }
    const text = await res.text();
    let json: unknown = undefined;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        if (res.ok) {
          throw new DataError(
            `Cannot reach the Project: GT3 server at ${this.base}: ${path} did not return JSON, so this address is not serving the Project: GT3 API.`,
            res.status,
            'no_api',
          );
        }
      }
    }
    if (!res.ok) {
      const b = (json ?? {}) as ErrorBody;
      const message =
        typeof b.error === 'string'
          ? b.error
          : (b.error?.message ?? b.message ?? `${method} ${path} failed with HTTP ${res.status}.`);
      const code = typeof b.error === 'object' ? b.error?.code : undefined;
      if (res.status === 429) {
        const retryAfterS = retryAfterSeconds(res.headers.get('retry-after'));
        this.limitedUntil = Date.now() + retryAfterS * 1000;
        for (const fn of [...this.rateListeners]) fn(this.limitedUntil);
        throw new DataError(
          'Too many failed sign-in attempts from this address.',
          429,
          'rate_limited',
          retryAfterS,
        );
      }
      if (res.status === 401) {
        this.refused = true;
        for (const fn of [...this.authListeners]) fn();
        throw new DataError(
          'This browser is not signed in to Project: GT3. Use the sign-in link `gt3 start` printed, or run `gt3 open` for a new one.',
          401,
          'unauthorized',
        );
      }
      throw new DataError(message, res.status, code);
    }
    // Only an accepted operator call proves this browser is signed in.
    if (path !== '/api/health' && path !== '/api/connect') this.refused = false;
    return json as T;
  }

  async health(): Promise<HealthResponse> {
    return v.health(await this.request('GET', '/api/health'), '');
  }

  async integrity(): Promise<IntegrityReport> {
    return v.integrity(await this.request('GET', '/api/integrity'), '');
  }

  async connect(): Promise<ConnectInfo> {
    return v.connectInfo(await this.request('GET', '/api/connect'), '');
  }

  onRateLimited(listener: (retryAt: number) => void): () => void {
    this.rateListeners.add(listener);
    // A refusal that happened before this subscription still counts.
    if (this.limitedUntil > Date.now()) {
      const until = this.limitedUntil;
      queueMicrotask(() => this.rateListeners.has(listener) && listener(until));
    }
    return () => this.rateListeners.delete(listener);
  }

  async listAgentKeys(): Promise<AgentKeySummary[]> {
    return v.arr(v.agentKeySummary)(
      await this.request('GET', '/api/operator/agent-keys'),
      'agent keys',
    );
  }

  async createAgentKey(label?: string): Promise<CreateAgentKeyResult> {
    return v.createAgentKeyResult(
      await this.request('POST', '/api/operator/agent-keys', label ? { label } : {}),
      '',
    );
  }

  async revokeAgentKey(id: string): Promise<AgentKeySummary> {
    return v.agentKeySummary(
      await this.request('DELETE', `/api/operator/agent-keys/${encodeURIComponent(id)}`),
      '',
    );
  }

  onUnauthorized(listener: () => void): () => void {
    this.authListeners.add(listener);
    // A refusal that happened before this subscription still counts.
    if (this.refused) queueMicrotask(() => this.authListeners.has(listener) && listener());
    return () => this.authListeners.delete(listener);
  }

  async rules(): Promise<RulesInfo> {
    const body = await this.request<unknown>('GET', '/api/rules');
    const b = body as { ruleset?: unknown; scoring?: unknown } | null;
    return {
      ruleset: v.schema('ruleset')(b?.ruleset, 'ruleset'),
      scoring: v.opt(v.scoringRule)(b?.scoring, 'scoring'),
    };
  }

  async listTracks(): Promise<TrackSummary[]> {
    return v.arr(v.trackSummary)(await this.request('GET', '/api/tracks'), 'tracks');
  }

  async getTrack(id: string): Promise<TrackGeometry> {
    return v.schema('trackGeometry')(
      await this.request('GET', `/api/tracks/${encodeURIComponent(id)}`),
      'track',
    );
  }

  async listEntries(opts?: { archived?: boolean }): Promise<EntrySummary[]> {
    return v.arr(v.entrySummary)(
      await this.request('GET', `/api/entries${opts?.archived ? '?archived=1' : ''}`),
      'entries',
    );
  }

  async getEntry(id: string): Promise<EntryDetail> {
    return v.entryDetail(await this.request('GET', `/api/entries/${encodeURIComponent(id)}`), '');
  }

  async exportEntry(id: string): Promise<Entry> {
    return v.schema('entry')(
      await this.request('GET', `/api/entries/${encodeURIComponent(id)}/export`),
      'entry',
    );
  }

  async importEntry(entry: unknown): Promise<{ entry: Entry; created: boolean }> {
    // The same check fixture mode applies, before anything is sent.
    let checked: Entry;
    try {
      checked = parse('entry', entry);
    } catch (e) {
      throw new DataError(
        `That file is not a Project: GT3 entry. ${e instanceof Error ? e.message : String(e)}`,
        400,
        'invalid_entry',
      );
    }
    const r = await this.request<unknown>('POST', '/api/entries/import', checked);
    return v.obj({ entry: v.schema('entry'), created: v.bool })(r, '');
  }

  async archiveEntry(
    id: string,
    archived: boolean,
  ): Promise<{ entry_id: string; archived: boolean }> {
    return v.obj({ entry_id: v.str, archived: v.bool })(
      await this.request('POST', `/api/entries/${encodeURIComponent(id)}/archive`, { archived }),
      '',
    );
  }

  async removeEntry(id: string): Promise<void> {
    await this.request('DELETE', `/api/entries/${encodeURIComponent(id)}`);
  }

  async startRace(req: StartRaceRequest): Promise<RaceDetail> {
    return v.raceDetail(await this.request('POST', '/api/races', req), '');
  }

  async listRaces(): Promise<RaceSummary[]> {
    return v.arr(v.raceSummary)(await this.request('GET', '/api/races'), 'races');
  }

  async getRace(id: string): Promise<RaceDetail> {
    return v.raceDetail(await this.request('GET', `/api/races/${encodeURIComponent(id)}`), '');
  }

  async getRaceReplay(id: string): Promise<Replay> {
    return v.checkReplay(await this.request('GET', `/api/races/${encodeURIComponent(id)}/replay`));
  }

  async sampleRace(): Promise<{ race_id: string }> {
    return v.obj({ race_id: v.str })(await this.request('GET', '/api/sample-race'), '');
  }

  async startGauntlet(entryId: string): Promise<{ job_id: string }> {
    return v.obj({ job_id: v.str })(
      await this.request('POST', '/api/gauntlet', { entry_id: entryId }),
      '',
    );
  }

  async gauntletStatus(jobId: string): Promise<GauntletJob> {
    return v.gauntletJob(
      await this.request('GET', `/api/gauntlet/${encodeURIComponent(jobId)}`),
      '',
    );
  }

  async standings(): Promise<Standings> {
    return v.standings(await this.request('GET', '/api/standings'), '');
  }

  async getInspection(entryId: string): Promise<Inspection> {
    return v.inspection(
      await this.request('GET', `/api/entries/${encodeURIComponent(entryId)}/inspection`),
      '',
    );
  }

  async rerunInspection(entryId: string): Promise<Inspection> {
    return v.inspection(
      await this.request(
        'POST',
        `/api/entries/${encodeURIComponent(entryId)}/inspection/rerun`,
        {},
      ),
      '',
    );
  }

  async getInspectionRun(id: string): Promise<InspectionRunDetail> {
    return v.inspectionRunDetail(
      await this.request('GET', `/api/inspection-runs/${encodeURIComponent(id)}`),
      '',
    );
  }

  async getInspectionRunReplay(id: string): Promise<Replay> {
    return v.checkReplay(
      await this.request('GET', `/api/inspection-runs/${encodeURIComponent(id)}/replay`),
    );
  }

  async listSessions(): Promise<SessionSummary[]> {
    return v.sessionList(await this.request('GET', '/api/sessions'), 'sessions');
  }

  async getSession(id: string): Promise<SessionDetail> {
    return v.sessionDetail(
      await this.request('GET', `/api/sessions/${encodeURIComponent(id)}`),
      '',
    );
  }

  async getTestRun(id: string): Promise<TestRunDetail> {
    return v.testRunDetail(
      await this.request('GET', `/api/test-runs/${encodeURIComponent(id)}`),
      '',
    );
  }

  async getTestRunReplay(id: string): Promise<Replay> {
    return v.checkReplay(
      await this.request('GET', `/api/test-runs/${encodeURIComponent(id)}/replay`),
    );
  }

  async listTeams(): Promise<TeamListItem[]> {
    return v.teamList(await this.request('GET', '/api/operator/teams'), 'teams');
  }

  async teamAnalytics(): Promise<TeamAnalytics> {
    return v.teamAnalytics(await this.request('GET', '/api/operator/team-analytics'), '');
  }

  async getTeamLive(id: string): Promise<TeamLiveView> {
    return v.teamLiveView(
      await this.request('GET', `/api/operator/teams/${encodeURIComponent(id)}`),
      '',
    );
  }

  async exportTeam(id: string, opts: { reveal: boolean }): Promise<TeamSession> {
    const q = opts.reveal ? '?calls=0&reveal=1' : '?calls=0';
    return v.teamSessionRecord(
      await this.request('GET', `/api/operator/teams/${encodeURIComponent(id)}/export${q}`),
      '',
    );
  }

  async getTeamRunReplay(id: string, runId: string): Promise<Replay> {
    return v.checkReplay(
      await this.request(
        'GET',
        `/api/operator/teams/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/replay`,
      ),
    );
  }

  subscribe(listener: (e: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.openSocket();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.disconnect();
    };
  }

  connection(): ConnectionState {
    return this.state;
  }

  private openSocket(): void {
    if (!this.WS || this.socket) return;
    const url = `${this.base.replace(/^http/, 'ws')}/ws`;
    this.state = 'connecting';
    let ws: WebSocket;
    try {
      ws = new this.WS(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = ws;
    // Every callback first checks that this socket is still the current one,
    // so a late event from a socket we already replaced can never clear the
    // new one, schedule a second connection, or deliver an event twice.
    const current = () => this.socket === ws;
    ws.onopen = () => {
      if (!current()) return;
      this.state = 'open';
      this.retry = 0;
    };
    ws.onmessage = (msg: MessageEvent) => {
      if (!current()) return;
      let raw: unknown;
      try {
        raw = JSON.parse(String(msg.data));
      } catch {
        return;
      }
      const event = parseLiveEvent(raw);
      if (!event) return;
      for (const fn of [...this.listeners]) fn(event);
    };
    ws.onclose = () => {
      if (!current()) return;
      this.socket = null;
      this.state = 'closed';
      if (this.listeners.size > 0) this.scheduleReconnect();
    };
    ws.onerror = () => {
      if (current()) ws.close();
    };
  }

  private scheduleReconnect(): void {
    if (this.retryTimer) return;
    const min = this.opts.reconnectMinMs ?? 500;
    const max = this.opts.reconnectMaxMs ?? 8000;
    const wait = Math.min(max, min * 2 ** this.retry);
    this.retry++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (this.listeners.size > 0) this.openSocket();
    }, wait);
  }

  private disconnect(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.socket;
    this.socket = null;
    this.state = 'closed';
    if (ws) {
      // Detach before closing: the close event of an intentionally closed
      // socket must not reach the handlers.
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.close();
    }
  }
}

/** Seconds from a Retry-After header: a number of seconds or an HTTP date. Five minutes if absent. */
export function retryAfterSeconds(header: string | null, now = Date.now()): number {
  if (header) {
    const n = Number(header);
    if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
    const at = Date.parse(header);
    if (Number.isFinite(at)) return Math.max(0, Math.ceil((at - now) / 1000));
  }
  return 300;
}
