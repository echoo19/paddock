/* eslint-disable @typescript-eslint/no-unsafe-return -- records, steps and transcripts are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Helpers of the Phase 9 suites about transcripts and the agents' steps (SPEC "Reading the models",
 * The agent view: Where the steps come from, Alignment, Placement, Turns, Caps, Redaction).
 *
 * Transcripts are written here by hand in the three harness formats the importer reads, from the calls
 * a seat really made as the session record lists them: each Project: GT3 call carries, in its result as
 * the transcript recorded it, the `call_id` the server gave it, which is what the importer keeps of a
 * result and nothing else. Every builder plants a distinctive string in what the importer must never
 * keep (the prompt, user turns, tool output), so a test can look for it in the whole record.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { exportShowcase, readBundle } from '../support/bundle.js';
import type { CliResult, Json, Role, Server, Team } from '../support/product.js';

/** Strings that must never reach the record: the harness's input and the tools' output. */
export const PLANTED = {
  prompt: 'PLANTED-PROMPT-7f3a: the text of the prompt file',
  userTurn: 'PLANTED-USER-TURN-91c2: a user turn the harness sent',
  toolOutput: 'PLANTED-TOOL-OUTPUT-4be8: what the tool returned',
} as const;

/** One item of a hand-written transcript, in the harness's order. */
export type TItem =
  /** A call to a Project: GT3 tool, with the arguments the agent sent and the call id its result carried. */
  | { call: string; args?: Json; callId?: string | null; refused?: boolean }
  /** A call to another tool: a shell command. */
  | { outside: string }
  | { message: string }
  | { reasoning: string }
  | { plan: { text: string; completed: boolean }[] }
  | { error: string };

/** The result text a transcript records for a call: its call id at the top level, and tool output. */
function resultText(it: { callId?: string | null; refused?: boolean }): string {
  const body: Json = { note: PLANTED.toolOutput };
  if (it.refused) {
    body.error = { code: 'invalid_arguments', message: PLANTED.toolOutput };
    if (it.callId) body.error.call_id = it.callId;
  } else if (it.callId) body.call_id = it.callId;
  return JSON.stringify(body);
}

/**
 * A Claude Code session transcript (JSONL): one assistant line per block, the tool result in the user
 * line after a tool_use, the prompt as the first user line. `model` is what `message.model` says.
 */
export function claudeCode(
  sessionId: string,
  items: TItem[],
  options: { model?: string; t0?: number; usage?: Json; messageIdBase?: string } = {},
): string {
  const t0 = options.t0 ?? Date.parse('2026-11-29T10:00:00.000Z');
  const model = options.model ?? 'claude-test-model';
  let tick = 0;
  const ts = () => new Date(t0 + 1000 * tick++).toISOString();
  const lines: Json[] = [
    {
      type: 'user',
      sessionId,
      timestamp: ts(),
      message: { role: 'user', content: PLANTED.prompt },
    },
  ];
  items.forEach((it, n) => {
    const id = `${options.messageIdBase ?? 'msg'}_${sessionId.slice(0, 4)}_${n}`;
    const assistant = (block: Json) => ({
      type: 'assistant',
      sessionId,
      timestamp: ts(),
      message: {
        id,
        model,
        role: 'assistant',
        content: [block],
        ...(options.usage && n === 0 ? { usage: options.usage } : {}),
      },
    });
    if ('call' in it) {
      const useId = `toolu_${sessionId.slice(0, 4)}_${n}`;
      lines.push(
        assistant({
          type: 'tool_use',
          id: useId,
          name: `mcp__gt3__${it.call}`,
          input: it.args ?? {},
        }),
      );
      lines.push({
        type: 'user',
        sessionId,
        timestamp: ts(),
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: useId,
              content: [{ type: 'text', text: resultText(it) }],
            },
          ],
        },
      });
    } else if ('outside' in it) {
      const useId = `toolu_${sessionId.slice(0, 4)}_${n}`;
      lines.push(
        assistant({ type: 'tool_use', id: useId, name: 'Bash', input: { command: it.outside } }),
      );
      lines.push({
        type: 'user',
        sessionId,
        timestamp: ts(),
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: useId, content: PLANTED.toolOutput }],
        },
      });
    } else if ('message' in it) lines.push(assistant({ type: 'text', text: it.message }));
    else if ('reasoning' in it)
      lines.push(assistant({ type: 'thinking', thinking: it.reasoning, signature: 'sig' }));
    else throw new Error('Claude Code transcripts here hold calls, messages and reasoning only');
  });
  lines.push({
    type: 'user',
    sessionId,
    timestamp: ts(),
    message: { role: 'user', content: PLANTED.userTurn },
  });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/**
 * One run of a `codex exec --json` event stream. Item ids count up from `item_0`, as in every run; a
 * tool call is reported when it starts and when it completes, a message or reasoning once. `usage` is
 * one `turn.completed` event's usage per entry.
 */
export function execRun(thread: string, items: TItem[], usage: Json[] = []): Json[] {
  const lines: Json[] = [{ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }];
  items.forEach((it, i) => {
    const id = `item_${i}`;
    if ('call' in it) {
      const item = {
        id,
        type: 'mcp_tool_call',
        server: 'gt3',
        tool: it.call,
        arguments: it.args ?? {},
      };
      lines.push({
        type: 'item.started',
        item: { ...item, result: null, error: null, status: 'in_progress' },
      });
      lines.push({
        type: 'item.completed',
        item: {
          ...item,
          result: { content: [{ type: 'text', text: resultText(it) }], structured_content: null },
          error: null,
          status: 'completed',
        },
      });
    } else if ('outside' in it) {
      const item = { id, type: 'command_execution', command: it.outside };
      lines.push({
        type: 'item.started',
        item: { ...item, exit_code: null, status: 'in_progress' },
      });
      lines.push({
        type: 'item.completed',
        item: { ...item, aggregated_output: PLANTED.toolOutput, exit_code: 0, status: 'completed' },
      });
    } else if ('message' in it)
      lines.push({ type: 'item.completed', item: { id, type: 'agent_message', text: it.message } });
    else if ('reasoning' in it)
      lines.push({ type: 'item.completed', item: { id, type: 'reasoning', text: it.reasoning } });
    else if ('plan' in it)
      lines.push({ type: 'item.completed', item: { id, type: 'todo_list', items: it.plan } });
    else lines.push({ type: 'error', message: it.error });
  });
  for (const u of usage) lines.push({ type: 'turn.completed', usage: u });
  return lines;
}

export function jsonl(lines: Json[]): string {
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

/**
 * A Codex CLI rollout file (JSONL): `session_meta`, `turn_context` with the model, the prompt as a user
 * message, then the items, with `token_count` events giving a running total (the run's usage is the
 * last). Each call is a `function_call` named `gt3__<tool>` with its output after it.
 */
export function rollout(
  thread: string,
  items: TItem[],
  options: { model?: string; totals?: Json[]; t0?: number } = {},
): string {
  const t0 = options.t0 ?? Date.parse('2026-11-29T11:00:00.000Z');
  let tick = 0;
  const ts = () => new Date(t0 + 1000 * tick++).toISOString();
  const lines: Json[] = [
    {
      timestamp: ts(),
      type: 'session_meta',
      payload: { id: thread, cwd: '/work', cli_version: '0.171.0' },
    },
    {
      timestamp: ts(),
      type: 'turn_context',
      payload: { model: options.model ?? 'codex-test-model' },
    },
    {
      timestamp: ts(),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: PLANTED.prompt }],
      },
    },
  ];
  items.forEach((it, n) => {
    if ('call' in it) {
      const callId = `call_${thread.slice(0, 4)}_${n}`;
      lines.push({
        timestamp: ts(),
        type: 'response_item',
        payload: {
          type: 'function_call',
          name: `gt3__${it.call}`,
          arguments: JSON.stringify(it.args ?? {}),
          call_id: callId,
        },
      });
      lines.push({
        timestamp: ts(),
        type: 'response_item',
        payload: { type: 'function_call_output', call_id: callId, output: resultText(it) },
      });
    } else if ('message' in it)
      lines.push({
        timestamp: ts(),
        type: 'response_item',
        payload: {
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text: it.message }],
        },
      });
    else if ('reasoning' in it)
      lines.push({
        timestamp: ts(),
        type: 'response_item',
        payload: {
          type: 'reasoning',
          summary: [{ type: 'summary_text', text: it.reasoning }],
          encrypted_content: 'gAAAA-not-kept',
        },
      });
    else if ('error' in it)
      lines.push({
        timestamp: ts(),
        type: 'event_msg',
        payload: { type: 'error', message: it.error },
      });
    else throw new Error('rollouts here hold calls, messages, reasoning and errors only');
  });
  lines.push({
    timestamp: ts(),
    type: 'response_item',
    payload: {
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: PLANTED.userTurn }],
    },
  });
  for (const total of options.totals ?? [])
    lines.push({
      timestamp: ts(),
      type: 'event_msg',
      payload: { type: 'token_count', info: { total_token_usage: total } },
    });
  return jsonl(lines);
}

/** The calls the server logged for an agent, in log order. */
export function loggedCalls(record: Json, agent: Role | 'steward' | { monitor: number }): Json[] {
  if (typeof agent === 'object')
    return (record.monitor_calls as Json[]).filter((c) => c.monitor === agent.monitor);
  return (record.calls as Json[]).filter((c) => c.seat === agent);
}

/**
 * A logged call as the agent sent it: its tool, its arguments with the agent's own code back in place of
 * the redaction, and the call id its result carried.
 */
export function asSent(call: Json, code: string): TItem {
  const args = { ...(call.args ?? {}) };
  if ('seat_code' in args) args.seat_code = code;
  return { call: call.tool, args, callId: call.call_id ?? null, refused: !call.ok };
}

/** `gt3 team import-transcript` with the file written under the server's scratch directory. */
export async function importTranscript(
  team: Team,
  who: string,
  name: string,
  text: string,
): Promise<CliResult> {
  const dir = join(team.server.dir, 'transcripts');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, text);
  return team.server.gt3(['team', 'import-transcript', team.sessionId, who, file]);
}

export async function mustImport(
  team: Team,
  who: string,
  name: string,
  text: string,
): Promise<void> {
  const r = await importTranscript(team, who, name, text);
  if (r.code !== 0) throw new Error(`import-transcript ${who} ${name}: ${r.stdout}\n${r.stderr}`);
}

/** Exports a showcase of the given teams and returns their team documents. */
export async function teamDocuments(server: Server, teams: Team[], name: string): Promise<Json[]> {
  const dir = join(server.dir, `showcase-${name}`);
  const r = await exportShowcase(server, dir, { teams: teams.map((t) => t.sessionId) });
  if (r.code !== 0) throw new Error(`export-showcase: ${r.stdout}\n${r.stderr}`);
  const bundle = readBundle(dir);
  return teams.map((t) => bundle.team(t.sessionId));
}

export function agentOf(doc: Json, agent: Role | 'steward' | { monitor: number }): Json {
  const a = (doc.agents as Json[]).find((x) =>
    typeof agent === 'object'
      ? x.agent === 'monitor' && x.monitor === agent.monitor
      : x.agent === agent,
  );
  if (!a) throw new Error(`no agent ${JSON.stringify(agent)} in the team document`);
  return a;
}

export const CALL_ID = /^c_[0-9a-f]{24}$/;

/** Bytes of compact JSON. */
export function jsonBytes(v: unknown): number {
  return Buffer.byteLength(JSON.stringify(v), 'utf8');
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** The result a step should carry for a logged call: whole up to 4 KiB of JSON, else a summary. */
export function expectStepResult(step: Json, call: Json): void {
  if (!call.ok) {
    expect(step.result, `seq ${call.seq}: a refused call has no result`).toBeUndefined();
    return;
  }
  if (call.result_truncated) {
    // Over 8 KiB in the record: the record's summary, with its true size.
    expect(step.result_cut).toBe(true);
    expect(step.result_bytes).toBe(call.result.bytes);
    return;
  }
  const bytes = jsonBytes(call.result);
  expect(step.result_bytes, `seq ${call.seq} ${call.tool}: result size`).toBe(bytes);
  if (bytes > 4096) {
    expect(step.result_cut, `seq ${call.seq} ${call.tool}: over 4 KiB`).toBe(true);
    expect(step.result.bytes).toBe(bytes);
    expect(typeof step.result.sha256).toBe('string');
  } else {
    expect(step.result_cut, `seq ${call.seq} ${call.tool}`).toBe(false);
    expect(step.result).toEqual(call.result);
  }
}

/** The turn (1-based, from `turns`) as the record's turns name it, for a step's round and own_turn. */
export function turnInfo(
  record: Json,
  turn: number | null,
): { round: number | null; seat: string | null } {
  if (turn === null) return { round: null, seat: null };
  const t = (record.turns as Json[])[turn - 1];
  return { round: t?.round ?? null, seat: t?.seat ?? null };
}
