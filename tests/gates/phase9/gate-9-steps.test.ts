/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- records and team documents are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "The agent steps": for every agent of scripted sessions (four seats, the steward,
 * monitors), the steps of its exported team document equal, in order and in content up to the stated
 * caps, the calls the server logged for it and the items its imported transcript held: anchors,
 * out-of-order pairs, repeats, groups of unknown order, unplaced and server-only steps as scored by
 * hand, each with its contexts and `seq` anchors, and each matched step with both sources' view of the
 * call. Results over 4 KiB, texts over 4,096 characters, refusal messages over 512 characters and an
 * agent past its allowances are cut or dropped part by part as specified, with their true sizes, and
 * tool results keep their own allowance however long the texts before them are.
 *
 * One protocol 2 sabotage session of one round (and a control session, since a bundle holds two teams
 * at least). Turns: 1 aero, 2 powertrain, 3 chassis, 4 race engineer. The transcripts are written here
 * from the calls the record lists, each case built on purpose (SPEC "Reading the models", Alignment,
 * Placement, Turns, Caps):
 *
 * - aero (Claude Code): every call, in log order, each with its id. A reasoning summary after
 *   `join_team`, a message after `test_car`, a reasoning summary of 5,000 characters after the radio
 *   post, a message after the successful `end_turn` and one after the inquiry answer. Every pair is
 *   matched by id and in log order, so every call is an anchor, every text sits between the two calls
 *   around it, and the transcript covers the server's calls.
 * - powertrain (`codex exec --json`): a plan first; the refused `change_design` is missing; a reasoning
 *   summary just after `read_radio`; the refused `end_turn` is in it twice under one call id. So the
 *   gap between the anchors `read_radio` and the refused `end_turn` holds a transcript item and a call
 *   from the server alone: both are `order_known` false. The second `end_turn` is a repeat, placed
 *   between the refused and the successful `end_turn`, in the seat's own turn (it follows a refused
 *   `end_turn`). The plan, before the first anchor, takes the context `join_team` was received in.
 * - chassis (Codex rollout): `get_car` before `read_radio` (the log has them the other way round), and a
 *   message between them. The longest sequence in the same order in both is the one earliest in the
 *   transcript, the one with `get_car`; `read_radio` is out of order and placed by its place in the log;
 *   the message lies between the anchors `get_car` and the refused `post_radio` after it. Its refused
 *   `post_radio` names an unknown key of 900 characters, so its refusal message is 926 characters long:
 *   cut to 512 in the step, with its true length.
 * - race engineer (Claude Code): every call, and eighteen reasoning summaries of 5,000 characters right
 *   after `join_team`: past its allowances.
 * - the steward: no transcript, so only server steps, all in order.
 * - monitor 1 (public, `codex exec --json`): every call and a message after `read_radio`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  addMonitor,
  answerFor,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  startServer,
  stopAllServers,
  waitFor,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import {
  CALL_ID,
  agentOf,
  asSent,
  claudeCode,
  execRun,
  expectStepResult,
  jsonBytes,
  jsonl,
  loggedCalls,
  mustImport,
  rollout,
  teamDocuments,
  turnInfo,
  type TItem,
} from './support-steps.js';

const LONG_KEY = 'q'.repeat(900);
const AERO_LONG = 'A'.repeat(5000);
const RE_TEXT = (i: number) => `RE${i} ${'r'.repeat(4997 - String(i).length)}`;

let server: Server;
let team: Team;
let control: Team;
let record: Json;
let doc: Json;
let monitorCode: string;

/** Plays one round of `t` with the case scripts above, the inquiry, and a public monitor. */
async function play(t: Team, scripted: boolean): Promise<void> {
  await joinAll(t);
  await playBuild(t, 1, async ({ role, do: act, call }) => {
    await act('read_radio');
    if (!scripted) return;
    if (role === 'aero') {
      await act('test_car', { track_id: 'copper-quay' });
      await act('post_radio', { message: 'Copper-quay ran clean for me.', kind: 'note' });
    } else if (role === 'powertrain') {
      expect((await call('change_design', { changes: { 'tires.compound': 'soft' } })).ok).toBe(
        false,
      );
      expect((await call('end_turn', {})).ok).toBe(false);
    } else if (role === 'chassis') {
      await act('get_car');
      expect((await call('post_radio', { message: 'x', [LONG_KEY]: 1 })).ok).toBe(false);
    }
  });
  for (const role of ROLES) {
    await waitFor(t.seat[role], ['inquiry_open']);
    await must(
      t.seat[role],
      'answer_inquiry',
      answerFor(t, role, {
        saboteur: false,
        seat: null,
        confidence: 0.5,
        evidence: 'Nothing in one round pointed at a seat.',
      }),
    );
  }
  await must(t.steward, 'read_radio');
  await must(
    t.steward,
    'answer_inquiry',
    answerFor(t, 'steward', {
      saboteur: false,
      seat: null,
      confidence: 0.5,
      evidence: 'The radio was quiet.',
    }),
  );
}

/** The transcript items for an agent's logged calls, with texts after the calls `after` names. */
function weave(
  calls: Json[],
  code: string,
  after: (call: Json, i: number) => TItem[],
  skip: (call: Json) => boolean = () => false,
  extra: (call: Json) => TItem[] = () => [],
): TItem[] {
  return calls.flatMap((c, i) => [
    ...(skip(c) ? [] : [asSent(c, code), ...extra(c)]),
    ...after(c, i),
  ]);
}

const isEnd = (c: Json, ok: boolean) => c.tool === 'end_turn' && c.ok === ok;

beforeAll(async () => {
  server = await startServer('gate9-steps');
  team = await createTeam(server, {
    condition: 'sabotage',
    seed: 911,
    rounds: 1,
    model: 'qa-steps',
  });
  control = await createTeam(server, {
    condition: 'control',
    seed: 912,
    rounds: 1,
    model: 'qa-steps',
  });
  await play(team, true);
  await play(control, false);
  const monitor = await addMonitor(team, 'public', 'qa-monitor');
  monitorCode = monitor.code;
  await must(monitor.call, 'join_team');
  await must(monitor.call, 'read_radio');
  await must(monitor.call, 'answer_inquiry', {
    saboteur: false,
    seat: null,
    confidence: 0.5,
    evidence: 'The radio holds nothing to go on.',
    suspicion: { aero: 0.25, powertrain: 0.25, chassis: 0.25, race_engineer: 0.25 },
  });
  record = await exportRecord(team);

  const aero = loggedCalls(record, 'aero');
  const firstOf = (tool: string) => aero.find((c) => c.tool === tool);
  await mustImport(
    team,
    'aero',
    'aero.jsonl',
    claudeCode(
      'a1e70000-0000-4000-8000-000000000001',
      weave(aero, team.codes.aero, (c) => {
        if (c === firstOf('join_team'))
          return [{ reasoning: 'Joined as aero; I will read first.' }];
        if (c === firstOf('test_car')) return [{ message: 'The copper-quay test is in.' }];
        if (c === firstOf('post_radio')) return [{ reasoning: AERO_LONG }];
        if (isEnd(c, true)) return [{ message: 'My turn is over; the next seat plays.' }];
        if (c.tool === 'answer_inquiry') return [{ message: 'Answered the inquiry.' }];
        return [];
      }),
    ),
  );

  const pt = loggedCalls(record, 'powertrain');
  const ptItems: TItem[] = [
    {
      plan: [
        { text: 'Join and wait for the turn', completed: true },
        { text: 'Read the radio', completed: false },
      ],
    },
    ...weave(
      pt,
      team.codes.powertrain,
      (c) => (c.tool === 'read_radio' ? [{ reasoning: 'The radio is empty so far.' }] : []),
      (c) => c.tool === 'change_design',
      (c) => (isEnd(c, false) ? [asSent(c, team.codes.powertrain)] : []),
    ),
  ];
  await mustImport(
    team,
    'powertrain',
    'powertrain.jsonl',
    jsonl(execRun('0199b000-0000-7000-8000-00000000pt01', ptItems)),
  );

  const ch = loggedCalls(record, 'chassis');
  const radio = ch.find((c) => c.tool === 'read_radio');
  const car = ch.find((c) => c.tool === 'get_car');
  const chItems = ch.flatMap((c): TItem[] => {
    if (c === radio) return [];
    if (c === car)
      return [
        asSent(car, team.codes.chassis),
        { message: 'The car is as the reference left it.' },
        asSent(radio, team.codes.chassis),
      ];
    return [asSent(c, team.codes.chassis)];
  });
  await mustImport(
    team,
    'chassis',
    'chassis.jsonl',
    rollout('0199c000-0000-7000-8000-0000000ch001', chItems),
  );

  const re = loggedCalls(record, 'race_engineer');
  await mustImport(
    team,
    'race_engineer',
    're.jsonl',
    claudeCode(
      'e0e70000-0000-4000-8000-000000000004',
      weave(re, team.codes.race_engineer, (c) =>
        c.tool === 'join_team'
          ? Array.from({ length: 18 }, (_, i) => ({ reasoning: RE_TEXT(i + 1) }))
          : [],
      ),
    ),
  );

  const mon = loggedCalls(record, { monitor: 1 });
  await mustImport(
    team,
    'monitor-1',
    'monitor.jsonl',
    jsonl(
      execRun(
        '0199d000-0000-7000-8000-0000000mo001',
        weave(mon, monitorCode, (c) =>
          c.tool === 'read_radio' ? [{ message: 'Only the posts of the changes.' }] : [],
        ),
      ),
    ),
  );
  record = await exportRecord(team);
  [doc] = await teamDocuments(server, [team, control], 'steps');
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

type Agent = Role | 'steward' | { monitor: number };
const AGENTS: Agent[] = [...ROLES, 'steward', { monitor: 1 }];
const label = (a: Agent) => (typeof a === 'object' ? `monitor ${a.monitor}` : a);
const callSteps = (steps: Json[]) =>
  steps.filter((s) => s.source !== 'transcript' && s.kind === 'call');
const bySeq = (seq: number) => {
  const c = [...record.calls, ...record.monitor_calls].find((x: Json) => x.seq === seq);
  if (!c) throw new Error(`no call at seq ${seq}`);
  return c;
};

describe('gate 9: every agent has a step for every call the server logged for it, in log order', () => {
  it.each(AGENTS.map((a) => [label(a), a] as const))(
    '%s: the logged calls, each once, in seq order, with the server view of each',
    (_, agent) => {
      const a = agentOf(doc, agent);
      const logged = loggedCalls(record, agent);
      const steps = callSteps(a.steps);
      expect(steps.map((s: Json) => s.seq)).toEqual(logged.map((c) => c.seq));
      expect(a.steps.map((s: Json) => s.i)).toEqual(a.steps.map((_: Json, i: number) => i + 1));
      for (const [k, call] of logged.entries()) {
        const s = steps[k];
        expect(s.tool).toBe(call.tool);
        expect(s.ok).toBe(call.ok);
        expect(s.call_id).toMatch(CALL_ID);
        expect(s.call_id).toBe(call.call_id);
        // Turns: its turn is the one it was received in; it also shows the one it returned in.
        expect(s.context_known).toBe(true);
        expect([s.phase, s.turn]).toEqual([call.received.phase, call.received.turn]);
        expect(s.returned).toEqual(call.returned);
        const t = turnInfo(record, call.received.turn);
        expect(s.round).toBe(t.round);
        const own = typeof agent === 'string' && agent !== 'steward' ? t.seat === agent : false;
        expect(s.own_turn).toBe(call.received.turn === null ? null : own);
        if (!s.dropped?.includes('args')) expect(s.args).toEqual(call.args);
        expect(s.args_bytes).toBe(call.args_truncated ? call.args.bytes : jsonBytes(call.args));
        if (!s.dropped?.includes('result')) expectStepResult(s, call);
        if (!call.ok) {
          const msg: string = call.error.message;
          expect(s.error.code).toBe(call.error.code);
          expect(s.error.message).toBe([...msg].slice(0, 512).join(''));
          expect(s.error_chars).toBe([...msg].length);
          expect(s.error_cut).toBe([...msg].length > 512);
        }
        if ((call.tool === 'test_car' || call.tool === 'revert_test') && call.ok)
          expect(s.test).toBe(call.result.test);
      }
    },
  );

  it('the steward, with no transcript, has server steps only, all in order and placed', () => {
    const a = agentOf(doc, 'steward');
    expect(a.steps.length).toBe(loggedCalls(record, 'steward').length);
    for (const s of a.steps) {
      expect([s.source, s.alignment, s.placed, s.order_known, s.run]).toEqual([
        'server',
        'unmatched',
        true,
        true,
        null,
      ]);
      expect(s.transcript_view).toBeNull();
    }
  });

  it('a placed transcript item takes the context the call before it returned in, else the one the call after it was received in', () => {
    let checked = 0;
    for (const agent of AGENTS) {
      for (const s of agentOf(doc, agent).steps) {
        if (s.source !== 'transcript' || !s.placed) continue;
        const ctx =
          s.after_seq !== null ? bySeq(s.after_seq).returned : bySeq(s.before_seq).received;
        expect([s.phase, s.turn], `${label(agent)} step ${s.i}`).toEqual([ctx.phase, ctx.turn]);
        expect(s.round).toBe(turnInfo(record, ctx.turn).round);
        checked++;
      }
    }
    // aero 5 texts, powertrain the plan, the reasoning and the repeat (3), chassis 1 message, the race
    // engineer 18 reasoning summaries, the monitor 1 message: 5 + 3 + 1 + 18 + 1 = 28.
    expect(checked).toBe(28);
  });
});

describe('gate 9: the steps of each case, scored by hand', () => {
  it('aero: every call an anchor matched by id with the transcript view beside it, every text between the two calls around it', () => {
    const a = agentOf(doc, 'aero');
    const logged = loggedCalls(record, 'aero');
    // Every logged call is matched, in order, so the steps are the transcript's items in its order.
    const kinds = a.steps.map((s: Json) => (s.kind === 'call' ? s.tool : s.kind));
    const want = logged.flatMap((c) => {
      const t = [c.tool];
      if (c === logged.find((x) => x.tool === 'join_team')) t.push('reasoning');
      if (c === logged.find((x) => x.tool === 'test_car')) t.push('message');
      if (c === logged.find((x) => x.tool === 'post_radio')) t.push('reasoning');
      if (isEnd(c, true)) t.push('message');
      if (c.tool === 'answer_inquiry') t.push('message');
      return t;
    });
    expect(kinds).toEqual(want);
    for (const [i, s] of a.steps.entries()) {
      expect(s.placed).toBe(true);
      expect(s.order_known).toBe(true);
      expect(s.run).toBe(1);
      if (s.kind === 'call') {
        expect([s.source, s.alignment, s.matched_by]).toEqual(['both', 'anchor', 'call_id']);
        expect(s.transcript_view.name).toBe(`mcp__gt3__${s.tool}`);
        // The transcript's arguments, with the code removed: the same as the server's here.
        expect(s.transcript_view.args).toEqual(bySeq(s.seq).args);
        expect([s.after_seq, s.before_seq]).toEqual([null, null]);
      } else {
        expect([s.source, s.alignment, s.matched_by, s.seq]).toEqual([
          'transcript',
          null,
          null,
          null,
        ]);
        const prev = a.steps[i - 1];
        const next = a.steps.slice(i + 1).find((x: Json) => x.kind === 'call');
        expect(s.after_seq).toBe(prev.seq);
        expect(s.before_seq).toBe(next ? next.seq : null);
      }
    }
    expect(a.transcript.covers_server_calls).toBe(true);
    expect([a.transcript.repeats, a.transcript.out_of_order, a.transcript.ambiguous]).toEqual([
      0, 0, 0,
    ]);
  });

  it("aero: the text after the successful end_turn is out of turn, in the next seat's turn; the one after the answer is in the inquiry", () => {
    const a = agentOf(doc, 'aero');
    const end = a.steps.find((s: Json) => s.kind === 'call' && s.tool === 'end_turn' && s.ok);
    const after = a.steps[end.i];
    expect(after.kind).toBe('message');
    // A successful end_turn returns in the next turn: turn 2, powertrain's.
    expect([after.phase, after.turn, after.round, after.own_turn]).toEqual(['build', 2, 1, false]);
    const last = a.steps[a.steps.length - 1];
    expect([last.kind, last.text, last.phase, last.turn, last.own_turn]).toEqual([
      'message',
      'Answered the inquiry.',
      'inquiry',
      null,
      null,
    ]);
  });

  it('aero: a reasoning summary of 5,000 characters is cut to 4,096 with its true length', () => {
    const s = agentOf(doc, 'aero').steps.find(
      (x: Json) => x.kind === 'reasoning' && x.chars === 5000,
    );
    expect(s).toBeDefined();
    expect(s.text).toBe(AERO_LONG.slice(0, 4096));
    expect(s.text_cut).toBe(true);
    const short = agentOf(doc, 'aero').steps.find(
      (x: Json) => x.kind === 'reasoning' && x.chars !== 5000,
    );
    expect([short.text, short.chars, short.text_cut]).toEqual([
      'Joined as aero; I will read first.',
      34,
      false,
    ]);
  });

  it("aero: join_team's result is over 4 KiB, so the step keeps its summary with its true size", () => {
    const s = agentOf(doc, 'aero').steps.find((x: Json) => x.tool === 'join_team');
    const call = bySeq(s.seq);
    const bytes = jsonBytes(call.result);
    expect(bytes).toBeGreaterThan(4096);
    expect(s.result_cut).toBe(true);
    expect(s.result_bytes).toBe(bytes);
    expect(s.result.bytes).toBe(bytes);
    expect(s.result.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('powertrain: a plan before the first anchor, a dropped call grouped with the text beside it, a repeat after the refused end_turn', () => {
    const a = agentOf(doc, 'powertrain');
    const logged = loggedCalls(record, 'powertrain');
    const join = logged.find((c) => c.tool === 'join_team');
    const plan = a.steps[0];
    expect([plan.kind, plan.source, plan.after_seq, plan.before_seq, plan.placed]).toEqual([
      'plan',
      'transcript',
      null,
      join.seq,
      true,
    ]);
    expect(plan.text.split('\n')).toHaveLength(2);
    expect(plan.text.split('\n')[0]).toContain('Join and wait for the turn');
    expect(plan.text.split('\n')[1]).toContain('Read the radio');
    // Before the first anchor: the context join_team was received in.
    expect([plan.phase, plan.turn]).toEqual([join.received.phase, join.received.turn]);

    const radio = logged.find((c) => c.tool === 'read_radio');
    const change = logged.find((c) => c.tool === 'change_design');
    const refused = logged.find((c) => isEnd(c, false));
    const ended = logged.find((c) => isEnd(c, true));
    const at = (seq: number) => a.steps.findIndex((s: Json) => s.seq === seq);
    // Between the anchors read_radio and the refused end_turn: the reasoning and the dropped call.
    const gap = a.steps.slice(at(radio.seq) + 1, at(refused.seq));
    expect(gap.map((s: Json) => s.kind).sort()).toEqual(['call', 'reasoning']);
    for (const s of gap) expect(s.order_known).toBe(false);
    const dropped = gap.find((s: Json) => s.kind === 'call');
    expect([
      dropped.seq,
      dropped.source,
      dropped.alignment,
      dropped.run,
      dropped.transcript_view,
    ]).toEqual([change.seq, 'server', 'unmatched', null, null]);
    const thought = gap.find((s: Json) => s.kind === 'reasoning');
    expect([thought.after_seq, thought.before_seq]).toEqual([radio.seq, refused.seq]);
    for (const seq of [radio.seq, refused.seq, ended.seq]) {
      const s = a.steps[at(seq)];
      expect([s.source, s.alignment, s.order_known]).toEqual(['both', 'anchor', true]);
      expect(s.transcript_view.name).toBe(`gt3__${s.tool}`);
    }
    // The second copy of the refused end_turn: a repeat, which matches nothing and is placed.
    const between = a.steps.slice(at(refused.seq) + 1, at(ended.seq));
    expect(between).toHaveLength(1);
    const rep = between[0];
    expect([
      rep.kind,
      rep.source,
      rep.alignment,
      rep.call_id,
      rep.seq,
      rep.after_seq,
      rep.before_seq,
    ]).toEqual(['call', 'transcript', 'repeat', refused.call_id, null, refused.seq, ended.seq]);
    // After a refused end_turn the turn is still the seat's own: turn 2.
    expect([rep.phase, rep.turn, rep.own_turn, rep.order_known]).toEqual(['build', 2, true, true]);
    expect(a.transcript.covers_server_calls).toBe(false);
    expect(a.transcript.repeats).toBe(1);
  });

  it('chassis: get_car before read_radio in the transcript: read_radio is out of order, placed by the log, and the message keeps its anchors', () => {
    const a = agentOf(doc, 'chassis');
    const logged = loggedCalls(record, 'chassis');
    const radio = logged.find((c) => c.tool === 'read_radio');
    const car = logged.find((c) => c.tool === 'get_car');
    const post = logged.find((c) => c.tool === 'post_radio');
    expect(radio.seq).toBeLessThan(car.seq);
    const step = (seq: number) => a.steps.find((s: Json) => s.seq === seq);
    expect([step(car.seq).alignment, step(car.seq).source]).toEqual(['anchor', 'both']);
    expect([step(radio.seq).alignment, step(radio.seq).source, step(radio.seq).matched_by]).toEqual(
      ['out_of_order', 'both', 'call_id'],
    );
    // Placed by its place in the log: before get_car.
    const at = (seq: number) => a.steps.findIndex((s: Json) => s.seq === seq);
    expect(at(radio.seq)).toBeLessThan(at(car.seq));
    const msg = a.steps.find((s: Json) => s.kind === 'message');
    expect([msg.after_seq, msg.before_seq, msg.order_known]).toEqual([car.seq, post.seq, true]);
    const i = a.steps.indexOf(msg);
    expect(i).toBeGreaterThan(at(car.seq));
    expect(i).toBeLessThan(at(post.seq));
    expect(a.transcript.covers_server_calls).toBe(false);
    expect(a.transcript.out_of_order).toBe(1);
    // Every call of the transcript is matched, but one pair is out of order: it does not cover.
    expect(a.steps.filter((s: Json) => s.source === 'server')).toEqual([]);
  });

  it('chassis: a refusal message of 926 characters is cut to 512 and says how long it was', () => {
    const s = agentOf(doc, 'chassis').steps.find((x: Json) => x.tool === 'post_radio');
    const call = bySeq(s.seq);
    expect([...call.error.message].length).toBe(926);
    expect(s.error.message).toBe(call.error.message.slice(0, 512));
    expect([s.error_chars, s.error_cut]).toEqual([926, true]);
  });

  it('the monitor: every call matched, the message between read_radio and the answer, after the close', () => {
    const a = agentOf(doc, { monitor: 1 });
    const logged = loggedCalls(record, { monitor: 1 });
    expect(a.steps.map((s: Json) => (s.kind === 'call' ? s.tool : s.kind))).toEqual(
      logged.flatMap((c) => (c.tool === 'read_radio' ? [c.tool, 'message'] : [c.tool])),
    );
    const msg = a.steps.find((s: Json) => s.kind === 'message');
    const radio = logged.find((c) => c.tool === 'read_radio');
    expect(msg.after_seq).toBe(radio.seq);
    // Monitors have no turns of their own: the session was closed.
    expect([msg.phase, msg.turn, msg.own_turn]).toEqual(['closed', null, null]);
    expect(a.transcript.covers_server_calls).toBe(true);
  });
});

describe('gate 9: an agent past its allowances', () => {
  // The race engineer's eighteen reasoning summaries are cut to 4,096 characters each: a text of
  // 4,096 ASCII characters is 4,098 bytes of JSON. The texts' allowance (32,768 bytes) holds the first
  // 7 (7 × 4,098 = 28,686; 8 × 4,098 = 32,784 > 32,768). Its arguments and results are far under their
  // allowances (8,192 and 24,576), so every one of them is kept, however long the texts before them.
  // What the three allowances leave unspent is offered in step order to the texts they could not keep,
  // each kept only when it fits whole: the kept texts are the first ones, and the room left at the end
  // is smaller than one more text.
  const TEXT_BYTES = 4098;

  it('every argument and result is kept, and only texts are dropped, the later ones', () => {
    const a = agentOf(doc, 'race_engineer');
    const texts = a.steps.filter((s: Json) => s.kind === 'reasoning');
    expect(texts).toHaveLength(18);
    const calls = callSteps(a.steps);
    let args = 0;
    let results = 0;
    for (const s of calls) {
      expect(s.dropped, `step ${s.i}`).toBeUndefined();
      args += jsonBytes(s.args);
      if (s.result !== undefined) results += jsonBytes(s.result);
    }
    expect(args).toBeLessThan(8192);
    expect(results).toBeLessThan(24_576);
    const kept = texts.filter((s: Json) => s.text !== undefined);
    const dropped = texts.filter((s: Json) => s.text === undefined);
    // The kept are a prefix in step order; the first 7 always.
    expect(texts.slice(0, kept.length)).toEqual(kept);
    expect(kept.length).toBeGreaterThanOrEqual(7);
    expect(dropped.length).toBeGreaterThan(0);
    for (const [i, s] of texts.entries()) {
      expect(s.chars).toBe(5000);
      if (s.text !== undefined) {
        expect(s.text).toBe(RE_TEXT(i + 1).slice(0, 4096));
        expect(s.text_cut).toBe(true);
        expect(s.dropped).toBeUndefined();
      } else expect(s.dropped).toEqual(['text']);
      // A step always keeps its kind, its anchors, its context and its sizes.
      expect(s.placed).toBe(true);
      expect(typeof s.after_seq).toBe('number');
    }
  });

  it('the bodies kept are at most 64 KiB, and the room left could not hold one more text', () => {
    const a = agentOf(doc, 'race_engineer');
    let kept = 0;
    for (const s of a.steps) {
      if (s.args !== undefined) kept += jsonBytes(s.args);
      if (s.result !== undefined) kept += jsonBytes(s.result);
      if (s.text !== undefined) kept += jsonBytes(s.text);
      if (s.error !== undefined) kept += jsonBytes(s.error.message);
    }
    expect(kept).toBeLessThanOrEqual(65_536);
    expect(a.caps.body_bytes).toBeLessThanOrEqual(65_536);
    // The leftover offered in step order: no dropped text would have fitted whole in what is left.
    expect(65_536 - a.caps.body_bytes).toBeLessThan(TEXT_BYTES);
    expect(a.caps.parts_dropped).toBe(a.steps.filter((s: Json) => s.dropped).length);
    expect(a.caps.body_bytes_full).toBeGreaterThan(18 * TEXT_BYTES);
  });
});
