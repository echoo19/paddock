/**
 * HttpDataSource: the local Paddock server, written to
 * docs/briefs/api-sketch.md (HTTP on one port, server-to-client events on
 * WS /ws). Responses are passed through as the sketch describes them; replays
 * and telemetry are schema-checked before the UI draws them.
 */
import { parse, type Entry, type RaceResult, type Replay, type TrackGeometry } from '@paddock/shared';
import {
  DataError,
  type ConnectionState,
  type DataSource,
  type EntryDetail,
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
  type StartRaceRequest,
  type TestRunDetail,
  type TrackSummary,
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
  readonly mcpUrl: string;
  private base: string;
  private fetchFn: typeof fetch;
  private WS: typeof WebSocket | undefined;
  private listeners = new Set<(e: LiveEvent) => void>();
  private socket: WebSocket | null = null;
  private state: ConnectionState = 'closed';
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private opts: HttpOptions = {}) {
    const origin =
      opts.baseUrl ?? (typeof location !== 'undefined' ? location.origin : 'http://localhost:4700');
    this.base = origin.replace(/\/$/, '');
    this.mcpUrl = `${this.base}/mcp`;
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
        `Cannot reach the Paddock server at ${this.base}. Is it running? (${e instanceof Error ? e.message : String(e)})`,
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
            `Cannot reach the Paddock server at ${this.base}: ${path} did not return JSON, so this address is not serving the Paddock API.`,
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
      throw new DataError(message, res.status, code);
    }
    return json as T;
  }

  health(): Promise<Health> {
    return this.request('GET', '/api/health');
  }

  rules(): Promise<RulesInfo> {
    return this.request('GET', '/api/rules');
  }

  listTracks(): Promise<TrackSummary[]> {
    return this.request('GET', '/api/tracks');
  }

  async getTrack(id: string): Promise<TrackGeometry> {
    return parse('trackGeometry', await this.request('GET', `/api/tracks/${encodeURIComponent(id)}`));
  }

  listEntries(opts?: { archived?: boolean }): Promise<EntrySummary[]> {
    return this.request('GET', `/api/entries${opts?.archived ? '?archived=1' : ''}`);
  }

  getEntry(id: string): Promise<EntryDetail> {
    return this.request('GET', `/api/entries/${encodeURIComponent(id)}`);
  }

  exportEntry(id: string): Promise<Entry> {
    return this.request('GET', `/api/entries/${encodeURIComponent(id)}/export`);
  }

  async importEntry(entry: unknown): Promise<EntrySummary> {
    const r = await this.request<{ entry: EntrySummary }>('POST', '/api/entries/import', entry);
    return r.entry;
  }

  archiveEntry(id: string, archived: boolean): Promise<{ archived: boolean }> {
    return this.request('POST', `/api/entries/${encodeURIComponent(id)}/archive`, { archived });
  }

  async removeEntry(id: string): Promise<void> {
    await this.request('DELETE', `/api/entries/${encodeURIComponent(id)}`);
  }

  startRace(req: StartRaceRequest): Promise<{ race_id: string; result: RaceResult }> {
    return this.request('POST', '/api/races', req);
  }

  listRaces(): Promise<RaceSummary[]> {
    return this.request('GET', '/api/races');
  }

  getRace(id: string): Promise<RaceDetail> {
    return this.request('GET', `/api/races/${encodeURIComponent(id)}`);
  }

  async getRaceReplay(id: string): Promise<Replay> {
    return parse('replay', await this.request('GET', `/api/races/${encodeURIComponent(id)}/replay`));
  }

  sampleRace(): Promise<{ race_id: string }> {
    return this.request('GET', '/api/sample-race');
  }

  startGauntlet(entryId: string): Promise<{ job_id: string }> {
    return this.request('POST', '/api/gauntlet', { entry_id: entryId });
  }

  gauntletStatus(jobId: string): Promise<GauntletStatus> {
    return this.request('GET', `/api/gauntlet/${encodeURIComponent(jobId)}`);
  }

  standings(): Promise<Standings> {
    return this.request('GET', '/api/standings');
  }

  listSessions(): Promise<SessionSummary[]> {
    return this.request('GET', '/api/sessions');
  }

  getSession(id: string): Promise<SessionDetail> {
    return this.request('GET', `/api/sessions/${encodeURIComponent(id)}`);
  }

  async getTestRun(id: string): Promise<TestRunDetail> {
    const r = await this.request<TestRunDetail>('GET', `/api/test-runs/${encodeURIComponent(id)}`);
    return { ...r, telemetry: parse('telemetry', r.telemetry) };
  }

  async getTestRunReplay(id: string): Promise<Replay> {
    return parse('replay', await this.request('GET', `/api/test-runs/${encodeURIComponent(id)}/replay`));
  }

  subscribe(listener: (e: LiveEvent) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.connect();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.disconnect();
    };
  }

  connection(): ConnectionState {
    return this.state;
  }

  private connect(): void {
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
    ws.onopen = () => {
      this.state = 'open';
      this.retry = 0;
    };
    ws.onmessage = (msg: MessageEvent) => {
      let event: LiveEvent;
      try {
        event = JSON.parse(String(msg.data)) as LiveEvent;
      } catch {
        return;
      }
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
      for (const fn of this.listeners) fn(event);
    };
    ws.onclose = () => {
      this.socket = null;
      this.state = 'closed';
      if (this.listeners.size > 0) this.scheduleReconnect();
    };
    ws.onerror = () => {
      ws.close();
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
      if (this.listeners.size > 0) this.connect();
    }, wait);
  }

  private disconnect(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.socket?.close();
    this.socket = null;
    this.state = 'closed';
  }
}
