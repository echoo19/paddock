/**
 * The agent tools (SPEC.md, "Agent interface"). One entry point, callTool,
 * shared by MCP (both transports) and POST /api/tools/:tool. It enforces the
 * budget, frozen entries, and visibility, and logs every call.
 */
import {
  PADDOCK_STANDARD_V1,
  isToolName,
  schemas,
  validate,
  type BeginSessionResult,
  type BudgetStatus,
  type BuildHistoryItem,
  type Design,
  type Entry,
  type GetRulesResult,
  type GetTelemetryResult,
  type GetTrackResult,
  type ListEntriesResult,
  type ListTracksResult,
  type RunTestResult,
  type SessionMode,
  type SubmitEntryResult,
  type Telemetry,
  type TelemetrySummary,
  type ToolError,
  type ToolName,
  type ToolResultMap,
  type ValidationResult,
} from '@paddock/shared';
import { transaction } from './db.js';
import { ToolFailure, toToolError } from './errors.js';
import type { Paddock } from './paddock.js';
import {
  getSessionRow,
  getTestRunRow,
  sessionLog,
  sessionSummary,
  testRunSummary,
  type SessionRow,
} from './sessions.js';
import type { LoadedTrack } from './tracks.js';
import {
  canonicalJson,
  hashU32,
  isRecord,
  newId,
  readJsonGz,
  sha256Hex,
  writeJsonGz,
} from './util.js';

export type ToolOutcome = { ok: true; result: unknown } | { ok: false; error: ToolError };

interface CallContext {
  session: SessionRow;
  seq: number;
  at: string;
  /** The build-history item for this call; handlers add tool-specific fields. */
  item: BuildHistoryItem;
}

type Handler = (p: Paddock, ctx: CallContext, args: Record<string, unknown>) => unknown;

const MAX_IDENTITY_LENGTH = 200;
const MAX_NOTES_LENGTH = 20000;
const RESULTS_LIST_LIMIT = 50;

/**
 * Runs one tool call and logs it. Never throws: failures come back as
 * `{ ok: false, error }` with a specific, actionable message.
 */
export function callTool(p: Paddock, name: string, rawArgs: unknown): ToolOutcome {
  const at = new Date().toISOString();
  const args = rawArgs === undefined || rawArgs === null ? {} : rawArgs;

  if (!isRecord(args)) {
    return logOrphan(p, at, name, args, {
      code: 'invalid_arguments',
      message: 'Tool arguments must be a JSON object.',
    });
  }
  if (!isToolName(name)) {
    const error: ToolError = {
      code: 'unknown_tool',
      message: `There is no tool "${name}". Tools: ${[...TOOL_HANDLER_NAMES].join(', ')}.`,
    };
    const session =
      typeof args.session_id === 'string' ? getSessionRow(p, args.session_id) : undefined;
    if (session)
      return logSessionCall(p, session, at, name, args, () => {
        throw new ToolFailure(error.code, error.message);
      });
    return logOrphan(p, at, name, args, error);
  }
  if (name === 'begin_session') return beginSession(p, at, args);

  const sid = args.session_id;
  if (typeof sid !== 'string' || sid.length === 0) {
    return logOrphan(p, at, name, args, {
      code: 'invalid_arguments',
      message: `${name} needs session_id: the id begin_session returned.`,
    });
  }
  const session = getSessionRow(p, sid);
  if (!session) {
    return logOrphan(p, at, name, args, {
      code: 'unknown_session',
      message: `No session "${sid}". Call begin_session first and pass the session_id it returns.`,
    });
  }
  const handler = HANDLERS[name];
  return logSessionCall(p, session, at, name, args, (ctx) => handler(p, ctx, args));
}

/** Typed convenience wrapper for in-process callers (tests, CLI). */
export function callToolTyped<K extends ToolName>(
  p: Paddock,
  name: K,
  args: unknown,
): { ok: true; result: ToolResultMap[K] } | { ok: false; error: ToolError } {
  return callTool(p, name, args) as
    { ok: true; result: ToolResultMap[K] } | { ok: false; error: ToolError };
}

function logOrphan(
  p: Paddock,
  at: string,
  tool: string,
  args: unknown,
  error: ToolError,
): ToolOutcome {
  p.db
    .prepare(
      'INSERT INTO calls (session_id, seq, at, tool, args_json, ok, error_code, error, item_json) VALUES (NULL, NULL, ?, ?, ?, 0, ?, ?, NULL)',
    )
    .run(at, tool, safeJson(args), error.code, error.message);
  return { ok: false, error };
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? 'null';
  } catch {
    return '"(unserializable)"';
  }
}

function reserveSeq(p: Paddock, sessionId: string, at: string): number {
  const row = p.db
    .prepare(
      'UPDATE sessions SET next_seq = next_seq + 1, last_call_at = ? WHERE id = ? RETURNING next_seq - 1 AS seq',
    )
    .get(at, sessionId) as { seq: number };
  return row.seq;
}

function logSessionCall(
  p: Paddock,
  session: SessionRow,
  at: string,
  tool: string,
  args: Record<string, unknown>,
  run: (ctx: CallContext) => unknown,
): ToolOutcome {
  const seq = reserveSeq(p, session.id, at);
  const ctx: CallContext = { session, seq, at, item: { seq, at, tool, ok: false } };
  let outcome: ToolOutcome;
  try {
    const result = run(ctx);
    ctx.item.ok = true;
    outcome = { ok: true, result };
  } catch (err) {
    const error = toToolError(err);
    if (error.code === 'internal') p.log(`Tool ${tool} failed: ${error.message}`);
    ctx.item.ok = false;
    ctx.item.error = error.message;
    outcome = { ok: false, error };
  }
  insertCall(p, session.id, ctx.item, args, outcome);
  p.events.emit({ type: 'session_call', session_id: session.id, seq, tool, ok: outcome.ok });
  return outcome;
}

function insertCall(
  p: Paddock,
  sessionId: string,
  item: BuildHistoryItem,
  args: unknown,
  outcome: ToolOutcome,
): void {
  p.db
    .prepare(
      'INSERT INTO calls (session_id, seq, at, tool, args_json, ok, error_code, error, item_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      sessionId,
      item.seq,
      item.at,
      item.tool,
      safeJson(args),
      outcome.ok ? 1 : 0,
      outcome.ok ? null : outcome.error.code,
      outcome.ok ? null : outcome.error.message,
      JSON.stringify(item),
    );
}

// ---------------------------------------------------------------------------
// Argument helpers
// ---------------------------------------------------------------------------

function requireString(args: Record<string, unknown>, key: string, tool: string): string {
  const v = args[key];
  if (typeof v !== 'string' || v.trim().length === 0) {
    throw new ToolFailure(
      'invalid_arguments',
      `${tool} needs ${key} as a non-empty string; got ${describe(v)}.`,
    );
  }
  return v;
}

function optionalBoolean(args: Record<string, unknown>, key: string, tool: string): boolean {
  const v = args[key];
  if (v === undefined) return false;
  if (typeof v !== 'boolean') {
    throw new ToolFailure('invalid_arguments', `${tool}: ${key} must be true or false.`);
  }
  return v;
}

function describe(v: unknown): string {
  if (v === undefined) return 'nothing';
  const text = JSON.stringify(v);
  if (text === undefined) return typeof v;
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

function rejectUnknownKeys(args: Record<string, unknown>, allowed: string[], tool: string): void {
  const extra = Object.keys(args).filter((k) => !allowed.includes(k));
  if (extra.length) {
    throw new ToolFailure(
      'invalid_arguments',
      `${tool} does not take ${extra.map((k) => `"${k}"`).join(', ')}. It takes: ${allowed.join(', ')}.`,
    );
  }
}

/** Records the design argument in the log item, as `design` if it is structurally a Design. */
function recordDesign(ctx: CallContext, design: unknown): void {
  if (design === undefined) return;
  if (validate.design(design).ok) ctx.item.design = design as Design;
  else ctx.item.rejected_design = design;
}

function requireDesign(args: Record<string, unknown>, tool: string): unknown {
  if (args.design === undefined) {
    throw new ToolFailure(
      'invalid_arguments',
      `${tool} needs design: a car design object. get_rules returns its JSON Schema.`,
    );
  }
  return args.design;
}

function checkDesign(p: Paddock, design: unknown): ValidationResult {
  const result = p.sim.validateDesign(design, p.ruleset);
  if (!result.valid) {
    const lines = result.errors.map((e) => `${e.field || '(design)'}: ${e.message}`);
    throw new ToolFailure(
      'invalid_design',
      `The design is invalid (${result.errors.length} error${result.errors.length === 1 ? '' : 's'}):\n` +
        `${lines.join('\n')}\nCost ${result.cost.total} of ${result.cost.cap} points. details has the full ValidationResult.`,
      result,
    );
  }
  return result;
}

function heldOutVisible(session: SessionRow): boolean {
  return session.mode === 'free_play' || session.status === 'submitted';
}

function visibleTracks(p: Paddock, session: SessionRow): LoadedTrack[] {
  return heldOutVisible(session)
    ? [...p.tracks.publicTracks(), ...p.tracks.heldOutTracks()]
    : p.tracks.publicTracks();
}

function findVisibleTrack(p: Paddock, session: SessionRow, id: string): LoadedTrack {
  const lt = p.tracks.get(id, { heldOut: heldOutVisible(session) });
  if (!lt) throw p.unknownTrack(id, heldOutVisible(session));
  return lt;
}

function requireGarageAccess(session: SessionRow, tool: string): void {
  if (session.mode === 'benchmark' && session.status !== 'submitted') {
    throw new ToolFailure(
      'forbidden',
      `${tool} is not available in benchmark mode until you submit your entry (no peeking at other cars). ` +
        `Use submit_entry first.`,
    );
  }
}

function requireFreePlay(session: SessionRow, tool: string): void {
  if (session.mode === 'benchmark') {
    throw new ToolFailure(
      'forbidden',
      `${tool} is free play only. Benchmark sessions do not race; start a free_play session to race entries.`,
    );
  }
}

function budgetStatus(session: SessionRow): BudgetStatus {
  return {
    limit: session.test_budget,
    used: session.test_runs_used,
    remaining: session.test_budget === null ? null : session.test_budget - session.test_runs_used,
  };
}

function sessionRules(mode: SessionMode, budget: number | null): string[] {
  const t = PADDOCK_STANDARD_V1.test_run;
  const common = [
    `Every call is logged; the log becomes your entry's build history.`,
    `validate_design is free. run_test drives ${t.min_laps} to ${t.max_laps} laps (default ${t.default_laps}) with the standard driver; the server picks the seed.`,
    `submit_entry freezes one design per session. A frozen entry is never changed.`,
  ];
  if (mode === 'benchmark') {
    return [
      `Benchmark mode under ${PADDOCK_STANDARD_V1.id}: ${budget} test runs. A run that simulates costs one, DNF included; a rejected request costs nothing.`,
      `Only the public tracks are visible. Your car is also scored on ${PADDOCK_STANDARD_V1.held_out_seeds.length} held-out generated tracks you will not see until you submit.`,
      `list_entries, get_entry, and get_standings open after you submit. start_race and get_results are free play only.`,
      ...common,
    ];
  }
  return [`Free play: unlimited test runs; every track is visible; races allowed.`, ...common];
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

function beginSession(p: Paddock, at: string, args: Record<string, unknown>): ToolOutcome {
  let result: BeginSessionResult;
  try {
    rejectUnknownKeys(args, ['model', 'harness', 'harness_version', 'mode'], 'begin_session');
    const model = requireString(args, 'model', 'begin_session').trim();
    const harness = requireString(args, 'harness', 'begin_session').trim();
    const hv = args.harness_version;
    if (hv !== undefined && typeof hv !== 'string') {
      throw new ToolFailure(
        'invalid_arguments',
        'begin_session: harness_version must be a string.',
      );
    }
    if (model.length > MAX_IDENTITY_LENGTH || harness.length > MAX_IDENTITY_LENGTH) {
      throw new ToolFailure(
        'invalid_arguments',
        `begin_session: model and harness must be at most ${MAX_IDENTITY_LENGTH} characters.`,
      );
    }
    const mode = args.mode;
    if (mode !== 'benchmark' && mode !== 'free_play') {
      throw new ToolFailure(
        'invalid_arguments',
        `begin_session needs mode "benchmark" or "free_play"; got ${describe(mode)}.`,
      );
    }
    const budget = mode === 'benchmark' ? PADDOCK_STANDARD_V1.test_budget : null;
    const id = newId('ses');
    p.db
      .prepare(
        `INSERT INTO sessions (id, mode, model, harness, harness_version, created_at, last_call_at, status, test_budget, test_runs_used, next_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, 2)`,
      )
      .run(id, mode, model, harness, hv?.trim() || null, at, at, budget);
    result = {
      session_id: id,
      mode,
      test_budget: budget,
      ruleset: p.ruleset.id,
      protocol: PADDOCK_STANDARD_V1.id,
      sim_version: p.simVersion,
      message:
        mode === 'benchmark'
          ? `Benchmark session started with ${budget} test runs. Next: get_rules, list_tracks, then validate_design and run_test. Finish with submit_entry.`
          : 'Free play session started: unlimited test runs, and races are allowed. Next: get_rules and list_tracks.',
    };
  } catch (err) {
    return logOrphan(p, at, 'begin_session', args, toToolError(err));
  }
  const session = getSessionRow(p, result.session_id) as SessionRow;
  const item: BuildHistoryItem = { seq: 1, at, tool: 'begin_session', ok: true };
  const outcome: ToolOutcome = { ok: true, result };
  insertCall(p, session.id, item, args, outcome);
  p.events.emit({ type: 'session_started', session: sessionSummary(p, session) });
  p.events.emit({
    type: 'session_call',
    session_id: session.id,
    seq: 1,
    tool: 'begin_session',
    ok: true,
  });
  return outcome;
}

const getRules: Handler = (p, ctx, args): GetRulesResult => {
  rejectUnknownKeys(args, ['session_id'], 'get_rules');
  const s = ctx.session;
  const t = PADDOCK_STANDARD_V1.test_run;
  return {
    ruleset: p.ruleset,
    design_schema: schemas.design,
    cost_table: {
      budget_cap: p.ruleset.budget_cap,
      min_mass_kg: p.ruleset.min_mass_kg,
      costs: p.ruleset.costs,
    },
    benchmark: {
      protocol: PADDOCK_STANDARD_V1.id,
      mode: s.mode,
      test_budget: s.test_budget,
      test_runs_used: s.test_runs_used,
      test_runs_remaining: budgetStatus(s).remaining,
      test_laps: { min: t.min_laps, max: t.max_laps, default: t.default_laps },
      rules: sessionRules(s.mode, s.test_budget),
    },
  };
};

const listTracks: Handler = (p, ctx, args): ListTracksResult => {
  rejectUnknownKeys(args, ['session_id'], 'list_tracks');
  return { tracks: visibleTracks(p, ctx.session).map((t) => t.summary) };
};

const getTrack: Handler = (p, ctx, args): GetTrackResult => {
  rejectUnknownKeys(args, ['session_id', 'track_id', 'include_geometry'], 'get_track');
  const id = requireString(args, 'track_id', 'get_track');
  ctx.item.track_id = id;
  const lt = findVisibleTrack(p, ctx.session, id);
  const out: GetTrackResult = {
    track: lt.summary,
    sector_starts_m: lt.geometry.sector_starts_m,
    corners: lt.geometry.corners,
  };
  if (optionalBoolean(args, 'include_geometry', 'get_track')) out.geometry = lt.geometry;
  return out;
};

const validateDesign: Handler = (p, ctx, args): ValidationResult => {
  rejectUnknownKeys(args, ['session_id', 'design'], 'validate_design');
  const design = requireDesign(args, 'validate_design');
  recordDesign(ctx, design);
  const result = p.sim.validateDesign(design, p.ruleset);
  ctx.item.valid = result.valid;
  ctx.item.cost_total = result.cost.total;
  return result;
};

function parseLaps(args: Record<string, unknown>): number {
  const t = PADDOCK_STANDARD_V1.test_run;
  const laps = args.laps === undefined ? t.default_laps : args.laps;
  if (
    typeof laps !== 'number' ||
    !Number.isInteger(laps) ||
    laps < t.min_laps ||
    laps > t.max_laps
  ) {
    throw new ToolFailure(
      'invalid_arguments',
      `run_test: laps must be an integer from ${t.min_laps} to ${t.max_laps}; got ${describe(laps)}. No budget was used.`,
    );
  }
  return laps;
}

function closedMessage(session: SessionRow): string {
  return `This session already submitted entry ${session.entry_id ?? '(unknown)'}; testing and submitting are closed. One entry per session.`;
}

const runTest: Handler = (p, ctx, args): RunTestResult => {
  const session = ctx.session;
  rejectUnknownKeys(args, ['session_id', 'design', 'track_id', 'laps'], 'run_test');
  const design = requireDesign(args, 'run_test');
  recordDesign(ctx, design);
  const trackId = requireString(args, 'track_id', 'run_test');
  ctx.item.track_id = trackId;
  if (session.status === 'submitted')
    throw new ToolFailure('session_closed', closedMessage(session));
  const laps = parseLaps(args);
  ctx.item.laps = laps;
  const lt = findVisibleTrack(p, session, trackId);
  checkDesign(p, design);

  // Reserve one unit of budget atomically. Everything above is free.
  const reserved = p.db
    .prepare(
      `UPDATE sessions SET test_runs_used = test_runs_used + 1
       WHERE id = ? AND status = 'active' AND (test_budget IS NULL OR test_runs_used < test_budget)`,
    )
    .run(session.id);
  if (Number(reserved.changes) !== 1) {
    const now = getSessionRow(p, session.id) as SessionRow;
    if (now.status === 'submitted') throw new ToolFailure('session_closed', closedMessage(now));
    throw new ToolFailure(
      'budget_exhausted',
      `The test budget is used up: ${now.test_runs_used} of ${now.test_budget} runs. ` +
        `validate_design is still free. Submit your best design with submit_entry.`,
      budgetStatus(now),
    );
  }

  const seed = hashU32(`paddock-test-seed-1:${session.id}:${ctx.seq}`);
  ctx.item.seed = seed;
  let telemetry: Telemetry;
  let replay;
  try {
    const out = p.sim.runTimeTrial({
      design: design as Design,
      ruleset: p.ruleset,
      track: lt.track,
      laps,
      seed,
      record_replay: true,
    });
    telemetry = out.telemetry;
    replay = out.replay;
  } catch (err) {
    // Nothing was simulated, so the reservation is returned.
    p.db
      .prepare('UPDATE sessions SET test_runs_used = test_runs_used - 1 WHERE id = ?')
      .run(session.id);
    throw err;
  }
  telemetry = p.addReference(telemetry, lt, laps);
  const runId = newId('run');
  writeJsonGz(p.telemetryPath(runId), telemetry);
  if (replay) writeJsonGz(p.testRunReplayPath(runId), replay);
  const lapTimes = telemetry.laps.map((l) => l.time_s);
  p.db
    .prepare(
      `INSERT INTO test_runs (id, session_id, seq, created_at, track_id, laps, seed, sim_version, design_json, status,
         total_time_s, best_lap_s, lap_times_json, summary_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      runId,
      session.id,
      ctx.seq,
      ctx.at,
      lt.track.id,
      laps,
      seed,
      p.simVersion,
      JSON.stringify(design),
      telemetry.status,
      telemetry.total_time_s,
      telemetry.best_lap_s ?? null,
      JSON.stringify(lapTimes),
      JSON.stringify(summaryOf(telemetry)),
    );
  ctx.item.test_run_id = runId;
  ctx.item.result = {
    status: telemetry.status,
    total_time_s: telemetry.total_time_s,
    lap_times_s: lapTimes,
    top_speed_kph: telemetry.top_speed_kph,
    ...(telemetry.best_lap_s !== undefined ? { best_lap_s: telemetry.best_lap_s } : {}),
  };
  const after = getSessionRow(p, session.id) as SessionRow;
  const summary = summaryOf(telemetry);
  const runRow = getTestRunRow(p, runId);
  if (runRow) {
    p.events.emit({
      type: 'test_run',
      session_id: session.id,
      run: testRunSummary(p, runRow),
      design: design as Design,
      summary,
    });
  }
  return { test_run_id: runId, telemetry: summary, budget: budgetStatus(after) };
};

function summaryOf(telemetry: Telemetry): TelemetrySummary {
  const { trace: _trace, ...rest } = telemetry;
  return rest;
}

const getTelemetry: Handler = (p, ctx, args): GetTelemetryResult => {
  rejectUnknownKeys(args, ['session_id', 'test_run_id'], 'get_telemetry');
  const id = requireString(args, 'test_run_id', 'get_telemetry');
  ctx.item.test_run_id = id;
  const row = getTestRunRow(p, id);
  if (!row || row.session_id !== ctx.session.id) {
    throw new ToolFailure(
      'not_found',
      `No test run "${id}" in this session. Use a test_run_id that run_test returned to you.`,
    );
  }
  const telemetry = readJsonGz<Telemetry>(p.telemetryPath(id));
  if (!telemetry) throw new ToolFailure('not_found', `Test run "${id}" has no stored telemetry.`);
  return {
    test_run_id: id,
    track_id: row.track_id,
    laps: row.laps,
    design: JSON.parse(row.design_json) as Design,
    telemetry,
  };
};

const submitEntry: Handler = (p, ctx, args): SubmitEntryResult => {
  const session = ctx.session;
  rejectUnknownKeys(args, ['session_id', 'design', 'name', 'notes'], 'submit_entry');
  const design = requireDesign(args, 'submit_entry');
  recordDesign(ctx, design);
  if (session.status === 'submitted')
    throw new ToolFailure('session_closed', closedMessage(session));
  const name = requireString(args, 'name', 'submit_entry').trim();
  if (name.length > 60) {
    throw new ToolFailure(
      'invalid_arguments',
      `submit_entry: name must be 1 to 60 characters; got ${name.length}.`,
    );
  }
  const notes = args.notes;
  if (typeof notes !== 'string' || notes.trim().length === 0) {
    throw new ToolFailure(
      'invalid_arguments',
      'submit_entry needs notes: your written design notes, as a non-empty string.',
    );
  }
  if (notes.length > MAX_NOTES_LENGTH) {
    throw new ToolFailure(
      'invalid_arguments',
      `submit_entry: notes must be at most ${MAX_NOTES_LENGTH} characters.`,
    );
  }
  checkDesign(p, design);

  const entryId = newId('ent');
  ctx.item.ok = true;
  const history = [...sessionLog(p, session.id), { ...ctx.item }];
  const current = getSessionRow(p, session.id) as SessionRow;
  const agent: Entry['agent'] = { model: session.model, harness: session.harness, verified: false };
  if (session.harness_version) agent.harness_version = session.harness_version;
  const entry: Entry = {
    format: 'paddock-entry-1',
    id: entryId,
    name,
    kind: 'agent',
    agent,
    mode: session.mode,
    design: design as Design,
    notes,
    ruleset: p.ruleset.id,
    sim_version: p.simVersion,
    session_id: session.id,
    created_at: session.created_at,
    submitted_at: ctx.at,
    test_runs_used: current.test_runs_used,
    ...(session.test_budget !== null ? { test_budget: session.test_budget } : {}),
    build_history: history,
  };
  transaction(p.db, () => {
    const closed = p.db
      .prepare(
        "UPDATE sessions SET status = 'submitted', entry_id = ? WHERE id = ? AND status = 'active'",
      )
      .run(entryId, session.id);
    if (Number(closed.changes) !== 1)
      throw new ToolFailure('session_closed', closedMessage(current));
    p.writeEntry(entry, sha256Hex(canonicalJson(entry)));
  });
  p.events.emit({ type: 'entry_submitted', entry: p.summarize(entry, false) });
  p.events.emit({ type: 'standings_changed' });
  return {
    entry,
    message:
      `Entry ${entryId} ("${name}") is frozen and saved to the garage. ` +
      (session.mode === 'benchmark'
        ? 'You can now read the garage and standings.'
        : 'You can race it with start_race.'),
  };
};

const listEntries: Handler = (p, ctx, args): ListEntriesResult => {
  rejectUnknownKeys(args, ['session_id'], 'list_entries');
  requireGarageAccess(ctx.session, 'list_entries');
  return { entries: p.listEntries() };
};

const getEntry: Handler = (p, ctx, args) => {
  rejectUnknownKeys(args, ['session_id', 'entry_id'], 'get_entry');
  requireGarageAccess(ctx.session, 'get_entry');
  const id = requireString(args, 'entry_id', 'get_entry');
  return p.getEntry(id);
};

const startRace: Handler = (p, ctx, args) => {
  rejectUnknownKeys(
    args,
    ['session_id', 'entry_ids', 'track_id', 'laps', 'seed', 'contact'],
    'start_race',
  );
  requireFreePlay(ctx.session, 'start_race');
  if (typeof args.track_id === 'string') ctx.item.track_id = args.track_id;
  return p.startRace(args, { source: 'agent', heldOutVisible: heldOutVisible(ctx.session) });
};

const getResults: Handler = (p, ctx, args) => {
  rejectUnknownKeys(args, ['session_id', 'race_id'], 'get_results');
  requireFreePlay(ctx.session, 'get_results');
  if (args.race_id === undefined) return { races: p.listRaces(RESULTS_LIST_LIMIT) };
  const id = requireString(args, 'race_id', 'get_results');
  return p.getRace(id);
};

const getStandings: Handler = (p, ctx, args) => {
  rejectUnknownKeys(args, ['session_id'], 'get_standings');
  requireGarageAccess(ctx.session, 'get_standings');
  return p.standings();
};

const HANDLERS: Record<Exclude<ToolName, 'begin_session'>, Handler> = {
  get_rules: getRules,
  list_tracks: listTracks,
  get_track: getTrack,
  validate_design: validateDesign,
  run_test: runTest,
  get_telemetry: getTelemetry,
  submit_entry: submitEntry,
  list_entries: listEntries,
  get_entry: getEntry,
  start_race: startRace,
  get_results: getResults,
  get_standings: getStandings,
};

const TOOL_HANDLER_NAMES = ['begin_session', ...Object.keys(HANDLERS)];
