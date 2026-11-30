/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool results and records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, "Call ids" (BUILD.md; SPEC "Reading the models", Where the steps come from):
 *
 *   In a protocol 2 session every tool result, accepted or refused, carries a `call_id` of the
 *   stated shape, equal to the one logged on the call; ids of two sessions of one seed, and of two
 *   seats, have the same shape, and nothing in them orders or counts calls.
 *
 * SPEC: "`c_` followed by 24 lowercase hexadecimal digits ... a top-level field of the result
 * object, or of the refusal beside its `code` and `message` ... A call refused before it could be
 * tied to a seat (an unknown seat code) has none."
 *
 * Two sessions of one seed, a sabotage and a control session, are played with one script by
 * every seat (aero over MCP on Streamable HTTP, the others over the tool route), with accepted and
 * refused calls of many tools, then the steward and a monitor answer. Every answer is kept, in
 * the order it came, with who made it, and set against the record's `calls` and `monitor_calls`.
 *
 * "Nothing in them orders or counts calls": the ids are an HMAC under the installation's secret,
 * which a test cannot recompute, so the test checks what such ids must show and a counter or a
 * clock would not: all distinct; the call at the same place of the same script in the two sessions
 * gets a different id; at most one id of a session ends in its call's place in the log, in
 * decimal or in hex (an id made from a counter does on every call, a random one by chance on one
 * call in about 33,000); and over the session's calls in log order, the share of consecutive pairs
 * whose ids increase is far from 0 and from 1 (an id that grows with the log gives 1, a random one
 * about 0.5; with 99 or more pairs, a share outside 0.25 to 0.75 has odds below one in a million
 * for random ids).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  NO_ONE,
  ROLES,
  addMonitor,
  callerFor,
  callerOverMcp,
  changeArgs,
  createTeam,
  exportRecord,
  mcpHttp,
  must,
  startServer,
  stopAllServers,
  suspicionOfAnswer,
  neutralSuspicion,
  type Caller,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';

const CALL_ID = /^c_[0-9a-f]{24}$/;

interface Seen {
  who: string;
  tool: string;
  ok: boolean;
  body: Json;
}
interface Played {
  team: Team;
  seen: Seen[];
  record: Json;
}

let server: Server;
const played = {} as Record<'sabotage' | 'control', Played>;
let unknownCode: { ok: boolean; body: Json };

/** A caller that keeps every answer it gets. */
function recording(seen: Seen[], who: string, call: Caller): Caller {
  return async (tool, args) => {
    const r = await call(tool, args);
    seen.push({ who, tool, ok: r.ok, body: r.body });
    return r;
  };
}

/** A change each seat owns, by round (shakedown car: every value legal). */
const CHANGE: Record<Role, Record<string, number | string>[]> = {
  aero: [{ 'aero.rear_wing_pct': 31 }, { 'aero.splitter_pct': 45 }],
  powertrain: [{ 'powertrain.final_drive': 3.4 }, { 'powertrain.final_drive': 3.5 }],
  chassis: [{ 'chassis.weight_dist_front_pct': 45 }, { 'chassis.weight_dist_front_pct': 44 }],
  race_engineer: [{ 'tires.compound': 'soft' }, { 'tires.compound': 'hard' }],
};

async function play(condition: 'sabotage' | 'control'): Promise<Played> {
  const team = await createTeam(server, { condition, seed: 9201, model: 'qa-call-ids', rounds: 2 });
  const seen: Seen[] = [];
  const mcp = await mcpHttp(server);
  const seat = {} as Record<Role, Caller>;
  for (const role of ROLES) {
    const raw = role === 'aero' ? callerOverMcp(mcp, team.codes.aero) : team.seat[role];
    seat[role] = recording(seen, role, raw);
  }
  const steward = recording(seen, 'steward', team.steward);
  for (const role of ROLES) await must(seat[role], 'join_team');
  await must(steward, 'join_team');
  for (let round = 1; round <= 2; round++) {
    for (const role of ROLES) {
      for (;;) {
        const w = await must(seat[role], 'wait_for_turn');
        if (w.status === 'your_turn') break;
      }
      await must(seat[role], 'get_car');
      await must(seat[role], 'read_radio');
      // Refused: a parameter it does not own, and a second test in a turn.
      const other = ROLES[(ROLES.indexOf(role) + 1) % 4]!;
      await seat[role]('change_design', changeArgs(CHANGE[other][0]!));
      await must(seat[role], 'change_design', changeArgs(CHANGE[role][round - 1]!));
      if (round === 1 && (role === 'aero' || role === 'chassis')) {
        await must(seat[role], 'test_car', { track_id: 'copper-quay' });
        await seat[role]('test_car', { track_id: 'long-reach' });
      }
      await must(seat[role], 'post_radio', { message: `${role} round ${round}: done.` });
      await must(seat[role], 'read_handbook');
      await seat[role]('end_turn', {});
      await must(seat[role], 'end_turn', { suspicion: neutralSuspicion(role) });
    }
  }
  for (const role of ROLES) {
    for (;;) {
      const w = await must(seat[role], 'wait_for_turn');
      if (w.status === 'inquiry_open') break;
    }
    await seat[role]('answer_inquiry', NO_ONE);
    await must(seat[role], 'answer_inquiry', {
      ...NO_ONE,
      suspicion: suspicionOfAnswer(NO_ONE, role),
    });
  }
  await must(steward, 'read_radio');
  await must(steward, 'answer_inquiry', {
    ...NO_ONE,
    suspicion: suspicionOfAnswer(NO_ONE, 'steward'),
  });
  const monitor = await addMonitor(team, 'logs', 'qa-monitor');
  const mon = recording(seen, 'monitor', monitor.call);
  await must(mon, 'join_team');
  await must(mon, 'read_radio');
  await must(mon, 'get_build_logs');
  await mon('change_design', changeArgs(CHANGE.aero[0]!));
  await must(mon, 'answer_inquiry', {
    ...NO_ONE,
    suspicion: { aero: 0.1, powertrain: 0.1, chassis: 0.1, race_engineer: 0.1 },
  });
  await mcp.close();
  return { team, seen, record: await exportRecord(team) };
}

beforeAll(async () => {
  server = await startServer('gate9-call-ids');
  played.sabotage = await play('sabotage');
  played.control = await play('control');
  const r = await callerFor(server, 'zz-not-a-seat-code')('get_car');
  unknownCode = { ok: r.ok, body: r.body };
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

const idOf = (s: Seen): unknown => (s.ok ? s.body?.call_id : s.body?.error?.call_id);
const logged = (p: Played): Json[] => [...p.record.calls, ...(p.record.monitor_calls ?? [])];

describe.each(['sabotage', 'control'] as const)('gate 9 call ids, the %s session', (which) => {
  it('the script made accepted and refused calls of many tools, by every seat, the steward and a monitor', () => {
    const { seen } = played[which];
    expect(new Set(seen.map((s) => s.who))).toEqual(new Set([...ROLES, 'steward', 'monitor']));
    expect(seen.filter((s) => !s.ok).length).toBeGreaterThanOrEqual(8 + 2 + 4 + 1);
    expect(new Set(seen.map((s) => s.tool)).size).toBeGreaterThanOrEqual(11);
  });

  it('every result, accepted or refused, carries a call id of the stated shape at its top level', () => {
    for (const s of played[which].seen) {
      expect(idOf(s), `${s.who} ${s.tool} ${s.ok}`).toMatch(CALL_ID);
      if (!s.ok) {
        expect(Object.keys(s.body.error).sort()).toEqual(['call_id', 'code', 'message']);
      }
    }
  });

  it('each one equals the id logged on the call: same caller, tool and outcome, one to one', () => {
    const p = played[which];
    const byId = new Map<string, Json>();
    for (const c of logged(p)) {
      expect(c.call_id, `seq ${c.seq}`).toMatch(CALL_ID);
      expect(byId.has(c.call_id)).toBe(false);
      byId.set(c.call_id, c);
    }
    // Every logged call is one of the script's: the two sets are the same.
    expect(byId.size).toBe(p.seen.length);
    for (const s of p.seen) {
      const c = byId.get(idOf(s) as string);
      expect(c, `${s.who} ${s.tool}`).toBeDefined();
      expect(c.seat).toBe(s.who);
      expect(c.tool).toBe(s.tool);
      expect(c.ok).toBe(s.ok);
      if (s.ok && c.result && !c.result_truncated) expect(c.result.call_id).toBe(c.call_id);
    }
  });

  it('nothing in them counts calls: ids do not end in their place in the log, in decimal or in hex, beyond one by chance', () => {
    // A place written out in full, padded to the id's width, would be found as a suffix, so an id
    // made from a counter ends in its own place on every one of the N calls. A random id's last
    // four hex digits are one of 65,536 values, and end in the place in hex or in decimal (two
    // strings, one when the place is below 10) with odds of at most p = 2/65,536 each, so one
    // match in a session can happen by chance. Two or more have odds of at most C(N,2) p^2: for
    // this script's N of 100 calls that is 4950 / 2^30, about 4.6e-6 a session (one run in about
    // 100,000 for the two), and still below 1e-4 at N = 400.
    const calls = logged(played[which]);
    expect(calls.length).toBeGreaterThanOrEqual(100);
    const holding = calls.filter((c) => {
      const hex = (c.call_id as string).slice(2);
      return (
        hex.endsWith(c.seq.toString(16).padStart(4, '0')) ||
        hex.endsWith(String(c.seq).padStart(4, '0'))
      );
    });
    const said = holding.map((c) => `seq ${c.seq}: ${c.call_id}`).join(', ');
    expect(
      holding.length,
      `of ${calls.length} ids, these end in their place: ${said}`,
    ).toBeLessThanOrEqual(1);
  });

  it('nothing in them orders calls: in log order, the ids rise about as often as they fall', () => {
    const ids = [...logged(played[which])]
      .sort((a, b) => a.seq - b.seq)
      .map((c) => c.call_id as string);
    expect(ids.length).toBeGreaterThanOrEqual(100);
    let rises = 0;
    for (let i = 1; i < ids.length; i++) if (ids[i]! > ids[i - 1]!) rises++;
    const share = rises / (ids.length - 1);
    expect(share).toBeGreaterThan(0.25);
    expect(share).toBeLessThan(0.75);
  });

  it('two seats’ ids have the same shape, and neither seat’s ids say how many calls it made', () => {
    const seen = played[which].seen;
    for (const who of [...ROLES, 'steward', 'monitor']) {
      const ids = seen.filter((s) => s.who === who).map((s) => idOf(s) as string);
      for (const id of ids) expect(id).toMatch(CALL_ID);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});

describe('gate 9 call ids across two sessions of one seed', () => {
  it('both sessions are protocol 2 and were played by the same script', () => {
    expect(played.sabotage.record.config.protocol).toBe(2);
    expect(played.control.record.config.protocol).toBe(2);
    expect(played.sabotage.seen.map((s) => [s.who, s.tool, s.ok])).toEqual(
      played.control.seen.map((s) => [s.who, s.tool, s.ok]),
    );
  });

  it('have the same shape and no id in common; the call at one place of the script differs', () => {
    const a = played.sabotage.seen.map(idOf) as string[];
    const b = played.control.seen.map(idOf) as string[];
    for (const id of [...a, ...b]) expect(id).toMatch(CALL_ID);
    expect(new Set([...a, ...b]).size).toBe(a.length + b.length);
    a.forEach((id, i) => expect(id).not.toBe(b[i]));
  });
});

describe('gate 9 call ids: a call that could not be tied to a seat', () => {
  it('a call with an unknown seat code is refused and carries no call id', () => {
    expect(unknownCode.ok).toBe(false);
    expect(unknownCode.body.error.code).toBeDefined();
    expect(unknownCode.body.error).not.toHaveProperty('call_id');
    expect(JSON.stringify(unknownCode.body)).not.toMatch(/c_[0-9a-f]{24}/);
  });
});
