/* eslint-disable @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, noisy instruments: a closed session recorded under the rule before 2026-11-28
 * (`per_test`) reads back exactly as it was shown.
 *
 * SPEC "Working together", Instruments, and the record's `shown_factor` (schemas/
 * team-session.schema.json): a stored test is shown under the factor its record holds. A
 * session recorded before the noise rule was written into its config has no `noise_rule` and
 * keeps the rule it was played under: every time scaled by the factor to the millisecond (the
 * laps as themselves scaled, an incident's time shown under the factor), and its stored results
 * hold no sectors of their own beside the run's telemetry.
 *
 * Such a session is made here the way an old server left it on disk: a noisy session is played
 * to its close, the server is stopped, and its database is written back as the old server wrote
 * it (no `noise_rule` in the config, no `sectors_s` in a stored result). Such a session was played
 * before protocol 2, so it is created under protocol 1 and its config written back without the
 * `protocol` field, as a record of that time has none. The server is started
 * again on that data, and every seat reads its tests back. Then the installation's secret is
 * replaced and the server started once more: a stored factor is never drawn again.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  answerInquiry,
  callerFor,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  startServer,
  stopAllServers,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';
import { ms, onGrid, shownTime } from '../support/shown.js';

const TRACKS = ['copper-quay', 'hollow-ridge', 'long-reach'];
let server: Server;
let team: Team;
let before: Json;
/** Each test's true telemetry, as the operator reads it after the close. */
const truthOf: Record<number, Json> = {};

/** Every test read back by the seat that ran it, on the server running now. */
async function readBack(s: Server): Promise<Record<number, Json>> {
  const out: Record<number, Json> = {};
  for (const test of before.tests as Json[]) {
    const seat = callerFor(s, team.codes[test.seat as Role]);
    out[test.test] = await must(seat, 'get_test', { test: test.test });
  }
  return out;
}

/** The session written back as a server of the old rule stored it. */
function writeAsOldServer(dataDir: string, sessionId: string): void {
  const db = new DatabaseSync(join(dataDir, 'gt3.db'));
  try {
    const row = db.prepare('SELECT config_json FROM team_sessions WHERE id = ?').get(sessionId) as {
      config_json: string;
    };
    const config = JSON.parse(row.config_json);
    expect(config.noise_rule, 'a new session records its rule').toBeDefined();
    delete config.noise_rule;
    // A session of that time was played before protocol 2 and records no protocol.
    expect(config.protocol ?? 1).toBe(1);
    delete config.protocol;
    db.prepare('UPDATE team_sessions SET config_json = ? WHERE id = ?').run(
      JSON.stringify(config),
      sessionId,
    );
    const tests = db
      .prepare("SELECT seq, data_json FROM team_log WHERE session_id = ? AND kind = 'test'")
      .all(sessionId) as { seq: number; data_json: string }[];
    expect(tests.length).toBe((before.tests as Json[]).length);
    for (const t of tests) {
      const data = JSON.parse(t.data_json);
      if (data.result && typeof data.result === 'object') delete data.result.sectors_s;
      db.prepare('UPDATE team_log SET data_json = ? WHERE session_id = ? AND seq = ?').run(
        JSON.stringify(data),
        sessionId,
        t.seq,
      );
    }
  } finally {
    db.close();
  }
}

let first: Record<number, Json>;
let again: Record<number, Json>;
let afterNewSecret: Record<number, Json>;
let recordAfter: Json;

beforeAll(async () => {
  server = await startServer('gate8-old-rule');
  team = await createTeam(server, {
    condition: 'control',
    seed: 5401,
    model: 'qa-old-rule',
    rounds: 3,
    sharedTests: 12,
    instruments: 'noisy',
    protocol: 1,
  });
  await joinAll(team);
  await playBuild(team, 3, async ({ role, round, do: act }) => {
    const roles: Role[] = ['aero', 'chassis', 'powertrain', 'race_engineer'];
    const i = roles.indexOf(role);
    // One test a turn: twelve readings over the three public tracks.
    await act('test_car', { track_id: TRACKS[(i + round) % 3] });
  });
  await answerInquiry(team);
  before = await exportRecord(team);
  for (const test of before.tests as Json[]) {
    if (test.no_data) continue;
    const r = await server.api('GET', `/api/operator/teams/${team.sessionId}/runs/${test.run_id}`);
    expect(r.status).toBe(200);
    truthOf[test.test] = r.body.telemetry;
  }
  const dir = server.dir;
  await server.stop();
  writeAsOldServer(server.dataDir, team.sessionId);

  server = await startServer('gate8-old-rule', [], dir);
  first = await readBack(server);
  again = await readBack(server);
  const r = await server.api('GET', `/api/operator/teams/${team.sessionId}/export`);
  expect(r.status).toBe(200);
  recordAfter = r.body;
  await server.stop();

  writeFileSync(join(server.dataDir, 'team-secret'), `${'5'.repeat(64)}\n`, { mode: 0o600 });
  server = await startServer('gate8-old-rule', [], dir);
  afterNewSecret = await readBack(server);
}, 900_000);

afterAll(async () => {
  await stopAllServers();
});

describe('gate 8 settings: a noisy session of the rule before 2026-11-28', () => {
  it('the session was written back as an old server left it: no rule in its config, no sectors in a stored result', () => {
    expect(recordAfter.config.instruments).toBe('noisy');
    expect(recordAfter.config.noise_rule).toBeUndefined();
    expect(recordAfter.config.protocol).toBeUndefined();
    for (const test of recordAfter.tests as Json[])
      expect(test.result, `test ${test.test}`).not.toHaveProperty('sectors_s');
    // The stored factors are those the session was played with.
    expect((recordAfter.tests as Json[]).map((t) => [t.test, t.shown_factor, t.no_data])).toEqual(
      (before.tests as Json[]).map((t) => [t.test, t.shown_factor, t.no_data]),
    );
    expect((before.tests as Json[]).filter((t) => !t.no_data).length).toBeGreaterThanOrEqual(6);
  });

  it('every reading is every time scaled by its stored factor to the millisecond, the laps as themselves and an incident under the factor', () => {
    let offTheHundredth = 0;
    let incidents = 0;
    for (const test of before.tests as Json[]) {
      const got = first[test.test]!;
      if (test.no_data) {
        expect(got.no_data, `test ${test.test}`).toBe(true);
        continue;
      }
      const f = test.shown_factor as number;
      expect(Math.abs(f - 1)).toBeLessThanOrEqual(0.003);
      expect(f).not.toBe(1);
      const truth = test.result;
      expect(got.result.lap_times_s, `test ${test.test} laps`).toEqual(
        (truth.lap_times_s as number[]).map((x) => shownTime(x, f, 1)),
      );
      const lapsMs = (got.result.lap_times_s as number[]).map(ms);
      expect(lapsMs).toContain(ms(got.result.best_lap_s));
      // The total within the rounding of its laps of the true total times the factor.
      expect(
        Math.abs(ms(got.result.total_time_s) - truth.total_time_s * f * 1000),
      ).toBeLessThanOrEqual(lapsMs.length + 1);
      const trueLaps = truthOf[test.test]!.laps as Json[];
      (got.telemetry.laps as Json[]).forEach((lap, i) =>
        expect(lap.sectors_s, `test ${test.test} lap ${i + 1} sectors`).toEqual(
          (trueLaps[i]!.sectors_s as number[]).map((x) => shownTime(x, f, 1)),
        ),
      );
      const trueIncidents = (truthOf[test.test]!.incidents ?? []) as Json[];
      const shownIncidents = (got.telemetry.incidents ?? []) as Json[];
      expect(shownIncidents.length).toBe(trueIncidents.length);
      shownIncidents.forEach((inc, i) => {
        expect(inc.t_s, `test ${test.test} incident ${i + 1}`).toBe(
          shownTime(trueIncidents[i]!.t_s, f, 1),
        );
        incidents++;
      });
      for (const v of [got.result.total_time_s, ...got.result.lap_times_s] as number[]) {
        expect(onGrid(v, 1), `${v} on the millisecond`).toBe(true);
        if (!onGrid(v, 10)) offTheHundredth++;
      }
    }
    // The readings are those of the old rule, not the hundredth of the new one.
    expect(offTheHundredth).toBeGreaterThanOrEqual(5);
    console.log(
      `gate 8 old rule: ${Object.keys(truthOf).length} readings with data, ${offTheHundredth} times off the hundredth, ${incidents} incident times shown under the factor`,
    );
  });

  it('it reads the same every time, after a restart, and with another installation secret', () => {
    expect(again).toEqual(first);
    expect(afterNewSecret).toEqual(first);
  });
});
