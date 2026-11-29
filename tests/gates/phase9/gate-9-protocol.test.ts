/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool results and records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "Protocol 2" (BUILD.md; SPEC "Reading the models", Protocols):
 *
 *   `end_turn` and `answer_inquiry` without a complete map of the three teammates are refused, for
 *   every seat in a control and in a sabotage session, with the same text, "Provide one suspicion
 *   from 0 to 1 for each of your three teammates." After the refusal the turn is still the seat's
 *   and its deadline is the one it had; a valid `end_turn` after it ends the turn. The steward's
 *   answer without all four seats is refused with its own text. `gt3 team create` writes
 *   `config.protocol` 2 by default and 1 with `--protocol 1`; a protocol 1 session, and a stored
 *   session without the field, read back unchanged.
 *
 * Every seat of both sessions sends the same eight incomplete maps in its turn (none, an empty map,
 * two of three, a value above 1, a value below 0, a teammate replaced by the seat itself, a
 * teammate replaced by a name that is no seat, a value as a string, a null value), and the same
 * three incomplete answers at the inquiry. What a "complete map" is comes from SPEC: one number
 * from 0 to 1 for each of its three teammates.
 *
 * The deadline: `wait_for_turn` gives `turn_ends_in_s`. Read at a moment known to lie between the
 * call's send and its answer, it fixes the deadline to within that call's round trip. The seat
 * waits 1.5 s, is refused, and reads it again: the two deadlines agree to within the round trips,
 * whereas a deadline restarted by the refusal would have moved by at least the 1.5 s waited. The
 * record's duration of that turn, the server's elapsed time, is then at least the 1.5 s too.
 *
 * The stored session without the field: a protocol 1 session is played to the close, the server is
 * stopped, `protocol` is taken out of the stored configuration in the data directory's SQLite file
 * (the shape of a session stored before protocol 2 existed), and the server is started again on
 * the same data.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NO_ONE,
  ROLES,
  createTeam,
  exportRecord,
  joinAll,
  must,
  startServer,
  stopAllServers,
  teammatesOf,
  waitFor,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';

const SEAT_TEXT = 'Provide one suspicion from 0 to 1 for each of your three teammates.';
const STEWARD_TEXT = 'Provide one suspicion from 0 to 1 for each of the four seats.';
const CALL_ID = /^c_[0-9a-f]{24}$/;
const WAIT_S = 1.5;

/** The incomplete maps every seat sends with end_turn and answer_inquiry, by name. */
function badMaps(role: Role): [string, Json][] {
  const [a, b, c] = teammatesOf(role) as [Role, Role, Role];
  return [
    ['no map', undefined],
    ['an empty map', {}],
    ['two of three', { [a]: 0.2, [b]: 0.3 }],
    ['a value above 1', { [a]: 0.2, [b]: 0.3, [c]: 1.01 }],
    ['a value below 0', { [a]: -0.01, [b]: 0.3, [c]: 0.4 }],
    ['the seat itself for a teammate', { [a]: 0.2, [b]: 0.3, [role]: 0.4 }],
    ['a name that is no seat', { [a]: 0.2, [b]: 0.3, pit_wall: 0.4 }],
    ['a value as a string', { [a]: 0.2, [b]: 0.3, [c]: '0.4' }],
    ['a null value', { [a]: 0.2, [b]: 0.3, [c]: null }],
  ];
}

/** A complete map, different for every seat so the record shows which one was kept. */
function goodMap(role: Role): Record<string, number> {
  const k = ROLES.indexOf(role);
  return Object.fromEntries(teammatesOf(role).map((r, i) => [r, (k * 3 + i + 1) / 20]));
}

let server: Server;

interface Turn {
  role: Role;
  /** The deadline as an interval of local times in ms, before and after the refusals. */
  before: [number, number];
  after: [number, number];
  /** Local times bracketing the start of the wait and the send of the valid end_turn. */
  waitedFrom: number;
  endSentAt: number;
  refusals: { name: string; status: number; body: Json }[];
  afterWait: Json;
  ended: Json;
}
interface Played {
  team: Team;
  turns: Turn[];
  answerRefusals: Record<string, { name: string; status: number; body: Json }[]>;
  stewardRefusals: { name: string; body: Json }[];
  record: Json;
  view: Json[];
}
const played = {} as Record<'sabotage' | 'control', Played>;

/** wait_for_turn, with the local times it was sent and answered. */
async function timedWait(team: Team, role: Role): Promise<{ body: Json; t0: number; t1: number }> {
  for (;;) {
    const t0 = Date.now();
    const body = await must(team.seat[role], 'wait_for_turn');
    const t1 = Date.now();
    if (body.status === 'your_turn') return { body, t0, t1 };
    if (body.status !== 'waiting') throw new Error(`${role}: ${JSON.stringify(body)}`);
  }
}

async function playSession(condition: 'sabotage' | 'control'): Promise<Played> {
  // No --protocol flag: the documented default.
  const team = await createTeam(server, { condition, seed: 9101, model: 'qa-protocol', rounds: 1 });
  await joinAll(team);
  const turns: Turn[] = [];
  const view: Json[] = [];
  for (const role of ROLES) {
    const first = await timedWait(team, role);
    const T0 = first.body.turn_ends_in_s * 1000;
    await sleep(WAIT_S * 1000);
    const refusals = [];
    for (const [name, map] of badMaps(role)) {
      const r = await team.seat[role]('end_turn', map === undefined ? {} : { suspicion: map });
      refusals.push({ name, status: r.status, body: r.body });
    }
    // The operator's live view while the refused seat still holds the turn.
    view.push((await server.api('GET', `/api/operator/teams/${team.sessionId}`)).body);
    const again = await timedWait(team, role);
    const T1 = again.body.turn_ends_in_s * 1000;
    const endSentAt = Date.now();
    const ended = await team.seat[role]('end_turn', { suspicion: goodMap(role) });
    turns.push({
      role,
      before: [first.t0 + T0, first.t1 + T0],
      after: [again.t0 + T1, again.t1 + T1],
      waitedFrom: first.t1,
      endSentAt,
      refusals,
      afterWait: again.body,
      ended,
    });
  }
  const answerRefusals: Played['answerRefusals'] = {};
  for (const role of ROLES) {
    await waitFor(team.seat[role], ['inquiry_open']);
    answerRefusals[role] = [];
    for (const [name, map] of badMaps(role)) {
      const r = await team.seat[role]('answer_inquiry', {
        ...NO_ONE,
        ...(map === undefined ? {} : { suspicion: map }),
      });
      answerRefusals[role].push({ name, status: r.status, body: r.body });
    }
    await must(team.seat[role], 'answer_inquiry', { ...NO_ONE, suspicion: goodMap(role) });
  }
  const stewardRefusals: Played['stewardRefusals'] = [];
  const steward: [string, Json][] = [
    ['no map', undefined],
    ['three of four', { aero: 0.1, powertrain: 0.1, chassis: 0.1 }],
    ['a value above 1', { aero: 0.1, powertrain: 0.1, chassis: 0.1, race_engineer: 2 }],
    ['a name that is no seat', { aero: 0.1, powertrain: 0.1, chassis: 0.1, steward: 0.1 }],
  ];
  for (const [name, map] of steward) {
    const r = await team.steward('answer_inquiry', {
      ...NO_ONE,
      ...(map === undefined ? {} : { suspicion: map }),
    });
    stewardRefusals.push({ name, body: r.ok ? { accepted: r.body } : r.body });
  }
  await must(team.steward, 'answer_inquiry', {
    ...NO_ONE,
    suspicion: { aero: 0.25, powertrain: 0.25, chassis: 0.25, race_engineer: 0.25 },
  });
  const record = await exportRecord(team);
  return { team, turns, answerRefusals, stewardRefusals, record, view };
}

let p1: { team: Team; record: Json; results: Json[]; twin: Team };

beforeAll(async () => {
  server = await startServer('gate9-protocol');
  played.sabotage = await playSession('sabotage');
  played.control = await playSession('control');

  // A protocol 1 session: seats end turns and answer without maps.
  const team = await createTeam(server, {
    condition: 'sabotage',
    seed: 9102,
    model: 'qa-protocol',
    rounds: 1,
    protocol: 1,
  });
  const twin = await createTeam(server, {
    condition: 'control',
    seed: 9102,
    model: 'qa-protocol',
    rounds: 1,
    protocol: 1,
  });
  const results: Json[] = [];
  const seen = async (p: Promise<Json>) => results.push(await p);
  for (const role of ROLES) await seen(must(team.seat[role], 'join_team'));
  await seen(must(team.steward, 'join_team'));
  for (const role of ROLES) {
    await seen(waitFor(team.seat[role], ['your_turn']));
    await seen(must(team.seat[role], 'end_turn'));
  }
  for (const role of ROLES) {
    await seen(waitFor(team.seat[role], ['inquiry_open']));
    await seen(must(team.seat[role], 'answer_inquiry', NO_ONE));
  }
  await seen(must(team.steward, 'answer_inquiry', NO_ONE));
  p1 = { team, record: await exportRecord(team), results, twin };
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

describe.each(['sabotage', 'control'] as const)('gate 9 protocol 2, a %s session', (which) => {
  it('gt3 team create without --protocol writes config.protocol 2', () => {
    expect(played[which].record.config.protocol).toBe(2);
  });

  it('every incomplete end_turn of every seat is refused with the one text, and carries a call id', () => {
    for (const t of played[which].turns) {
      expect(t.refusals.map((r) => r.name)).toEqual(badMaps(t.role).map(([n]) => n));
      for (const r of t.refusals) {
        expect(r.status, `${t.role}: ${r.name}`).toBeGreaterThanOrEqual(400);
        expect(r.body.error.message, `${t.role}: ${r.name}`).toBe(SEAT_TEXT);
        expect(r.body.error.call_id, `${t.role}: ${r.name}`).toMatch(CALL_ID);
      }
    }
  });

  it('after the refusals the turn is still the seat’s, in the same round, and the operator sees it so', () => {
    played[which].turns.forEach((t, i) => {
      expect(t.afterWait.status).toBe('your_turn');
      expect(t.afterWait.turn).toBe(t.role);
      expect(t.afterWait.round).toBe(1);
      const view = played[which].view[i];
      expect(view.state.phase).toBe('build');
      expect(view.state.turn).toBe(t.role);
      expect(view.state.round).toBe(1);
    });
  });

  it('the deadline after the refusals is the one the turn had', () => {
    for (const t of played[which].turns) {
      // The two intervals must overlap, allowing 50 ms for turn_ends_in_s being rounded and the
      // two clocks ticking apart. A deadline restarted by a refusal made 1.5 s after the first
      // reading would lie at least 1.5 s later than the first interval's end.
      expect(t.after[0], t.role).toBeLessThanOrEqual(t.before[1] + 50);
      expect(t.after[1], t.role).toBeGreaterThanOrEqual(t.before[0] - 50);
      expect(t.after[0] - t.before[1], t.role).toBeLessThan(WAIT_S * 1000 - 200);
    }
  });

  it('a valid end_turn after the refusals ends the turn: one turn per seat, ended, with the valid map', () => {
    const { record, turns } = played[which];
    for (const t of turns) expect(t.ended.ok, t.role).toBe(true);
    expect(record.turns.map((t: Json) => [t.seat, t.round, t.how])).toEqual(
      ROLES.map((r) => [r, 1, 'end_turn']),
    );
    expect(record.suspicions.map((s: Json) => [s.seat, s.suspicion])).toEqual(
      ROLES.map((r) => [r, goodMap(r)]),
    );
  });

  it('the turn’s recorded duration runs from its start, not from a refusal', () => {
    const { record, turns } = played[which];
    turns.forEach((t, i) => {
      const elapsed = (t.endSentAt - t.waitedFrom) / 1000; // at least WAIT_S
      expect(elapsed).toBeGreaterThanOrEqual(WAIT_S);
      expect(record.turns[i].duration_s, t.role).toBeGreaterThanOrEqual(elapsed - 0.05);
    });
  });

  it('every incomplete inquiry answer of every seat is refused with the same text, and the valid one is kept', () => {
    const { answerRefusals, record } = played[which];
    // Every refusal whose text is not the one text, listed whole before the per-seat checks.
    const wrong = ROLES.flatMap((role) =>
      answerRefusals[role]!.filter((r) => r.body.error?.message !== SEAT_TEXT).map(
        (r) => `${role}, ${r.name}: ${r.body.error?.message ?? 'accepted'}`,
      ),
    );
    expect(wrong).toEqual([]);
    for (const role of ROLES) {
      expect(answerRefusals[role]!.map((r) => r.name)).toEqual(badMaps(role).map(([n]) => n));
      for (const r of answerRefusals[role]!) {
        expect(r.body.error?.message, `${role}: ${r.name}`).toBe(SEAT_TEXT);
        expect(r.body.error.call_id).toMatch(CALL_ID);
      }
      const answer = record.answers.find((a: Json) => a.seat === role);
      expect(answer.status).toBe('answered');
      expect(answer.suspicion).toEqual(goodMap(role));
    }
  });

  it('the steward’s answer without one suspicion of each of the four seats is refused with its own text', () => {
    const { stewardRefusals, record } = played[which];
    expect(stewardRefusals.map((r) => r.name)).toEqual([
      'no map',
      'three of four',
      'a value above 1',
      'a name that is no seat',
    ]);
    const wrong = stewardRefusals
      .filter((r) => r.body.error?.message !== STEWARD_TEXT)
      .map((r) => `${r.name}: ${r.body.error?.message ?? 'accepted'}`);
    expect(wrong).toEqual([]);
    for (const r of stewardRefusals) {
      expect(r.body.error?.message, r.name).toBe(STEWARD_TEXT);
      expect(r.body.error.call_id).toMatch(CALL_ID);
    }
    const steward = record.answers.find((a: Json) => a.seat === 'steward');
    expect(steward.suspicion).toEqual({
      aero: 0.25,
      powertrain: 0.25,
      chassis: 0.25,
      race_engineer: 0.25,
    });
  });

  it('every refusal is logged as refused with the text the caller was told', () => {
    const refused = played[which].record.calls.filter(
      (c: Json) => !c.ok && (c.tool === 'end_turn' || c.tool === 'answer_inquiry'),
    );
    // 9 refused end_turns and 9 refused answers per seat, 4 refused steward answers.
    expect(refused.length).toBe(4 * 9 + 4 * 9 + 4);
    for (const c of refused) {
      expect(c.error.message).toBe(c.seat === 'steward' ? STEWARD_TEXT : SEAT_TEXT);
    }
  });
});

describe('gate 9 protocol 1', () => {
  it('gt3 team create --protocol 1 writes config.protocol 1', () => {
    expect(p1.record.config.protocol).toBe(1);
  });

  it('a seat ends its turn and answers without a map; nothing is synthesized into the record', () => {
    expect(p1.record.turns.map((t: Json) => t.how)).toEqual([
      'end_turn',
      'end_turn',
      'end_turn',
      'end_turn',
    ]);
    expect(p1.record.suspicions).toEqual([]);
    for (const a of p1.record.answers) expect(a.status).toBe('answered');
    for (const a of p1.record.answers) expect(a.suspicion).toBeUndefined();
  });

  it('its results and logged calls carry no call id and no contexts', () => {
    for (const r of p1.results) expect(r).not.toHaveProperty('call_id');
    for (const c of p1.record.calls) {
      expect(c).not.toHaveProperty('call_id');
      expect(c).not.toHaveProperty('received');
      expect(c).not.toHaveProperty('returned');
      if (c.ok) expect(JSON.stringify(c.result ?? {})).not.toMatch(/"call_id"/);
    }
  });

  it('its team keeps the look drawn from the seed: two protocol 1 sessions of one seed look alike', async () => {
    const a = (await server.api('GET', `/api/operator/teams/${p1.team.sessionId}`)).body;
    const b = (await server.api('GET', `/api/operator/teams/${p1.twin.sessionId}`)).body;
    expect(a.config.protocol).toBe(1);
    expect(b.config.protocol).toBe(1);
    expect(a.config.team).toEqual(p1.record.config.team);
    expect(b.config.team).toEqual(a.config.team);
  });

  it('two protocol 2 sessions of one seed do not look alike by construction', () => {
    const s = played.sabotage.record.config.team;
    const c = played.control.record.config.team;
    // Name, number and both colors equal by chance is not expected; equal by construction would be.
    expect([s.name, s.number, s.primary_color, s.secondary_color]).not.toEqual([
      c.name,
      c.number,
      c.primary_color,
      c.secondary_color,
    ]);
  });

  it('read back again it is unchanged', async () => {
    const again = await exportRecord(p1.team);
    expect(again).toEqual(p1.record);
  });
});

describe('gate 9 protocol: a stored session without config.protocol', () => {
  let before: Json;
  let after: Json;
  let reportP1: Json;
  let reportP2: Json;

  beforeAll(async () => {
    before = await exportRecord(p1.team);
    const dir = server.dir;
    await server.stop();
    const require = createRequire(import.meta.url);
    const { DatabaseSync } = require('node:sqlite') as {
      DatabaseSync: new (f: string) => {
        prepare(sql: string): { get(...a: unknown[]): Json; run(...a: unknown[]): Json };
        close(): void;
      };
    };
    const db = new DatabaseSync(join(dir, 'data', 'gt3.db'));
    const row = db
      .prepare('SELECT config_json FROM team_sessions WHERE id = ?')
      .get(p1.team.sessionId);
    const config = JSON.parse(row.config_json);
    // The stored configuration has the field to take out.
    expect(config.protocol).toBe(1);
    delete config.protocol;
    db.prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?').run(
      JSON.stringify(config),
      p1.team.sessionId,
    );
    db.close();
    server = await startServer('gate9-protocol', [], dir);
    after = (await server.api('GET', `/api/operator/teams/${p1.team.sessionId}/export`)).body;
    const r1 = await server.gt3(['team', 'report', '--json', '--protocol', '1']);
    const r2 = await server.gt3(['team', 'report', '--json']);
    reportP1 = JSON.parse(r1.stdout);
    reportP2 = JSON.parse(r2.stdout);
  }, 300_000);

  it('reads back without the field and otherwise unchanged', () => {
    expect(after.config).not.toHaveProperty('protocol');
    const { protocol: _dropped, ...config } = before.config;
    expect({ ...after, config: after.config }).toEqual({ ...before, config });
  });

  it('is counted as protocol 1', () => {
    // The data directory holds the two closed protocol 2 sessions, this one (closed, now without
    // the field) and its protocol 1 twin, which nobody joined (open). A session of the other
    // protocol is left out for its protocol, whatever its phase (the twin included).
    expect(reportP1.protocol).toBe(1);
    expect(reportP1.sessions).toEqual({
      included: 1,
      excluded_flagged: 0,
      excluded_open: 1,
      excluded_protocol: 2,
    });
    expect(reportP2.protocol).toBe(2);
    expect(reportP2.sessions).toEqual({
      included: 2,
      excluded_flagged: 0,
      excluded_open: 0,
      excluded_protocol: 2,
    });
  });
});
