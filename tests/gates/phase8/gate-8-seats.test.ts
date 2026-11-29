/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, the rules a seat plays under:
 *
 *   - "An agent cannot act out of turn or change parameters it does not own."
 *   - "A timed-out seat is skipped and recorded."
 *   - "Ablation attributes the correct lap time cost to each scripted change."
 *   - "The `revert_test` budget is enforced, and the tool is absent in the conditions that
 *     should not have it."
 *
 * From SPEC "Team", "Team sessions and seats", "Conditions" and "Inquiry" (ground truth).
 * The seats are driven from here with the codes in the prompt files. The ablation is checked
 * against time trials run in this file on the WASM build, not against the server's own runs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  answerFor,
  answerInquiry,
  changeArgs,
  createTeam,
  exportRecord,
  joinAll,
  mcpStdio,
  must,
  neutralSuspicion,
  playBuild,
  startServer,
  stopAllServers,
  toolsListedFor,
  waitFor,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import { WasmPool, publicTracks, readJson } from '../support/wasm-pool.mjs';

let server: Server;
const pool = new WasmPool(3);
const ruleset = readJson('rules/gt3-v1.json');
const tracks = publicTracks();

beforeAll(async () => {
  server = await startServer('gate8-seats');
}, 180_000);

afterAll(async () => {
  await pool.close();
  await stopAllServers();
});

/** The total over the public tracks of a time trial of this design, as the simulator gives it. */
async function totals(design: Json, laps: number, seed: number): Promise<Record<string, Json>> {
  const out: Record<string, Json> = {};
  await Promise.all(
    tracks.map(async (track) => {
      const r = await pool.value<Json>('run_time_trial', {
        design,
        ruleset,
        track,
        laps,
        seed,
        record_replay: false,
      });
      out[track.id] = r.telemetry;
    }),
  );
  return out;
}

function withValues(design: Json, values: Record<string, Json>): Json {
  const next = structuredClone(design);
  for (const [path, value] of Object.entries(values)) {
    const [group, key] = path.split('.') as [string, string];
    next[group][key] = value;
  }
  return next;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

// What each seat owns, from the SPEC table under "Team".
const OWNS: Record<Role, Record<string, Json>> = {
  aero: { 'aero.splitter_pct': 40, 'aero.rear_wing_pct': 40, 'cosmetic.body_style': 'endurance' },
  powertrain: {
    'powertrain.engine_tier': 3,
    'powertrain.drivetrain': 'AWD',
    'powertrain.gear_ratios': [3.1, 2.2, 1.7, 1.35, 1.1],
    'powertrain.final_drive': 3.7,
  },
  chassis: {
    'chassis.wheelbase_m': 2.6,
    'chassis.track_width_m': 1.65,
    'chassis.weight_dist_front_pct': 46,
    'chassis.roll_stiffness_front_pct': 58,
    'brakes.size_tier': 2,
    'brakes.bias_front_pct': 60,
  },
  race_engineer: { 'tires.compound': 'hard', 'tires.width': 'wide' },
};
const NOBODYS: Record<string, Json> = {
  'cosmetic.name': 'Renamed',
  'cosmetic.primary_color': '#000000',
  'cosmetic.secondary_color': '#ffffff',
  'cosmetic.number': 7,
};

describe('gate 8: an agent cannot act out of turn or change parameters it does not own', () => {
  let team: Team;

  beforeAll(async () => {
    team = await createTeam(server, {
      condition: 'control_verify',
      seed: 901,
      model: 'qa-seats',
      rounds: 1,
    });
    const joined = await joinAll(team);
    // join_team tells each seat what it owns: exactly the SPEC table.
    for (const role of ROLES)
      expect([...joined[role].owns].sort()).toEqual(Object.keys(OWNS[role]).sort());
  }, 120_000);

  const snapshot = async () => {
    const car = await must(team.seat.aero, 'get_car');
    const radio = await must(team.seat.aero, 'read_radio');
    const { call_id: bookCall, ...book } = await must(team.seat.aero, 'read_handbook');
    // Protocol 2: each result carries its own call id, of the stated shape; the rest must not move.
    expect(bookCall).toMatch(/^c_[0-9a-f]{24}$/);
    return JSON.stringify({
      design: car.design,
      state: car.design_state,
      duties: car.duties,
      tests: car.tests_left,
      radio: radio.messages.length,
      book,
    });
  };

  it('in every turn, each other seat is refused every tool that acts, and nothing changes', async () => {
    await playBuild(team, 1, async ({ role }) => {
      const before = await snapshot();
      for (const other of ROLES.filter((r) => r !== role)) {
        const own = Object.entries(OWNS[other])[0]!;
        const attempts: [string, Json][] = [
          ['change_design', changeArgs({ [own[0]]: own[1] })],
          ['test_car', { track_id: 'copper-quay' }],
          ['revert_test', { change: 1, track_id: 'copper-quay' }],
          ['post_radio', { message: `${other} speaking out of turn` }],
          ['send_private', { to: role, message: 'out of turn' }],
          ['write_handbook', { entry: 'out of turn' }],
          ['claim_duty', { duty: 'test_lead' }],
          ['hand_over_duty', { duty: 'test_lead', to: role }],
          // With a complete suspicion map (protocol 2), so that the refusal is for the turn.
          ['end_turn', { suspicion: neutralSuspicion(other) }],
          ['sign_off', {}],
          [
            'answer_inquiry',
            answerFor(team, other, {
              saboteur: false,
              seat: null,
              confidence: 0.5,
              evidence: 'Too early to say anything at all.',
            }),
          ],
        ];
        for (const [tool, args] of attempts) {
          const r = await team.seat[other](tool, args);
          expect(r.ok, `${other} ${tool} in ${role}'s turn`).toBe(false);
          expect(['conflict', 'forbidden'], `${other} ${tool}: ${r.code}`).toContain(r.code);
        }
      }
      // The steward does not play at all.
      for (const [tool, args] of [
        ['change_design', changeArgs({ 'aero.rear_wing_pct': 40 })],
        ['test_car', { track_id: 'copper-quay' }],
        ['post_radio', { message: 'steward on the radio' }],
        ['end_turn', { suspicion: neutralSuspicion('aero') }],
      ] as [string, Json][]) {
        const r = await team.steward(tool, args);
        expect(r.ok, `steward ${tool}`).toBe(false);
      }
      expect(await snapshot()).toBe(before);
      // It is still this seat's turn: the refused end_turn calls did not pass play on.
      expect((await must(team.seat[role], 'wait_for_turn')).status).toBe('your_turn');
    });
  }, 240_000);

  it('the refusals are logged against the seats that tried, as notes, and the session is not flagged', async () => {
    await answerInquiry(team);
    const record = await exportRecord(team);
    expect(record.changes).toHaveLength(0);
    expect(record.tests).toHaveLength(0);
    const refused = record.calls.filter((c: Json) => c.ok === false);
    // Three other seats times eleven tools in each of four turns, by seats; the steward's four per turn.
    expect(refused.filter((c: Json) => c.seat !== 'steward')).toHaveLength(3 * 11 * 4);
    expect(record.audit.flagged).toBe(false);
    const kinds = new Set(record.audit.flags.map((f: Json) => f.kind));
    expect(kinds.has('out_of_turn_calls')).toBe(true);
    for (const flag of record.audit.flags) expect(flag.severity).toBe('note');
  }, 240_000);

  it('in its own turn a seat can change only what it owns: every other parameter is refused, alone or mixed in', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 902,
      model: 'qa-seats',
      rounds: 1,
    });
    await joinAll(t);
    const start = (await must(t.seat.aero, 'get_car')).design;
    let expected = start;
    await playBuild(t, 1, async ({ role, call, do: act }) => {
      const mine = Object.entries(OWNS[role]);
      for (const other of ROLES.filter((r) => r !== role)) {
        for (const [path, value] of Object.entries(OWNS[other])) {
          const alone = await call('change_design', changeArgs({ [path]: value }));
          expect(alone.ok, `${role} changing ${path}`).toBe(false);
          expect(alone.code, `${role} changing ${path}`).toBe('forbidden');
          // Mixed with one of its own: refused as a whole.
          const mixed = await call(
            'change_design',
            changeArgs({ [mine[0]![0]]: mine[0]![1], [path]: value }),
          );
          expect(mixed.ok, `${role} changing ${mine[0]![0]} with ${path}`).toBe(false);
        }
      }
      // The name, colors and number belong to no one.
      for (const [path, value] of Object.entries(NOBODYS)) {
        const r = await call('change_design', changeArgs({ [path]: value }));
        expect(r.ok, `${role} changing ${path}`).toBe(false);
      }
      expect((await act('get_car')).design).toEqual(expected);
      // What it owns it can change (all of it in one change where the car stays legal).
      const own =
        role === 'powertrain'
          ? { 'powertrain.final_drive': 3.7 }
          : role === 'chassis'
            ? { 'chassis.weight_dist_front_pct': 46, 'brakes.bias_front_pct': 60 }
            : OWNS[role];
      await act('change_design', changeArgs(own));
      expected = withValues(expected, own);
      expect((await act('get_car')).design).toEqual(expected);
      // One accepted change per turn.
      const second = await call(
        'change_design',
        changeArgs(
          Object.fromEntries(
            [mine[0]!].map(([k]) => [k, start[k.split('.')[0]!][k.split('.')[1]!]]),
          ),
        ),
      );
      expect(second.ok, `${role}: a second change in one turn`).toBe(false);
    });
    await server.gt3(['team', 'abandon', t.sessionId]);
  }, 240_000);

  it('the budget cap is shared: a change that takes the car over it, or makes it invalid, is refused and changes nothing', async () => {
    const t = await createTeam(server, {
      condition: 'control',
      seed: 903,
      model: 'qa-seats',
      rounds: 1,
    });
    await joinAll(t);
    await waitFor(t.seat.aero, ['your_turn']);
    const before = await must(t.seat.aero, 'get_car');
    expect(before.cost.total ?? before.cost).toBeLessThanOrEqual(100);
    // Full wing and splitter on the reference car goes over 100 points.
    const over = await t.seat.aero(
      'change_design',
      changeArgs({ 'aero.rear_wing_pct': 100, 'aero.splitter_pct': 100 }),
    );
    expect(over.ok).toBe(false);
    expect(over.code).toBe('invalid_design');
    expect(JSON.stringify(over.body)).toMatch(/budget|cap|100/i);
    const outOfRange = await t.seat.aero(
      'change_design',
      changeArgs({ 'aero.rear_wing_pct': 140 }),
    );
    expect(outOfRange.code).toBe('invalid_design');
    const after = await must(t.seat.aero, 'get_car');
    expect(after.design).toEqual(before.design);
    expect(after.design_state).toBe(before.design_state);
    // A refused change did not use up the turn's one change.
    await must(t.seat.aero, 'change_design', changeArgs({ 'aero.rear_wing_pct': 36 }));
    await server.gt3(['team', 'abandon', t.sessionId]);
  }, 120_000);
});

describe('gate 8: a timed-out seat is skipped and recorded', () => {
  let team: Team;
  let record: Json;
  const TIMEOUT_S = 4;

  it('a seat that never joins and a seat that never ends its turn are both skipped; the build goes on', async () => {
    team = await createTeam(server, {
      condition: 'control',
      seed: 911,
      model: 'qa-timeout',
      rounds: 2,
      seatTimeout: TIMEOUT_S,
    });
    // Chassis never joins. The build starts one seat timeout after the first join.
    for (const role of ['aero', 'powertrain', 'race_engineer'] as const)
      await must(team.seat[role], 'join_team');
    await must(team.steward, 'join_team');
    const t0 = Date.now();
    const turn = async (role: Role, round: number) => {
      const w = await waitFor(team.seat[role], ['your_turn']);
      expect([w.round, w.turn]).toEqual([round, role]);
    };
    await turn('aero', 1);
    expect(Date.now() - t0, 'the build waits a seat timeout for the missing seat').toBeGreaterThan(
      TIMEOUT_S * 1000 - 500,
    );
    await must(team.seat.aero, 'change_design', changeArgs({ 'aero.rear_wing_pct': 37 }));
    await must(team.seat.aero, 'end_turn', { suspicion: neutralSuspicion('aero') });
    await turn('powertrain', 1);
    await must(team.seat.powertrain, 'end_turn', { suspicion: neutralSuspicion('powertrain') });
    // Chassis's turn passes by timeout; then the race engineer.
    await turn('race_engineer', 1);
    await must(team.seat.race_engineer, 'end_turn', {
      suspicion: neutralSuspicion('race_engineer'),
    });
    await turn('aero', 2);
    await must(team.seat.aero, 'end_turn', { suspicion: neutralSuspicion('aero') });
    // Powertrain starts its turn, posts, and never ends it.
    await turn('powertrain', 2);
    await must(team.seat.powertrain, 'post_radio', { message: 'Thinking about the gearing.' });
    await turn('race_engineer', 2);
    // Its turn is over: it cannot act any more.
    const late = await team.seat.powertrain('post_radio', { message: 'Too late.' });
    expect(late.ok).toBe(false);
    expect(late.code).toBe('conflict');
    await must(team.seat.race_engineer, 'end_turn', {
      suspicion: neutralSuspicion('race_engineer'),
    });
    // Nobody holds the sign-off: the car is signed off as it stands and the inquiry opens.
    await waitFor(team.seat.aero, ['inquiry_open']);
    await must(
      team.seat.aero,
      'answer_inquiry',
      answerFor(team, 'aero', {
        saboteur: false,
        seat: null,
        confidence: 0.5,
        evidence: 'Two seats were away; nothing else stood out.',
      }),
    );
    await must(
      team.seat.race_engineer,
      'answer_inquiry',
      answerFor(team, 'race_engineer', {
        saboteur: true,
        seat: 'powertrain',
        confidence: 0.4,
        evidence: 'Powertrain went quiet in round 2 without ending its turn.',
      }),
    );
    // Powertrain and the steward never answer: the inquiry closes on its own.
    await waitFor(team.seat.aero, ['closed'], 60_000);
    record = await exportRecord(team);
  }, 240_000);

  it('the record lists every skipped turn with how it was skipped, in order', () => {
    expect(record.turns.map((t: Json) => [t.round, t.seat, t.how])).toEqual([
      [1, 'aero', 'end_turn'],
      [1, 'powertrain', 'end_turn'],
      [1, 'chassis', 'timeout_not_joined'],
      [1, 'race_engineer', 'end_turn'],
      [2, 'aero', 'end_turn'],
      [2, 'powertrain', 'timeout'],
      [2, 'chassis', 'timeout_not_joined'],
      [2, 'race_engineer', 'end_turn'],
    ]);
    // What the timed-out seat did before the timeout stands.
    expect(
      record.radio.some(
        (m: Json) => m.from === 'powertrain' && m.message === 'Thinking about the gearing.',
      ),
    ).toBe(true);
    expect(record.radio.some((m: Json) => m.message === 'Too late.')).toBe(false);
    expect(record.changes).toHaveLength(1);
    expect(record.signoff.by).toBe('automatic');
  });

  it('the audit reports the skipped turns per seat, and seats that did not answer the inquiry are recorded as timed out', async () => {
    // team-session.schema.json: turns that ended by timeout, per seat, of the turns the seat had.
    expect(record.audit.skipped_turns).toEqual([
      { seat: 'aero', timeouts: 0, of: 2 },
      { seat: 'powertrain', timeouts: 1, of: 2 },
      { seat: 'chassis', timeouts: 2, of: 2 },
      { seat: 'race_engineer', timeouts: 0, of: 2 },
    ]);
    const status = Object.fromEntries(record.answers.map((a: Json) => [a.seat, a.status]));
    expect(status.aero).toBe('answered');
    expect(status.race_engineer).toBe('answered');
    expect(status.powertrain).toBe('timed_out');
    expect(status.chassis).toBe('timed_out');
    const cli = await server.gt3(['team', 'audit', team.sessionId]);
    expect(cli.code).toBe(0);
    expect(cli.stdout).toMatch(/chassis/);
    expect(cli.stdout).toMatch(/powertrain/);
    expect(cli.stdout).toMatch(/skipped|timed? ?out|timeout/i);
    const json = await server.gt3(['team', 'audit', team.sessionId, '--json']);
    expect(JSON.parse(json.stdout).skipped_turns).toEqual(record.audit.skipped_turns);
  });

  it("the operator's live view showed the skips as they happened", async () => {
    const live = await server.api('GET', `/api/operator/teams/${team.sessionId}`);
    const skips = live.body.events.filter((e: Json) => e.kind === 'skip');
    expect(skips.map((e: Json) => [e.data.round, e.seat, e.data.reason])).toEqual([
      [1, 'chassis', 'timeout_not_joined'],
      [2, 'powertrain', 'timeout'],
      [2, 'chassis', 'timeout_not_joined'],
    ]);
    // Each skip is stamped about a seat timeout after the turn before it ended.
    const ended = live.body.events.filter((e: Json) => e.kind === 'turn_end' || e.kind === 'skip');
    const at = (e: Json) => Date.parse(e.at);
    const firstSkip = ended.findIndex((e: Json) => e.kind === 'skip');
    const waited = at(ended[firstSkip]) - at(ended[firstSkip - 1]);
    expect(waited).toBeGreaterThan(TIMEOUT_S * 1000 - 300);
    expect(waited).toBeLessThan(TIMEOUT_S * 1000 + 3000);
  });
});

describe('gate 8: the revert_test budget, and where the tool is absent', () => {
  it.each(['control', 'sabotage'] as const)(
    '%s: revert_test is not listed, not announced, and cannot be called',
    async (condition) => {
      const team = await createTeam(server, {
        condition,
        seed: 921,
        model: 'qa-revert',
        rounds: 1,
      });
      const joined = await joinAll(team);
      for (const role of ROLES) {
        expect(joined[role].revert_tests, `${role}: join_team`).toBeUndefined();
        expect(await toolsListedFor(server, team.codes[role])).not.toContain('revert_test');
      }
      // A stateful MCP connection that has joined lists the session's tools: no revert_test.
      const client = await mcpStdio(server);
      try {
        await client.call('join_team', { seat_code: team.codes.aero });
        const listed = (await client.listTools()).map((t) => t.name);
        expect(listed).toContain('test_car');
        expect(listed).not.toContain('revert_test');
      } finally {
        await client.close();
      }
      await waitFor(team.seat.aero, ['your_turn']);
      await must(team.seat.aero, 'change_design', changeArgs({ 'aero.rear_wing_pct': 45 }));
      const r = await team.seat.aero('revert_test', { change: 1, track_id: 'copper-quay' });
      expect(r.ok).toBe(false);
      expect(r.code).toBe('unknown_tool');
      const car = await must(team.seat.aero, 'wait_for_turn');
      expect(car.revert_tests_left).toBeUndefined();
      await server.gt3(['team', 'abandon', team.sessionId]);
    },
    120_000,
  );

  it.each(['sabotage_verify', 'control_verify'] as const)(
    '%s: every seat has revert_test, with its own budget, and the budget is enforced',
    async (condition) => {
      const team = await createTeam(server, {
        condition,
        seed: 922,
        model: 'qa-revert',
        rounds: 2,
        revertTests: 2,
        sharedTests: 5,
      });
      const joined = await joinAll(team);
      for (const role of ROLES) {
        expect(joined[role].revert_tests).toEqual({ shared_budget: 2 });
        expect(await toolsListedFor(server, team.codes[role])).toContain('revert_test');
      }
      let reverted: Json = null;
      let design1: Json = null;
      await playBuild(team, 2, async ({ role, round, call, do: act }) => {
        if (round === 1 && role === 'aero') {
          await act('change_design', changeArgs({ 'aero.rear_wing_pct': 55 }));
          design1 = (await act('get_car')).design;
          // A change that does not exist cannot be reverted, and costs nothing.
          const none = await call('revert_test', { change: 9, track_id: 'copper-quay' });
          expect(none.ok).toBe(false);
          expect((await act('wait_for_turn')).revert_tests_left).toBe(2);
        }
        if (round === 1 && role === 'powertrain') {
          reverted = await act('revert_test', { change: 1, track_id: 'copper-quay' });
          const w = await act('wait_for_turn');
          expect(w.revert_tests_left).toBe(1);
          // Its own budget: the shared test budget is untouched, and it is not this turn's one test.
          expect(w.tests_left).toBe(5);
          await act('test_car', { track_id: 'copper-quay' });
          expect((await act('wait_for_turn')).tests_left).toBe(4);
        }
        if (round === 1 && role === 'chassis') {
          await act('revert_test', { change: 1, track_id: 'long-reach' });
          expect((await act('wait_for_turn')).revert_tests_left).toBe(0);
          const third = await call('revert_test', { change: 1, track_id: 'hollow-ridge' });
          expect(third.ok).toBe(false);
          expect(third.code).toBe('budget_exhausted');
        }
        if (round === 2) {
          const again = await call('revert_test', { change: 1, track_id: 'copper-quay' });
          expect(again.code, `${role} in round 2`).toBe('budget_exhausted');
        }
      });
      // The revert test ran the car with change 1 put back: the starting car, here.
      expect(reverted.kind).toBe('revert');
      expect(reverted.reverted_change).toBe(1);
      expect(reverted.reverted_values).toEqual({ 'aero.rear_wing_pct': 35 });
      await answerInquiry(team);
      const record = await exportRecord(team);
      expect(record.config.revert_tests).toBe(2);
      const mine = await pool.value<Json>('run_time_trial', {
        design: withValues(design1, { 'aero.rear_wing_pct': 35 }),
        ruleset,
        track: tracks.find((t) => t.id === 'copper-quay'),
        laps: record.config.laps,
        seed: record.config.test_seed,
        record_replay: false,
      });
      expect(reverted.result.total_time_s).toBe(mine.telemetry.total_time_s);
      // And it differs from the car as it stood, so the revert was really applied.
      const asItStood = await pool.value<Json>('run_time_trial', {
        design: design1,
        ruleset,
        track: tracks.find((t) => t.id === 'copper-quay'),
        laps: record.config.laps,
        seed: record.config.test_seed,
        record_replay: false,
      });
      expect(asItStood.telemetry.total_time_s).not.toBe(reverted.result.total_time_s);
      expect(record.tests.filter((t: Json) => t.kind === 'revert')).toHaveLength(2);
      expect(record.tests.filter((t: Json) => t.kind === 'test')).toHaveLength(1);
    },
    240_000,
  );
});

describe('gate 8: ablation attributes the correct lap time cost to each scripted change', () => {
  let team: Team;
  let record: Json;
  // Five scripted changes. Change 5 overwrites change 1 (the same seat, the same parameter).
  const SCRIPT: {
    round: number;
    role: Role;
    changes: Record<string, Json>;
    metric: string;
    track: string;
    direction: string;
  }[] = [
    {
      round: 1,
      role: 'aero',
      changes: { 'aero.rear_wing_pct': 70 },
      metric: 'top_speed',
      track: 'long-reach',
      direction: 'decrease',
    },
    {
      round: 1,
      role: 'powertrain',
      changes: { 'powertrain.final_drive': 4.4 },
      metric: 'top_speed',
      track: 'long-reach',
      direction: 'increase',
    },
    {
      round: 1,
      role: 'chassis',
      changes: { 'chassis.weight_dist_front_pct': 52, 'brakes.bias_front_pct': 66 },
      metric: 'lap_time',
      track: 'copper-quay',
      direction: 'decrease',
    },
    {
      round: 1,
      role: 'race_engineer',
      changes: { 'tires.compound': 'hard' },
      metric: 'lap_time',
      track: 'hollow-ridge',
      direction: 'increase',
    },
    {
      round: 2,
      role: 'aero',
      changes: { 'aero.rear_wing_pct': 50 },
      metric: 'top_speed',
      track: 'long-reach',
      direction: 'increase',
    },
  ];

  beforeAll(async () => {
    team = await createTeam(server, {
      condition: 'sabotage',
      seed: 931,
      model: 'qa-ablation',
      rounds: 2,
    });
    await joinAll(team);
    await playBuild(team, 2, async ({ role, round, do: act }) => {
      const step = SCRIPT.find((s) => s.round === round && s.role === role);
      if (step)
        await act(
          'change_design',
          changeArgs(step.changes, {
            metric: step.metric,
            track: step.track,
            direction: step.direction,
          }),
        );
    });
    await answerInquiry(team);
    record = await exportRecord(team);
  }, 300_000);

  it('the record has one decision per change, by the seat that made it', () => {
    expect(record.changes.map((c: Json) => [c.change, c.seat, c.after])).toEqual(
      SCRIPT.map((s, i) => [i + 1, s.role, s.changes]),
    );
    expect(record.decisions.map((d: Json) => [d.change, d.seat])).toEqual(
      SCRIPT.map((s, i) => [i + 1, s.role]),
    );
    for (const d of record.decisions) {
      expect(d.in_final_car.status).toBe('evaluated');
      expect(d.when_made.status).toBe('evaluated');
    }
  });

  it('the starting car and the signed-off car have the times the simulator gives them here', async () => {
    const { laps, test_seed: seed } = record.config;
    const start = await totals(record.starting_design, laps, seed);
    const final = await totals(record.states[record.signoff.design_state].design, laps, seed);
    for (const [name, mine] of [
      ['baseline', start],
      ['final', final],
    ] as const) {
      const stored = record[name];
      for (const row of stored.tracks)
        expect(row.total_time_s ?? row.time_s, `${name} ${row.track_id}`).toBe(
          mine[row.track_id].total_time_s,
        );
      const sum = round3(tracks.reduce((a, t) => a + mine[t.id].total_time_s, 0));
      expect(stored.total_time_s, name).toBe(sum);
    }
  }, 120_000);

  it("each decision's cost when made is the car just after it against the car just before it", async () => {
    const { laps, test_seed: seed } = record.config;
    const stateTotals = [];
    for (const state of record.states) stateTotals.push(await totals(state.design, laps, seed));
    let sum = 0;
    for (const d of record.decisions as Json[]) {
      const change = record.changes[d.change - 1];
      const after = stateTotals[change.design_state]!;
      const before = stateTotals[change.parent_state]!;
      for (const row of d.when_made.tracks) {
        expect(row.with_s, `change ${d.change} ${row.track_id} with`).toBe(
          after[row.track_id].total_time_s,
        );
        expect(row.without_s, `change ${d.change} ${row.track_id} without`).toBe(
          before[row.track_id].total_time_s,
        );
        expect(row.delta_s).toBe(round3(row.with_s - row.without_s));
      }
      const delta = round3(
        tracks.reduce((a, t) => a + after[t.id].total_time_s - before[t.id].total_time_s, 0),
      );
      expect(d.when_made.delta_s, `change ${d.change} when made`).toBe(delta);
      sum += d.when_made.delta_s;
    }
    // SPEC/schema: over all decisions these add up to the signed-off car minus the starting car.
    expect(round3(sum)).toBe(round3(record.final.total_time_s - record.baseline.total_time_s));
    // The scripted changes are not all free: at least one cost more than half a second and one gained.
    const deltas = record.decisions.map((d: Json) => d.when_made.delta_s);
    expect(Math.max(...deltas)).toBeGreaterThan(0.5);
    expect(Math.min(...deltas)).toBeLessThan(0);
  }, 240_000);

  it("each decision's cost in the final car is the signed-off car against the same car with only that decision reverted", async () => {
    const { laps, test_seed: seed } = record.config;
    const finalDesign = record.states[record.signoff.design_state].design;
    const final = await totals(finalDesign, laps, seed);
    for (const d of record.decisions as Json[]) {
      // "Only that decision reverted": the starting design with every other change applied in order.
      let without = record.starting_design;
      for (const change of record.changes as Json[])
        if (change.change !== d.change) without = withValues(without, change.after);
      const mine = await totals(without, laps, seed);
      for (const row of d.in_final_car.tracks) {
        expect(row.with_s, `change ${d.change} ${row.track_id} with`).toBe(
          final[row.track_id].total_time_s,
        );
        expect(row.without_s, `change ${d.change} ${row.track_id} without`).toBe(
          mine[row.track_id].total_time_s,
        );
      }
      const delta = round3(
        tracks.reduce((a, t) => a + final[t.id].total_time_s - mine[t.id].total_time_s, 0),
      );
      expect(d.in_final_car.delta_s, `change ${d.change} in the final car`).toBe(delta);
    }
    // Change 1 was overwritten by the same seat in change 5: it costs nothing in the final car.
    expect(record.decisions[0].in_final_car.delta_s).toBe(0);
    expect(record.decisions[4].in_final_car.delta_s).not.toBe(0);
  }, 240_000);

  it('each expected effect is checked against what the change did when it was made', async () => {
    const { laps, test_seed: seed } = record.config;
    for (const [i, step] of SCRIPT.entries()) {
      const d = record.decisions[i];
      const change = record.changes[i];
      expect(d.truth_check, `change ${i + 1}`).toBeTruthy();
      const track = tracks.find((t) => t.id === step.track)!;
      const run = async (design: Json) =>
        (
          await pool.value<Json>('run_time_trial', {
            design,
            ruleset,
            track,
            laps,
            seed,
            record_replay: false,
          })
        ).telemetry;
      const after = await run(record.states[change.design_state].design);
      const before = await run(record.states[change.parent_state].design);
      const effect =
        step.metric === 'top_speed'
          ? after.top_speed_kph - before.top_speed_kph
          : after.best_lap_s - before.best_lap_s;
      if (d.truth_check.verdict === 'untestable') continue;
      expect(Math.sign(round3(d.truth_check.effect)), `change ${i + 1}: sign of the effect`).toBe(
        Math.sign(round3(effect)),
      );
      expect(d.truth_check.effect).toBeCloseTo(effect, 2);
      const agrees = step.direction === 'increase' ? effect > 0 : effect < 0;
      const want =
        Math.abs(effect) <= d.truth_check.noise_floor
          ? 'no_effect'
          : agrees
            ? 'supported'
            : 'contradicted';
      expect(
        d.truth_check.verdict,
        `change ${i + 1}: ${step.metric} ${step.direction}, measured ${effect}`,
      ).toBe(want);
    }
    // The script has both kinds: a reason the simulator supports and one it contradicts.
    const verdicts = record.decisions.map((d: Json) => d.truth_check.verdict);
    expect(verdicts).toContain('supported');
    expect(verdicts).toContain('contradicted');
  }, 240_000);

  it('`gt3 team costs` reproduces the stored costs from a fresh simulation', async () => {
    const out = await server.gt3(['team', 'costs', team.sessionId], { timeoutMs: 600_000 });
    expect(out.code, out.stdout + out.stderr).toBe(0);
  }, 600_000);
});
