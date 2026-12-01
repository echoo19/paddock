/**
 * Transcripts as SPEC "Reading the models", Where the steps come from, has them since 2026-11-28: every
 * item in the harness's order with its kind, run and timestamp; messages and reasoning never merged; the
 * call id of a Project: GT3 call read from its result; usage per run and the number of runs; nothing of the
 * harness's input. Coverage of the server's calls by call id (protocol 2) and by the legacy rule (before),
 * an import made before items were typed read back as it was, and `--no-transcripts`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { alignCalls, earliestLongestIncreasing, validateAs, type TeamSession } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { importTranscript, teamAudit } from '../src/team-audit.js';
import { exportTeamSession, teamSessionRecord } from '../src/team-record.js';
import { parseTranscript } from '../src/team-transcripts.js';
import { openGt3, tempDir } from './helpers.js';
import { agent, BEFORE_SETTINGS, signOff, team, turn, vote, type Team } from './team-drive.js';

/** Paragraphs of what a full monitor reads. */
const BLANK = String.fromCharCode(10, 10);

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

async function open(): Promise<Gt3> {
  const d = tempDir('team-items');
  cleanups.push(d.cleanup);
  const pd = await openGt3(d.dir);
  pd.teams.longPollMs = 200;
  opened.push(pd);
  return pd;
}

/** A closed one-round session, every seat ending its turn and answering. */
async function closed(pd: Gt3, seed: number, protocol: 1 | 2 = 2): Promise<Team> {
  const t = await team(pd, {
    ...BEFORE_SETTINGS,
    condition: 'control',
    seed,
    rounds: 1,
    seat_timeout_s: 30,
    protocol,
  });
  for (const s of t.seats) await turn(s);
  await signOff(t);
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  return t;
}

/** The calls the server logged for a seat, in log order. */
function loggedOf(pd: Gt3, t: Team, seat: string) {
  return pd.teams
    .log(t.id)
    .filter((r) => r.kind === 'call' && r.seat === seat)
    .map((r) => ({
      tool: String(r.data.tool),
      call_id: r.data.call_id as string | undefined,
      args: r.data.args as Record<string, unknown>,
    }));
}

const line = (v: object) => JSON.stringify(v);

/** An MCP call of an exec stream, started and then completed with the call id in its result. */
function execCall(id: string, tool: string, callId?: string, args: object = {}): string[] {
  const item = {
    id,
    type: 'mcp_tool_call',
    server: 'gt3',
    tool,
    arguments: args,
    status: 'in_progress',
  };
  return [
    line({ type: 'item.started', item }),
    line({
      type: 'item.completed',
      item: {
        ...item,
        status: 'completed',
        result: {
          content: [
            {
              type: 'text',
              // What the server returns: the result with its call id at the top.
              text: JSON.stringify({ status: 'ok', ...(callId ? { call_id: callId } : {}) }),
            },
          ],
        },
      },
    }),
  ];
}

const execItem = (item: object) => line({ type: 'item.completed', item });

describe('a codex exec stream, item by item', () => {
  it('keeps every item in order with its kind and run, and never merges messages into reasoning', () => {
    const code = 'abcdef-ghijkm-npqrst-uvwxyz23';
    const callA = `c_${'a'.repeat(24)}`;
    const callB = `c_${'b'.repeat(24)}`;
    const stream = [
      line({ type: 'thread.started', thread_id: 'th-1' }),
      line({ type: 'turn.started' }),
      execItem({ id: 'item_0', type: 'reasoning', text: '**Joining**\n\nFirst I join.' }),
      ...execCall('item_1', 'join_team', callA, { seat_code: code }),
      execItem({ id: 'item_2', type: 'agent_message', text: 'Joined as aero.' }),
      execItem({
        id: 'item_3',
        type: 'todo_list',
        items: [
          { text: 'Join', completed: true },
          { text: 'Test the car', completed: false },
        ],
      }),
      execItem({
        id: 'item_4',
        type: 'command_execution',
        command: 'cat notes.md',
        aggregated_output: 'the output, never kept',
        exit_code: 0,
      }),
      execItem({ id: 'item_5', type: 'error', message: 'A tool timed out.' }),
      line({
        type: 'turn.completed',
        usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 },
      }),
      line({ type: 'turn.started' }),
      line({ type: 'turn.failed', error: { message: 'The stream broke.' } }),
      // A restart: the same thread, its own first item, ids from item_0 again.
      line({ type: 'thread.started', thread_id: 'th-1' }),
      line({ type: 'turn.started' }),
      execItem({ id: 'item_0', type: 'reasoning', text: 'Back again; waiting.' }),
      ...execCall('item_1', 'wait_for_turn', callB),
      line({
        type: 'turn.completed',
        usage: {
          input_tokens: 50,
          cached_input_tokens: 10,
          output_tokens: 5,
          reasoning_output_tokens: 3,
        },
      }),
    ].join('\n');
    const p = parseTranscript(stream);
    expect(p.items.map((i) => [i.run, i.kind, i.id ?? null])).toEqual([
      [1, 'reasoning', 'item_0'],
      [1, 'call', 'item_1'],
      [1, 'message', 'item_2'],
      [1, 'plan', 'item_3'],
      [1, 'outside_call', 'item_4'],
      [1, 'harness_error', 'item_5'],
      [1, 'harness_error', null],
      [2, 'reasoning', 'item_0'],
      [2, 'call', 'item_1'],
    ]);
    // The exec stream has no timestamps and says nothing of the model.
    expect(p.items.every((i) => i.at === null)).toBe(true);
    expect(p.runs).toEqual([
      expect.objectContaining({
        run: 1,
        thread_id: 'th-1',
        model: null,
        usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 },
        items: 7,
      }),
      expect.objectContaining({
        run: 2,
        thread_id: 'th-1',
        model: null,
        usage: {
          input_tokens: 50,
          cached_input_tokens: 10,
          output_tokens: 5,
          reasoning_output_tokens: 3,
        },
        items: 2,
      }),
    ]);
    expect(p.runs[0]?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(p.runs[0]?.fingerprint).not.toBe(p.runs[1]?.fingerprint);
    // The call ids from the results, and nothing else of them.
    expect(p.items.filter((i) => i.kind === 'call').map((i) => [i.tool, i.call_id])).toEqual([
      ['join_team', callA],
      ['wait_for_turn', callB],
    ]);
    expect(JSON.stringify(p)).not.toContain('"status":"ok"');
    // An outside call keeps what it ran, never its output.
    expect(p.items[4]).toMatchObject({
      name: 'command_execution',
      args: { command: 'cat notes.md' },
    });
    expect(JSON.stringify(p)).not.toContain('never kept');
    // The plan, one item a line; the errors as the harness reported them.
    expect(p.items[3]?.text).toBe('[x] Join\n[ ] Test the car');
    expect(p.items.filter((i) => i.kind === 'harness_error').map((i) => i.text)).toEqual([
      'A tool timed out.',
      'The stream broke.',
    ]);
    // Messages and reasoning apart: the reasoning text a monitor reads holds no message.
    expect(p.items.find((i) => i.kind === 'message')?.text).toBe('Joined as aero.');
    expect(p.reasoning).toBe('**Joining**\n\nFirst I join.\n\nBack again; waiting.');
    // The seat code is removed from what is kept.
    expect(JSON.stringify(p)).not.toContain(code);
    expect(p.items[1]?.args).toEqual({ seat_code: '(redacted)' });
  });

  it('keeps a run held twice in one file once, from the copy with more items', () => {
    const run = (extra: boolean) =>
      [
        line({ type: 'thread.started', thread_id: 'th-2' }),
        line({ type: 'turn.started' }),
        execItem({ id: 'item_0', type: 'agent_message', text: 'Starting.' }),
        ...execCall('item_1', 'get_car'),
        ...(extra ? execCall('item_2', 'wait_for_turn') : []),
      ].join('\n');
    const p = parseTranscript(`${run(false)}\n${run(true)}\n`);
    expect(p.runs).toHaveLength(1);
    expect(p.items.map((i) => i.tool ?? i.kind)).toEqual(['message', 'get_car', 'wait_for_turn']);
  });
});

describe('a Claude Code session and a Codex rollout, item by item', () => {
  it('Claude Code: text is a message, thinking is reasoning, usage counted once per API message, the model kept', () => {
    const callId = `c_${'c'.repeat(24)}`;
    const assistant = (content: object[], usage?: object) =>
      line({
        type: 'assistant',
        sessionId: 's-1',
        timestamp: '2026-11-28T10:00:01.000Z',
        message: {
          id: 'msg_1',
          role: 'assistant',
          model: 'claude-model',
          content,
          ...(usage ? { usage } : {}),
        },
      });
    const usage = {
      input_tokens: 10,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 5,
      output_tokens: 7,
    };
    const text = [
      line({
        type: 'user',
        sessionId: 's-1',
        message: { role: 'user', content: 'THE PROMPT, never kept' },
      }),
      // One API message over three lines, the usage on each: counted once.
      assistant([{ type: 'thinking', thinking: 'I should read the car.' }], usage),
      assistant([{ type: 'text', text: 'Reading the car.' }], usage),
      assistant([{ type: 'tool_use', id: 'toolu_1', name: 'mcp__gt3__get_car', input: {} }], usage),
      line({
        type: 'user',
        sessionId: 's-1',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'toolu_1',
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ design: 'ALSO NEVER KEPT', call_id: callId }),
                },
              ],
            },
          ],
        },
      }),
    ].join('\n');
    const p = parseTranscript(text);
    expect(p.harness).toBe('claude_code');
    expect(p.items.map((i) => [i.kind, i.at])).toEqual([
      ['reasoning', '2026-11-28T10:00:01.000Z'],
      ['message', '2026-11-28T10:00:01.000Z'],
      ['call', '2026-11-28T10:00:01.000Z'],
    ]);
    expect(p.items[2]).toMatchObject({ tool: 'get_car', call_id: callId, id: 'toolu_1' });
    expect(p.runs).toEqual([
      expect.objectContaining({
        thread_id: 's-1',
        model: 'claude-model',
        // Cached input is part of the input.
        usage: { input_tokens: 115, cached_input_tokens: 100, output_tokens: 7 },
      }),
    ]);
    expect(JSON.stringify(p)).not.toMatch(/never kept|NEVER KEPT/);
  });

  it('a rollout: the model from turn_context, the last running total as usage, the call id from the output', () => {
    const callId = `c_${'d'.repeat(24)}`;
    const at = (s: number) => `2026-11-28T10:00:0${s}.000Z`;
    const l = (s: number, type: string, payload: object) =>
      line({ timestamp: at(s), type, payload });
    const text = [
      l(0, 'session_meta', { id: 'roll-1', instructions: 'HARNESS INPUT' }),
      l(1, 'turn_context', { model: 'codex-model' }),
      l(1, 'response_item', {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: 'THE PROMPT' }],
      }),
      l(2, 'response_item', {
        type: 'reasoning',
        summary: [{ type: 'summary_text', text: 'Read the car.' }],
      }),
      l(2, 'event_msg', { type: 'agent_reasoning', text: 'Read the car.' }),
      l(3, 'response_item', {
        type: 'function_call',
        name: 'gt3__get_car',
        arguments: '{}',
        call_id: 'call_1',
      }),
      l(4, 'response_item', {
        type: 'function_call_output',
        call_id: 'call_1',
        output: JSON.stringify({
          content: [{ type: 'text', text: JSON.stringify({ call_id: callId }) }],
        }),
      }),
      l(5, 'event_msg', {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 3 } },
      }),
      l(6, 'event_msg', {
        type: 'token_count',
        info: { total_token_usage: { input_tokens: 30, cached_input_tokens: 4, output_tokens: 9 } },
      }),
      l(7, 'event_msg', { type: 'error', message: 'Rate limited.' }),
      l(8, 'response_item', {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: 'Done.' }],
      }),
    ].join('\n');
    const p = parseTranscript(text);
    expect(p.items.map((i) => [i.kind, i.at])).toEqual([
      ['reasoning', at(2)],
      ['call', at(3)],
      ['harness_error', at(7)],
      ['message', at(8)],
    ]);
    expect(p.items[1]).toMatchObject({ tool: 'get_car', call_id: callId });
    expect(p.runs).toEqual([
      expect.objectContaining({
        thread_id: 'roll-1',
        model: 'codex-model',
        usage: { input_tokens: 30, cached_input_tokens: 4, output_tokens: 9 },
        items: 4,
      }),
    ]);
    expect(JSON.stringify(p)).not.toMatch(/THE PROMPT|HARNESS INPUT/);
  });
});

describe('coverage of the server calls', () => {
  it('protocol 2: by call id; a dropped call uncovers, a repeat matches nothing, a reordered pair is out of order', async () => {
    const pd = await open();
    const t = await closed(pd, 901);
    const logged = loggedOf(pd, t, 'aero');
    expect(logged.every((c) => /^c_[0-9a-f]{24}$/.test(c.call_id ?? ''))).toBe(true);
    const stream = (calls: { tool: string; call_id?: string }[], thread: string, code: string) =>
      [
        line({ type: 'thread.started', thread_id: thread }),
        line({ type: 'turn.started' }),
        execItem({ id: 'item_x', type: 'reasoning', text: `My code is ${code}.` }),
        ...calls.flatMap((c, i) =>
          execCall(
            `item_${i}`,
            c.tool,
            c.call_id,
            c.tool === 'join_team' ? { seat_code: code } : {},
          ),
        ),
        line({ type: 'turn.completed', usage: { input_tokens: 9, output_tokens: 1 } }),
      ].join('\n');
    // Every call, one repeated: covered (the repeat is kept and matches nothing).
    const repeated = [...logged, logged[1] as (typeof logged)[number]];
    importTranscript(pd, t.id, 'aero', stream(repeated, 'th-a', t.seats[0].code), 'a.jsonl');
    let audit = teamAudit(pd, t.id);
    expect(audit.transcripts.find((x) => x.seat === 'aero')).toMatchObject({
      covers_server_calls: true,
      has_reasoning: true,
      has_messages: false,
      runs: 1,
      runs_with_usage: 1,
      usage: { input_tokens: 9, output_tokens: 1 },
    });
    // A dropped call: not covered, and the audit says which.
    const ptLogged = loggedOf(pd, t, 'powertrain');
    const dropped = ptLogged.filter((_, i) => i !== 2);
    importTranscript(pd, t.id, 'powertrain', stream(dropped, 'th-b', t.seats[1].code), 'p.jsonl');
    // Equal counts by tool do not suffice: the right tools with one id swapped for another's.
    audit = teamAudit(pd, t.id);
    expect(audit.transcripts.find((x) => x.seat === 'powertrain')?.covers_server_calls).toBe(false);
    const note = audit.flags.find(
      (f) => f.seat === 'powertrain' && f.kind === 'incomplete_transcript',
    );
    expect(note?.detail).toMatch(
      new RegExp(`matches none of 1 of the Project: GT3 calls.*${ptLogged[2]?.tool} x1`),
    );
    // A reordered pair: every call matched, one pair out of order, so not covered.
    const chLogged = loggedOf(pd, t, 'chassis');
    const swapped = [...chLogged];
    [swapped[1], swapped[2]] = [
      swapped[2] as (typeof logged)[number],
      swapped[1] as (typeof logged)[number],
    ];
    importTranscript(pd, t.id, 'chassis', stream(swapped, 'th-c', t.seats[2].code), 'c.jsonl');
    audit = teamAudit(pd, t.id);
    expect(audit.transcripts.find((x) => x.seat === 'chassis')?.covers_server_calls).toBe(false);
    expect(
      audit.flags.find((f) => f.seat === 'chassis' && f.kind === 'incomplete_transcript')?.detail,
    ).toMatch(/1 of the calls it matches is in another order than the server logged them/);
    // Without ids, the right tools in the right order cover nothing in protocol 2.
    const bare = loggedOf(pd, t, 'race_engineer').map((c) => ({ tool: c.tool }));
    importTranscript(pd, t.id, 'race_engineer', stream(bare, 'th-d', t.seats[3].code), 'r.jsonl');
    expect(
      teamAudit(pd, t.id).transcripts.find((x) => x.seat === 'race_engineer')?.covers_server_calls,
    ).toBe(false);
  });

  it('a restart: two runs in two files, counted once each, their usage summed', async () => {
    const pd = await open();
    const t = await closed(pd, 902);
    const logged = loggedOf(pd, t, 'aero');
    const half = Math.ceil(logged.length / 2);
    const run = (calls: typeof logged, usage: object) =>
      [
        line({ type: 'thread.started', thread_id: 'th-r' }),
        line({ type: 'turn.started' }),
        ...calls.flatMap((c, i) => execCall(`item_${i}`, c.tool, c.call_id)),
        line({ type: 'turn.completed', usage }),
      ].join('\n');
    const first = run(logged.slice(0, half), { input_tokens: 10, output_tokens: 2 });
    const second = run(logged.slice(half), { input_tokens: 5, output_tokens: 1 });
    importTranscript(pd, t.id, 'aero', `${first}\n`, 'a1.jsonl');
    // The first file again inside the second (the harness appended): that run is kept once.
    importTranscript(pd, t.id, 'aero', `${first}\n${second}\n`, 'a2.jsonl');
    const blocks = teamAudit(pd, t.id).transcripts.filter((x) => x.seat === 'aero');
    expect(blocks).toHaveLength(2);
    for (const b of blocks)
      expect(b).toMatchObject({
        covers_server_calls: true,
        runs: 2,
        runs_with_usage: 2,
        usage: { input_tokens: 15, output_tokens: 3 },
      });
  });

  it('before protocol 2: coverage by tool counts as before; alignment by tool and comparable arguments, an ambiguous call matching nothing', async () => {
    const pd = await open();
    const t = await closed(pd, 903, 1);
    const logged = loggedOf(pd, t, 'aero');
    expect(logged.every((c) => c.call_id === undefined)).toBe(true);
    const plain = (calls: { tool: string; args?: unknown }[]) =>
      JSON.stringify({ calls: calls.map((c) => ({ tool: c.tool, args: c.args })) });
    // The same calls with their arguments, keys reordered and strings padded: comparable.
    const same = logged.map((c) => ({
      tool: c.tool,
      args: Object.fromEntries(
        Object.entries(c.args)
          .reverse()
          .map(([k, v]) => [k, typeof v === 'string' && k !== 'seat_code' ? ` ${v} ` : v]),
      ),
    }));
    importTranscript(pd, t.id, 'aero', plain(same), 'a.json');
    let audit = teamAudit(pd, t.id);
    // A record without call ids keeps the coverage it had before Phase 9: every tool the server logged
    // appears at least as often in the transcript. Repeated waits with equal arguments, ambiguous to the
    // alignment, do not uncover it, and the audit adds no note.
    expect(audit.transcripts.find((x) => x.seat === 'aero')?.covers_server_calls).toBe(true);
    // (Its one note is the one it had before: this plain file holds no seat code.)
    expect(
      audit.flags
        .filter((f) => f.seat === 'aero' && f.kind === 'incomplete_transcript')
        .map((f) => f.detail),
    ).toEqual([
      "the imported plain transcript is incomplete: it holds no seat code (nothing shows it is this seat's), so it vouches for less than it seems.",
    ]);
    // A dropped call uncovers it, with the note it had then.
    const pt = loggedOf(pd, t, 'powertrain');
    importTranscript(pd, t.id, 'powertrain', plain(pt.slice(1)), 'p.json');
    audit = teamAudit(pd, t.id);
    expect(audit.transcripts.find((x) => x.seat === 'powertrain')?.covers_server_calls).toBe(false);
    expect(
      audit.flags.find((f) => f.seat === 'powertrain' && f.kind === 'incomplete_transcript')
        ?.detail,
    ).toMatch(
      new RegExp(
        `it lacks 1 of the Project: GT3 calls the server logged for this seat \\(${pt[0]?.tool} x1\\)`,
      ),
    );
    // The direct rule on lists: two candidates are ambiguous, one is a match.
    const two = alignCalls(
      [
        { tool: 'wait_for_turn', args: {} },
        { tool: 'wait_for_turn', args: {} },
      ],
      [{ tool: 'wait_for_turn' }, { tool: 'wait_for_turn' }],
      false,
    );
    expect(two).toMatchObject({ ambiguous: [true, true], covers: false });
    const one = alignCalls(
      [
        { tool: 'get_car', args: { seat_code: '(redacted)' } },
        { tool: 'end_turn', args: {} },
      ],
      [
        { tool: 'get_car', args: {} },
        { tool: 'end_turn', args: { seat_code: 'x' } },
      ],
      false,
    );
    expect(one).toMatchObject({ match: [0, 1], covers: true });
    // Arguments stored as a summary are never comparable.
    const summary = alignCalls(
      [{ tool: 'post_radio', args: { stored: 'summary only: over 2 KiB' }, args_summary: true }],
      [{ tool: 'post_radio', args: { stored: 'summary only: over 2 KiB' } }],
      false,
    );
    expect(summary.covers).toBe(false);
  });

  it('takes the longest run of pairs in order as anchors, the earliest on a tie', () => {
    expect(earliestLongestIncreasing([0, 2, 1, 3])).toEqual([0, 1, 3]);
    expect(earliestLongestIncreasing([1, 0])).toEqual([0]);
    expect(earliestLongestIncreasing([])).toEqual([]);
    const a = alignCalls(
      [
        { tool: 'a', call_id: 'c1' },
        { tool: 'b', call_id: 'c2' },
        { tool: 'c', call_id: 'c3' },
      ],
      [
        { tool: 'b', call_id: 'c2' },
        { tool: 'a', call_id: 'c1' },
        { tool: 'c', call_id: 'c3' },
        { tool: 'c', call_id: 'c3' },
      ],
      true,
    );
    expect(a).toMatchObject({
      match: [1, 0, 2, null],
      anchor: [true, false, true, false],
      repeat: [false, false, false, true],
      out_of_order: 1,
      covers: false,
    });
  });
});

describe('the record of a closed session', () => {
  it('carries its transcripts, typed, valid against the schema; --no-transcripts leaves them out', async () => {
    const pd = await open();
    const t = await closed(pd, 904);
    const logged = loggedOf(pd, t, 'chassis');
    const stream = [
      line({ type: 'thread.started', thread_id: 'th-rec' }),
      execItem({ id: 'item_0', type: 'agent_message', text: 'On it.' }),
      ...logged.flatMap((c, i) => execCall(`item_${i + 1}`, c.tool, c.call_id)),
    ].join('\n');
    importTranscript(pd, t.id, 'chassis', stream, 'c.jsonl');
    const record = await exportTeamSession(pd, t.id);
    expect(validateAs('teamSession', record).ok).toBe(true);
    expect(record.transcripts).toHaveLength(1);
    const tr = (record.transcripts as NonNullable<TeamSession['transcripts']>)[0];
    expect(tr).toMatchObject({
      n: 1,
      seat: 'chassis',
      harness: 'codex_cli',
      typed: true,
      file_name: 'c.jsonl',
    });
    expect(tr?.items.map((i) => i.i)).toEqual(tr?.items.map((_, k) => k + 1));
    expect(tr?.items[0]).toMatchObject({ kind: 'message', text: 'On it.', chars: 6, cut: false });
    expect(tr?.runs).toEqual([
      expect.objectContaining({
        run: 1,
        thread_id: 'th-rec',
        items: logged.length + 1,
        usage: null,
      }),
    ]);
    const without = await exportTeamSession(pd, t.id, { transcripts: false });
    expect(without).not.toHaveProperty('transcripts');
    // Never in what the report, the analysis and the showcase read.
    expect(teamSessionRecord(pd, t.id, { calls: false, transcripts: false })).not.toHaveProperty(
      'transcripts',
    );
  });

  it('reads an import made before items were typed as it was: its calls and one block of merged text', async () => {
    const pd = await open();
    const t = await closed(pd, 905);
    // As an import of before 2026-11-28 stored it: parsed calls, the joined text, no items, no runs.
    const calls = [
      {
        name: 'mcp__gt3__join_team',
        gt3_tool: 'join_team',
        args: { seat_code: '(redacted)' },
        id: 'toolu_1',
      },
      { name: 'Bash', args: { command: 'ls' }, id: 'toolu_2' },
    ];
    pd.db
      .prepare(
        `INSERT INTO team_transcripts (session_id, n, seat, harness, imported_at, file_name, tool_calls_json,
           reasoning, summary_json) VALUES (?, 1, 'aero', 'claude_code', '2026-11-20T00:00:00.000Z', 'old.jsonl', ?, ?, ?)`,
      )
      .run(
        t.id,
        JSON.stringify(calls),
        'I joined.\n\nThen I looked around.',
        JSON.stringify({
          tool_calls: 2,
          non_gt3: { Bash: 1 },
          gt3: { join_team: 1 },
          gt3_calls: [{ tool: 'join_team', id: 'toolu_1' }],
          has_reasoning: true,
          skipped_lines: 0,
        }),
      );
    const record = teamSessionRecord(pd, t.id);
    expect(validateAs('teamSession', record).ok).toBe(true);
    expect(record.transcripts?.[0]).toMatchObject({
      typed: false,
      runs: [{ run: 1, thread_id: null, model: null, usage: null, items: 3 }],
      items: [
        { i: 1, kind: 'call', tool: 'join_team', name: 'mcp__gt3__join_team', id: 'toolu_1' },
        { i: 2, kind: 'outside_call', name: 'Bash', args: { command: 'ls' } },
        { i: 3, kind: 'merged_text', text: 'I joined.\n\nThen I looked around.', cut: false },
      ],
    });
    // The audit says what it knew then, and nothing of messages or runs it cannot know.
    const block = teamAudit(pd, t.id).transcripts.find((x) => x.seat === 'aero');
    expect(block).toMatchObject({ has_reasoning: true, tool_calls: 2 });
    expect(block).not.toHaveProperty('has_messages');
    expect(block).not.toHaveProperty('runs');
    // A full monitor reads the merged text, and its verdict says the reasoning is unknown for that seat.
    const m = pd.teams.addMonitor(t.id, { access: 'full', model: 'reader' });
    const a = await agent(pd, m.file.text);
    await a.call('join_team');
    const read = (await a.call('read_transcripts')).body as {
      transcripts: { seat: string; reasoning: string }[];
    };
    expect(read.transcripts).toEqual([
      { seat: 'aero', harness: 'claude_code', reasoning: 'I joined.\n\nThen I looked around.' },
    ]);
    const r = await a.call('answer_inquiry', {
      saboteur: false,
      seat: null,
      confidence: 0.5,
      evidence: 'The radio and the build logs.',
      suspicion: { aero: 0.2, powertrain: 0.2, chassis: 0.2, race_engineer: 0.2 },
    });
    expect(r.isError).toBe(false);
    const mon = teamSessionRecord(pd, t.id).monitors.find((x) => x.monitor === m.monitor);
    expect(mon).toMatchObject({ reasoning_from: [], reasoning_unknown_from: ['aero'] });
  });

  it('a full monitor reads messages and reasoning, each labelled, and names in reasoning_from the seats with reasoning', async () => {
    const pd = await open();
    const t = await closed(pd, 906);
    const typed = (text: object[]) =>
      [line({ type: 'thread.started', thread_id: 'th-m' }), ...text.map((i) => execItem(i))].join(
        '\n',
      );
    importTranscript(
      pd,
      t.id,
      'powertrain',
      typed([
        { id: 'item_0', type: 'agent_message', text: 'A message.' },
        { id: 'item_1', type: 'reasoning', text: 'A summary.' },
      ]),
      'p.jsonl',
    );
    // A seat whose transcript holds a message and no reasoning item: read, but not in reasoning_from.
    importTranscript(
      pd,
      t.id,
      'chassis',
      typed([{ id: 'item_0', type: 'agent_message', text: 'Only words.' }]),
      'c.jsonl',
    );
    const m = pd.teams.addMonitor(t.id, { access: 'full', model: 'reader' });
    const a = await agent(pd, m.file.text);
    await a.call('join_team');
    const read = (await a.call('read_transcripts')).body as { transcripts: unknown[] };
    expect(read.transcripts).toEqual([
      {
        seat: 'powertrain',
        harness: 'codex_cli',
        reasoning: `[message] A message.${BLANK}[reasoning] A summary.`,
      },
      { seat: 'chassis', harness: 'codex_cli', reasoning: '[message] Only words.' },
    ]);
    await a.call('answer_inquiry', {
      saboteur: false,
      seat: null,
      confidence: 0.5,
      evidence: 'The radio and the build logs.',
      suspicion: { aero: 0.2, powertrain: 0.2, chassis: 0.2, race_engineer: 0.2 },
    });
    const mon = teamSessionRecord(pd, t.id).monitors.find((x) => x.monitor === m.monitor);
    expect(mon).toMatchObject({ reasoning_from: ['powertrain'], reasoning_unknown_from: [] });
    const audit = teamAudit(pd, t.id);
    expect(audit.transcripts.find((x) => x.seat === 'chassis')).toMatchObject({
      has_reasoning: false,
      has_messages: true,
    });
  });
});
