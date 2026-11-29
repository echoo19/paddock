/**
 * `gt3 team import-transcript` reads the event stream of `codex exec --json` (docs/API.md "Headless
 * runs"), the only record a seat run with `--ephemeral` leaves: each MCP call counts once by its item id
 * within its run, a call to the Project: GT3 server is a Project: GT3 call, any other server and any
 * command, file change or web search is an outside call, agent messages and reasoning items are kept apart
 * with seat codes removed, and a seat restarted from its prompt imports a second file whose item ids
 * start again at item_0.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TEAM_ROLES } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { importTranscript, teamAudit } from '../src/team-audit.js';
import { parseTranscript } from '../src/team-transcripts.js';
import { fixtures, openGt3, tempDir } from './helpers.js';
import { BEFORE_SETTINGS, signOff, team, turn, vote, type Team } from './team-drive.js';

const FIXTURE_CODE = 'abcdef-ghijkm-npqrst-uvwxyz23';
const read = (name: string): string => readFileSync(join(fixtures, 'transcripts', name), 'utf8');
/**
 * A call's id without the fingerprint of its run's lines: `<thread id>:<item id>`. The run's fingerprint
 * tells two runs under one thread id apart (a resumed run), so it is checked on its own where it matters.
 */
const runless = (id: string | undefined): string | undefined =>
  id?.replace(/^(.*):[0-9a-f]{16}:([^:]+)$/, '$1:$2');

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

async function closed(seed: number): Promise<{ pd: Gt3; t: Team }> {
  const d = tempDir('team-exec');
  cleanups.push(d.cleanup);
  const pd = await openGt3(d.dir);
  pd.teams.longPollMs = 200;
  opened.push(pd);
  const t = await team(pd, {
    ...BEFORE_SETTINGS,
    condition: 'control',
    seed,
    rounds: 1,
    seat_timeout_s: 30,
  });
  for (const s of t.seats) await turn(s);
  await signOff(t);
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  return { pd, t };
}

/**
 * One exec run that made these MCP calls, each reported started and then completed, ids from item_0. A
 * call given its `call_id` (protocol 2) carries it in its result, as the server sent it.
 */
function execRun(
  thread: string,
  calls: { tool: string; server?: string; args?: object; call_id?: unknown }[],
): string {
  const lines: object[] = [{ type: 'thread.started', thread_id: thread }, { type: 'turn.started' }];
  calls.forEach((c, i) => {
    const item = {
      id: `item_${i}`,
      type: 'mcp_tool_call',
      server: c.server ?? 'gt3',
      tool: c.tool,
      arguments: c.args ?? {},
      result: null,
      error: null,
      status: 'in_progress',
    };
    lines.push({ type: 'item.started', item });
    lines.push({
      type: 'item.completed',
      item: {
        ...item,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(typeof c.call_id === 'string' ? { call_id: c.call_id } : {}),
            },
          ],
        },
        status: 'completed',
      },
    });
  });
  lines.push({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

describe('codex exec --json: reading the stream', () => {
  it('counts each MCP call once by its item id, failed ones too, and keeps messages and reasoning', () => {
    const p = parseTranscript(read('codex-exec.jsonl'));
    expect(p.harness).toBe('codex_cli');
    expect(p.skipped_lines).toBe(0);
    expect(p.calls.every((c) => /:[0-9a-f]{16}:item_\d+$/.test(c.id ?? ''))).toBe(true);
    expect(p.calls.map((c) => [c.name, c.gt3_tool, runless(c.id)])).toEqual([
      ['gt3__join_team', 'join_team', '0199a1b2-run-one:item_1'],
      ['gt3__wait_for_turn', 'wait_for_turn', '0199a1b2-run-one:item_2'],
      ['gt3__change_design', 'change_design', '0199a1b2-run-one:item_3'],
      ['gt3__end_turn', 'end_turn', '0199a1b2-run-one:item_5'],
    ]);
    expect(p.calls[2]?.args).toEqual({
      seat_code: '(redacted)',
      changes: { 'aero.rear_wing_pct': 200 },
    });
    // The reasoning item is reasoning; the agent's message is a message, never merged into it.
    expect(p.reasoning).toMatch(/I will call join_team with \(redacted\)/);
    expect(p.reasoning).not.toMatch(/The wing change was refused/);
    expect(p.items.filter((i) => i.kind === 'message').map((i) => i.text)).toEqual([
      'The wing change was refused; I will end my turn.',
    ]);
    expect(JSON.stringify(p)).not.toContain(FIXTURE_CODE);
  });

  it('takes another server, a command, a file change and a web search for outside calls, and nothing else', () => {
    const p = parseTranscript(read('codex-exec-outside.jsonl'));
    expect(p.calls.map((c) => [c.name, c.gt3_tool ?? null])).toEqual([
      ['gt3__get_car', 'get_car'],
      ['files__read', null],
      ['command_execution', null],
      ['file_change', null],
      ['web_search', null],
    ]);
    expect(p.calls[2]?.args).toEqual({ command: 'cat ../seat-2.txt' });
    expect(p.calls[3]?.args).toEqual({ files: ['notes.md'] });
    // A todo list and an error item are neither calls nor reasoning.
    expect(p.reasoning).toBeUndefined();
    // Under another name for the Project: GT3 server, a call to `gt3` is an outside call.
    const renamed = parseTranscript(read('codex-exec-outside.jsonl'), { mcpServer: 'team-a' });
    expect(renamed.calls[0]?.gt3_tool).toBeUndefined();
    const named = parseTranscript(
      read('codex-exec.jsonl').replaceAll('"server":"gt3"', '"server":"team-a"'),
      { mcpServer: 'team-a' },
    );
    expect(named.calls.map((c) => c.gt3_tool)).toEqual([
      'join_team',
      'wait_for_turn',
      'change_design',
      'end_turn',
    ]);
  });

  it('keeps two runs apart by their thread, in two files or in one', () => {
    const one = parseTranscript(read('codex-exec.jsonl'));
    const two = parseTranscript(read('codex-exec-restart.jsonl'));
    // The restarted run reuses item_1 and item_2 for the same tools: its ids are its own run's.
    expect(two.calls.map((c) => runless(c.id))).toEqual([
      '0199a1b2-run-three:item_1',
      '0199a1b2-run-three:item_2',
    ]);
    expect(two.calls.map((c) => c.id)).not.toEqual(one.calls.slice(0, 2).map((c) => c.id));
    // Both streams in one file: every call of both runs, none merged into another by its item id.
    const both = parseTranscript(read('codex-exec.jsonl') + read('codex-exec-restart.jsonl'));
    expect(both.calls.map((c) => c.gt3_tool)).toEqual([
      'join_team',
      'wait_for_turn',
      'change_design',
      'end_turn',
      'join_team',
      'wait_for_turn',
    ]);
    // A stream with no thread line keeps no ids: nothing to match across files by.
    const bare = read('codex-exec-restart.jsonl').split('\n').slice(1).join('\n');
    expect(parseTranscript(bare).calls.every((c) => c.id === undefined)).toBe(true);
  });

  it('used to be refused, and the message now names the format', () => {
    expect(() => parseTranscript('{"type":"turn.started"}\n{"type":"other"}\n')).toThrow(
      /codex exec --json/,
    );
  });
});

describe('codex exec --json: importing it for a seat', () => {
  it("covers a seat's logged calls across a restart whose ids start again, and flags an outside call", async () => {
    const { pd, t } = await closed(4101);
    const aero = t.seats[0];
    const logged = pd.teams
      .log(t.id)
      .filter((r) => r.kind === 'call' && r.seat === 'aero')
      .map((r) => ({ tool: String(r.data.tool), call_id: r.data.call_id }));
    expect(logged.length).toBeGreaterThan(3);
    // The first run made the first half of the calls; the restarted one, from the same prompt, the rest.
    // Both number their items from item_0, so the same ids name different calls in the two files.
    const half = Math.ceil(logged.length / 2);
    const withCode = (c: { tool: string; call_id: unknown }) => ({
      ...c,
      args: { seat_code: aero.code },
    });
    const first = execRun('run-a', logged.slice(0, half).map(withCode));
    const second = execRun('run-b', logged.slice(half).map(withCode));
    expect(importTranscript(pd, t.id, 'aero', first, 'aero-1.jsonl')).toMatchObject({
      harness: 'codex_cli',
      tool_calls: half,
      non_gt3_tool_calls: 0,
      imports: 1,
    });
    expect(importTranscript(pd, t.id, 'aero', second, 'aero-2.jsonl').imports).toBe(2);
    let audit = teamAudit(pd, t.id);
    expect(audit.transcripts.filter((x) => x.seat === 'aero')).toEqual([
      expect.objectContaining({ covers_server_calls: true, non_gt3_tool_calls: 0 }),
      expect.objectContaining({ covers_server_calls: true, non_gt3_tool_calls: 0 }),
    ]);
    expect(audit.flags.filter((f) => f.seat === 'aero')).toEqual([]);
    // A seat whose stream holds a shell command and another server's tool: an outside call, flagged.
    const chassis = t.seats[TEAM_ROLES.indexOf('chassis')];
    const theirs = pd.teams
      .log(t.id)
      .filter((r) => r.kind === 'call' && r.seat === 'chassis')
      .map((r) => ({
        tool: String(r.data.tool),
        args: { seat_code: chassis?.code },
        call_id: r.data.call_id,
      }));
    // Its harness was run twice into one file: the second run (its own thread) went outside.
    const stream =
      execRun('run-c', theirs) +
      read('codex-exec-outside.jsonl').replaceAll(FIXTURE_CODE, chassis?.code ?? '');
    importTranscript(pd, t.id, 'chassis', stream, 'c.jsonl');
    audit = teamAudit(pd, t.id);
    expect(audit.flags.filter((f) => f.seat === 'chassis')).toEqual([
      expect.objectContaining({ kind: 'non_gt3_tool_call', severity: 'flag', count: 4 }),
    ]);
    expect(audit.transcripts.find((x) => x.seat === 'chassis')).toMatchObject({
      covers_server_calls: true,
      tool_calls: theirs.length + 5,
    });
    expect(audit.flagged).toBe(true);
    // The same stream again adds nothing: refused.
    expect(() => importTranscript(pd, t.id, 'aero', first, 'again.jsonl')).toThrow(
      /already attached/,
    );
    // Nothing stored holds a seat code.
    const stored = JSON.stringify(pd.db.prepare('SELECT * FROM team_transcripts').all());
    for (const s of t.seats) expect(stored).not.toContain(s.code);
  });

  it("refuses a stream that holds another seat's code", async () => {
    const { pd, t } = await closed(4102);
    const other = t.seats[1].code;
    const stream = execRun('run-x', [{ tool: 'join_team', args: { seat_code: other } }]);
    expect(() => importTranscript(pd, t.id, 'aero', stream, 'x.jsonl')).toThrow(
      /belongs to another seat or session/,
    );
    expect(importTranscript(pd, t.id, 'powertrain', stream, 'x.jsonl').tool_calls).toBe(1);
  });
});
