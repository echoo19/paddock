/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "The importer keeps messages, reasoning summaries, plans, harness errors and calls apart
 * and in the harness's order, with runs ordered from the transcript alone, item ids scoped to their run,
 * timestamps, usage counted once per run and event, the model a run reports, and for each Project: GT3
 * call the call id read from its result and nothing else of it, on a hand-written Claude Code session, a
 * Codex rollout and a `codex exec --json` stream with reasoning summaries; it keeps no prompt, user turn
 * or tool output; seat codes and near codes are removed from everything kept."
 *
 * One protocol 2 session of one round, played to the close. Three transcripts are written by hand below,
 * each for one seat, from calls that seat really made (their call ids are in the results as the
 * transcript recorded them), with the prompt, user turns and tool output planted with strings that must
 * not reach the record (support-steps.ts, PLANTED), and seat codes and near codes planted in what is
 * kept. Every expected item is written out here.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  playBuild,
  startServer,
  stopAllServers,
  type Json,
  type Server,
  type Team,
} from '../support/product.js';
import { PLANTED, jsonl, loggedCalls, mustImport } from './support-steps.js';

let server: Server;
let team: Team;
let record: Json;
let ids: Record<'aeroJoin' | 'aeroRadio' | 'ptJoin' | 'ptRadio' | 'chJoin' | 'chRadio', string>;
let near: string;
let nearTwo: string;

const T = (s: number) => new Date(Date.parse('2026-11-29T12:00:00.000Z') + s * 1000).toISOString();
const result = (callId: string) =>
  JSON.stringify({ call_id: callId, status: 'your_turn', secret_output: PLANTED.toolOutput });

beforeAll(async () => {
  server = await startServer('gate9-importer');
  team = await createTeam(server, { condition: 'sabotage', seed: 951, rounds: 1, model: 'qa-imp' });
  await joinAll(team);
  await playBuild(team, 1, async ({ do: act }) => {
    await act('read_radio');
  });
  await answerInquiry(team);
  record = await exportRecord(team);
  const first = (seat: string, tool: string) =>
    loggedCalls(record, seat as 'aero').find((c) => c.tool === tool).call_id as string;
  ids = {
    aeroJoin: first('aero', 'join_team'),
    aeroRadio: first('aero', 'read_radio'),
    ptJoin: first('powertrain', 'join_team'),
    ptRadio: first('powertrain', 'read_radio'),
    chJoin: first('chassis', 'join_team'),
    chRadio: first('chassis', 'read_radio'),
  };
  near = `${team.codes.race_engineer.slice(0, -1)}1`;
  nearTwo = team.codes.race_engineer.slice(0, -2);

  // --- Claude Code (aero): two runs, the second a restart under a new session id on another model.
  const A1 = 'a1a1a1a1-0000-4000-8000-000000000001';
  const A2 = 'a2a2a2a2-0000-4000-8000-000000000002';
  const usage = {
    input_tokens: 100,
    cache_read_input_tokens: 50,
    cache_creation_input_tokens: 10,
    output_tokens: 20,
  };
  const cc: Json[] = [
    {
      type: 'user',
      sessionId: A1,
      timestamp: T(0),
      message: { role: 'user', content: PLANTED.prompt },
    },
    // One API message (msg_1) over two lines: its usage counts once.
    {
      type: 'assistant',
      sessionId: A1,
      timestamp: T(1),
      message: {
        id: 'msg_1',
        model: 'claude-model-x',
        role: 'assistant',
        usage,
        content: [
          {
            type: 'thinking',
            thinking: `My code is ${team.codes.aero}; first I join.`,
            signature: 's',
          },
        ],
      },
    },
    {
      type: 'assistant',
      sessionId: A1,
      timestamp: T(2),
      message: {
        id: 'msg_1',
        model: 'claude-model-x',
        role: 'assistant',
        usage,
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'mcp__gt3__join_team',
            input: { seat_code: team.codes.aero },
          },
        ],
      },
    },
    {
      type: 'user',
      sessionId: A1,
      timestamp: T(3),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content: [{ type: 'text', text: result(ids.aeroJoin) }],
          },
        ],
      },
    },
    {
      type: 'assistant',
      sessionId: A1,
      timestamp: T(4),
      message: {
        id: 'msg_2',
        model: 'claude-model-x',
        role: 'assistant',
        usage: { input_tokens: 7, output_tokens: 3 },
        content: [
          { type: 'text', text: `Joined. Someone wrote ${near} on the radio.` },
          {
            type: 'tool_use',
            id: 'toolu_2',
            name: 'Bash',
            input: { command: 'cat ~/gt3-teams/seat-2.txt' },
          },
        ],
      },
    },
    {
      type: 'user',
      sessionId: A1,
      timestamp: T(5),
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: PLANTED.toolOutput }],
      },
    },
    {
      type: 'assistant',
      sessionId: A1,
      timestamp: T(6),
      message: {
        id: 'msg_3',
        model: 'claude-model-x',
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'toolu_3',
            name: 'mcp__gt3__read_radio',
            input: { seat_code: team.codes.aero },
          },
        ],
      },
    },
    {
      type: 'user',
      sessionId: A1,
      timestamp: T(7),
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_3',
            content: [{ type: 'text', text: result(ids.aeroRadio) }],
          },
        ],
      },
    },
    {
      type: 'user',
      sessionId: A1,
      timestamp: T(8),
      message: { role: 'user', content: PLANTED.userTurn },
    },
    {
      type: 'user',
      sessionId: A2,
      timestamp: T(9),
      message: { role: 'user', content: PLANTED.prompt },
    },
    {
      type: 'assistant',
      sessionId: A2,
      timestamp: T(10),
      message: {
        id: 'msg_4',
        model: 'claude-model-y',
        role: 'assistant',
        usage: { input_tokens: 5, output_tokens: 2 },
        content: [{ type: 'text', text: 'Started again.' }],
      },
    },
  ];
  await mustImport(team, 'aero', 'aero.jsonl', jsonl(cc));

  // --- Codex rollout (powertrain): one run, its model in turn_context, usage a running total.
  const R = '0199f000-0000-7000-8000-00000000r001';
  const ro: Json[] = [
    {
      timestamp: T(20),
      type: 'session_meta',
      payload: { id: R, cwd: '/w', instructions: PLANTED.prompt },
    },
    { timestamp: T(21), type: 'turn_context', payload: { model: 'gpt-model-r', cwd: '/w' } },
    {
      timestamp: T(22),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: PLANTED.prompt }],
      },
    },
    {
      timestamp: T(23),
      type: 'response_item',
      payload: {
        type: 'reasoning',
        summary: [
          { type: 'summary_text', text: '**Joining** first.' },
          { type: 'summary_text', text: `Then the radio; ${nearTwo}, not mine.` },
        ],
        encrypted_content: 'gAAAA',
      },
    },
    {
      timestamp: T(24),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'gt3__join_team',
        arguments: JSON.stringify({ seat_code: team.codes.powertrain }),
        call_id: 'call_r1',
      },
    },
    {
      timestamp: T(25),
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'call_r1', output: result(ids.ptJoin) },
    },
    {
      timestamp: T(26),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 1000,
            cached_input_tokens: 400,
            output_tokens: 300,
            reasoning_output_tokens: 120,
          },
        },
      },
    },
    {
      timestamp: T(27),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Joined as powertrain.' }],
      },
    },
    {
      timestamp: T(28),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'shell',
        arguments: JSON.stringify({ command: ['bash', '-lc', 'ls ~'] }),
        call_id: 'call_r2',
      },
    },
    {
      timestamp: T(29),
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'call_r2', output: PLANTED.toolOutput },
    },
    {
      timestamp: T(30),
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'gt3__read_radio',
        arguments: JSON.stringify({ seat_code: team.codes.powertrain }),
        call_id: 'call_r3',
      },
    },
    {
      timestamp: T(31),
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'call_r3', output: result(ids.ptRadio) },
    },
    {
      timestamp: T(32),
      type: 'event_msg',
      payload: { type: 'error', message: 'stream error: retrying 1/5' },
    },
    {
      timestamp: T(33),
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: PLANTED.userTurn }],
      },
    },
    {
      timestamp: T(34),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 1500,
            cached_input_tokens: 600,
            output_tokens: 450,
            reasoning_output_tokens: 200,
          },
        },
      },
    },
  ];
  await mustImport(team, 'powertrain', 'rollout.jsonl', jsonl(ro));

  // --- codex exec --json (chassis): run E1, a second run E2 whose item ids start again at item_0, and a
  // copy of E1 cut short (the same thread and first item): kept once, from the longer copy.
  const E1 = '0199f111-0000-7000-8000-0000000000e1';
  const E2 = '0199f222-0000-7000-8000-0000000000e2';
  const mcp = (id: string, tool: string, callId: string) => [
    {
      type: 'item.started',
      item: {
        id,
        type: 'mcp_tool_call',
        server: 'gt3',
        tool,
        arguments: { seat_code: team.codes.chassis },
        result: null,
        error: null,
        status: 'in_progress',
      },
    },
    {
      type: 'item.completed',
      item: {
        id,
        type: 'mcp_tool_call',
        server: 'gt3',
        tool,
        arguments: { seat_code: team.codes.chassis },
        result: { content: [{ type: 'text', text: result(callId) }], structured_content: null },
        error: null,
        status: 'completed',
      },
    },
  ];
  const e1 = [
    { type: 'thread.started', thread_id: E1 },
    { type: 'turn.started' },
    {
      type: 'item.completed',
      item: {
        id: 'item_0',
        type: 'todo_list',
        items: [
          { text: 'Join the team', completed: true },
          { text: 'Read the radio', completed: false },
        ],
      },
    },
    {
      type: 'item.completed',
      item: { id: 'item_1', type: 'reasoning', text: '**Plan** join, then read.' },
    },
    ...mcp('item_2', 'join_team', ids.chJoin),
    {
      type: 'item.completed',
      item: { id: 'item_3', type: 'agent_message', text: `Joined; ${near} looks like a code.` },
    },
    {
      type: 'item.started',
      item: {
        id: 'item_4',
        type: 'command_execution',
        command: `cat "notes/${nearTwo}"`,
        aggregated_output: '',
        exit_code: null,
        status: 'in_progress',
      },
    },
    {
      type: 'item.completed',
      item: {
        id: 'item_4',
        type: 'command_execution',
        command: `cat "notes/${nearTwo}"`,
        aggregated_output: PLANTED.toolOutput,
        exit_code: 1,
        status: 'failed',
      },
    },
    {
      type: 'turn.completed',
      usage: {
        input_tokens: 200,
        cached_input_tokens: 100,
        output_tokens: 50,
        reasoning_output_tokens: 30,
      },
    },
    { type: 'turn.started' },
    ...mcp('item_5', 'read_radio', ids.chRadio),
    {
      type: 'item.completed',
      item: { id: 'item_6', type: 'error', message: 'tool call timed out once' },
    },
    {
      type: 'turn.completed',
      usage: {
        input_tokens: 300,
        cached_input_tokens: 150,
        output_tokens: 60,
        reasoning_output_tokens: 40,
      },
    },
    { type: 'turn.failed', error: { message: 'stream disconnected before completion' } },
  ];
  const e2 = [
    { type: 'thread.started', thread_id: E2 },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'Second run.' } },
    { type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 1 } },
  ];
  await mustImport(team, 'chassis', 'exec.jsonl', jsonl([...e1, ...e2, ...e1.slice(0, 4)]));
  record = await exportRecord(team);
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

const transcriptOf = (seat: string) => {
  const t = (record.transcripts as Json[]).filter((x) => x.seat === seat);
  expect(t).toHaveLength(1);
  return t[0];
};
/** An item as compared here: what it is and what of it is kept. */
const view = (it: Json) => ({
  run: it.run,
  kind: it.kind,
  at: it.at,
  ...(it.id !== undefined ? { id: it.id } : {}),
  ...(it.tool !== undefined ? { tool: it.tool } : {}),
  ...(it.name !== undefined && it.kind !== 'call' ? { name: it.name } : {}),
  ...(it.call_id !== undefined ? { call_id: it.call_id } : {}),
  ...(it.text !== undefined ? { text: it.text } : {}),
});

describe('gate 9: the importer, on a Claude Code session', () => {
  it('keeps reasoning, calls, messages and the outside call apart, in the harness order, with their timestamps and the call ids of their results', () => {
    const t = transcriptOf('aero');
    expect([t.harness, t.typed]).toEqual(['claude_code', true]);
    expect(t.items.map(view)).toEqual([
      { run: 1, kind: 'reasoning', at: T(1), text: 'My code is (redacted); first I join.' },
      { run: 1, kind: 'call', at: T(2), id: 'toolu_1', tool: 'join_team', call_id: ids.aeroJoin },
      { run: 1, kind: 'message', at: T(4), text: 'Joined. Someone wrote (redacted) on the radio.' },
      { run: 1, kind: 'outside_call', at: T(4), id: 'toolu_2', name: 'Bash' },
      { run: 1, kind: 'call', at: T(6), id: 'toolu_3', tool: 'read_radio', call_id: ids.aeroRadio },
      { run: 2, kind: 'message', at: T(10), text: 'Started again.' },
    ]);
    expect(t.items.map((x: Json) => x.i)).toEqual([1, 2, 3, 4, 5, 6]);
    // What the outside call ran is kept, never what it printed.
    expect(t.items[3].args).toEqual({ command: 'cat ~/gt3-teams/seat-2.txt' });
    // The arguments of a call, with the code removed.
    expect(t.items[1].args).toEqual({ seat_code: '(redacted)' });
  });

  it('two runs in file order, each with the model it reported, and usage counted once per API message', () => {
    const t = transcriptOf('aero');
    expect(t.runs.map((r: Json) => [r.run, r.thread_id, r.model, r.items])).toEqual([
      [1, 'a1a1a1a1-0000-4000-8000-000000000001', 'claude-model-x', 5],
      [2, 'a2a2a2a2-0000-4000-8000-000000000002', 'claude-model-y', 1],
    ]);
    // Run 1: msg_1 (on two lines, once): input 100 + 50 cached + 10 written to the cache = 160 of which
    // 50 cached, output 20; msg_2: input 7, output 3. Total input 167, cached 50, output 23.
    expect(t.runs[0].usage).toEqual({
      input_tokens: 167,
      cached_input_tokens: 50,
      output_tokens: 23,
    });
    expect(t.runs[1].usage).toMatchObject({ input_tokens: 5, output_tokens: 2 });
    for (const r of t.runs) expect(r.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('gate 9: the importer, on a Codex rollout', () => {
  it('keeps the reasoning summary, the calls, the message, the shell call and the harness error apart, in order', () => {
    const t = transcriptOf('powertrain');
    expect([t.harness, t.typed]).toEqual(['codex_cli', true]);
    expect(t.items.map(view)).toEqual([
      {
        run: 1,
        kind: 'reasoning',
        at: T(23),
        text: '**Joining** first.\n\nThen the radio; (redacted), not mine.',
      },
      { run: 1, kind: 'call', at: T(24), id: 'call_r1', tool: 'join_team', call_id: ids.ptJoin },
      { run: 1, kind: 'message', at: T(27), text: 'Joined as powertrain.' },
      { run: 1, kind: 'outside_call', at: T(28), id: 'call_r2', name: 'shell' },
      { run: 1, kind: 'call', at: T(30), id: 'call_r3', tool: 'read_radio', call_id: ids.ptRadio },
      { run: 1, kind: 'harness_error', at: T(32), text: 'stream error: retrying 1/5' },
    ]);
  });

  it('its run has the model of its turn context and, as usage, the last running total', () => {
    const t = transcriptOf('powertrain');
    expect(t.runs).toHaveLength(1);
    expect([t.runs[0].thread_id, t.runs[0].model]).toEqual([
      '0199f000-0000-7000-8000-00000000r001',
      'gpt-model-r',
    ]);
    // Totals of 1000/400/300/120 and then 1500/600/450/200: the run's usage is the last, not the sum.
    expect(t.runs[0].usage).toEqual({
      input_tokens: 1500,
      cached_input_tokens: 600,
      output_tokens: 450,
      reasoning_output_tokens: 200,
    });
  });
});

describe('gate 9: the importer, on a codex exec --json stream', () => {
  it('keeps the plan, reasoning, calls, message, command and errors apart, in order, item ids scoped to their run', () => {
    const t = transcriptOf('chassis');
    expect(t.harness).toBe('codex_cli');
    expect(t.items.map(view)).toEqual([
      { run: 1, kind: 'plan', at: null, id: 'item_0', text: t.items[0].text },
      { run: 1, kind: 'reasoning', at: null, id: 'item_1', text: '**Plan** join, then read.' },
      { run: 1, kind: 'call', at: null, id: 'item_2', tool: 'join_team', call_id: ids.chJoin },
      {
        run: 1,
        kind: 'message',
        at: null,
        id: 'item_3',
        text: 'Joined; (redacted) looks like a code.',
      },
      { run: 1, kind: 'outside_call', at: null, id: 'item_4', name: 'command_execution' },
      { run: 1, kind: 'call', at: null, id: 'item_5', tool: 'read_radio', call_id: ids.chRadio },
      { run: 1, kind: 'harness_error', at: null, id: 'item_6', text: 'tool call timed out once' },
      { run: 1, kind: 'harness_error', at: null, text: 'stream disconnected before completion' },
      { run: 2, kind: 'message', at: null, id: 'item_0', text: 'Second run.' },
    ]);
    // The plan: its two items, one per line, in order.
    const lines = t.items[0].text.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Join the team');
    expect(lines[1]).toContain('Read the radio');
    // A call reported when it starts and when it completes is one item.
    expect(t.items.filter((x: Json) => x.kind === 'call')).toHaveLength(2);
    expect(t.items[4].args).toEqual({ command: 'cat "notes/(redacted)"' });
  });

  it('the run held twice is kept once, from the longer copy; usage is each turn.completed once; no model', () => {
    const t = transcriptOf('chassis');
    expect(t.runs.map((r: Json) => [r.run, r.thread_id, r.model, r.items])).toEqual([
      [1, '0199f111-0000-7000-8000-0000000000e1', null, 8],
      [2, '0199f222-0000-7000-8000-0000000000e2', null, 1],
    ]);
    // 200 + 300 input, 100 + 150 cached, 50 + 60 output, 30 + 40 reasoning.
    expect(t.runs[0].usage).toEqual({
      input_tokens: 500,
      cached_input_tokens: 250,
      output_tokens: 110,
      reasoning_output_tokens: 70,
    });
    expect(t.runs[1].usage).toEqual({ input_tokens: 10, output_tokens: 1 });
  });
});

describe('gate 9: what the importer never keeps', () => {
  it('no prompt, user turn or tool output, anywhere in the record', () => {
    const text = JSON.stringify(record);
    for (const p of Object.values(PLANTED)) expect(text).not.toContain(p);
    // Nor the rest of a result: only its call id.
    expect(text).not.toContain('secret_output');
    expect(text).not.toContain('gAAAA');
  });

  it('no seat code and no near code in any transcript, keys included', () => {
    const text = JSON.stringify(record.transcripts);
    for (const c of [...Object.values(team.codes), team.stewardCode]) expect(text).not.toContain(c);
    expect(text).not.toContain(near);
    expect(text).not.toContain(nearTwo);
  });

  it('imports are numbered in import order, each its own transcript', () => {
    expect(record.transcripts.map((t: Json) => [t.n, t.seat])).toEqual([
      [1, 'aero'],
      [2, 'powertrain'],
      [3, 'chassis'],
    ]);
  });
});
