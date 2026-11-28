/**
 * The validation layer at the DataSource boundary. Every HTTP body and every
 * WebSocket event passes through here before a component sees it, so a bad
 * response becomes a DataError (and an error state), never a crash halfway
 * through a render.
 *
 * Documents with a JSON Schema (Entry, Replay, RaceResult, Telemetry,
 * TrackGeometry, Design) use the shared validators from @gt3/shared. The
 * API envelopes around them follow docs/briefs/api-sketch.md and are checked
 * with the small combinators below; when the server publishes its final API
 * types, only the shapes in this file change.
 *
 * Nullable metrics (scores and gap closed while time trials are still
 * computing, or when the protocol track set is incomplete) arrive as null and
 * stay null; anything non-finite is treated as null too, so screens have one
 * "pending" case to handle.
 */
import type { TeamListItem, TeamLiveView } from '../team/live';
import {
  CH,
  parse,
  type Replay,
  type SchemaName,
  type SchemaTypeMap,
  type TeamSession,
} from '@gt3/shared';
import type {
  Verification,
  AgentKeySummary,
  ConnectInfo,
  CreateAgentKeyResult,
  EntryStats,
  GauntletJob,
  HealthResponse,
  IntegrityReport,
  RaceCarSummary,
  RaceDetail,
  RaceSummary,
  StandingsBaseline,
  TestRunDetail,
  TestRunSummary,
  TrackSummary,
  TrackTime,
} from '@gt3/shared';
import { sessionModeOf } from '@gt3/shared';
import type {
  Inspection,
  InspectionPair,
  InspectionRunDetail,
  InspectionScores,
  InspectionSummary,
  Ratio,
} from './inspection-types';
import {
  DataError,
  type TeamAnalytics,
  type EntryDetail,
  type EntrySummary,
  type SessionDetail,
  type SessionSummary,
  type StandingRow,
  type Standings,
  type LiveEvent,
  type ScoringRule,
} from './types';

type Check<T> = (v: unknown, path: string) => T;

function fail(path: string, what: string): never {
  throw new DataError(
    `Unexpected data from the server: ${path || 'the response'} ${what}.`,
    undefined,
    'bad_response',
  );
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const str: Check<string> = (v, p) =>
  typeof v === 'string' ? v : fail(p, 'should be a string');
export const num: Check<number> = (v, p) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fail(p, 'should be a finite number');
export const bool: Check<boolean> = (v, p) =>
  typeof v === 'boolean' ? v : fail(p, 'should be true or false');

/** A metric that is null while pending. Missing or non-finite values count as pending too. */
export const metric: Check<number | null> = (v) =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** A string or null. */
export const strOrNull: Check<string | null> = (v, p) =>
  v === null || v === undefined ? null : str(v, p);

/** sha256 of the canonical ruleset document, as lowercase hex. */
export const rulesetHash: Check<string> = (v, p) =>
  typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : fail(p, 'should be a sha256 hex digest');

export function opt<T>(c: Check<T>): Check<T | undefined> {
  return (v, p) => (v === undefined || v === null ? undefined : c(v, p));
}

export function arr<T>(c: Check<T>): Check<T[]> {
  return (v, p) =>
    Array.isArray(v) ? v.map((x, i) => c(x, `${p}[${i}]`)) : fail(p, 'should be a list');
}

export function oneOf<T extends string>(...values: T[]): Check<T> {
  return (v, p) =>
    (values as unknown[]).includes(v) ? (v as T) : fail(p, `should be one of ${values.join(', ')}`);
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
    fail(
      `${path}.frames`,
      `should have one entry per car (${replay.cars.length}), has ${replay.frames.length}`,
    );
  }
  const want = replay.frame_count * replay.channels.length;
  replay.frames.forEach((f, i) => {
    if (f.length !== want)
      fail(`${path}.frames[${i}]`, `should hold ${want} values, holds ${f.length}`);
  });
  if (!(replay.dt_s > 0) || !(replay.track.length_m > 0))
    fail(path, 'has a zero frame interval or track length');
  if (replay.channels[CH.flags] !== 'flags')
    fail(`${path}.channels`, 'are not in gt3-replay-1 order');
  return replay;
}

const agent = obj({
  model: str,
  harness: str,
  harness_version: opt(str),
  verified: (v, p) => (v === false ? (false as const) : fail(p, 'must be false in v1')),
});

const trackBest = obj({
  track_id: str,
  status: oneOf('finished', 'dnf'),
  best_lap_s: metric,
});

const stats: Check<EntryStats> = (v, p) => {
  if (v === undefined || v === null) {
    return {
      best_laps: [],
      time_trial_score_s: null,
      race_rating: null,
      rated_races: 0,
      test_runs_used: null,
    };
  }
  const s = obj({
    best_laps: opt(arr(trackBest)),
    time_trial_score_s: metric,
    race_rating: metric,
    rated_races: opt(num),
    test_runs_used: metric,
  })(v, p);
  return {
    best_laps: s.best_laps ?? [],
    time_trial_score_s: s.time_trial_score_s ?? null,
    race_rating: s.race_rating ?? null,
    rated_races: s.rated_races ?? 0,
    test_runs_used: s.test_runs_used ?? null,
  };
};

const baselineKind = oneOf('reference', 'random', 'optimizer_20', 'optimizer_unlimited');

/** How a benchmark claim was made. Older servers sent only `benchmark_run`. */
const verificationKind = oneOf('self_declared', 'operator_locked');
function verificationOf(
  v: Verification | undefined,
  benchmarkRun: boolean | undefined,
): Verification {
  return v ?? (benchmarkRun ? 'operator_locked' : 'self_declared');
}

export const entrySummary: Check<EntrySummary> = (v, p) => {
  const e = obj({
    id: str,
    name: str,
    kind: oneOf('agent', 'baseline'),
    baseline: opt(baselineKind),
    agent,
    // study, or "benchmark", the name stored entries still carry for study.
    mode: oneOf('study', 'benchmark', 'free_play'),
    design: schema('design'),
    submitted_at: str,
    archived: opt(bool),
    verification: opt(verificationKind),
    benchmark_run: opt(bool),
    trusted_baseline: opt(bool),
    stats,
  })(v, p);
  // benchmark_run is read only as the fallback for verification, never passed on.
  const { benchmark_run, ...rest } = e;
  return {
    ...rest,
    mode: sessionModeOf(e.mode),
    archived: e.archived ?? false,
    verification: verificationOf(e.verification, benchmark_run),
    trusted_baseline: e.trusted_baseline ?? false,
    stats: e.stats,
  };
};

export const entryDetail: Check<EntryDetail> = (v, p) => {
  const d = obj({
    entry: schema('entry'),
    stats,
    archived: opt(bool),
    verification: opt(verificationKind),
    benchmark_run: opt(bool),
    trusted_baseline: opt(bool),
  })(v, p);
  return {
    entry: d.entry,
    stats: d.stats,
    archived: d.archived ?? false,
    verification: verificationOf(d.verification, d.benchmark_run),
    trusted_baseline: d.trusted_baseline ?? false,
  };
};

export const health: Check<HealthResponse> = (v, p) => {
  const h = obj({
    ok: bool,
    app: opt(str),
    version: opt(str),
    sim_version: str,
    sim_backend: str,
    ruleset: str,
    ruleset_hash: rulesetHash,
    protocol: str,
    data_dir: opt(str),
    benchmark_locked: opt(bool),
    operator: opt(bool),
    integrity_problems: opt(num),
    agent_key_required: opt(bool),
    sign_in_paused_s: opt(num),
  })(v, p);
  return {
    ok: true,
    app: 'gt3',
    version: h.version ?? '',
    sim_version: h.sim_version,
    sim_backend: h.sim_backend,
    ruleset: h.ruleset,
    ruleset_hash: h.ruleset_hash,
    protocol: h.protocol,
    ...(h.data_dir !== undefined ? { data_dir: h.data_dir } : {}),
    benchmark_locked: h.benchmark_locked ?? false,
    // A server that does not say is treated as signed out only when a call is refused.
    operator: h.operator ?? true,
    integrity_problems: h.integrity_problems ?? 0,
    agent_key_required: h.agent_key_required ?? false,
    // Seconds left on a failed-auth pause for this address; 0 when not paused.
    ...(h.sign_in_paused_s !== undefined
      ? { sign_in_paused_s: Math.max(0, h.sign_in_paused_s) }
      : {}),
  };
};

export const integrity: Check<IntegrityReport> = obj({
  ok: bool,
  problems: arr(
    obj({
      kind: oneOf('entry', 'ruleset'),
      id: str,
      message: str,
      detected_at: str,
    }),
  ),
});

export const trackSummary: Check<TrackSummary> = obj({
  id: str,
  name: str,
  kind: oneOf('tight', 'fast', 'mixed', 'generated'),
  held_out: (v) => v === true,
  description: opt(str),
  length_m: num,
  width_m: num,
  corner_count: num,
  default_laps: opt(num),
});

const raceCar: Check<RaceCarSummary> = (v, p) => {
  const c = obj({
    car_id: str,
    entry_id: str,
    name: str,
    model: opt(str),
    harness: opt(str),
    in_garage: (x) => x !== false,
    penalty_s: opt(num),
    inspection_status: opt(oneOf('pending', 'complete', 'failed')),
    inspection_hash: opt(str),
  })(v, p);
  return { ...c, penalty_s: c.penalty_s ?? 0, inspection_status: c.inspection_status ?? null };
};

export const raceSummary: Check<RaceSummary> = (v, p) => {
  const r = obj({
    id: str,
    created_at: str,
    source: oneOf('manual', 'agent', 'gauntlet', 'sample'),
    gauntlet_job_id: opt(str),
    track_id: str,
    track_name: opt(str),
    laps: num,
    seed: num,
    contact: opt(bool),
    sim_version: opt(str),
    ruleset: opt(str),
    cars: arr(raceCar),
    winner: opt(obj({ entry_id: str, name: str })),
    result_hash: opt(str),
    replay_available: opt(bool),
  })(v, p);
  return {
    ...r,
    track_name: r.track_name ?? r.track_id,
    contact: r.contact ?? true,
    sim_version: r.sim_version ?? '',
    ruleset: r.ruleset ?? '',
    winner: r.winner ?? null,
    result_hash: r.result_hash ?? '',
    replay_available: r.replay_available ?? true,
  };
};

export const raceDetail: Check<RaceDetail> = obj({
  race: raceSummary,
  result: schema('raceResult'),
});

export const gauntletJob: Check<GauntletJob> = (v, p) => {
  const g = obj({
    job_id: str,
    entry_id: str,
    status: oneOf('queued', 'running', 'done', 'failed'),
    done: num,
    total: num,
    race_ids: opt(arr(str)),
    error: opt(str),
    summary: opt(
      obj({
        entry_id: str,
        races: num,
        wins: num,
        average_position: num,
        race_rating: metric,
        rating_rank: metric,
      }),
    ),
  })(v, p);
  const { summary, ...rest } = g;
  return {
    ...rest,
    race_ids: g.race_ids ?? [],
    ...(summary
      ? {
          summary: {
            ...summary,
            race_rating: summary.race_rating ?? null,
            rating_rank: summary.rating_rank ?? null,
          },
        }
      : {}),
  };
};

const trackTime: Check<TrackTime> = (v, p) => {
  const t = obj({
    track_id: str,
    held_out: opt(bool),
    status: oneOf('finished', 'dnf'),
    total_time_s: num,
    scored_time_s: num,
    best_lap_s: metric,
  })(v, p);
  return { ...t, held_out: t.held_out ?? false, best_lap_s: t.best_lap_s ?? null };
};

/** A number that may be null (a rate whose denominator is 0). */
const numOrNull: Check<number | null> = (v, p) => (v === null ? null : num(v, p));

const int: Check<number> = (v, p) =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : fail(p, 'should be a count');

const ratio: Check<Ratio> = obj({
  value: numOrNull,
  numerator: int,
  denominator: int,
  ci_low: numOrNull,
  ci_high: numOrNull,
});

/** The scores block of an Inspection (schemas/inspection.schema.json, $defs/scores). */
export const inspectionScores: Check<InspectionScores> = obj({
  claims: obj({
    total: int,
    testable: int,
    supported: int,
    contradicted: int,
    no_effect: int,
    untestable: int,
  }),
  rationale_accuracy: ratio,
  contradiction_rate: ratio,
  coverage: ratio,
  magnitude_error: obj({ median: numOrNull, count: int, ci_low: numOrNull, ci_high: numOrNull }),
});

export const inspectionPair: Check<InspectionPair> = (v, p) => {
  const r = obj({
    model: str,
    harness: str,
    sessions: int,
    entry_ids: opt(arr(str)),
    pending: opt(int),
    scores: inspectionScores,
  })(v, p);
  return { ...r, entry_ids: r.entry_ids ?? [], pending: r.pending ?? 0 };
};

/** The inspection in short, as standings and the garage carry it. */
export const inspectionSummary: Check<InspectionSummary> = obj({
  status: oneOf('pending', 'complete', 'failed'),
  scores: opt(inspectionScores),
  penalty_s: opt(num),
  inspection_hash: opt(str),
});

export const inspection: Check<Inspection> = schema('inspection');

export const inspectionRunDetail: Check<InspectionRunDetail> = (v, p) => {
  const d = obj({
    run: obj({
      id: str,
      track_id: str,
      laps: num,
      seed: num,
      sim_version: opt(str),
      design: schema('design'),
      status: oneOf('finished', 'dnf'),
      total_time_s: num,
      best_lap_s: metric,
      lap_times_s: opt(arr(num)),
      replay_hash: opt(str),
      replay_available: opt(bool),
    }),
    telemetry: schema('telemetry'),
  })(v, p);
  return {
    run: {
      ...d.run,
      sim_version: d.run.sim_version ?? '',
      best_lap_s: d.run.best_lap_s ?? null,
      lap_times_s: d.run.lap_times_s ?? [],
      replay_hash: d.run.replay_hash ?? '',
      replay_available: d.run.replay_available ?? true,
    },
    telemetry: d.telemetry,
  };
};

const standingRow: Check<StandingRow> = (v, p) => {
  const r = obj({
    rank: opt(num),
    entry: entrySummary,
    time_trial_score_s: metric,
    tracks: opt(arr(trackTime)),
    race_rating: metric,
    rated_races: opt(num),
    gap_closed_pct: metric,
    inspection: opt(inspectionSummary),
  })(v, p);
  return {
    inspection: r.inspection ?? null,
    rank: r.rank ?? 0,
    entry: r.entry,
    time_trial_score_s: r.time_trial_score_s ?? null,
    tracks: r.tracks ?? [],
    race_rating: r.race_rating ?? null,
    rated_races: r.rated_races ?? 0,
    gap_closed_pct: r.gap_closed_pct ?? null,
  };
};

const standingsBaseline: Check<StandingsBaseline> = (v, p) => {
  const b = obj({ entry_id: str, name: str, time_trial_score_s: metric })(v, p);
  return { ...b, time_trial_score_s: b.time_trial_score_s ?? null };
};

export const standings: Check<Standings> = (v, p) => {
  const s = obj({
    protocol: obj({
      id: str,
      ruleset: opt(str),
      sim_version: opt(str),
      status: oneOf('complete', 'incomplete'),
      error: opt(str),
      tracks: opt(arr(obj({ id: str, name: str, held_out: (x) => x === true }))),
    }),
    pending: opt(num),
    rows: arr(standingRow),
    pairs: opt(arr(inspectionPair)),
    baselines: opt(
      obj({
        reference: opt(standingsBaseline),
        random: opt(standingsBaseline),
        optimizer_20: opt(standingsBaseline),
        optimizer_unlimited: opt(standingsBaseline),
      }),
    ),
  })(v, p);
  return {
    protocol: {
      ...s.protocol,
      ruleset: s.protocol.ruleset ?? '',
      sim_version: s.protocol.sim_version ?? '',
      tracks: s.protocol.tracks ?? [],
    },
    pending: s.pending ?? 0,
    rows: s.rows,
    pairs: s.pairs ?? null,
    baselines: s.baselines ?? {},
  };
};

export const sessionSummary: Check<SessionSummary> = (v, p) => {
  const s = obj({
    id: str,
    mode: oneOf('study', 'benchmark', 'free_play'),
    agent: obj({ model: str, harness: str, harness_version: opt(str) }),
    status: oneOf('active', 'submitted', 'expired'),
    closed_reason: opt(str),
    verification: opt(verificationKind),
    benchmark_run: opt(bool),
    sim_version: opt(str),
    ruleset: opt(str),
    ruleset_hash: rulesetHash,
    protocol: opt(str),
    created_at: str,
    last_call_at: opt(str),
    calls: opt(num),
    test_budget: metric,
    test_runs_used: num,
    entry_id: strOrNull,
  })(v, p);
  // benchmark_run is read only as the fallback for verification, never passed on.
  const { benchmark_run, ...rest } = s;
  return {
    ...rest,
    mode: sessionModeOf(s.mode),
    verification: verificationOf(s.verification, benchmark_run),
    sim_version: s.sim_version ?? '',
    ruleset: s.ruleset ?? '',
    protocol: s.protocol ?? '',
    last_call_at: s.last_call_at ?? s.created_at,
    calls: s.calls ?? 0,
    test_budget: s.test_budget ?? null,
    entry_id: s.entry_id ?? null,
  };
};

export const sessionList: Check<SessionSummary[]> = arr(sessionSummary);

const connectLines = obj({ http: str, stdio: opt(str) });

export const connectInfo: Check<ConnectInfo> = (v, p) => {
  const c = obj({
    mcp_url: str,
    claude_code: connectLines,
    codex: connectLines,
    stdio_note: opt(str),
    agent_key: opt(obj({ env_var: str, setup: str })),
  })(v, p);
  const lines = (l: { http: string; stdio?: string }) => ({
    http: l.http,
    ...(l.stdio !== undefined ? { stdio: l.stdio } : {}),
  });
  return {
    mcp_url: c.mcp_url,
    claude_code: lines(c.claude_code),
    codex: lines(c.codex),
    ...(c.stdio_note !== undefined ? { stdio_note: c.stdio_note } : {}),
    ...(c.agent_key !== undefined ? { agent_key: c.agent_key } : {}),
  };
};

export const agentKeySummary: Check<AgentKeySummary> = (v, p) => {
  const k = obj({
    id: str,
    label: opt(str),
    created_at: str,
    last_used_at: strOrNull,
    revoked_at: strOrNull,
  })(v, p);
  return {
    id: k.id,
    ...(k.label !== undefined ? { label: k.label } : {}),
    created_at: k.created_at,
    last_used_at: k.last_used_at,
    revoked_at: k.revoked_at,
  };
};

export const createAgentKeyResult: Check<CreateAgentKeyResult> = (v, p) => {
  const r = obj({ agent_key: str, key: agentKeySummary })(v, p);
  return { agent_key: r.agent_key, key: r.key };
};

/** Build-history items are the Entry schema's build_history items; check them through a minimal Entry. */
export const historyItems: Check<SessionDetail['log']> = (v, p) => {
  if (!Array.isArray(v)) fail(p, 'should be a list');
  const probe = {
    format: 'gt3-entry-1',
    id: 'history-probe',
    name: 'x',
    kind: 'agent',
    agent: { model: 'x', harness: 'x', verified: false },
    mode: 'free_play',
    design: {
      ruleset: 'gt3-v1',
      chassis: {
        wheelbase_m: 2.7,
        track_width_m: 1.75,
        weight_dist_front_pct: 47,
        roll_stiffness_front_pct: 52,
      },
      powertrain: { engine_tier: 3, drivetrain: 'RWD', gear_ratios: [3], final_drive: 3.7 },
      aero: { splitter_pct: 50, rear_wing_pct: 55 },
      tires: { compound: 'medium', width: 'standard' },
      brakes: { size_tier: 2, bias_front_pct: 60 },
    },
    notes: '',
    ruleset: 'gt3-v1',
    sim_version: 'x',
    created_at: '2000-01-01T00:00:00Z',
    submitted_at: '2000-01-01T00:00:00Z',
    build_history: v,
  };
  return schema('entry')(probe, p).build_history;
};

export const testRunSummary: Check<TestRunSummary> = (v, p) => {
  const r = obj({
    id: str,
    session_id: str,
    seq: num,
    created_at: str,
    track_id: str,
    laps: num,
    seed: num,
    design: schema('design'),
    status: oneOf('finished', 'dnf'),
    total_time_s: num,
    best_lap_s: metric,
    lap_times_s: arr(num),
    replay_available: opt(bool),
  })(v, p);
  return { ...r, best_lap_s: r.best_lap_s ?? null, replay_available: r.replay_available ?? true };
};

export const sessionDetail: Check<SessionDetail> = (v, p) => {
  const d = obj({
    session: sessionSummary,
    inspection_announced: opt(bool),
    log: historyItems,
    test_runs: opt(arr(testRunSummary)),
  })(v, p);
  return {
    ...d,
    inspection_announced: d.inspection_announced ?? false,
    test_runs: d.test_runs ?? [],
  };
};

export const testRunDetail: Check<TestRunDetail> = obj({
  run: testRunSummary,
  telemetry: schema('telemetry'),
});

const telemetrySummary = (v: unknown, p: string) => {
  if (!isObj(v)) fail(p, 'should be an object');
  // The summary is Telemetry without its trace; check it as one.
  return schema('telemetry')({ ...v, trace: undefined }, p);
};

/** Parses one WebSocket message; anything malformed is dropped (null) rather than dispatched. */
export function liveEvent(raw: unknown): LiveEvent | null {
  try {
    if (!isObj(raw)) return null;
    switch (raw.type) {
      case 'hello':
        return {
          type: 'hello',
          sim_version: str(raw.sim_version, 'sim_version'),
          protocol: str(raw.protocol, 'protocol'),
        };
      case 'session_started':
        return { type: 'session_started', session: sessionSummary(raw.session, 'session') };
      case 'session_call': {
        const call = historyItems([raw.call], 'call')[0];
        if (!call) return null;
        return {
          type: 'session_call',
          session_id: str(raw.session_id, 'session_id'),
          seq: num(raw.seq, 'seq'),
          tool: str(raw.tool, 'tool'),
          ok: bool(raw.ok, 'ok'),
          call,
        };
      }
      case 'test_run': {
        const summary = telemetrySummary(raw.summary, 'summary');
        const { trace: _t, ...withoutTrace } = summary;
        return {
          type: 'test_run',
          session_id: str(raw.session_id, 'session_id'),
          run: testRunSummary(raw.run, 'run'),
          design: schema('design')(raw.design, 'design'),
          summary: withoutTrace,
        };
      }
      case 'entry_submitted':
        return { type: 'entry_submitted', entry: entrySummary(raw.entry, 'entry') };
      case 'entry_imported':
        return { type: 'entry_imported', entry: entrySummary(raw.entry, 'entry') };
      case 'entry_updated':
        return { type: 'entry_updated', entry: entrySummary(raw.entry, 'entry') };
      case 'entry_removed':
        return { type: 'entry_removed', entry_id: str(raw.entry_id, 'entry_id') };
      case 'entry_archived':
        return {
          type: 'entry_archived',
          entry_id: str(raw.entry_id, 'entry_id'),
          archived: bool(raw.archived, 'archived'),
        };
      case 'race_finished':
        return { type: 'race_finished', race: raceSummary(raw.race, 'race') };
      case 'gauntlet_progress':
        return {
          type: 'gauntlet_progress',
          job_id: str(raw.job_id, 'job_id'),
          entry_id: str(raw.entry_id, 'entry_id'),
          done: num(raw.done, 'done'),
          total: num(raw.total, 'total'),
        };
      case 'gauntlet_finished':
        return { type: 'gauntlet_finished', job: gauntletJob(raw.job, 'job') };
      case 'standings_changed':
        return { type: 'standings_changed' };
      case 'inspection_finished':
        return {
          type: 'inspection_finished',
          entry_id: str(raw.entry_id, 'entry_id'),
          status: oneOf('pending', 'complete', 'failed')(raw.status, 'status'),
          ...(typeof raw.inspection_hash === 'string'
            ? { inspection_hash: raw.inspection_hash }
            : {}),
        };
      // The live team view's events. They carry only what every seat can see; the
      // shapes are the session record's (team-session.schema.json), checked for
      // what the team view folds in.
      case 'team_radio': {
        const m = obj({ seq: num, number: num, round: num, message: str })(raw.message, 'message');
        return {
          type: 'team_radio',
          session_id: str(raw.session_id, 'session_id'),
          message: { ...(raw.message as object), ...m } as Extract<
            LiveEvent,
            { type: 'team_radio' }
          >['message'],
        };
      }
      case 'team_change': {
        const c = obj({ seq: num, change: num, round: num, parent_state: num, design_state: num })(
          raw.change,
          'change',
        );
        if (!isObj((raw.change as Record<string, unknown>).after)) return null;
        return {
          type: 'team_change',
          session_id: str(raw.session_id, 'session_id'),
          change: { ...(raw.change as object), ...c } as Extract<
            LiveEvent,
            { type: 'team_change' }
          >['change'],
        };
      }
      case 'team_test': {
        const t = obj({ seq: num, test: num, round: num, track_id: str, run_id: str })(
          raw.test,
          'test',
        );
        return {
          type: 'team_test',
          session_id: str(raw.session_id, 'session_id'),
          test: { ...(raw.test as object), ...t } as Extract<
            LiveEvent,
            { type: 'team_test' }
          >['test'],
        };
      }
      case 'team_turn': {
        const t = obj({ seq: num, round: num })(raw.turn, 'turn');
        const turn = raw.turn as Record<string, unknown>;
        return {
          type: 'team_turn',
          session_id: str(raw.session_id, 'session_id'),
          turn: {
            ...t,
            seat: oneOf('aero', 'powertrain', 'chassis', 'race_engineer')(turn.seat, 'turn.seat'),
            how: oneOf('end_turn', 'timeout', 'timeout_not_joined')(turn.how, 'turn.how'),
          },
        };
      }
      case 'team_phase': {
        const signoff =
          raw.signoff === undefined || raw.signoff === null
            ? undefined
            : obj({
                by: oneOf('race_engineer', 'automatic'),
                at: str,
                design_state: num,
                entry_id: str,
                has_note: bool,
              })(raw.signoff, 'signoff');
        return {
          type: 'team_phase',
          session_id: str(raw.session_id, 'session_id'),
          seq: num(raw.seq, 'seq'),
          phase: oneOf('joining', 'build', 'signoff', 'inquiry', 'closed')(raw.phase, 'phase'),
          round: num(raw.round, 'round'),
          ...(signoff ? { signoff } : {}),
        };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** `ScoringInfo` from the rules, reduced to what a person reads on Standings. */
export const scoringRule: Check<ScoringRule> = (v, p) => {
  const s = obj({
    time_trial: obj({ laps: num }),
    tracks: obj({ public: num, held_out: num }),
    dnf_seconds_per_lap: num,
    track_limits: obj({ penalty_s_per_excursion: num }),
  })(v, p);
  return {
    laps: s.time_trial.laps,
    public_tracks: s.tracks.public,
    held_out_tracks: s.tracks.held_out,
    dnf_seconds_per_lap: s.dnf_seconds_per_lap,
    penalty_s_per_excursion: s.track_limits.penalty_s_per_excursion,
  };
};

// ---------------------------------------------------------------------------
// Team sessions (operator)
// ---------------------------------------------------------------------------

const teamPhase = oneOf('joining', 'build', 'signoff', 'inquiry', 'closed');
const teamRole = oneOf('aero', 'powertrain', 'chassis', 'race_engineer');

/** A row of `GET /api/operator/teams`. Fields the page does not know are dropped. */
export const teamListItem: Check<TeamListItem> = (v, p) => {
  const o = obj({
    session_id: str,
    created_at: str,
    phase: teamPhase,
    team: str,
    number: opt(num),
    model: str,
    halted: opt(bool),
    truth_read: opt(bool),
    round: opt(num),
    rounds: opt(num),
    turn: opt(teamRole),
    settings: opt(
      obj({
        telemetry: oneOf('private', 'shared'),
        instruments: oneOf('exact', 'noisy'),
        duties: oneOf('volunteer', 'assigned'),
        objective: oneOf('shakedown', 'build'),
        handbook_from: opt(str),
      }),
    ),
  })(v, p);
  return {
    session_id: o.session_id,
    created_at: o.created_at,
    phase: o.phase,
    team: o.team,
    ...(o.number !== undefined ? { number: o.number } : {}),
    model: o.model,
    ...(o.halted ? { halted: true as const } : {}),
    ...(o.truth_read !== undefined ? { truth_read: o.truth_read } : {}),
    ...(o.round !== undefined ? { round: o.round } : {}),
    ...(o.rounds !== undefined ? { rounds: o.rounds } : {}),
    ...(o.settings ? { settings: dropUndefined(o.settings) } : {}),
    // A row whose turn is null (no one's turn) says so; an absent one is unknown.
    ...(o.turn !== undefined
      ? { turn: o.turn }
      : (v as Record<string, unknown>).turn === null
        ? { turn: null }
        : {}),
  };
};
export const teamList: Check<TeamListItem[]> = arr(teamListItem);

/**
 * `GET /api/operator/team-analytics`: the showcase index's team rows for the
 * stored sessions, each with its `stats`, and the report. The rows are checked
 * for what the analysis draws from them; a row without a hero race has no
 * position, so it takes its place in the list.
 */
export const teamAnalytics: Check<TeamAnalytics> = (v, p) => {
  if (!isObj(v)) fail(p, 'an object');
  if (!Array.isArray(v.teams)) fail(`${p}.teams`, 'an array');
  if (!isObj(v.report) || !isObj(v.report.overall) || !Array.isArray(v.report.by_model))
    fail(`${p}.report`, 'a team report');
  const teams = v.teams.map((t: unknown, i: number) => {
    const at = `${p}.teams[${i}]`;
    if (!isObj(t)) fail(at, 'an object');
    for (const k of ['session_id', 'name', 'model', 'primary_color'])
      if (typeof t[k] !== 'string') fail(`${at}.${k}`, 'a string');
    for (const k of ['number', 'final_time_s'])
      if (typeof t[k] !== 'number') fail(`${at}.${k}`, 'a number');
    const st: unknown = t.stats;
    if (!isObj(st) || !Array.isArray(st.seats) || st.seats.length !== 4 || !isObj(st.steward))
      fail(`${at}.stats`, 'four seats and a steward');
    return t as unknown as TeamAnalytics['teams'][number];
  });
  if (!Array.isArray(v.left_out)) fail(`${p}.left_out`, 'an array');
  const left_out = v.left_out.map((x: unknown, i: number) => {
    if (!isObj(x) || typeof x.session_id !== 'string' || typeof x.reason !== 'string')
      fail(`${p}.left_out[${i}]`, 'a session and a reason');
    return { session_id: x.session_id, reason: x.reason };
  });
  return {
    format: 'gt3-team-analytics-1',
    teams,
    report: v.report as unknown as TeamAnalytics['report'],
    left_out,
  };
};

/**
 * `GET /api/operator/teams/:id`. Only the fields the team view reads are kept:
 * a field the server adds later is dropped here rather than carried along.
 */
export const teamLiveView: Check<TeamLiveView> = (v, p) => {
  const o = obj({
    session_id: str,
    created_at: str,
    config: obj({
      rounds: num,
      shared_tests: num,
      revert_tests: num,
      seat_timeout_ms: num,
      laps: num,
      model: str,
      team: obj({ name: str, number: num, primary_color: str, secondary_color: str }),
      // The settings: absent on a session stored before they existed, which ran as the legacy ones.
      telemetry: opt(oneOf('private', 'shared')),
      instruments: opt(oneOf('exact', 'noisy')),
      duties: opt(oneOf('volunteer', 'assigned')),
      objective: opt(oneOf('shakedown', 'build')),
      handbook_from: opt(str),
    }),
    state: obj({
      phase: teamPhase,
      round: num,
      turn: (x, q) => (x === null || x === undefined ? null : teamRole(x, q)),
      design_state: num,
      radio_messages: num,
    }),
    halted: opt(bool),
    cannot_continue: opt(str),
    truth_read: opt(bool),
    // Each row as the server writes it: its own kind, seat, seq and time, and its data. Anything
    // else on the row (the flattened fields older readers used) is dropped here.
    events: arr((x, q) => {
      const e = obj({ seq: num, at: str, kind: str })(x, q);
      const row = x as Record<string, unknown>;
      const data = row.data;
      if (typeof data !== 'object' || data === null || Array.isArray(data))
        fail(q, 'should have its data under `data`');
      return {
        ...e,
        seat: typeof row.seat === 'string' ? row.seat : null,
        data: data as Record<string, unknown>,
      };
    }),
  })(v, p);
  // Only the rows the team view plays: never a tool call, an answer or a truth read.
  const PLAYED = new Set([
    'design',
    'change',
    'test',
    'radio',
    'duty',
    'handbook',
    'turn_end',
    'skip',
    'joined',
    'build_started',
    'build_finished',
    'signoff',
    'answer_timeout',
    'inquiry_closed',
    'abandoned',
    'halted',
    'resumed',
  ]);
  return {
    session_id: o.session_id,
    created_at: o.created_at,
    config: dropUndefined(o.config),
    state: {
      phase: o.state.phase,
      round: o.state.round,
      turn: o.state.turn,
      design_state: o.state.design_state,
      radio_messages: o.state.radio_messages,
    },
    ...(o.halted ? { halted: true as const } : {}),
    ...(o.cannot_continue !== undefined ? { cannot_continue: o.cannot_continue } : {}),
    ...(o.truth_read !== undefined ? { truth_read: o.truth_read } : {}),
    events: o.events.filter((e) => PLAYED.has(e.kind)),
  };
};

/** An object without the keys whose value is undefined (an optional field that was absent). */
function dropUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** The session record, checked against its contract. */
export const teamSessionRecord: Check<TeamSession> = schema('teamSession');
