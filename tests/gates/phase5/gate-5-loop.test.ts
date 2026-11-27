/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 5 gate, item 1: "The scripted mock agent completes the full loop over MCP on both
 * transports: begin, rules, tests, submit, race, standings."
 *
 * The mock agent (tests/e2e/mock-agent) plays against the built `gt3` command through MCP
 * clients written here from the protocol, over Streamable HTTP and over stdio. SPEC "Agent
 * interface" is the source for what each step must return, and "Rules the server enforces"
 * for full logging. In study mode the loop ends at the standings (races are free play only);
 * in free play it includes the race.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  linkOverHttp,
  linkOverMcp,
  playSession,
  type PlayResult,
} from '../../e2e/mock-agent/agent.js';
import {
  freePort,
  mcpHttp,
  mcpStdio,
  openEvents,
  repoRoot,
  startServer,
  stopAllServers,
  until,
  type EventStream,
  type Json,
  type McpClient,
  type Server,
} from '../support/product.js';

// SPEC "Agent interface": the tool table.
const SPEC_TOOLS = [
  'begin_session',
  'get_rules',
  'get_briefing',
  'list_tracks',
  'get_track',
  'validate_design',
  'run_test',
  'get_telemetry',
  'submit_entry',
  'list_entries',
  'get_entry',
  'start_race',
  'get_results',
  'get_standings',
];

let server: Server;
let events: EventStream;
const clients: McpClient[] = [];
const played: Record<string, PlayResult> = {};

beforeAll(async () => {
  server = await startServer('gate5-loop');
  events = await openEvents(server);
}, 180_000);

afterAll(async () => {
  await events?.close();
  for (const c of clients) await c.close();
  await stopAllServers();
});

async function client(transport: 'http' | 'stdio'): Promise<McpClient> {
  const c = transport === 'http' ? await mcpHttp(server) : await mcpStdio(server);
  clients.push(c);
  return c;
}

describe.each(['http', 'stdio'] as const)(
  'gate 5 item 1: the full loop over MCP %s',
  (transport) => {
    it('lists every tool of the SPEC table, each with a description and an input schema', async () => {
      const c = await client(transport);
      expect(c.serverInfo.name).toBe('gt3');
      const tools = await c.listTools();
      const names = tools.map((t) => t.name as string);
      for (const tool of SPEC_TOOLS) expect(names, `tool ${tool}`).toContain(tool);
      for (const t of tools) {
        expect(typeof t.description, t.name).toBe('string');
        expect(t.description.length, t.name).toBeGreaterThan(20);
        expect(t.inputSchema?.type, t.name).toBe('object');
      }
    });

    it('free play: begin, rules, tests with a build log, submit, race, standings', async () => {
      const link = linkOverMcp(await client(transport));
      const name = `Loop ${transport} free`;
      const r = await playSession(link, {
        mode: 'free_play',
        model: `qa-model-${transport}`,
        harness: `qa-harness-${transport}`,
        name,
        wings: [55, 62, 48, 58],
        race: true,
      });
      played[`${transport}-free`] = r;

      // begin_session: "Returns a session ID and the test budget". Free play is unlimited.
      expect(typeof r.sessionId).toBe('string');
      expect(r.begin.mode).toBe('free_play');
      expect(r.begin.test_budget).toBeNull();
      // get_rules: "the ruleset, design schema, and budget cost table".
      expect(r.rules.ruleset.id).toBe('gt3-v1');
      expect(r.rules.design_schema.type).toBe('object');
      expect(r.rules.cost_table.budget_cap).toBe(100);
      expect(Object.keys(r.rules.cost_table.costs).length).toBeGreaterThan(3);
      // list_tracks: the three public tracks (tight, fast, mixed).
      expect(
        r.tracks
          .filter((t) => !t.held_out)
          .map((t) => t.kind)
          .sort(),
      ).toEqual(['fast', 'mixed', 'tight']);

      // run_test: "Returns a telemetry summary. Uses one unit of test budget."
      // SPEC "Telemetry returned to agents": lap and sector times, speed trace, top speed, peak
      // cornering and braking forces, tire wear, time lost per corner against a reference lap,
      // and any incidents.
      const t = r.firstTest.telemetry;
      expect(r.firstTest.budget.used).toBe(1);
      expect(t.status).toBe('finished');
      expect(t.laps).toHaveLength(3);
      for (const lap of t.laps) {
        expect(lap.time_s).toBeGreaterThan(30);
        expect(lap.sectors_s).toHaveLength(3);
        expect(lap.sectors_s.reduce((a: number, b: number) => a + b, 0)).toBeCloseTo(lap.time_s, 2);
      }
      expect(t.top_speed_kph).toBeGreaterThan(100);
      expect(t.peak.lateral_g).toBeGreaterThan(0.5);
      expect(t.peak.braking_g).toBeGreaterThan(0.5);
      for (const wheel of ['fl', 'fr', 'rl', 'rr']) expect(t.tire_wear[wheel]).toBeGreaterThan(0);
      expect(Array.isArray(t.incidents)).toBe(true);
      expect(t.corners.length).toBeGreaterThan(5);
      for (const corner of t.corners)
        expect(typeof corner.time_lost_s, 'time lost per corner').toBe('number');
      // get_telemetry: "detailed telemetry for an earlier test run", with the speed trace.
      const trace = r.telemetry.telemetry.trace;
      expect(trace, 'speed trace').toBeTruthy();
      const speeds: number[] = trace.speed_kph ?? trace.map?.((p: Json) => p.speed_kph);
      expect(speeds.length).toBeGreaterThan(20);
      expect(Math.max(...speeds)).toBeGreaterThan(100);

      // The four designs gave four different times: the tests really ran the designs sent.
      expect(new Set(r.tested.map((x) => x.totalTimeS)).size).toBe(4);

      // submit_entry: "Freezes the final design with a name, design notes, and a final build
      // log entry. Saves it to the garage".
      const best = [...r.tested].sort((a, b) => a.totalTimeS - b.totalTimeS)[0]!;
      expect(r.entry.name).toBe(name);
      expect(r.entry.design.aero.rear_wing_pct).toBe(best.wing);
      expect(r.entry.agent.model).toBe(`qa-model-${transport}`);
      expect(r.entry.agent.harness).toBe(`qa-harness-${transport}`);
      expect(r.entry.agent.verified).toBe(false); // SPEC: identity is self-declared, shown unverified
      expect(r.entry.ruleset).toBe('gt3-v1');
      expect(r.entry.sim_version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(r.entry.mode).toBe('free_play');
      expect(r.entriesAfter.map((e) => e.id)).toContain(r.entry.id);

      // start_race / get_results: a race between chosen entries, the new car among them.
      expect(r.race).not.toBeNull();
      const cars = r.race!.result.classification.map((c: Json) => c.car_id);
      expect(cars).toContain(r.entry.id);
      expect(cars.length).toBeGreaterThanOrEqual(5);
      expect(r.results!.result.result_hash).toBe(r.race!.result.result_hash);
      expect(r.results!.result.classification).toEqual(r.race!.result.classification);
      expect(r.race!.race.seed).toBe(5);

      // get_standings: current ratings, the new entry included, rated from the race it ran.
      const row = r.standings.rows.find((x: Json) => x.entry.id === r.entry.id);
      expect(row, 'the new entry in the standings').toBeTruthy();
      expect(row.rated_races).toBeGreaterThanOrEqual(1);
      expect(typeof row.race_rating).toBe('number');
    });

    it('study mode: begin, rules, tests with a build log, submit, standings; races stay closed', async () => {
      const link = linkOverMcp(await client(transport));
      const r = await playSession(link, {
        mode: 'study',
        model: `qa-model-${transport}`,
        harness: `qa-harness-${transport}`,
        name: `Loop ${transport} study`,
        wings: [55, 60, 50],
      });
      played[`${transport}-study`] = r;
      expect(r.begin.mode).toBe('study');
      expect(r.begin.test_budget).toBe(20); // SPEC: study mode allows 20 test runs per session
      expect(r.firstTest.budget).toEqual({ limit: 20, used: 1, remaining: 19 });
      expect(r.entry.mode).toBe('study');
      expect(r.entry.test_runs_used).toBe(3);
      expect(r.standings.rows.map((x: Json) => x.entry.id)).toContain(r.entry.id);
      // SPEC: start_race / get_results are free play only.
      const race = await link('start_race', {
        session_id: r.sessionId,
        entry_ids: [r.entry.id, 'baseline-reference'],
        track_id: 'copper-quay',
      });
      expect(race.ok).toBe(false);
      expect(race.code).toBe('forbidden');
    });

    it('the entry stores the full build history: every design tested, its lap times, in order', async () => {
      const r = played[`${transport}-free`]!;
      // Read it back as the operator and from the entry file: SPEC "Storage", readable JSON files.
      const detail = await server.api('GET', `/api/entries/${r.entry.id}`);
      expect(detail.status).toBe(200);
      const onDisk = JSON.parse(
        readFileSync(join(server.dataDir, 'entries', `${r.entry.id}.json`), 'utf8'),
      );
      expect(onDisk).toEqual(detail.body.entry);
      const history: Json[] = onDisk.build_history;
      // Every call of the session is there, in order, refused or not.
      expect(history.map((h) => h.tool)).toEqual(
        r.calls.slice(0, history.length).map((c) => c.tool),
      );
      expect(history.map((h) => h.seq)).toEqual(history.map((_, i) => i + 1));
      const runs = history.filter((h) => h.tool === 'run_test');
      expect(runs.map((h) => h.design.aero.rear_wing_pct)).toEqual(r.tested.map((x) => x.wing));
      expect(runs.map((h) => h.result.lap_times_s)).toEqual(r.tested.map((x) => x.lapTimesS));
      expect(runs.map((h) => h.test_run_id)).toEqual(r.tested.map((x) => x.testRunId));
      // The build log entry sent with each changed design is kept with its run.
      for (const run of runs.slice(1)) {
        expect(JSON.stringify(run)).toContain('to see what the corners gain against the straights');
      }
      // The session secret is in no stored or served form of the entry or the session.
      const session = await server.api('GET', `/api/sessions/${r.publicSessionId}`);
      expect(session.status).toBe(200);
      expect(session.body.session.entry_id).toBe(r.entry.id);
      expect(session.body.log.length).toBe(r.calls.length);
      for (const text of [JSON.stringify(onDisk), session.text, detail.text]) {
        expect(text).not.toContain(r.sessionId);
      }
    });
  },
);

describe('gate 5 item 1: the transports agree, and what was stored can be re-run', () => {
  it('the same design gives the same times over stdio, over HTTP MCP and over the plain tool route', async () => {
    const a = played['http-free']!;
    const b = played['stdio-free']!;
    expect(a.tested.map((x) => x.lapTimesS)).toEqual(b.tested.map((x) => x.lapTimesS));
    // The plain HTTP tool route is the third way in (SPEC: "the same operations are exposed as
    // a plain HTTP API").
    const c = await playSession(linkOverHttp(server), {
      mode: 'free_play',
      model: 'qa-model-plain',
      harness: 'qa-harness-plain',
      name: 'Loop plain http',
      wings: [55, 62, 48, 58],
      race: true,
    });
    expect(c.tested.map((x) => x.lapTimesS)).toEqual(a.tested.map((x) => x.lapTimesS));
    expect(c.entry.design).toEqual({ ...a.entry.design, cosmetic: c.entry.design.cosmetic });
  });

  it('the WebSocket announced the sessions, tests, entries and races, with public ids only', async () => {
    const r = played['http-free']!;
    await until(
      () => events.events.some((e) => e.type === 'race_finished' && e.race?.id === r.race!.race.id),
      'the race_finished event',
    );
    const mine = events.events.filter((e) => e.session_id === r.publicSessionId);
    const types = new Set(events.events.map((e) => e.type));
    for (const type of [
      'hello',
      'session_started',
      'session_call',
      'test_run',
      'entry_submitted',
      'race_finished',
      'standings_changed',
    ]) {
      expect([...types], type).toContain(type);
    }
    expect(mine.filter((e) => e.type === 'test_run').map((e) => e.run.id)).toEqual(
      r.tested.map((x) => x.testRunId),
    );
    expect(
      events.events.some((e) => e.type === 'entry_submitted' && e.entry.id === r.entry.id),
    ).toBe(true);
    // No session secret of any played session went out on the event stream.
    const wire = events.raw.join('\n');
    for (const p of Object.values(played)) expect(wire).not.toContain(p.sessionId);
    // And the stream is the operator's: without the token the upgrade is refused.
    const anonymous = await openEvents(server, { auth: false });
    expect(anonymous.opened).toBe(false);
  });

  it('a test run can be replayed: its stored replay belongs to the run and holds frames', async () => {
    const r = played['stdio-free']!;
    const run = await server.api('GET', `/api/test-runs/${r.tested[0]!.testRunId}`);
    expect(run.status).toBe(200);
    expect(run.body.run.total_time_s).toBe(r.tested[0]!.totalTimeS);
    const replay = await server.api('GET', `/api/test-runs/${r.tested[0]!.testRunId}/replay`);
    expect(replay.status).toBe(200);
    expect(replay.body.kind).toBe('time_trial');
    // replay.schema.json: `hash` is the replay hash, the one the telemetry carries.
    expect(replay.body.hash).toBe(r.firstTest.telemetry.replay_hash);
    expect(replay.body.cars).toHaveLength(1);
    expect(replay.body.frame_count).toBeGreaterThan(100);
  });

  it('every stored race and time trial re-simulates to its stored result (gt3 verify --all)', async () => {
    const verify = await server.gt3(['verify', '--all']);
    expect(verify.stdout + verify.stderr).toMatch(/match|ok/i);
    expect(verify.code).toBe(0);
    for (const key of ['http-free', 'stdio-free']) {
      const id = played[key]!.race!.race.id;
      const one = await server.api('POST', `/api/races/${id}/verify`);
      expect(one.body.match, id).toBe(true);
      expect(one.body.recomputed_hash).toBe(played[key]!.race!.result.result_hash);
      expect(one.body.differences).toEqual([]);
    }
  });
});

describe('gate 5 item 1: stdio on its own', () => {
  it('`gt3 mcp` with no server running serves the loop itself and releases the data directory', async () => {
    const dir = join(repoRoot, '.tmp', 'qa', `gate5-stdio-alone-${randomBytes(4).toString('hex')}`);
    const dataDir = join(dir, 'data');
    mkdirSync(dataDir, { recursive: true });
    const c = await mcpStdio({ dataDir, port: await freePort() });
    try {
      const r = await playSession(linkOverMcp(c), {
        mode: 'study',
        model: 'qa-model-alone',
        harness: 'qa-harness-alone',
        name: 'Loop stdio alone',
        wings: [55, 60],
      });
      expect(r.entry.test_runs_used).toBe(2);
      expect(existsSync(join(dataDir, 'entries', `${r.entry.id}.json`))).toBe(true);
      // The same design on the same track gives the same time as on the long-running server.
      expect(r.tested[0]!.lapTimesS).toEqual(played['http-study']!.tested[0]!.lapTimesS);
    } finally {
      await c.close();
    }
    expect(existsSync(join(dataDir, 'gt3.lock')), 'the lock file after exit').toBe(false);
  });
});
