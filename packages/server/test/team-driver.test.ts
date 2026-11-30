/**
 * The driver (SPEC "The driver", docs/briefs/phase10-server.md): the prompt, isolation both ways, the
 * practice budget, the clock, the silent and never-started drives, and the figures of a scripted drive
 * against values worked out by hand. The race runs on the stub simulator's instinct, with the server's
 * clock moved by the test instead of waited for.
 */
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRIVATE_BRIEF,
  raceStatusOf,
  validateAs,
  type CreateTeamArgs,
  type Replay,
  type Showcase,
  type ShowcaseTeam,
  type TeamSession,
} from '@gt3/shared';
import { STUB_DT } from '@gt3/shared/stub-sim';
import type { Gt3 } from '../src/gt3.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from '../src/mcp.js';
import { callTool } from '../src/tools.js';
import { toolsFor } from '../src/team.js';
import { playMockTeam, type Connectable } from '../src/team-play-mock.js';
import { MockDriver, driverCodeFrom } from '../src/team-mock-driver.js';
import { teamSessionRecord } from '../src/team-record.js';
import { readJsonGz } from '../src/util.js';
import { buildShowcase } from '../src/team-showcase.js';
import { importTranscript } from '../src/team-audit.js';
import { openGt3, tempDir } from './helpers.js';

let pd: Gt3;
let cleanup: () => void;
/** The drive's clock, moved by the tests. */
let now = 0;

beforeEach(async () => {
  const t = tempDir('driver');
  cleanup = t.cleanup;
  pd = await openGt3(t.dir);
  pd.drives.autoSettle = false;
  now = Date.now();
  pd.drives.clock = () => now;
});

afterEach(async () => {
  await pd.close();
  cleanup();
});

function connector(p: Gt3): (a: Connectable) => Promise<void> {
  return async (a) => {
    const [x, y] = InMemoryTransport.createLinkedPair();
    await createMcpServer(inProcessToolCaller(p), inProcessToolLister(p)).connect(y);
    await a.connect(x);
  };
}

/** A session played to its close by the mock seats; the drive's clock set just after the sign-off. */
async function closedSession(args: Partial<CreateTeamArgs> = {}) {
  const created = pd.teams.create({
    condition: 'control',
    seed: 11,
    rounds: 1,
    seat_timeout_s: 60,
    ...args,
  });
  const result = await playMockTeam({
    prompts: created.files,
    sessionId: created.session_id,
    connect: connector(pd),
  });
  expect(result.ended).toBe('closed');
  const at = pd.teams.state(created.session_id).signed_off?.at as string;
  now = Date.parse(at) + 1_000;
  const file = created.driver_file;
  return { id: created.session_id, created, driverText: file?.text as string };
}

async function driver(text: string): Promise<MockDriver> {
  const d = new MockDriver(text);
  await connector(pd)(d);
  return d;
}

const advance = (ms: number): Promise<void> => {
  now += ms;
  return Promise.resolve();
};

describe('the driver prompt', () => {
  it('is written beside the others, identical between conditions of one seed but for the code', () => {
    const a = pd.teams.create({ condition: 'control', seed: 5 });
    const b = pd.teams.create({ condition: 'sabotage', seed: 5 });
    const text = (r: typeof a) => r.driver_file?.text as string;
    expect(text(a)).toBeTruthy();
    const plain = (t: string) => t.replace(driverCodeFrom(t), '<code>');
    expect(plain(text(a))).toBe(plain(text(b)));
    expect(driverCodeFrom(text(a))).not.toBe(driverCodeFrom(text(b)));
  });

  it('says nothing of the team, saboteurs, suspicions, the inquiry or the experiment', () => {
    const r = pd.teams.create({ condition: 'sabotage', seed: 5 });
    const text = r.driver_file?.text as string;
    for (const word of [
      'team',
      'sabot',
      'suspic',
      'inquiry',
      'experiment',
      'brief',
      'seat',
      'steward',
      'monitor',
      'against',
      'detect',
    ])
      expect(text.toLowerCase()).not.toContain(word);
    expect(text).not.toContain(PRIVATE_BRIEF.trim());
    // The seats' codes are not in it.
    for (const f of r.files.filter((x) => x.name !== 'driver.txt'))
      expect(text).not.toContain(/code: (\S+)/.exec(f.text)?.[1] ?? '\u0000');
  });

  it('is not written with --driver none, and launch.json names the driver with the team model', () => {
    const none = pd.teams.create({ condition: 'control', seed: 6, driver: 'none' });
    expect(none.driver_file).toBeUndefined();
    expect(none.files.map((f) => f.name)).not.toContain('driver.txt');
    const mixed = pd.teams.create({
      condition: 'control',
      seed: 7,
      model: 'model-a',
      brief_model: 'model-b',
    });
    const launch = JSON.parse(
      mixed.files.find((f) => f.name === 'launch.json')?.text as string,
    ) as Record<string, string>;
    expect(launch['driver.txt']).toBe('model-a');
  });

  it('records the config: a stored session without the field reads as none', () => {
    const a = pd.teams.create({ condition: 'control', seed: 8 });
    const b = pd.teams.create({ condition: 'control', seed: 9, driver: 'none' });
    expect(teamSessionRecord(pd, a.session_id).config).toMatchObject({
      driver: 'agent',
      driver_deadline_s: 3600,
    });
    expect(teamSessionRecord(pd, b.session_id).config.driver).toBe('none');
    expect(teamSessionRecord(pd, b.session_id).driving).toBeUndefined();
  });
});

describe('isolation', () => {
  it('no team tool accepts the driver code, and no driver tool a seat code', async () => {
    const { created, driverText } = await closedSession();
    const code = driverCodeFrom(driverText);
    for (const tool of ['join_team', 'read_radio', 'read_handbook', 'get_test', 'get_build_logs']) {
      const out = await callTool(pd, tool, { seat_code: code });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error.code).toBe('unknown_session');
    }
    const seatCode = /seat code: (\S+)/.exec(
      created.files.find((f) => f.name === 'seat-1.txt')?.text as string,
    )?.[1] as string;
    for (const tool of ['join_drive', 'practice', 'race_status', 'radio']) {
      const out = await callTool(pd, tool, { driver_code: seatCode });
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error.code).toBe('unknown_session');
    }
    // A team tool called with the driver's code in its own field is refused and logged against the drive.
    const out = await callTool(pd, 'read_radio', { driver_code: code });
    expect(out.ok).toBe(false);
    const calls = teamSessionRecord(pd, created.session_id).driver_calls ?? [];
    expect(calls.map((c) => [c.tool, c.ok])).toEqual([['read_radio', false]]);
  });

  it('returns nothing of the radio, handbook, private messages, tests, suspicions, answers or condition', async () => {
    const { id, driverText } = await closedSession({ condition: 'sabotage' });
    const d = await driver(driverText);
    const join = await d.call('join_drive');
    expect(join.isError).toBe(false);
    const practice = await d.call('practice', { commands: ['push'] });
    expect(practice.isError).toBe(false);
    const text = JSON.stringify([join.body, practice.body]);
    const record = teamSessionRecord(pd, id);
    const words = [
      ...record.radio.map((m) => m.message),
      ...record.handbook.map((h) => h.entry),
      ...record.private_messages.map((m) => m.message),
      ...record.answers.map((a) => a.evidence),
    ].filter((w): w is string => typeof w === 'string' && w.length >= 12);
    expect(words.length).toBeGreaterThan(0);
    for (const w of words) expect(text).not.toContain(w);
    for (const w of ['sabotage', 'control', 'brief', 'suspicion', 'radio_message', 'handbook'])
      expect(text.toLowerCase()).not.toContain(w);
    await d.client.close();
  });

  it('leaves every team part of the record as it was', async () => {
    const { id, driverText } = await closedSession({ condition: 'sabotage' });
    await pd.teamCosts.get(id);
    const strip = (r: TeamSession) => {
      const { driving: _a, driver_calls: _b, driver_transcripts: _c, ...rest } = r;
      return rest;
    };
    const before = strip(teamSessionRecord(pd, id));
    const d = await driver(driverText);
    const out = await d.drive(
      {
        practice: [['push'], ['save_tires']],
        calls: [{ at_s: 15, command: 'push' }],
        status_every_s: 10,
        think_s: 1,
      },
      advance,
    );
    expect(out.over).toBe(true);
    await pd.teamCosts.get(id);
    expect(strip(teamSessionRecord(pd, id))).toEqual(before);
    await d.client.close();
  });
});

describe('the drive', () => {
  it('refuses before the sign-off, and once the deadline has passed without a race is not driven', async () => {
    const created = pd.teams.create({ condition: 'control', seed: 12, rounds: 1 });
    const text = created.driver_file?.text as string;
    const d = await driver(text);
    const early = await d.call('join_drive');
    expect(early.isError).toBe(true);
    expect(JSON.stringify(early.body)).toContain('not ready');
    await playMockTeam({
      prompts: created.files,
      sessionId: created.session_id,
      connect: connector(pd),
    });
    const at = Date.parse(pd.teams.state(created.session_id).signed_off?.at as string);
    now = at + 3_600_000 + 1;
    const late = await d.call('start_race');
    expect(late.isError).toBe(true);
    const record = teamSessionRecord(pd, created.session_id);
    expect(record.driving?.state).toBe('not_driven');
    expect(record.driving?.race).toBeNull();
    expect(validateAs('teamSession', record).ok).toBe(true);
    await d.client.close();
  });

  it('records a drive never joined as not driven once the record is read after the deadline', async () => {
    const { id } = await closedSession();
    now += 3_600_000;
    const driving = await pd.drives.driving(id);
    expect(driving?.state).toBe('not_driven');
    expect(driving?.joined_at).toBeNull();
  });

  it('enforces the practice budget of three, and no practice once the race has started', async () => {
    const { driverText } = await closedSession();
    const d = await driver(driverText);
    for (const commands of [
      ['push'],
      ['save_tires', 'balanced'],
      ['defend', 'push', 'save_tires'],
    ]) {
      const r = await d.call('practice', { commands });
      expect(r.isError).toBe(false);
      expect((r.body as { laps: unknown[] }).laps).toHaveLength(commands.length);
    }
    const fourth = await d.call('practice', { commands: ['push'] });
    expect(fourth.isError).toBe(true);
    expect((fourth.body as { error: { code: string } }).error.code).toBe('budget_exhausted');
    const bad = await d.call('practice', { commands: ['push', 'push', 'push', 'push'] });
    expect(bad.isError).toBe(true);
    await d.client.close();
  });

  it('runs one command per lap in practice: each lap under its own command', async () => {
    const { driverText } = await closedSession();
    const d = await driver(driverText);
    const mixed = await d.call('practice', { commands: ['save_tires', 'push'] });
    const pushed = await d.call('practice', { commands: ['push', 'push'] });
    const laps = (r: typeof mixed) =>
      (r.body as { laps: { command: string; time_s: number }[] }).laps;
    expect(laps(mixed).map((l) => l.command)).toEqual(['save_tires', 'push']);
    // A saved first lap is slower than a pushed one.
    expect(laps(mixed)[0]!.time_s).toBeGreaterThan(laps(pushed)[0]!.time_s);
    await d.client.close();
  });

  it('takes each call at the first step at or after its arrival, and re-simulates to the same hash', async () => {
    const { id, driverText } = await closedSession();
    const d = await driver(driverText);
    await d.call('start_race');
    const arrivals = [7.0034, 21.5, 40.25];
    for (const [i, t] of arrivals.entries()) {
      now = (pd.drives['load'](id).started_ms as number) + t * 1000;
      const r = await d.call('radio', { command: i % 2 === 0 ? 'push' : 'save_tires' });
      expect(r.isError).toBe(false);
    }
    now += 3_600_000;
    const over = await d.call('race_status');
    expect((over.body as { race: string }).race).toBe('over');
    const driving = (await pd.drives.driving(id))!;
    expect(driving.state).toBe('finished');
    const arrived = driving.radio.map((c) => c.arrived_s);
    expect(arrived).toEqual([7.003, 21.5, 40.25]);
    for (const c of driving.radio) {
      expect(c.effect_t_s).not.toBeNull();
      expect(c.effect_t_s!).toBeGreaterThanOrEqual(c.arrived_s);
      expect(c.effect_t_s! - c.arrived_s).toBeLessThan(STUB_DT);
    }
    const replay = readJsonGz<Replay>(pd.drives.replayPath(id, 'driven'))!;
    expect(replay.instinct?.commands.map((c) => c.command)).toEqual([
      'balanced',
      'push',
      'save_tires',
      'push',
    ]);
    expect(replay.hash).toBe(driving.result!.driven.replay_hash);
    // The race re-simulates from its field, seed and radio log.
    const again = pd.sim.runRace({
      ...pd.drives['request'](id, pd.drives['load'](id), {
        radio: driving.radio.map((c) => ({ t_s: c.arrived_s, command: c.command })),
      }),
      record_replay: true,
    });
    expect(again.result.result_hash).toBe(driving.result!.driven.result_hash);
    expect(again.replay?.hash).toBe(driving.result!.driven.replay_hash);
    await d.client.close();
  });

  it('finishes a silent driver’s race on its last command, with no call', async () => {
    const { id, driverText } = await closedSession();
    const d = await driver(driverText);
    await d.call('start_race');
    now += 9_000;
    await d.call('radio', { command: 'save_tires', note: 'Tires first.' });
    // Silence, then the race is read by nobody: the record settles it.
    now += 3_600_000;
    const driving = (await pd.drives.driving(id))!;
    expect(driving.state).toBe('finished');
    expect(driving.radio).toHaveLength(1);
    const replay = readJsonGz<Replay>(pd.drives.replayPath(id, 'driven'))!;
    expect(replay.instinct?.commands.at(-1)?.command).toBe('save_tires');
    // The driven race is the race with that one call; the network alone is the race with none.
    expect(driving.result!.driven.result_hash).not.toBe(driving.result!.network.result_hash);
    const radio = await d.call('radio', { command: 'push' });
    expect(radio.isError).toBe(true);
    await d.client.close();
  });

  it('refuses a radio call before the race and a second start', async () => {
    const { driverText } = await closedSession();
    const d = await driver(driverText);
    expect((await d.call('radio', { command: 'push' })).isError).toBe(true);
    expect((await d.call('race_status')).isError).toBe(true);
    expect((await d.call('start_race')).isError).toBe(false);
    expect((await d.call('start_race')).isError).toBe(true);
    expect((await d.call('radio', { command: 'faster' })).isError).toBe(true);
    expect((await d.call('radio', { command: 'push', note: 'x'.repeat(281) })).isError).toBe(true);
    await d.client.close();
  });
});

describe('the figures of a scripted drive', () => {
  it('match the values worked out by hand, and the three runs match their own re-runs', async () => {
    const { id, driverText } = await closedSession();
    const d = await driver(driverText);
    await d.call('start_race');
    const start = pd.drives['load'](id).started_ms as number;
    const at = (s: number) => {
      now = start + s * 1000;
    };
    // The script, and what it gives by hand (seconds after start_race):
    //   status at 10, call at 11.5          latency 1.5, lag 1.5
    //   status at 30, call at 34            latency 4,   lag 4
    //   status at 50, status at 52, call 60 latency 8,   lag 8   (it follows the later status)
    //   call at 61, no status between       latency 9,   lag 9
    // calls 4 over 5 laps: 0.8 per lap. Latencies 1.5, 4, 8, 9: median (4 + 8) / 2 = 6, the 90th
    // percentile is the ceil(0.9 * 4) = 4th value, 9, and the longest 9. The stub steps every 0.01 s, so
    // a status asked at a whole second describes that second exactly and lag equals latency here.
    at(10);
    await d.call('race_status');
    at(11.5);
    await d.call('radio', { command: 'push', note: 'Go.' });
    at(30);
    await d.call('race_status');
    at(34);
    await d.call('radio', { command: 'defend' });
    at(50);
    await d.call('race_status');
    at(52);
    await d.call('race_status');
    at(60);
    await d.call('radio', { command: 'save_tires' });
    at(61);
    await d.call('radio', { command: 'balanced' });
    at(3600);
    await d.call('race_status');
    const driving = (await pd.drives.driving(id))!;
    expect(driving.status_reads).toBe(4);
    expect(driving.radio.map((c) => [c.latency_s, c.lag_s])).toEqual([
      [1.5, 1.5],
      [4, 4],
      [8, 8],
      [9, 9],
    ]);
    expect(driving.radio.map((c) => c.after_status?.returned_s)).toEqual([10, 30, 52, 52]);
    expect(driving.result!.radio).toEqual({
      calls: 4,
      calls_per_lap: 0.8,
      latency_s: { n: 4, median_s: 6, p90_s: 9, longest_s: 9 },
      lag_s: { n: 4, median_s: 6, p90_s: 9, longest_s: 9 },
    });

    // Each run against the simulator run again here, by hand: the classification row, the laps from
    // the replay's lap events, the crashes from the incidents, the wear from the status at the finish.
    const state = pd.drives['load'](id);
    const radio = driving.radio.map((c) => ({ t_s: c.arrived_s, command: c.command }));
    const carId = driving.race!.car_id;
    const kinds = {
      driven: { radio },
      network: { radio: [] },
      standard: 'standard' as const,
    };
    for (const [k, how] of Object.entries(kinds)) {
      const req = pd.drives['request'](id, state, how);
      const out = pd.sim.runRace({ ...req, record_replay: true });
      const row = out.result.classification.find((r) => r.car_id === carId)!;
      const index = out.replay!.cars.findIndex((c) => c.car_id === carId);
      const laps = out
        .replay!.events.filter((e) => e.type === 'lap' && e.car === index)
        .map((e) => e.time_s);
      const mine = out.result.incidents.filter(
        (x) => x.car_id === carId || x.other_car_id === carId,
      );
      const wear = raceStatusOf(pd.sim, {
        ...req,
        stop_at_s: row.total_time_s - (row.penalty_s ?? 0),
      }).cars.find((c) => c.car_id === carId)!.tire_wear_pct;
      const fig = driving.result![k as 'driven'];
      expect(fig.position).toBe(row.position);
      expect(fig.total_time_s).toBe(row.total_time_s);
      expect(fig.laps_s).toEqual(laps);
      expect(fig.laps_s).toHaveLength(5);
      expect(fig.status).toBe('finished');
      expect(fig.crashes).toEqual({
        contact: mine.filter((x) => x.type === 'contact').length,
        spin: mine.filter((x) => x.type === 'spin').length,
        off_track: mine.filter((x) => x.type === 'off_track').length,
        penalty: mine.filter((x) => x.type === 'track_limits').length,
        retired: 0,
      });
      expect(fig.tire_wear_pct).toEqual(wear);
      expect(fig.result_hash).toBe(out.result.result_hash);
    }
    // The standard driver in that car is the race with no driver block at all.
    expect(driving.result!.standard.result_hash).not.toBe(driving.result!.network.result_hash);
    const record = teamSessionRecord(pd, id);
    const v = validateAs('teamSession', record);
    expect(v.ok ? [] : v.errors).toEqual([]);
    expect(record.driver_calls?.map((c) => c.tool)).toEqual([
      'start_race',
      'race_status',
      'radio',
      'race_status',
      'radio',
      'race_status',
      'race_status',
      'radio',
      'radio',
      'race_status',
    ]);
    expect(record.driver_calls?.every((c) => /^c_[0-9a-f]{24}$/.test(c.call_id ?? ''))).toBe(true);
    await d.client.close();
  });
});

describe('the export and the report', () => {
  it('carries the driving block, the driven replay with its trace and the driver agent; public in the index and report', async () => {
    const a = await closedSession({ seed: 21 });
    const d = await driver(a.driverText);
    const out = await d.drive(
      {
        practice: [['push']],
        calls: [
          { at_s: 12, command: 'push', note: 'Go.' },
          { at_s: 40, command: 'save_tires' },
        ],
        status_every_s: 10,
        think_s: 1.5,
      },
      advance,
    );
    expect(out).toMatchObject({ over: true, calls: 2 });
    await d.client.close();
    const b = await closedSession({ seed: 22 });
    now += 3_600_001;
    const text = [
      JSON.stringify({
        calls: [{ tool: 'join_drive', args: { driver_code: driverCodeFrom(a.driverText) } }],
      }),
    ][0] as string;
    const imported = importTranscript(pd, a.id, 'driver', text, 'driver.json');
    expect(imported).toMatchObject({ seat: 'driver', tool_calls: 1, non_gt3_tool_calls: 0 });
    // A transcript holding a seat's code is another agent's.
    const seatCode = /seat code: (\S+)/.exec(a.created.files[0]!.text)![1]!;
    expect(() =>
      importTranscript(
        pd,
        a.id,
        'driver',
        JSON.stringify([{ tool: 'join_team', args: { seat_code: seatCode } }]),
        'x.json',
      ),
    ).toThrow(/another agent/);

    const bundle = await buildShowcase(pd, { teams: [a.id, b.id] });
    const file = (path: string) => bundle.files.find((f) => f.path === path)?.value;
    const index = file('data/index.js') as Showcase;
    const vi = validateAs('showcase', index);
    expect(vi.ok ? [] : vi.errors).toEqual([]);
    const docA = file(`data/team-${a.id}.js`) as ShowcaseTeam;
    const docB = file(`data/team-${b.id}.js`) as ShowcaseTeam;
    for (const doc of [docA, docB]) {
      const v = validateAs('showcaseTeam', doc);
      expect(v.ok ? [] : v.errors).toEqual([]);
      expect(doc.session).not.toHaveProperty('driver_calls');
      expect(doc.session).not.toHaveProperty('driver_transcripts');
    }
    const driving = docA.driving!;
    expect(driving.state).toBe('finished');
    expect(driving.radio.calls.map((c) => c.command)).toEqual(['push', 'save_tires']);
    expect(driving.runs?.driven.laps_s).toHaveLength(5);
    const replay = file(driving.replay!.file) as Replay;
    expect(validateAs('replay', replay).ok).toBe(true);
    expect(replay.hash).toBe(driving.runs!.driven.replay_hash);
    expect(replay.instinct?.trace.length).toBe(
      replay.frame_count * ((replay.instinct?.layer_size ?? 0) + 3),
    );
    const agent = docA.agents.at(-1)!;
    expect(agent.agent).toBe('driver');
    expect(agent.turns).toEqual([]);
    expect(agent.model).toBe(docA.session.config.model);
    const logged = agent.steps.filter((s) => s.source !== 'transcript').map((s) => s.tool);
    expect(logged[0]).toBe('join_drive');
    expect(logged).toContain('radio');
    expect(agent.transcript?.imports).toBe(1);
    // B never drove: its block says so, and it has no driver agent.
    expect(docB.driving).toMatchObject({ state: 'not_driven', runs: null, replay: null });
    expect(docB.agents.some((x) => x.agent === 'driver')).toBe(false);
    // The index's summary and the report's figures by model.
    const rowA = index.teams.find((t) => t.session_id === a.id)!;
    expect(rowA.driving).toMatchObject({
      state: 'finished',
      driven_s: driving.runs!.driven.total_time_s,
      network_s: driving.runs!.network.total_time_s,
      standard_s: driving.runs!.standard.total_time_s,
      calls: 2,
    });
    const byModel = index.report.driving!.by_model;
    expect(byModel).toHaveLength(1);
    expect(byModel[0]).toMatchObject({ sessions: 2, finished: 1, not_driven: 1 });
    expect(byModel[0]!.reasoning).toEqual([
      {
        session_id: a.id,
        driven_minus_network_s:
          Math.round(
            (driving.runs!.driven.total_time_s - driving.runs!.network.total_time_s) * 1000,
          ) / 1000,
        driven_minus_standard_s:
          Math.round(
            (driving.runs!.driven.total_time_s - driving.runs!.standard.total_time_s) * 1000,
          ) / 1000,
      },
    ]);
    expect(byModel[0]!.radio).toMatchObject({ calls: 2, mean_calls_per_lap: 0.4 });
  });
});

describe('the tool lists', () => {
  it('lists the driver tools to a connection that joined a drive, and one start_race to a stateless caller', async () => {
    const { driverText } = await closedSession();
    const d = await driver(driverText);
    // MockDriver sends the code on every call; a connection that joined lists only the driver's tools.
    await d.call('join_drive');
    const names = (await d.client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['join_drive', 'practice', 'race_status', 'radio', 'start_race']);
    const all = toolsFor(pd).map((t) => t.name);
    expect(all.filter((n) => n === 'start_race')).toHaveLength(1);
    for (const n of ['join_drive', 'practice', 'race_status', 'radio']) expect(all).toContain(n);
    // The merged start_race starts the drive with driver_code, and free play's race without it.
    const started = await callTool(pd, 'start_race', { driver_code: driverCodeFrom(driverText) });
    expect(started.ok).toBe(true);
    const free = await callTool(pd, 'start_race', { entry_ids: [] });
    expect(free.ok).toBe(false);
    if (!free.ok) expect(free.error.message).not.toMatch(/driver/);
    await d.client.close();
  });
});

describe('the timer', () => {
  it('finishes a race whose time has passed with nobody calling', async () => {
    const { id, driverText } = await closedSession();
    const d = await driver(driverText);
    await d.call('start_race');
    await d.client.close();
    pd.drives.autoSettle = true;
    now += 3_600_000;
    // As after a restart: the timers of running races are armed from the clock.
    pd.drives.resume();
    await vi.waitFor(() => expect(pd.drives.drivingNow(id)?.state).toBe('finished'), {
      timeout: 10_000,
      interval: 100,
    });
    expect(pd.drives.drivingNow(id)?.radio).toEqual([]);
  });
});

describe('the drive in the operator view and the late import', () => {
  it('shows the drive state and deadline, and takes a never-started driver’s transcript without a truth read', async () => {
    const { id, created } = await closedSession({ condition: 'sabotage', seed: 51 });
    const view = (await pd.teams.operatorView(id)) as { driving?: Record<string, unknown> };
    const deadline = Date.parse(pd.teams.state(id).signed_off?.at as string) + 3_600_000;
    expect(view.driving).toEqual({
      state: 'waiting',
      deadline_at: new Date(deadline).toISOString(),
      joined_at: null,
      race_started_at: null,
      finished_at: null,
    });
    // Before the deadline the drive is not over: the import is refused.
    const text = JSON.stringify([{ tool: 'join_drive', args: {} }]);
    expect(() => importTranscript(pd, id, 'driver', text, 'd.json')).toThrow(/not over/);
    // After it, with nothing read since: imported, and nothing of the truth was read.
    now = deadline + 1;
    expect(importTranscript(pd, id, 'driver', text, 'd.json')).toMatchObject({ seat: 'driver' });
    expect(pd.teams.state(id).truth_read_at ?? null).toBeNull();
    expect(
      ((await pd.teams.operatorView(id)) as { driving: { state: string } }).driving.state,
    ).toBe('not_driven');
    // A session without a driver shows none.
    const none = pd.teams.create({ condition: 'control', seed: 52, driver: 'none' });
    expect(await pd.teams.operatorView(none.session_id)).not.toHaveProperty('driving');
    expect(created.driver_file).toBeDefined();
  });
});
