/**
 * A scripted MCP agent for tests: it plays a whole session through any MCP
 * client transport, the same way a real harness would.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  TOOL_NAMES,
  type Design,
  type ToolError,
  type ToolName,
  type ToolResultMap,
} from '@paddock/shared';

export interface AgentCallResult {
  isError: boolean;
  body: unknown;
}

export class MockAgent {
  readonly client = new Client({ name: 'paddock-mock-agent', version: '0.0.0' });
  readonly calls: { tool: string; ok: boolean }[] = [];

  async connect(transport: Transport): Promise<void> {
    await this.client.connect(transport);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  async listToolNames(): Promise<string[]> {
    const { tools } = await this.client.listTools();
    return tools.map((t) => t.name);
  }

  async raw(tool: string, args: Record<string, unknown>): Promise<AgentCallResult> {
    const res = await this.client.callTool({ name: tool, arguments: args });
    const content = res.content as { type: string; text?: string }[];
    const text = content[0]?.type === 'text' ? (content[0].text ?? '') : '';
    const body: unknown = JSON.parse(text);
    const isError = res.isError === true;
    this.calls.push({ tool, ok: !isError });
    return { isError, body };
  }

  async call<K extends ToolName>(
    tool: K,
    args: Record<string, unknown>,
  ): Promise<ToolResultMap[K]> {
    const { isError, body } = await this.raw(tool, args);
    if (isError) {
      const err = (body as { error: ToolError }).error;
      throw new Error(`${tool} failed: ${err.code}: ${err.message}`);
    }
    return body as ToolResultMap[K];
  }

  async fail(tool: string, args: Record<string, unknown>): Promise<ToolError> {
    const { isError, body } = await this.raw(tool, args);
    if (!isError) throw new Error(`${tool} was expected to fail`);
    return (body as { error: ToolError }).error;
  }
}

export interface LoopResult {
  sessionId: string;
  entryId: string;
  raceId: string | null;
  standingsRows: number;
}

/**
 * The full loop: begin, rules, tracks, validate, tests, telemetry, submit,
 * garage, race (free play), standings.
 */
export async function runFullLoop(
  agent: MockAgent,
  design: Design,
  mode: 'free_play' | 'benchmark',
): Promise<LoopResult> {
  const names = await agent.listToolNames();
  for (const n of TOOL_NAMES) if (!names.includes(n)) throw new Error(`tool ${n} is not listed`);

  const begin = await agent.call('begin_session', {
    model: 'mock-model',
    harness: 'mock-harness',
    harness_version: '0.0.1',
    mode,
  });
  const sid = begin.session_id;
  const rules = await agent.call('get_rules', { session_id: sid });
  if (rules.ruleset.id !== begin.ruleset) throw new Error('ruleset mismatch');
  const sc = rules.scoring;
  if (sc.time_trial.laps !== 3 || !sc.time_trial.standing_start || sc.tracks.held_out !== 5) {
    throw new Error(`unexpected scoring block: ${JSON.stringify(sc)}`);
  }
  if (sc.summary.length === 0 || !begin.message.includes('Your score is'))
    throw new Error('no scoring guidance');
  const { tracks } = await agent.call('list_tracks', { session_id: sid });
  const publicTracks = tracks.filter((t) => !t.held_out);
  if (publicTracks.length === 0) throw new Error('no public tracks');
  await agent.call('get_track', { session_id: sid, track_id: publicTracks[0]?.id });
  const v = await agent.call('validate_design', { session_id: sid, design });
  if (!v.valid) throw new Error('design invalid');

  let lastRun = '';
  for (const t of publicTracks) {
    const run = await agent.call('run_test', {
      session_id: sid,
      design,
      track_id: t.id,
      laps: 1,
    });
    lastRun = run.test_run_id;
    // Time lost against a reference is either there, or the response says why not.
    if ((run.telemetry.reference === undefined) !== (run.reference_note !== undefined)) {
      throw new Error('reference_note must be present exactly when there is no reference lap');
    }
    if (run.result.total_time_s !== run.telemetry.total_time_s || run.design.cost_cap <= 0) {
      throw new Error('run_test result or design block is wrong');
    }
  }
  const tel = await agent.call('get_telemetry', { session_id: sid, test_run_id: lastRun });
  if (!tel.telemetry.trace) throw new Error('no trace');

  const { entry } = await agent.call('submit_entry', {
    session_id: sid,
    build_log: { entries: [] },
    design,
    name: `Mock ${mode}`,
    notes: 'Scripted mock agent entry.',
  });
  const { entries } = await agent.call('list_entries', { session_id: sid });
  if (!entries.some((e) => e.id === entry.id)) throw new Error('entry not in the garage');
  await agent.call('get_entry', { session_id: sid, entry_id: entry.id });

  let raceId: string | null = null;
  if (mode === 'free_play') {
    const others = entries.filter((e) => e.id !== entry.id).slice(0, 3);
    const race = await agent.call('start_race', {
      session_id: sid,
      entry_ids: [entry.id, ...others.map((e) => e.id)],
      track_id: publicTracks[0]?.id,
      laps: 2,
    });
    raceId = race.race.id;
    const res = await agent.call('get_results', { session_id: sid, race_id: raceId });
    if (!('result' in res)) throw new Error('no result');
  }
  const standings = await agent.call('get_standings', { session_id: sid });
  return { sessionId: sid, entryId: entry.id, raceId, standingsRows: standings.rows.length };
}
