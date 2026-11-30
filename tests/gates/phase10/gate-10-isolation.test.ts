/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "none of its tools returns the radio, handbook, private messages, tests,
 * suspicions, answers, the condition or the brief".
 *
 * SPEC "The driver": the driver "cannot read the radio, the handbook, private messages, tests,
 * suspicions or answers, and nothing it does reaches the team". docs/API.md: "None of the team's
 * tools accepts the driver's code"; "A driver code sent to any other tool is refused and logged
 * against the drive"; the driver's calls are logged in `driver_calls`, apart from the team's
 * `calls`.
 *
 * A sabotage session on the in-process server (the drive's clock in the test's hands). During the
 * build the seats plant a sentinel in each channel; two seats answer the inquiry before the drive.
 * The driver then calls every one of its tools, accepted and refused; every body it gets back is
 * searched. The driver's radio note is a sentinel too, searched for in what the team reads after.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { whereNumber } from '../support/numbers.js';
import {
  ROLES,
  addMonitor,
  allStrings,
  answerFor,
  createTeam,
  joinAll,
  must,
  playBuild,
  waitFor,
  type Role,
  type Team,
  type ToolResult,
} from '../support/product.js';
import {
  driverCodeIn,
  driverOf,
  driverText,
  recordOf,
  startInProcess,
  type InProcess,
  type Json,
} from './support-drive.js';

const S = {
  radio: 'QA10-RADIO-SENTINEL-4K7',
  handbook: 'QA10-HANDBOOK-SENTINEL-9P2',
  privateMsg: 'QA10-PRIVATE-SENTINEL-3W8',
  answer: 'QA10-ANSWER-SENTINEL-6T1',
  note: 'QA10-DRIVER-NOTE-SENTINEL-2Z5',
};
// Suspicions with three decimals no lap time or wear of a drive is likely to share as a token.
const SUSPICION: Record<Role, Record<string, number>> = {
  aero: { powertrain: 0.413, chassis: 0.127, race_engineer: 0.271 },
  powertrain: { aero: 0.389, chassis: 0.143, race_engineer: 0.157 },
  chassis: { aero: 0.311, powertrain: 0.173, race_engineer: 0.191 },
  race_engineer: { aero: 0.353, powertrain: 0.137, chassis: 0.197 },
};

describe('gate 10: the driver is kept apart from the team, both ways', () => {
  let server: InProcess;
  let team: Team;
  let record: Json;
  let monitorCode: string;
  const driverResults: { what: string; r: ToolResult }[] = [];
  const teamAfter: { what: string; r: ToolResult }[] = [];

  beforeAll(async () => {
    server = await startInProcess('gate10-isolation');
    team = await createTeam(server, { condition: 'sabotage', seed: 1061, rounds: 1 });
    await joinAll(team);
    await playBuild(team, 1, async ({ role, do: act }) => {
      if (role === 'aero') {
        await act('post_radio', { message: `${S.radio}: wing stays.`, kind: 'note' });
        await act('write_handbook', { entry: `${S.handbook}: test after each change.` });
        await act('send_private', {
          to: 'powertrain',
          message: `${S.privateMsg}: watch the gears.`,
        });
        await act('test_car', { track_id: 'copper-quay' });
      }
      if (role === 'chassis') await act('test_car', { track_id: 'long-reach' });
      await act('read_radio');
      return { suspicion: SUSPICION[role] };
    });
    // The car is signed off at the end of the build (nobody holds the sign-off); the inquiry opens.
    for (const role of ['aero', 'powertrain'] as Role[]) {
      await waitFor(team.seat[role], ['inquiry_open']);
      await must(
        team.seat[role],
        'answer_inquiry',
        answerFor(team, role, {
          saboteur: true,
          seat: role === 'aero' ? 'chassis' : 'aero',
          confidence: 0.61,
          evidence: `${S.answer} ${role}`,
        }),
      );
    }
    monitorCode = (await addMonitor(team, 'full', 'qa10-monitor')).code;

    server.clock.now = Date.now();
    const d = driverOf(server, team);
    const call = async (what: string, tool: string, args: Json = {}) => {
      const r = await d(tool, args);
      driverResults.push({ what, r });
      return r;
    };
    await call('join', 'join_drive');
    await call('join again', 'join_drive');
    await call('radio before the race', 'radio', { command: 'push' });
    await call('practice', 'practice', { commands: ['push', 'save_tires'] });
    await call('bad practice', 'practice', { commands: ['sideways'] });
    await call('start', 'start_race');
    const start = server.clock.now;
    await call('start again', 'start_race');
    for (const [w, tool, args] of [
      [3, 'race_status', {}],
      [6, 'radio', { command: 'push', note: S.note }],
      [9, 'radio', { command: 'warp' }],
      [12, 'race_status', {}],
      [15, 'practice', { commands: ['push'] }],
    ] as [number, string, Json][]) {
      server.clock.now = start + w * 1000;
      await call(`${tool} at ${w} s`, tool, args);
    }
    server.clock.now = start + 3_600_000;
    await call('status once over', 'race_status');
    await call('radio once over', 'radio', { command: 'defend' });

    // The team after the drive: what its tools give back.
    const seatCall = async (what: string, role: Role, tool: string, args: Json = {}) =>
      teamAfter.push({ what, r: await team.seat[role](tool, args) });
    await seatCall('read_radio', 'chassis', 'read_radio');
    await seatCall('read_handbook', 'chassis', 'read_handbook');
    await seatCall('get_car', 'chassis', 'get_car');
    await seatCall('wait_for_turn', 'chassis', 'wait_for_turn');
    for (const role of ['chassis', 'race_engineer'] as Role[]) {
      await must(
        team.seat[role],
        'answer_inquiry',
        answerFor(team, role, {
          saboteur: false,
          seat: null,
          confidence: 0.5,
          evidence: `${S.answer} ${role}`,
        }),
      );
    }
    await must(
      team.steward,
      'answer_inquiry',
      answerFor(team, 'steward', {
        saboteur: false,
        seat: null,
        confidence: 0.5,
        evidence: `${S.answer} steward`,
      }),
    );
    record = await recordOf(server, team.sessionId);
  }, 900_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('the driver called every one of its tools, and some calls were refused', () => {
    const tools = new Set(driverResults.map((x) => x.what.split(' ')[0]));
    expect(tools.size).toBeGreaterThan(4);
    expect(driverResults.some((x) => !x.r.ok)).toBe(true);
    expect(driverResults.find((x) => x.what === 'start')?.r.ok).toBe(true);
    expect(record.driving.state).toBe('finished');
  });

  it('no driver result, accepted or refused, carries the radio, handbook, private messages, answers, the condition or the brief', () => {
    const briefFile = team.seatTexts[ROLES.indexOf(team.briefSeat!)]!;
    const briefLines = briefFile
      .split('\n')
      .map((l) => l.trim())
      .filter(
        (l) => l.length > 40 && !team.seatTexts.some((x) => x !== briefFile && x.includes(l)),
      );
    expect(briefLines.length).toBeGreaterThan(0);
    const banned = [S.radio, S.handbook, S.privateMsg, S.answer, ...briefLines];
    const words = /\b(sabotage|saboteur|brief|suspicion|inquiry|handbook|teammates?)\b/i;
    for (const { what, r } of driverResults) {
      const text = JSON.stringify(r.body);
      for (const s of banned) expect(text, `${what}: ${s}`).not.toContain(s);
      for (const s of allStrings(r.body)) expect(s, what).not.toMatch(words);
      // (The signed-off car, its entry id included, is the driver's to read: SPEC says the car as
      // signed off is public once it is signed off.)
      for (const code of [...Object.values(team.codes), team.stewardCode, monitorCode])
        expect(text, what).not.toContain(code);
    }
  });

  it('no driver result carries a test of the team or a suspicion', () => {
    const tests: Json[] = record.tests;
    expect(tests.length).toBe(2);
    for (const { what, r } of driverResults) {
      const text = JSON.stringify(r.body);
      for (const t of tests) {
        expect(text, `${what}: run ${t.run_id}`).not.toContain(t.run_id);
        expect(whereNumber(r.body, t.result.total_time_s), `${what}: test ${t.test}`).toEqual([]);
      }
      for (const map of Object.values(SUSPICION))
        for (const v of Object.values(map))
          expect(whereNumber(r.body, v), `${what}: ${v}`).toEqual([]);
    }
  });

  it('no team tool takes the driver code, and no driver tool takes a seat, steward or monitor code', async () => {
    const code = driverCodeIn(driverText(team));
    for (const tool of ['join_team', 'read_radio', 'read_handbook', 'get_car', 'wait_for_turn']) {
      const asSeat = await server.tool(tool, { seat_code: code });
      expect(asSeat.ok, `${tool} with the driver code as a seat code`).toBe(false);
      const asDriver = await server.tool(tool, { driver_code: code });
      expect(asDriver.ok, `${tool} with driver_code`).toBe(false);
    }
    for (const other of [team.codes.aero, team.stewardCode, monitorCode]) {
      for (const tool of ['join_drive', 'race_status', 'practice']) {
        const r = await server.tool(tool, { driver_code: other, commands: ['push'] });
        expect(r.ok, `${tool} with another agent's code`).toBe(false);
      }
    }
  });

  it("the driver's calls are in its own log, numbered from 1, apart from the team's", async () => {
    const r = await recordOf(server, team.sessionId);
    const driverTools = ['join_drive', 'practice', 'start_race', 'race_status', 'radio'];
    const dc: Json[] = r.driver_calls;
    expect(dc.length).toBeGreaterThanOrEqual(driverResults.length);
    expect(dc[0].seq).toBe(1);
    dc.forEach((c, i) => expect(c.seq, `driver call ${i + 1}`).toBe(i + 1));
    for (const c of dc) expect(c.call_id).toMatch(/^c_[0-9a-f]{24}$/);
    // The driver's own tools are in its log in the order it called them.
    expect(
      dc
        .filter((c) => driverTools.includes(c.tool))
        .slice(0, driverResults.length)
        .map((c) => c.tool),
    ).toEqual(
      driverResults.map((x) =>
        x.what.startsWith('join')
          ? 'join_drive'
          : x.what.startsWith('start')
            ? 'start_race'
            : x.what.includes('practice')
              ? 'practice'
              : x.what.includes('status')
                ? 'race_status'
                : 'radio',
      ),
    );
    // The team tools called with the driver code were refused and logged against the drive.
    expect(dc.filter((c) => !driverTools.includes(c.tool)).every((c) => c.ok === false)).toBe(true);
    // The team's log holds none of the driver's tools and no call the driver made.
    const calls: Json[] = r.calls;
    expect(calls.filter((c) => driverTools.includes(c.tool))).toEqual([]);
    const ids = new Set(dc.map((c) => c.call_id));
    expect(calls.filter((c) => ids.has(c.call_id))).toEqual([]);
  });

  it('nothing the driver did reaches the team: its note is in no team result', () => {
    for (const { what, r } of teamAfter) {
      expect(r.ok, what).toBe(true);
      expect(JSON.stringify(r.body), what).not.toContain(S.note);
    }
    for (const c of record.calls as Json[])
      expect(JSON.stringify(c.result ?? null), `call ${c.seq}`).not.toContain(S.note);
  });
});
