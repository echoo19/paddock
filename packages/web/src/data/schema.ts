/**
 * The validation layer at the DataSource boundary. Every HTTP body and every
 * WebSocket event passes through here before a component sees it, so a bad
 * response becomes a DataError (and an error state), never a crash halfway
 * through a render.
 *
 * Documents with a JSON Schema (Entry, Replay, RaceResult, Telemetry,
 * TrackGeometry, Design) use the shared validators from @paddock/shared. The
 * API envelopes around them follow docs/briefs/api-sketch.md and are checked
 * with the small combinators below; when the server publishes its final API
 * types, only the shapes in this file change.
 *
 * Nullable metrics (scores and gap closed while time trials are still
 * computing, or when baselines are missing) are normalized to `undefined`
 * here, so screens have one "pending" case to handle.
 */
import { CH, parse, type Replay, type SchemaName, type SchemaTypeMap } from '@paddock/shared';
import { DataError } from './types';
import type {
  BaselineMark,
  EntryDetail,
  EntryStats,
  EntrySummary,
  GauntletStatus,
  Health,
  LiveEvent,
  RaceDetail,
  RaceSummary,
  SessionDetail,
  SessionSummary,
  StandingRow,
  Standings,
  TestRunDetail,
  TestRunInfo,
  TrackSummary,
} from './types';

type Check<T> = (v: unknown, path: string) => T;

function fail(path: string, what: string): never {
  throw new DataError(`Unexpected data from the server: ${path || 'the response'} ${what}.`, undefined, 'bad_response');
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export const str: Check<string> = (v, p) => (typeof v === 'string' ? v : fail(p, 'should be a string'));
export const num: Check<number> = (v, p) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fail(p, 'should be a finite number');
export const bool: Check<boolean> = (v, p) => (typeof v === 'boolean' ? v : fail(p, 'should be true or false'));

/** A metric that may be null or missing while it is pending. Non-finite values count as pending. */
export const metric: Check<number | undefined> = (v) =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export function opt<T>(c: Check<T>): Check<T | undefined> {
  return (v, p) => (v === undefined || v === null ? undefined : c(v, p));
}

export function arr<T>(c: Check<T>): Check<T[]> {
  return (v, p) => (Array.isArray(v) ? v.map((x, i) => c(x, `${p}[${i}]`)) : fail(p, 'should be a list'));
}

export function oneOf<T extends string>(...values: T[]): Check<T> {
  return (v, p) => ((values as unknown[]).includes(v) ? (v as T) : fail(p, `should be one of ${values.join(', ')}`));
}

export function record<T>(c: Check<T>): Check<Record<string, T>> {
  return (v, p) => {
    if (!isObj(v)) fail(p, 'should be an object');
    const out: Record<string, T> = {};
    for (const [k, x] of Object.entries(v)) out[k] = c(x, `${p}.${k}`);
    return out;
  };
}

type Shape = Record<string, Check<unknown>>;
type FromShape<S extends Shape> = { [K in keyof S]: ReturnType<S[K]> };

/** An object with these fields. Fields whose value is undefined are dropped; extra fields are ignored. */
export function obj<S extends Shape>(shape: S): Check<FromShape<S>> {
  return (v, p) => {
    if (!isObj(v)) fail(p, 'should be an object');
    const out: Record<string, unknown> = {};
    for (const [k, c] of Object.entries(shape)) {
      const val = c(v[k], p ? `${p}.${k}` : k);
      if (val !== undefined) out[k] = val;
    }
    return out as FromShape<S>;
  };
}

/** A document checked by the shared JSON Schema validator. */
export function schema<N extends SchemaName>(name: N): Check<SchemaTypeMap[N]> {
  return (v, p) => {
    try {
      return parse(name, v);
    } catch (e) {
      throw new DataError(
        `Unexpected data from the server: ${p || 'the response'} is not a valid ${name}. ${e instanceof Error ? e.message : String(e)}`,
        undefined,
        'bad_response',
      );
    }
  };
}

/**
 * A replay the stage can play: schema-valid, at least one frame and one car,
 * one frame array per car of the right length, positive frame interval and
 * track length. An empty recording is its own error code so screens can show
 * an empty state rather than an error.
 */
export function checkReplay(v: unknown, path = 'replay'): Replay {
  const replay = schema('replay')(v, path);
  if (replay.frame_count < 1 || replay.cars.length === 0) {
    throw new DataError('This recording has no frames to play.', undefined, 'empty_replay');
  }
  if (replay.frames.length !== replay.cars.length) {
    fail(`${path}.frames`, `should have one entry per car (${replay.cars.length}), has ${replay.frames.length}`);
  }
  const want = replay.frame_count * replay.channels.length;
  replay.frames.forEach((f, i) => {
    if (f.length !== want) fail(`${path}.frames[${i}]`, `should hold ${want} values, holds ${f.length}`);
  });
  if (!(replay.dt_s > 0) || !(replay.track.length_m > 0)) fail(path, 'has a zero frame interval or track length');
  if (replay.channels[CH.flags] !== 'flags') fail(`${path}.channels`, 'are not in paddock-replay-1 order');
  return replay;
}

const agent = obj({
  model: str,
  harness: str,
  harness_version: opt(str),
  verified: (v, p) => (v === false ? (false as const) : fail(p, 'must be false in v1')),
});

const stats: Check<EntryStats> = (v, p) => {
  if (v === undefined || v === null) return {};
  return obj({
    best_laps: opt((x, q) => {
      const r = record((y) => metric(y, q))(x, q);
      return Object.fromEntries(Object.entries(r).filter((e): e is [string, number] => e[1] !== undefined));
    }),
    time_trial_score_s: metric,
    race_rating: metric,
    races: opt(num),
    test_runs_used: opt(num),
  })(v, p);
};

export const entrySummary: Check<EntrySummary> = (v, p) => {
  const e = obj({
    id: str,
    name: str,
    kind: oneOf('agent', 'baseline'),
    baseline: opt(oneOf('reference', 'random', 'optimizer_20', 'optimizer_unlimited')),
    agent,
    mode: oneOf('benchmark', 'free_play'),
    design: schema('design'),
    submitted_at: str,
    archived: opt(bool),
    stats,
  })(v, p);
  return { ...e, archived: e.archived ?? false, stats: e.stats };
};

export const entryDetail: Check<EntryDetail> = (v, p) => {
  const d = obj({ entry: schema('entry'), stats, archived: opt(bool) })(v, p);
  return { entry: d.entry, stats: d.stats, archived: d.archived ?? false };
};

export const health = obj({
  ok: bool,
  sim_version: str,
  sim_backend: str,
  ruleset: str,
  protocol: str,
}) satisfies Check<Health>;

export const trackSummary: Check<TrackSummary> = obj({
  id: str,
  name: str,
  kind: oneOf('tight', 'fast', 'mixed', 'generated'),
  length_m: num,
  corners: num,
  default_laps: opt(num),
});

export const raceSummary: Check<RaceSummary> = obj({
  race_id: str,
  track_id: str,
  track_name: opt(str),
  laps: num,
  seed: num,
  entry_ids: arr(str),
  created_at: opt(str),
  winner_id: opt(str),
});

export const raceDetail: Check<RaceDetail> = obj({ race: raceSummary, result: schema('raceResult') });

export const gauntletStatus: Check<GauntletStatus> = obj({
  status: oneOf('queued', 'running', 'done', 'error'),
  done: num,
  total: num,
  summary: opt(str),
  error: opt(str),
});

const standingRow: Check<StandingRow> = (v, p) => {
  const r = obj({
    entry: entrySummary,
    time_trial_score_s: metric,
    track_times: opt(record((x) => metric(x, ''))),
    tracks_scored: opt(num),
    race_rating: metric,
    races: opt(num),
    gap_closed_pct: metric,
  })(v, p);
  const trackTimes = r.track_times
    ? Object.fromEntries(Object.entries(r.track_times).filter((e): e is [string, number] => e[1] !== undefined))
    : undefined;
  const { track_times: _raw, ...rest } = r;
  return { ...rest, races: r.races ?? 0, ...(trackTimes ? { track_times: trackTimes } : {}) };
};

const baselineMark: Check<BaselineMark> = obj({
  kind: oneOf('reference', 'random', 'optimizer_20', 'optimizer_unlimited'),
  label: str,
  entry_id: opt(str),
  time_trial_score_s: metric,
  gap_closed_pct: metric,
});

export const standings: Check<Standings> = (v, p) => {
  const s = obj({
    rows: arr(standingRow),
    baselines: opt(arr(baselineMark)),
    protocol: opt(str),
    pending: opt(num),
    sample: opt(bool),
    note: opt(str),
  })(v, p);
  return { ...s, baselines: s.baselines ?? [], protocol: s.protocol ?? '' };
};

const sessionSummary: Check<SessionSummary> = obj({
  id: str,
  status: oneOf('active', 'submitted', 'ended'),
  agent,
  mode: oneOf('benchmark', 'free_play'),
  started_at: str,
  test_runs_used: num,
  test_budget: opt(num),
  entry_id: opt(str),
  name: opt(str),
  last_call_at: opt(str),
});

export const sessionList: Check<SessionSummary[]> = arr(sessionSummary);

/** Build-history items are the Entry schema's build_history items; check them through a minimal Entry. */
const historyItems: Check<SessionDetail['log']> = (v, p) => {
  if (!Array.isArray(v)) fail(p, 'should be a list');
  const probe = {
    format: 'paddock-entry-1',
    id: 'x',
    name: 'x',
    kind: 'agent',
    agent: { model: 'x', harness: 'x', verified: false },
    mode: 'free_play',
    design: {
      ruleset: 'formula-a-v1',
      chassis: { wheelbase_m: 2.7, track_width_m: 1.75, weight_dist_front_pct: 47, roll_stiffness_front_pct: 52 },
      powertrain: { engine_tier: 3, drivetrain: 'RWD', gear_ratios: [3], final_drive: 3.7 },
      aero: { front_wing_pct: 50, rear_wing_pct: 55 },
      tires: { compound: 'medium', width: 'standard' },
      brakes: { size_tier: 2, bias_front_pct: 60 },
    },
    notes: '',
    ruleset: 'formula-a-v1',
    sim_version: 'x',
    created_at: 'x',
    submitted_at: 'x',
    build_history: v,
  };
  return schema('entry')(probe, p).build_history;
};

export const sessionDetail: Check<SessionDetail> = obj({ session: sessionSummary, log: historyItems });

const testRunInfo: Check<TestRunInfo> = obj({
  id: str,
  session_id: opt(str),
  design: schema('design'),
  track_id: str,
  laps: num,
  seed: num,
  result: opt((x, p) => historyItems([{ seq: 1, at: 'x', tool: 'run_test', ok: true, result: x }], p)[0]?.result),
});

export const testRunDetail: Check<TestRunDetail> = obj({ run: testRunInfo, telemetry: schema('telemetry') });

/** Parses one WebSocket message; anything malformed is dropped (null) rather than dispatched. */
export function liveEvent(raw: unknown): LiveEvent | null {
  try {
    if (!isObj(raw)) return null;
    switch (raw.type) {
      case 'session_started':
        return { type: 'session_started', session: sessionSummary(raw.session, 'session') };
      case 'session_call':
        return obj({
          type: (x) => x as 'session_call',
          session_id: str,
          seq: num,
          tool: str,
          ok: bool,
          item: opt((x, p) => historyItems([x], p)[0]),
        })(raw, '');
      case 'test_run':
        return obj({
          type: (x) => x as 'test_run',
          session_id: str,
          run: testRunInfo,
          design: schema('design'),
          summary: opt((x, p) => historyItems([{ seq: 1, at: 'x', tool: 'run_test', ok: true, result: x }], p)[0]?.result),
        })(raw, '');
      case 'entry_submitted':
        return { type: 'entry_submitted', entry: entrySummary(raw.entry, 'entry') };
      case 'entry_removed':
        return { type: 'entry_removed', entry_id: str(raw.entry_id, 'entry_id') };
      case 'entry_archived':
        return { type: 'entry_archived', entry_id: str(raw.entry_id, 'entry_id'), archived: bool(raw.archived, 'archived') };
      case 'race_finished':
        return { type: 'race_finished', race: raceSummary(raw.race, 'race') };
      case 'gauntlet_progress':
        return {
          type: 'gauntlet_progress',
          job_id: str(raw.job_id, 'job_id'),
          done: num(raw.done, 'done'),
          total: num(raw.total, 'total'),
        };
      case 'standings_changed':
        return { type: 'standings_changed' };
      default:
        return null;
    }
  } catch {
    return null;
  }
}
