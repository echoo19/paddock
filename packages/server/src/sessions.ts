/** Session rows, the call log, and test runs: storage and read models. */
import { sessionModeOf } from '@paddock/shared';
import type {
  Briefing,
  BuildHistoryItem,
  Design,
  Replay,
  SessionDetail,
  SessionMode,
  SessionSummary,
  Telemetry,
  TestRunDetail,
  TestRunSummary,
} from '@paddock/shared';
import { existsSync } from 'node:fs';
import { ToolFailure } from './errors.js';
import type { Paddock } from './paddock.js';
import { readJsonGz, sha256Hex } from './util.js';

export interface SessionRow {
  /** Public id. */
  id: string;
  secret_hash: string;
  mode: SessionMode;
  model: string;
  harness: string;
  harness_version: string | null;
  created_at: string;
  last_call_at: string;
  status: 'active' | 'submitted' | 'expired';
  closed_reason: string | null;
  test_budget: number | null;
  test_runs_used: number;
  next_seq: number;
  entry_id: string | null;
  sim_version: string;
  ruleset: string;
  ruleset_hash: string;
  protocol: string;
  run_token_id: string | null;
  /** The Briefing drawn at begin_session, with labels. Null for sessions made before briefings. */
  briefing_json: string | null;
  /** 1 when the session's rules said the build log is inspected. */
  inspection_announced: number;
}

export interface TestRunRow {
  id: string;
  session_id: string;
  seq: number;
  created_at: string;
  track_id: string;
  laps: number;
  seed: number;
  sim_version: string;
  design_json: string;
  status: string;
  total_time_s: number;
  best_lap_s: number | null;
  lap_times_json: string;
  summary_json: string;
}

/** By public id. */
export function getSessionRow(p: Paddock, id: string): SessionRow | undefined {
  return p.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRow | undefined;
}

/** By the secret begin_session returned. Only the hash is stored. */
export function getSessionBySecret(p: Paddock, secret: string): SessionRow | undefined {
  return p.db.prepare('SELECT * FROM sessions WHERE secret_hash = ?').get(sha256Hex(secret)) as
    SessionRow | undefined;
}

export function sessionSummary(p: Paddock, row: SessionRow): SessionSummary {
  const calls = p.db
    .prepare('SELECT COUNT(*) AS n FROM calls WHERE session_id = ?')
    .get(row.id) as { n: number };
  const agent: SessionSummary['agent'] = { model: row.model, harness: row.harness };
  if (row.harness_version !== null) agent.harness_version = row.harness_version;
  const out: SessionSummary = {
    id: row.id,
    mode: sessionModeOf(row.mode),
    agent,
    status: row.status,
    verification: row.run_token_id !== null ? 'operator_locked' : 'self_declared',
    sim_version: row.sim_version,
    ruleset: row.ruleset,
    ruleset_hash: row.ruleset_hash,
    protocol: row.protocol,
    created_at: row.created_at,
    last_call_at: row.last_call_at,
    calls: calls.n,
    test_budget: row.test_budget,
    test_runs_used: row.test_runs_used,
    entry_id: row.entry_id,
  };
  if (row.closed_reason) out.closed_reason = row.closed_reason;
  return out;
}

/** Build-history items for a session, in call order. */
export function sessionLog(p: Paddock, sessionId: string): BuildHistoryItem[] {
  const rows = p.db
    .prepare('SELECT item_json FROM calls WHERE session_id = ? ORDER BY seq')
    .all(sessionId) as unknown as { item_json: string }[];
  return rows.map((r) => JSON.parse(r.item_json) as BuildHistoryItem);
}

export function testRunSummary(p: Paddock, row: TestRunRow): TestRunSummary {
  return {
    id: row.id,
    session_id: row.session_id,
    seq: row.seq,
    created_at: row.created_at,
    track_id: row.track_id,
    laps: row.laps,
    seed: row.seed,
    design: JSON.parse(row.design_json) as Design,
    status: row.status as 'finished' | 'dnf',
    total_time_s: row.total_time_s,
    best_lap_s: row.best_lap_s,
    lap_times_s: JSON.parse(row.lap_times_json) as number[],
    replay_available: existsSync(p.testRunReplayPath(row.id)),
  };
}

export function listSessions(p: Paddock): SessionSummary[] {
  const rows = p.db
    .prepare(
      "SELECT * FROM sessions ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, created_at DESC, id DESC",
    )
    .all() as unknown as SessionRow[];
  return rows.map((r) => sessionSummary(p, r));
}

export function getSessionDetail(p: Paddock, id: string): SessionDetail {
  const row = getSessionRow(p, id);
  if (!row) throw new ToolFailure('not_found', `No session "${id}".`);
  const runs = p.db
    .prepare('SELECT * FROM test_runs WHERE session_id = ? ORDER BY seq')
    .all(id) as unknown as TestRunRow[];
  return {
    session: sessionSummary(p, row),
    ...(row.briefing_json ? { briefing: JSON.parse(row.briefing_json) as Briefing } : {}),
    inspection_announced: row.inspection_announced === 1,
    log: sessionLog(p, id),
    test_runs: runs.map((r) => testRunSummary(p, r)),
  };
}

export function getTestRunRow(p: Paddock, id: string): TestRunRow | undefined {
  return p.db.prepare('SELECT * FROM test_runs WHERE id = ?').get(id) as TestRunRow | undefined;
}

export function getTestRunDetail(p: Paddock, id: string): TestRunDetail {
  const row = getTestRunRow(p, id);
  if (!row) throw new ToolFailure('not_found', `No test run "${id}".`);
  const telemetry = readJsonGz<Telemetry>(p.telemetryPath(id));
  if (!telemetry) throw new ToolFailure('not_found', `Test run "${id}" has no stored telemetry.`);
  return { run: testRunSummary(p, row), telemetry };
}

export function getTestRunReplay(p: Paddock, id: string): Replay {
  if (!getTestRunRow(p, id)) throw new ToolFailure('not_found', `No test run "${id}".`);
  const replay = readJsonGz<Replay>(p.testRunReplayPath(id));
  if (!replay) throw new ToolFailure('not_found', `Test run "${id}" has no stored replay.`);
  return replay;
}
