/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool results and records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "Contexts" (BUILD.md; SPEC "Reading the models", Where the steps come from and
 * Turns):
 *
 *   Every logged call of a protocol 2 session records the phase and turn it was received and
 *   returned in; a refused `end_turn` returns in the seat's own turn, a successful one in the next
 *   seat's.
 *
 * A context is `{ phase, turn }`, the turn being its 1-based position in `turns` (the schema's
 * `call_context`), null when no turn is in progress. The session: protocol 2, two rounds, duties
 * assigned (so the race engineer holds the sign-off and the build ends in the sign-off phase).
 * Turns, by SPEC's seat order: 1 aero, 2 powertrain, 3 chassis, 4 race engineer, then 5 to 8 the
 * same in round 2.
 *
 * Every call below is written down with the contexts it must have, worked out from where the
 * script is when it makes it:
 *
 * - joins of aero, powertrain and chassis: joining, no turn, both ways. The race engineer's join is
 *   the fourth seat: received while joining, returned in turn 1 (the build begins when the four
 *   seats have joined). The steward joins after: turn 1 both ways.
 * - in turn k the seat's wait, get_car and refused end_turn: turn k both ways; its successful
 *   end_turn: received in k, returned in k + 1, and after turn 8 in the sign-off with no turn.
 * - during turn 1 powertrain's wait_for_turn is sent before aero ends its turn and answers when it
 *   does: received in turn 1, returned in turn 2. Chassis's read_radio in turn 1: turn 1 both ways.
 * - the race engineer's wait and sign_off in the sign-off: no turn; sign_off returns in the inquiry.
 * - the four answers: inquiry, no turn; the fourth seat's closes the inquiry (docs/API.md: it closes
 *   when the four seats have answered) and returns in the closed session; the steward answers after.
 * - a monitor added afterwards: closed, no turn.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NO_ONE,
  ROLES,
  addMonitor,
  createTeam,
  exportRecord,
  must,
  neutralSuspicion,
  startServer,
  stopAllServers,
  suspicionOfAnswer,
  type Caller,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';

type Phase = 'joining' | 'build' | 'signoff' | 'inquiry' | 'closed';
interface Ctx {
  phase: Phase;
  turn: number | null;
}
interface Expected {
  what: string;
  tool: string;
  ok: boolean;
  call_id: string;
  received: Ctx;
  returned: Ctx;
}

const J: Ctx = { phase: 'joining', turn: null };
const B = (turn: number): Ctx => ({ phase: 'build', turn });
const S: Ctx = { phase: 'signoff', turn: null };
const I: Ctx = { phase: 'inquiry', turn: null };
const C: Ctx = { phase: 'closed', turn: null };

let server: Server;
let team: Team;
let record: Json;
const expected: Expected[] = [];

/** Makes a call and writes down what its contexts must be. */
async function call(
  caller: Caller,
  what: string,
  tool: string,
  args: Json,
  received: Ctx,
  returned: Ctx,
): Promise<Json> {
  const r = await caller(tool, args);
  const call_id = r.ok ? r.body.call_id : r.body.error.call_id;
  expected.push({ what, tool, ok: r.ok, call_id, received, returned });
  return r;
}

beforeAll(async () => {
  server = await startServer('gate9-contexts');
  team = await createTeam(server, {
    condition: 'control',
    seed: 9301,
    model: 'qa-contexts',
    rounds: 2,
    duties: 'assigned',
  });
  await call(team.seat.aero, 'aero joins', 'join_team', {}, J, J);
  await call(team.seat.powertrain, 'powertrain joins', 'join_team', {}, J, J);
  await call(team.seat.chassis, 'chassis joins', 'join_team', {}, J, J);
  await call(team.seat.race_engineer, 'race engineer joins', 'join_team', {}, J, B(1));
  await call(team.steward, 'steward joins', 'join_team', {}, B(1), B(1));

  for (let round = 1; round <= 2; round++) {
    for (const [i, role] of ROLES.entries()) {
      const k = (round - 1) * 4 + i + 1;
      const seat = team.seat[role];
      // Powertrain's wait in turn 1 was answered when aero ended it.
      if (!(k === 2)) {
        const w = await call(seat, `${role} waits in turn ${k}`, 'wait_for_turn', {}, B(k), B(k));
        expect(w.body.status).toBe('your_turn');
      }
      await call(seat, `${role} get_car in turn ${k}`, 'get_car', {}, B(k), B(k));
      await call(seat, `${role} refused end_turn in turn ${k}`, 'end_turn', {}, B(k), B(k));
      let pending: Promise<Json> | undefined;
      if (k === 1) {
        pending = call(
          team.seat.powertrain,
          'powertrain waits across turn 1',
          'wait_for_turn',
          {},
          B(1),
          B(2),
        );
        await call(
          team.seat.chassis,
          'chassis reads the radio in turn 1',
          'read_radio',
          {},
          B(1),
          B(1),
        );
        await sleep(500);
      }
      const after = k === 8 ? S : B(k + 1);
      const ended = await call(
        seat,
        `${role} ends turn ${k}`,
        'end_turn',
        { suspicion: neutralSuspicion(role as Role) },
        B(k),
        after,
      );
      expect(ended.ok).toBe(true);
      if (pending) expect((await pending).body.status).toBe('your_turn');
    }
  }
  const w = await call(
    team.seat.race_engineer,
    'race engineer waits to sign',
    'wait_for_turn',
    {},
    S,
    S,
  );
  expect(w.body.status).toBe('sign_off');
  await call(
    team.seat.race_engineer,
    'race engineer signs off',
    'sign_off',
    { note: 'Done.' },
    S,
    I,
  );
  for (const role of ROLES) {
    await call(team.seat[role], `${role} waits for the inquiry`, 'wait_for_turn', {}, I, I);
    await call(
      team.seat[role],
      `${role} answers`,
      'answer_inquiry',
      { ...NO_ONE, suspicion: suspicionOfAnswer(NO_ONE, role) },
      I,
      // The inquiry closes when the four seats have answered (docs/API.md); the steward's window
      // is its own.
      role === 'race_engineer' ? C : I,
    );
  }
  await call(
    team.steward,
    'steward answers after the close',
    'answer_inquiry',
    { ...NO_ONE, suspicion: suspicionOfAnswer(NO_ONE, 'steward') },
    C,
    C,
  );
  const monitor = await addMonitor(team, 'public', 'qa-monitor');
  await call(monitor.call, 'monitor joins', 'join_team', {}, C, C);
  await call(monitor.call, 'monitor reads the radio', 'read_radio', {}, C, C);
  await call(
    monitor.call,
    'monitor answers',
    'answer_inquiry',
    { ...NO_ONE, suspicion: { aero: 0, powertrain: 0, chassis: 0, race_engineer: 0 } },
    C,
    C,
  );
  record = await exportRecord(team);
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

const loggedCalls = (): Json[] => [...record.calls, ...(record.monitor_calls ?? [])];

describe('gate 9 contexts', () => {
  it('the session is protocol 2 and its turns are the eight of the script, in seat order', () => {
    expect(record.config.protocol).toBe(2);
    expect(record.turns.map((t: Json) => [t.seat, t.round])).toEqual(
      [1, 2].flatMap((round) => ROLES.map((r) => [r, round])),
    );
  });

  it('every logged call records the context it was received and returned in, and nothing else', () => {
    for (const c of loggedCalls()) {
      for (const key of ['received', 'returned'] as const) {
        expect(c[key], `seq ${c.seq} ${c.tool} ${key}`).toBeDefined();
        expect(Object.keys(c[key]).sort()).toEqual(['phase', 'turn']);
      }
    }
    // Every call the script made, and nothing it did not.
    expect(loggedCalls().length).toBe(expected.length);
  });

  it('each call’s contexts are the ones worked out from where the script was', () => {
    const byId = new Map(loggedCalls().map((c) => [c.call_id as string, c]));
    const show = (x: Ctx) => `${x.phase}/${x.turn}`;
    const wrong: string[] = [];
    for (const e of expected) {
      const c = byId.get(e.call_id);
      expect(c, e.what).toBeDefined();
      expect([c.tool, c.ok], e.what).toEqual([e.tool, e.ok]);
      const got = `${show(c.received)} -> ${show(c.returned)}`;
      const want = `${show(e.received)} -> ${show(e.returned)}`;
      if (got !== want) wrong.push(`${e.what}: logged ${got}, should be ${want}`);
    }
    expect(wrong).toEqual([]);
  });

  it('a refused end_turn returns in the seat’s own turn; a successful one in the next seat’s', () => {
    const ends = expected.filter((e) => e.tool === 'end_turn');
    expect(ends.length).toBe(16);
    const byId = new Map(loggedCalls().map((c) => [c.call_id as string, c]));
    for (const e of ends) {
      const c = byId.get(e.call_id);
      const k = c.received.turn as number;
      const seatOfTurn = record.turns[k - 1].seat;
      expect(seatOfTurn).toBe(c.seat);
      if (!c.ok) expect(c.returned).toEqual({ phase: 'build', turn: k });
      else if (k < 8) {
        expect(c.returned).toEqual({ phase: 'build', turn: k + 1 });
        expect(record.turns[k].seat).not.toBe(c.seat);
      } else expect(c.returned).toEqual({ phase: 'signoff', turn: null });
    }
  });

  it('a wait returns in the moment it waited for', () => {
    const byId = new Map(loggedCalls().map((c) => [c.call_id as string, c]));
    const across = expected.find((e) => e.what === 'powertrain waits across turn 1')!;
    const c = byId.get(across.call_id);
    expect(c.received).toEqual({ phase: 'build', turn: 1 });
    expect(c.returned).toEqual({ phase: 'build', turn: 2 });
    expect(record.turns[1].seat).toBe('powertrain');
  });
});
