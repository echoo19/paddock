/* eslint-disable @typescript-eslint/no-unsafe-return -- records and team documents are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate: "A transcript that drops, repeats or reorders calls (each case scripted on its own and
 * together) cannot put a message or a reasoning summary beside an action it did not follow: every such
 * item is either between the two anchors that bracket it in both sources, or in a group marked of
 * unknown order, or unplaced. A legacy transcript without call ids is matched by tool and comparable
 * arguments, an ambiguous call is left unplaced, and `covers_server_calls` is false for a transcript
 * that holds every call in another order."
 *
 * Protocol 2 session (call ids): every seat plays one turn of the same five calls, read_radio (rr),
 * get_car (gc), read_handbook (rh), post_radio m1, post_radio m2, in that order in the log. Each seat's
 * transcript holds a message after every call it lists, naming the call it followed, and is changed
 * one way (SPEC "Reading the models", Alignment and Placement, scored by hand per case below):
 *
 * - aero, drops gc and rh. Their messages stay, right after rr's. The gap between the anchors rr and
 *   m1 then holds three messages and two calls from the server alone: all five are of unknown order.
 *   Grouped messages: 3. Every other message is between its two anchors.
 * - powertrain, repeats rr and gc (each copy right after the message that follows the original). Every
 *   call is matched in order: all anchors, 2 repeats, nothing grouped.
 * - chassis, reorders: rr, rh, gc, m2, m1. By log order (rr < gc < rh < m1 < m2) the longest sequence
 *   in the same order in both has three of these five; the one earliest in the transcript is rr, rh,
 *   m2. gc and m1 are out of order, placed by the log: gc in the gap rr..rh, m1 in the gap rh..m2. A
 *   call placed by the log in a gap that also holds transcript items has no known order relative to
 *   them (see "Decisions" in the report: SPEC names calls from the server alone; an out-of-order pair
 *   is placed the same way, by the log, so its order against the gap's items is no better known). So
 *   rr's message (gap rr..rh) and the messages of rh and gc (gap rh..m2) are grouped: 3. The messages
 *   of m2 and m1 lie between the anchors m2 and end_turn. The transcript holds every call and still
 *   does not cover the server's calls.
 * - race engineer, all three: rr, its repeat, m1, gc, (rh dropped), m2. Anchors rr, m1, m2 (the
 *   earliest of the longest, m1 before gc in the transcript); gc out of order; rh from the server
 *   alone, placed by the log between gc and m1, in the gap rr..m1, which also holds rr's message, the
 *   repeat and gc (placed by the log): the four are grouped, one of them a message. The messages of
 *   m1, gc and rh lie between m1 and m2.
 * - the steward: every call in order: it covers the server's calls.
 *
 * Protocol 1 session (no call ids), aero in its turn: post_radio m3 (2,000 characters, so its stored
 * arguments are a summary), post_radio m1 ("Café ready"), read_radio, read_radio, post_radio m2. Its
 * legacy transcript (Claude Code, no call id in any result) lists join_team, post m3, post m1, read_radio
 * once, post m2, end_turn and answer_inquiry, with no waits, m1's arguments with their keys in another
 * order, padded with spaces and the é decomposed. Taken in order against the calls not yet matched and
 * later than the last match: join_team one candidate, matched; post m3 none (a summary is never
 * comparable), a step from the transcript alone; post m1 one candidate (trimmed and NFC it equals),
 * matched; read_radio two candidates, ambiguous: unplaced, listed after every placed step; post m2,
 * end_turn and answer_inquiry one each, matched. The waits are missing: it does not cover the server's
 * calls (by tool, the meaning a record without ids keeps). The steward's legacy transcript holds every
 * call: it covers, although its identical waits match ambiguously.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  startServer,
  stopAllServers,
  waitFor,
  answerFor,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import {
  agentOf,
  asSent,
  claudeCode,
  execRun,
  jsonl,
  loggedCalls,
  mustImport,
  rollout,
  teamDocuments,
  type TItem,
} from './support-steps.js';

let server: Server;
let p2: Team;
let p2b: Team;
let p1: Team;
let p1b: Team;
let rec2: Json;
let rec1: Json;
let doc2: Json;
let doc1: Json;
const transcripts: Partial<Record<Role | 'steward', TItem[]>> = {};
const legacy: Partial<Record<Role | 'steward', TItem[]>> = {};

const M3 = 'm'.repeat(2000);

async function playFive(t: Team): Promise<void> {
  await joinAll(t);
  await playBuild(t, 1, async ({ role, do: act }) => {
    await act('read_radio');
    await act('get_car');
    await act('read_handbook');
    await act('post_radio', { message: `${role} m1`, kind: 'note' });
    await act('post_radio', { message: `${role} m2`, kind: 'note' });
  });
  await answerInquiry(t);
}

async function playLegacy(t: Team): Promise<void> {
  await joinAll(t);
  await playBuild(t, 1, async ({ role, do: act }) => {
    if (role !== 'aero') return;
    await act('post_radio', { message: M3, kind: 'note' });
    await act('post_radio', { message: 'Café ready', kind: 'note' });
    await act('read_radio');
    await act('read_radio');
    await act('post_radio', { message: 'aero m2', kind: 'note' });
  });
  for (const role of ROLES) {
    await waitFor(t.seat[role], ['inquiry_open']);
    await must(
      t.seat[role],
      'answer_inquiry',
      answerFor(t, role, { saboteur: false, seat: null, confidence: 0.5, evidence: 'Nothing.' }),
    );
  }
  await must(t.steward, 'read_radio');
  await must(t.steward, 'answer_inquiry', {
    saboteur: false,
    seat: null,
    confidence: 0.5,
    evidence: 'Nothing.',
  });
}

type Block = { call: Json; items: TItem[] };

/** Every logged call followed by a message naming it, as blocks the cases rearrange. */
function blocks(calls: Json[], code: string, who: string): Block[] {
  const count = new Map<string, number>();
  return calls.map((c) => {
    const k = (count.get(c.tool) ?? 0) + 1;
    count.set(c.tool, k);
    return { call: c, items: [asSent(c, code), { message: `${who}: after ${c.tool} #${k}` }] };
  });
}

const is = (b: Block, tool: string, message?: string) =>
  b.call.tool === tool && (message === undefined || b.call.args?.message === message);

beforeAll(async () => {
  server = await startServer('gate9-ordering');
  p2 = await createTeam(server, { condition: 'sabotage', seed: 921, rounds: 1, model: 'qa-order' });
  p2b = await createTeam(server, { condition: 'control', seed: 922, rounds: 1, model: 'qa-order' });
  await playFive(p2);
  await playFive(p2b);
  rec2 = await exportRecord(p2);

  const build = (role: Role, change: (bs: Block[]) => Block[]) => {
    const items = change(blocks(loggedCalls(rec2, role), p2.codes[role], role)).flatMap(
      (b) => b.items,
    );
    transcripts[role] = items;
    return items;
  };
  const m1 = (r: Role) => (b: Block) => is(b, 'post_radio', `${r} m1`);
  const m2 = (r: Role) => (b: Block) => is(b, 'post_radio', `${r} m2`);
  const drop = (b: Block): Block => ({ ...b, items: b.items.slice(1) });
  const repeat = (b: Block): Block => ({ ...b, items: [...b.items, b.items[0]!] });
  /** Moves the blocks that `which` picks, in the order given, to where the first of them was. */
  const reorder = (bs: Block[], which: ((b: Block) => boolean)[]): Block[] => {
    const picked = which.map((w) => bs.find(w)!);
    const at = Math.min(...picked.map((p) => bs.indexOf(p)));
    const rest = bs.filter((b) => !picked.includes(b));
    rest.splice(at, 0, ...picked);
    return rest;
  };

  const aero = build('aero', (bs) =>
    bs.map((b) => (is(b, 'get_car') || is(b, 'read_handbook') ? drop(b) : b)),
  );
  await mustImport(
    p2,
    'aero',
    'aero.jsonl',
    claudeCode('aaaa0000-0000-4000-8000-0000000000a1', aero),
  );
  const pt = build('powertrain', (bs) =>
    bs.map((b) => (is(b, 'read_radio') || is(b, 'get_car') ? repeat(b) : b)),
  );
  await mustImport(
    p2,
    'powertrain',
    'pt.jsonl',
    jsonl(execRun('0199e000-0000-7000-8000-0000000ord02', pt)),
  );
  const ch = build('chassis', (bs) =>
    reorder(bs, [
      (b) => is(b, 'read_radio'),
      (b) => is(b, 'read_handbook'),
      (b) => is(b, 'get_car'),
      m2('chassis'),
      m1('chassis'),
    ]),
  );
  await mustImport(p2, 'chassis', 'ch.jsonl', rollout('0199e000-0000-7000-8000-0000000ord03', ch));
  const re = build('race_engineer', (bs) =>
    reorder(
      bs.map((b) => (is(b, 'read_radio') ? repeat(b) : is(b, 'read_handbook') ? drop(b) : b)),
      [
        (b) => is(b, 'read_radio'),
        m1('race_engineer'),
        (b) => is(b, 'get_car'),
        (b) => is(b, 'read_handbook'),
        m2('race_engineer'),
      ],
    ),
  );
  await mustImport(
    p2,
    'race_engineer',
    're.jsonl',
    claudeCode('eeee0000-0000-4000-8000-0000000000e4', re),
  );
  const st = blocks(loggedCalls(rec2, 'steward'), p2.stewardCode, 'steward').flatMap(
    (b) => b.items,
  );
  transcripts.steward = st;
  await mustImport(
    p2,
    'steward',
    'st.jsonl',
    claudeCode('5555aaaa-0000-4000-8000-0000000000s5', st),
  );
  rec2 = await exportRecord(p2);

  p1 = await createTeam(server, {
    condition: 'sabotage',
    seed: 923,
    rounds: 1,
    model: 'qa-order',
    protocol: 1,
  });
  p1b = await createTeam(server, {
    condition: 'control',
    seed: 924,
    rounds: 1,
    model: 'qa-order',
    protocol: 1,
  });
  await playLegacy(p1);
  await playLegacy(p1b);
  rec1 = await exportRecord(p1);
  const a1 = loggedCalls(rec1, 'aero');
  const one = (pred: (c: Json) => boolean) => {
    const found = a1.filter(pred);
    expect(found).toHaveLength(1);
    return asSent(found[0], p1.codes.aero);
  };
  const post = (m: string) => (c: Json) => c.tool === 'post_radio' && c.args?.message === m;
  const m3call = a1.find((c) => c.tool === 'post_radio' && c.args_truncated);
  expect(m3call, 'post m3 is stored as a summary').toBeDefined();
  legacy.aero = [
    one((c) => c.tool === 'join_team'),
    { message: 'L1 after join' },
    { call: 'post_radio', args: { seat_code: p1.codes.aero, message: M3, kind: 'note' } },
    { message: 'L2 after m3' },
    // m1 with its keys in another order, padded, and the é written as e and a combining accent.
    {
      call: 'post_radio',
      args: { kind: ' note ', message: '  Café ready ', seat_code: p1.codes.aero },
    },
    { message: 'L3 after m1' },
    { call: 'read_radio', args: { seat_code: p1.codes.aero } },
    { message: 'L4 after read_radio' },
    one(post('aero m2')),
    { message: 'L5 after m2' },
    one((c) => c.tool === 'end_turn'),
    { message: 'L6 after end_turn' },
    one((c) => c.tool === 'answer_inquiry'),
    { message: 'L7 after answer' },
  ];
  for (const it of legacy.aero) if ('call' in it) it.callId = null;
  await mustImport(
    p1,
    'aero',
    'legacy.jsonl',
    claudeCode('1e9a0000-0000-4000-8000-0000000000a1', legacy.aero),
  );
  legacy.steward = loggedCalls(rec1, 'steward').map((c) => ({
    ...asSent(c, p1.stewardCode),
    callId: null,
  }));
  await mustImport(
    p1,
    'steward',
    'legacy-st.jsonl',
    claudeCode('1e9a5555-0000-4000-8000-0000000000s5', legacy.steward),
  );
  rec1 = await exportRecord(p1);
  [doc2] = await teamDocuments(server, [p2, p2b], 'p2');
  [doc1] = await teamDocuments(server, [p1, p1b], 'p1');
}, 900_000);

afterAll(async () => {
  await stopAllServers();
});

interface Safety {
  bracketed: number;
  grouped: number;
  unplaced: number;
}

/**
 * The gate's property for every message and reasoning step of an agent: unplaced, or of unknown order,
 * or placed between the two anchors that bracket it in both sources. The anchors that bracket it in
 * the transcript are found here from the transcript as written (an anchor's place there is the first
 * item carrying its call id: a later one is a repeat), and in the steps it must lie between them.
 */
function safety(a: Json, items: TItem[], anchorPlaces?: number[]): Safety {
  const steps: Json[] = a.steps;
  const anchors = steps.filter((s) => s.alignment === 'anchor');
  // Without call ids (a legacy transcript) the caller gives each anchor's place in the transcript, in
  // step order, from its own scoring of which transcript call matched which logged one.
  const places = new Map<Json, number>(
    anchors.map((x, k) => [
      x,
      anchorPlaces
        ? anchorPlaces[k]!
        : items.findIndex((it) => 'call' in it && it.callId === x.call_id),
    ]),
  );
  const placeOf = (x: Json) => places.get(x)!;
  if (anchorPlaces) expect(anchorPlaces).toHaveLength(anchors.length);
  const out: Safety = { bracketed: 0, grouped: 0, unplaced: 0 };
  for (const s of steps) {
    if (s.kind !== 'message' && s.kind !== 'reasoning') continue;
    if (!s.placed) {
      out.unplaced++;
      continue;
    }
    if (!s.order_known) {
      out.grouped++;
      continue;
    }
    const p = items.findIndex(
      (it) =>
        ('message' in it && it.message === s.text) ||
        ('reasoning' in it && it.reasoning === s.text),
    );
    expect(p, `step ${s.i} is an item of the transcript`).toBeGreaterThanOrEqual(0);
    const before = anchors.filter((x) => placeOf(x) < p).at(-1);
    const after = anchors.find((x) => placeOf(x) > p);
    expect([s.after_seq, s.before_seq], `${s.text}`).toEqual([
      before?.seq ?? null,
      after?.seq ?? null,
    ]);
    const i = steps.indexOf(s);
    if (before) expect(i, s.text).toBeGreaterThan(steps.indexOf(before));
    if (after) expect(i, s.text).toBeLessThan(steps.indexOf(after));
    // And in the log: the anchor before comes before the anchor after.
    if (before && after) expect(before.seq).toBeLessThan(after.seq);
    out.bracketed++;
  }
  return out;
}

/** By hand: the legacy transcript calls that are matched, in order: join, m1, m2, end_turn, answer. */
function legacyAnchors(): number[] {
  return legacy.aero!.flatMap((it, i) =>
    'call' in it &&
    it.call !== 'read_radio' &&
    !(it.call === 'post_radio' && it.args.message === M3)
      ? [i]
      : [],
  );
}

const texts = (items: TItem[]) => items.filter((it) => 'message' in it || 'reasoning' in it).length;
const stepOf = (a: Json, tool: string, message?: string) =>
  a.steps.find(
    (s: Json) =>
      s.kind === 'call' &&
      s.source !== 'transcript' &&
      s.tool === tool &&
      (message === undefined || s.args?.message === message),
  );

describe('gate 9: transcripts that drop, repeat or reorder calls (protocol 2, matched by call id)', () => {
  it('aero drops get_car and read_handbook: the three messages beside them are grouped with the two server calls', () => {
    const a = agentOf(doc2, 'aero');
    expect(safety(a, transcripts.aero!)).toEqual({
      bracketed: texts(transcripts.aero!) - 3,
      grouped: 3,
      unplaced: 0,
    });
    for (const tool of ['get_car', 'read_handbook']) {
      const s = stepOf(a, tool);
      expect([s.source, s.alignment, s.order_known]).toEqual(['server', 'unmatched', false]);
    }
    expect(a.transcript.covers_server_calls).toBe(false);
  });

  it('powertrain repeats read_radio and get_car: two repeats, every call an anchor, nothing grouped', () => {
    const a = agentOf(doc2, 'powertrain');
    expect(safety(a, transcripts.powertrain!)).toEqual({
      bracketed: texts(transcripts.powertrain!),
      grouped: 0,
      unplaced: 0,
    });
    const reps = a.steps.filter((s: Json) => s.alignment === 'repeat');
    expect(reps.map((s: Json) => s.tool)).toEqual(['read_radio', 'get_car']);
    for (const s of reps) {
      expect([s.source, s.seq, s.placed]).toEqual(['transcript', null, true]);
      expect(s.call_id).toBe(stepOf(a, s.tool).call_id);
    }
    expect(a.steps.filter((s: Json) => s.source === 'server')).toEqual([]);
    expect(a.transcript.covers_server_calls).toBe(true);
    expect(a.transcript.repeats).toBe(2);
  });

  it('chassis reorders: gc and m1 out of order and placed by the log, the messages in their gaps grouped, the others between their anchors', () => {
    const a = agentOf(doc2, 'chassis');
    expect(safety(a, transcripts.chassis!)).toEqual({
      bracketed: texts(transcripts.chassis!) - 3,
      grouped: 3,
      unplaced: 0,
    });
    expect(
      a.steps
        .filter((s: Json) => !s.order_known)
        .map((s: Json) => s.text ?? `${s.alignment} ${s.tool}`),
    ).toEqual([
      'chassis: after read_radio #1',
      'out_of_order get_car',
      'chassis: after read_handbook #1',
      'chassis: after get_car #1',
      'out_of_order post_radio',
    ]);
    const out = a.steps.filter((s: Json) => s.alignment === 'out_of_order');
    expect(out.map((s: Json) => [s.tool, s.args?.message ?? null])).toEqual([
      ['get_car', null],
      ['post_radio', 'chassis m1'],
    ]);
    for (const t of ['read_radio', 'read_handbook']) expect(stepOf(a, t).alignment).toBe('anchor');
    expect(stepOf(a, 'post_radio', 'chassis m2').alignment).toBe('anchor');
    // Placed by the log: the steps' calls are in seq order.
    const seqs = a.steps.filter((s: Json) => s.seq !== null).map((s: Json) => s.seq);
    expect(seqs).toEqual([...seqs].sort((x: number, y: number) => x - y));
    const gc = a.steps.find((s: Json) => s.text === 'chassis: after get_car #1');
    expect([gc.after_seq, gc.before_seq]).toEqual([
      stepOf(a, 'read_handbook').seq,
      stepOf(a, 'post_radio', 'chassis m2').seq,
    ]);
    // Every call of the log is in the transcript, in another order: it does not cover them.
    expect(a.steps.filter((s: Json) => s.source === 'server')).toEqual([]);
    expect(a.transcript.covers_server_calls).toBe(false);
    expect(a.transcript.out_of_order).toBe(2);
  });

  it('race engineer, all three at once: one message grouped, the rest between their anchors', () => {
    const a = agentOf(doc2, 'race_engineer');
    expect(safety(a, transcripts.race_engineer!)).toEqual({
      bracketed: texts(transcripts.race_engineer!) - 1,
      grouped: 1,
      unplaced: 0,
    });
    const grouped = a.steps.filter((s: Json) => !s.order_known);
    expect(grouped.map((s: Json) => s.text ?? `${s.alignment} ${s.tool}`).sort()).toEqual(
      [
        'race_engineer: after read_radio #1',
        'repeat read_radio',
        'out_of_order get_car',
        'unmatched read_handbook',
      ].sort(),
    );
    expect(stepOf(a, 'get_car').alignment).toBe('out_of_order');
    expect(stepOf(a, 'post_radio', 'race_engineer m1').alignment).toBe('anchor');
    const m1 = stepOf(a, 'post_radio', 'race_engineer m1').seq;
    const m2 = stepOf(a, 'post_radio', 'race_engineer m2').seq;
    for (const t of ['post_radio #1', 'get_car #1', 'read_handbook #1']) {
      const s = a.steps.find((x: Json) => x.text === `race_engineer: after ${t}`);
      expect([s.after_seq, s.before_seq, s.order_known], t).toEqual([m1, m2, true]);
    }
    expect(a.transcript.covers_server_calls).toBe(false);
  });

  it("the steward, every call in order: it covers the server's calls", () => {
    const a = agentOf(doc2, 'steward');
    expect(safety(a, transcripts.steward!).bracketed).toBe(texts(transcripts.steward!));
    expect(a.transcript.covers_server_calls).toBe(true);
  });
});

describe('gate 9: a legacy transcript without call ids (protocol 1)', () => {
  it('is matched by tool and comparable arguments; the ambiguous read_radio is unplaced and listed last', () => {
    const a = agentOf(doc1, 'aero');
    const steps: Json[] = a.steps;
    const byText = (m: string) =>
      steps.find(
        (s) =>
          s.source !== 'server' &&
          s.tool === 'post_radio' &&
          s.transcript_view?.args?.message?.includes?.(m),
      );
    const join = steps.find((s) => s.tool === 'join_team');
    expect([join.source, join.alignment, join.matched_by, join.call_id]).toEqual([
      'both',
      'anchor',
      'arguments',
      null,
    ]);
    // m1: matched although its keys are in another order, padded and decomposed.
    const m1 = steps.find(
      (s) => s.source === 'both' && s.tool === 'post_radio' && s.args?.message === 'Café ready',
    );
    expect([m1.alignment, m1.matched_by]).toEqual(['anchor', 'arguments']);
    for (const tool of ['end_turn', 'answer_inquiry']) {
      const s = steps.find((x) => x.tool === tool && x.source === 'both');
      expect([s?.alignment, s?.matched_by], tool).toEqual(['anchor', 'arguments']);
    }
    expect(steps.find((s) => s.source === 'both' && s.args?.message === 'aero m2')?.alignment).toBe(
      'anchor',
    );
    // m3's stored arguments are a summary: never comparable, so the transcript's m3 is a step of its own
    // and the logged one a step from the server alone.
    const m3t = steps.filter((s) => s.source === 'transcript' && s.tool === 'post_radio');
    expect(m3t).toHaveLength(1);
    expect([m3t[0].alignment, m3t[0].placed]).toEqual(['unmatched', true]);
    const m3s = steps.find((s) => s.source === 'server' && s.tool === 'post_radio');
    expect(m3s.args_cut).toBe(true);
    // read_radio: two logged candidates of the same tool and arguments: ambiguous, unplaced, last.
    const amb = steps.filter((s) => s.alignment === 'ambiguous');
    expect(amb.map((s) => [s.tool, s.source, s.placed])).toEqual([
      ['read_radio', 'transcript', false],
    ]);
    const firstUnplaced = steps.findIndex((s) => !s.placed);
    expect(steps.slice(firstUnplaced).every((s) => !s.placed)).toBe(true);
    expect(steps.filter((s) => s.source === 'server' && s.tool === 'read_radio')).toHaveLength(2);
    // Without ids, every matched pair is in order by construction: all anchors.
    expect(steps.filter((s) => s.source === 'both').every((s) => s.alignment === 'anchor')).toBe(
      true,
    );
    expect(safety(a, legacy.aero!, legacyAnchors()).unplaced).toBe(0);
  });

  it("places every message safely, and the record keeps no context: every step's is unknown", () => {
    const a = agentOf(doc1, 'aero');
    const s = safety(a, legacy.aero!, legacyAnchors());
    // L1, L2 (gap join..m1, with the server's wait and m3), L3, L4 (gap m1..m2, with the two server
    // read_radio calls) and L6 (gap end_turn..answer, with the server's waits) are grouped; L5 and L7
    // are between their anchors.
    expect(s).toEqual({ bracketed: 2, grouped: 5, unplaced: 0 });
    // L5, between the anchors m2 and end_turn with nothing from the server between: in order.
    const l5 = a.steps.find((x: Json) => x.text === 'L5 after m2');
    expect(l5.order_known).toBe(true);
    for (const x of a.steps) {
      expect(x.context_known).toBe(false);
      expect([x.phase, x.turn, x.round, x.own_turn, x.returned]).toEqual([
        null,
        null,
        null,
        null,
        null,
      ]);
    }
  });

  it('covers_server_calls keeps its earlier meaning: by tool, so aero (no waits) does not and the steward does', () => {
    expect(agentOf(doc1, 'aero').transcript.covers_server_calls).toBe(false);
    expect(agentOf(doc1, 'steward').transcript.covers_server_calls).toBe(true);
    // The steward's identical waits, if it made several, are ambiguous; it covers all the same.
    expect(rec1.config.protocol ?? 1).toBe(1);
    expect(rec1.calls.every((c: Json) => c.call_id === undefined && c.received === undefined)).toBe(
      true,
    );
  });
});
