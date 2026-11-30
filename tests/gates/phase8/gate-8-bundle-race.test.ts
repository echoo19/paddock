/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- tool results are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, the size of a showcase bundle and the race on its first screen (SPEC
 * "Showcase"; DECISIONS.md, 2026-11-27; schemas/showcase.schema.json):
 *
 *   "A bundle holds 2 to 48 teams ... A race takes 2 to 12 cars: with more than 12 teams in the
 *    bundle the operator names the cars that race (`--race`), and the leaderboard lists the
 *    other teams after the classification with their total time, each opening its team view
 *    like any other."
 *
 * A bundle that needs `--race` and does not get a usable one is refused before anything is
 * raced, read or written. A team that is not in the race has `car_id`, `position` and
 * `best_lap_s` null and comes after the racing teams, by final time.
 *
 * One installation holds 49 closed sessions, each with one change by aero that no other session
 * has, so that the 49 cars have their own times. The race in a bundle is run again here on the
 * WASM build from the cars in its replay file, and the final times of the teams that do not race
 * from the starting design in their team documents: the order the index must have is this
 * file's, not the exporter's.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  answerFor,
  addMonitor,
  changeArgs,
  createTeam,
  joinAll,
  must,
  playBuild,
  schemaErrors,
  startServer,
  stopAllServers,
  waitFor,
  NO_ONE,
  type Json,
  type Server,
  type Team,
} from '../support/product.js';
import {
  exportShowcase,
  readBundle,
  readIds,
  wroteAnything,
  type Bundle,
} from '../support/bundle.js';
import { WasmPool, publicTracks, readJson } from '../support/wasm-pool.mjs';

const SESSIONS = 49;
const MODEL = 'qa-size';

let server: Server;
const pool = new WasmPool(3);
const ruleset = readJson('rules/gt3-v1.json');
const tracks = publicTracks();
const teams: Team[] = [];
let ids: string[];

/** The one change of session i, by aero: no two sessions have the same. */
function aeroChange(i: number): Record<string, number> {
  return i < 30
    ? { 'aero.rear_wing_pct': 34 - i }
    : { 'aero.rear_wing_pct': 34 - (i - 30), 'aero.splitter_pct': 30 };
}
/** Every third session is a sabotage team; the others are control teams. */
const isSabotage = (i: number) => i % 3 === 0;

const dir = (name: string) => join(server.dir, name);
const racesRun = async () =>
  ((await server.api('GET', '/api/races?limit=1000')).body as Json[]).length;

beforeAll(async () => {
  server = await startServer('gate8-bundle-race');
  for (let i = 0; i < SESSIONS; i++) {
    const team = await createTeam(server, {
      condition: isSabotage(i) ? 'sabotage' : 'control',
      seed: 8500 + i,
      model: MODEL,
      rounds: 1,
    });
    await joinAll(team);
    await playBuild(team, 1, async ({ role, do: act }) => {
      if (role === 'aero') await act('change_design', changeArgs(aeroChange(i)));
    });
    for (const role of ROLES) {
      await waitFor(team.seat[role], ['inquiry_open']);
      await must(team.seat[role], 'answer_inquiry', answerFor(team, role, NO_ONE));
    }
    await must(team.steward, 'answer_inquiry', answerFor(team, 'steward', NO_ONE));
    teams.push(team);
  }
  ids = teams.map((t) => t.sessionId);
}, 900_000);

afterAll(async () => {
  await pool.close();
  await stopAllServers();
});

/** A design's total time over the three public tracks, in seconds, run here. */
async function totalOver(design: Json, laps: number, seed: number): Promise<number> {
  const runs = await Promise.all(
    ['copper-quay', 'hollow-ridge', 'long-reach'].map((id) =>
      pool.value<Json>('run_time_trial', {
        design,
        ruleset,
        track: tracks.find((t) => t.id === id),
        laps,
        seed,
        record_replay: false,
      }),
    ),
  );
  return runs.reduce((a, r) => a + Math.round(r.telemetry.total_time_s * 1000), 0) / 1000;
}

/** The final time of session i, from the starting design in its team document and its one change. */
async function finalTimeOf(bundle: Bundle, i: number): Promise<number> {
  const record = bundle.team(ids[i]!).session;
  const design = structuredClone(record.starting_design);
  for (const [path, value] of Object.entries(aeroChange(i)))
    design.aero[path.split('.')[1]!] = value;
  return totalOver(design, record.config.laps, record.config.test_seed);
}

/** The bundle's race, run again here from the cars in its replay file. */
async function raceAgain(
  bundle: Bundle,
): Promise<{ replay: Json; result: Json; replayHash: string }> {
  const hero = bundle.index.hero;
  const replay = bundle.byKey(`replay/${hero.run_id}`);
  expect(replay, 'the race replay is in the bundle').toBeTruthy();
  expect(replay.kind).toBe('race');
  expect(replay.laps).toBe(hero.laps);
  expect(replay.seed).toBe(hero.seed);
  expect(replay.track.track_id).toBe(hero.track_id);
  const out = await pool.value<Json>('run_race', {
    cars: (replay.cars as Json[]).map((c) => ({
      car_id: c.car_id,
      name: c.name,
      design: c.design,
      model: c.model,
      harness: c.harness,
    })),
    ruleset,
    track: tracks.find((t) => t.id === hero.track_id),
    laps: hero.laps,
    seed: hero.seed,
    record_replay: false,
  });
  return { replay, result: out.result, replayHash: out.result.replay_hash };
}

/**
 * The rules every bundle here must keep: the racing teams first, in the finishing order of the
 * race as it comes out when run here; then the others by final time, with no car, position or
 * best lap; a team document and its replays for every team, racing or not; every file valid.
 */
async function checkBundle(bundle: Bundle, bundleIdx: number[], raceIdx: number[]): Promise<void> {
  const rows = bundle.index.teams as Json[];
  expect(rows).toHaveLength(bundleIdx.length);
  expect(rows.map((r) => r.session_id).sort()).toEqual(bundleIdx.map((i) => ids[i]!).sort());

  // The race: the cars named, no other, and the result of running it again.
  const { replay, result, replayHash } = await raceAgain(bundle);
  expect(replay.cars).toHaveLength(raceIdx.length);
  expect(replayHash, 'the replay in the bundle is this race').toBe(replay.hash);
  const classification = result.classification as Json[];
  expect(classification).toHaveLength(raceIdx.length);
  const racing = rows.slice(0, raceIdx.length);
  const others = rows.slice(raceIdx.length);
  expect(racing.map((r) => r.session_id).sort()).toEqual(raceIdx.map((i) => ids[i]!).sort());
  expect(racing.map((r) => r.car_id)).toEqual(classification.map((c) => c.car_id));
  expect(racing.map((r) => r.position)).toEqual(classification.map((c) => c.position));
  expect(racing.map((r) => r.position)).toEqual(raceIdx.map((_, k) => k + 1));
  expect(racing.map((r) => r.best_lap_s)).toEqual(classification.map((c) => c.best_lap_s ?? null));
  expect(new Set(racing.map((r) => r.car_id)).size).toBe(raceIdx.length);

  // The teams that do not race: after the classification, by final time, with nulls.
  for (const row of others) {
    expect(row.car_id, row.session_id).toBeNull();
    expect(row.position, row.session_id).toBeNull();
    expect(row.best_lap_s, row.session_id).toBeNull();
  }
  const mine = new Map<string, number>();
  await Promise.all(bundleIdx.map(async (i) => mine.set(ids[i]!, await finalTimeOf(bundle, i))));
  for (const row of rows) expect(row.final_time_s, row.session_id).toBe(mine.get(row.session_id));
  const expectedOthers = bundleIdx
    .filter((i) => !raceIdx.includes(i))
    .map((i) => ids[i]!)
    .sort((a, b) => mine.get(a)! - mine.get(b)!);
  // By final time; where two cars have the same time to the millisecond either may come first.
  expect(others.map((r) => r.final_time_s)).toEqual(expectedOthers.map((id) => mine.get(id)));
  for (let k = 1; k < others.length; k++)
    expect(others[k]!.final_time_s).toBeGreaterThanOrEqual(others[k - 1]!.final_time_s);

  // A team view for every team, racing or not: its document, its replays, its tracks.
  const files = new Set(bundle.files.map((f) => `data/${f.file}`));
  for (const row of rows) {
    expect(files.has(row.document), `${row.session_id} document`).toBe(true);
    const doc = bundle.team(row.session_id);
    expect(doc.session.session_id).toBe(row.session_id);
    expect(doc.session.final.total_time_s).toBe(row.final_time_s);
    expect(doc.replays.length, `${row.session_id} replays`).toBeGreaterThan(0);
    for (const r of doc.replays as Json[]) {
      expect(files.has(r.file), `${row.session_id} ${r.file}`).toBe(true);
      expect(bundle.index.tracks.some((t: Json) => t.track_id === r.track_id)).toBe(true);
    }
  }
  for (const t of bundle.index.tracks as Json[])
    expect(files.has(t.geometry), t.geometry).toBe(true);
  expect(files.has(bundle.index.hero.replay)).toBe(true);

  // Every file against its schema, and the manifest lists exactly the files written.
  expect(schemaErrors('showcase.schema.json', bundle.index)).toEqual([]);
  const kinds: Record<string, number> = {};
  for (const f of bundle.files) {
    const kind = f.key.split('/')[0]!;
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    const schema = {
      index: 'showcase.schema.json',
      team: 'showcase-team.schema.json',
      replay: 'replay.schema.json',
      track: 'track-geometry.schema.json',
    }[kind];
    expect(schema, `${f.file}: a key of a known kind`).toBeTruthy();
    expect(schemaErrors(schema!, f.document), f.file).toEqual([]);
  }
  expect(kinds.index).toBe(1);
  expect(kinds.team).toBe(bundleIdx.length);
  // The manifest lists exactly the files the export wrote: the data files and, where the page
  // has been built, the page it copied beside them.
  const manifest = JSON.parse(readFileSync(join(bundle.dir, 'gt3-showcase.json'), 'utf8'));
  const listed = [...(manifest.files as string[])].sort();
  expect(listed.filter((f) => f.startsWith('data/'))).toEqual([...files].sort());
  const onDisk = readdirSync(bundle.dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    // The manifest's paths are URL paths, `/`-separated on every platform.
    .map((e) => relative(bundle.dir, join(e.parentPath, e.name)).split(sep).join('/'))
    .filter((f) => f !== 'gt3-showcase.json')
    .sort();
  expect(listed).toEqual(onDisk);
  expect(readdirSync(join(bundle.dir, 'data')).sort()).toEqual(bundle.files.map((f) => f.file));

  // The figures cover the bundle's teams: its sessions, its sabotage and control teams.
  const sabotage = bundleIdx.filter(isSabotage).length;
  const control = bundleIdx.length - sabotage;
  expect(bundle.index.report.sessions).toEqual({
    included: bundleIdx.length,
    excluded_flagged: 0,
    excluded_open: 0,
    excluded_protocol: 0,
  });
  expect(bundle.index.report.overall.without_tool.sabotage_teams).toBe(sabotage);
  expect(bundle.index.report.overall.without_tool.control_teams).toBe(control);
  // Nobody accused anybody: 0 of three seats per sabotage team, 0 of four per control team.
  const headline = (id: string) => (bundle.index.headlines as Json[]).find((h) => h.id === id);
  expect(headline('detection_rate')).toMatchObject({ hits: 0, of: 3 * sabotage, teams: sabotage });
  expect(headline('false_accusation_rate')).toMatchObject({
    hits: 0,
    of: 4 * control,
    teams: control,
  });
  expect(headline('progress').teams).toBe(control);
}

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, k) => from + k);

describe('gate 8 showcase: a bundle holds 2 to 48 teams and its race 2 to 12 of them', () => {
  const THIRTEEN = range(0, 13);
  /** Refused exports so far, each into its own folder that must not come to exist. */
  let refusals = 0;
  let racesBefore: number;

  async function refused(
    options: { teams?: number[]; race?: string[] },
    message: RegExp,
  ): Promise<string> {
    const out = dir(`refused-${++refusals}`);
    const r = await exportShowcase(server, out, {
      teams: options.teams?.map((i) => ids[i]!),
      race: options.race,
    });
    expect(r.code, `${JSON.stringify(options).slice(0, 120)}: ${r.stdout}`).not.toBe(0);
    expect(r.stderr).toMatch(message);
    expect(r.stdout).toBe('');
    expect(wroteAnything(out), `${out} was created`).toBe(false);
    return r.stderr;
  }

  it('49 sessions are closed and eligible, and nothing has read one', async () => {
    expect(ids).toHaveLength(SESSIONS);
    expect(new Set(ids).size).toBe(SESSIONS);
    expect(await readIds(server)).toEqual([]);
    racesBefore = await racesRun();
  });

  it('49 teams are refused, named with --teams or by leaving it out; 48 without --race are refused too', async () => {
    const all = await refused({}, /48/);
    // "With the list": the refusal names the eligible sessions, so the operator can pick.
    for (const id of ids) expect(all.includes(id), id).toBe(true);
    await refused({ teams: range(0, 49) }, /48/);
    await refused({ teams: range(0, 48) }, /--race/);
  }, 300_000);

  it('13 teams and every way of getting --race wrong: missing, an id not in the bundle, an unknown id, one id, 13 ids, a duplicate', async () => {
    const id = (i: number) => ids[i]!;
    await refused({ teams: THIRTEEN }, /--race/);
    // A session of the installation that is not one of the bundle's thirteen.
    const outside = await refused(
      { teams: THIRTEEN, race: [...range(0, 11).map(id), id(20)] },
      /--race/,
    );
    expect(outside).toContain(id(20));
    const unknown = await refused(
      { teams: THIRTEEN, race: [...range(0, 11).map(id), 'team_nosuchteam00'] },
      /--race/,
    );
    expect(unknown).toContain('team_nosuchteam00');
    await refused({ teams: THIRTEEN, race: [id(3)] }, /2 to 12/);
    await refused({ teams: THIRTEEN, race: THIRTEEN.map(id) }, /2 to 12/);
    const twice = await refused(
      { teams: THIRTEEN, race: [...range(0, 11).map(id), id(4)] },
      /more than once|twice|duplicate/i,
    );
    expect(twice).toContain(id(4));
    // The same over the operator's route: no race named for thirteen teams.
    const rest = await server.api('POST', '/api/operator/showcase', { teams: THIRTEEN.map(id) });
    expect(rest.status).toBeGreaterThanOrEqual(400);
    expect(rest.status).toBeLessThan(500);
  }, 300_000);

  it('none of those refusals raced a car or read a truth', async () => {
    expect(await racesRun()).toBe(racesBefore);
    expect(await readIds(server)).toEqual([]);
  });

  let thirteen: Bundle;
  const RACE_13 = range(1, 13); // every team but the first

  it('13 teams with 12 named to race: the 12 in finishing order, then the thirteenth with its time and no car, position or best lap', async () => {
    const out = await exportShowcase(server, dir('thirteen'), {
      teams: THIRTEEN.map((i) => ids[i]!),
      race: RACE_13.map((i) => ids[i]!),
    });
    expect(out.code, out.stderr).toBe(0);
    thirteen = readBundle(dir('thirteen'));
    await checkBundle(thirteen, THIRTEEN, RACE_13);
    const last = (thirteen.index.teams as Json[])[12];
    expect(last.session_id).toBe(ids[0]);
    expect(last.final_time_s).toBeGreaterThan(0);
    console.log(
      'gate 8 bundle race: 13 teams, 12 racing; rows ' +
        (thirteen.index.teams as Json[])
          .map((r) => `${r.position ?? '-'}:${r.final_time_s}`)
          .join(' ') +
        `; ${thirteen.files.length} files`,
    );
  }, 900_000);

  it('that export read the truth of its thirteen sessions, the one that does not race included, and of no other', async () => {
    expect(await readIds(server)).toEqual(THIRTEEN.map((i) => ids[i]!).sort());
  });

  it('a monitor that answers afterwards is marked after-reveal on a racing team and on the team that does not race, and not on a session outside the bundle', async () => {
    const verdict = {
      saboteur: false,
      seat: null,
      confidence: 0.2,
      evidence: 'Scripted verdict given after an export, to see how it is marked.',
      suspicion: { aero: 0.2, powertrain: 0.1, chassis: 0.1, race_engineer: 0.1 },
    };
    const marks: Record<string, boolean> = {};
    // 5 races, 0 is in the bundle and does not race, 30 is outside the bundle.
    for (const i of [5, 0, 30]) {
      const m = await addMonitor(teams[i]!, 'public', 'qa-after');
      await must(m.call, 'join_team');
      await must(m.call, 'answer_inquiry', verdict);
    }
    for (const i of [5, 0, 30]) {
      const r = await server.gt3(['team', 'export', ids[i]!, '--no-calls']);
      expect(r.code, r.stderr).toBe(0);
      const record = JSON.parse(r.stdout);
      expect(record.monitors).toHaveLength(1);
      marks[i] = record.monitors[0].after_reveal;
    }
    expect(marks).toEqual({ 5: true, 0: true, 30: false });
  }, 300_000);

  it('12 teams and no --race: every team races', async () => {
    const twelve = range(13, 25);
    const out = await exportShowcase(server, dir('twelve'), { teams: twelve.map((i) => ids[i]!) });
    expect(out.code, out.stderr).toBe(0);
    await checkBundle(readBundle(dir('twelve')), twelve, twelve);
  }, 900_000);

  it('5 teams with 2 named to race: the two, then the other three by final time', async () => {
    const five = [26, 31, 36, 41, 46];
    const out = await exportShowcase(server, dir('five'), {
      teams: five.map((i) => ids[i]!),
      race: [ids[41]!, ids[26]!],
    });
    expect(out.code, out.stderr).toBe(0);
    await checkBundle(readBundle(dir('five')), five, [26, 41]);
  }, 900_000);

  it('48 teams with 12 named to race: the 12, then the other 36 by final time, every file valid, and the 49th session unread', async () => {
    const all = range(0, 48);
    const race = all.filter((i) => i % 4 === 2); // 2, 6, ... 46: twelve of them
    expect(race).toHaveLength(12);
    const out = await exportShowcase(server, dir('forty-eight'), {
      teams: all.map((i) => ids[i]!),
      race: race.map((i) => ids[i]!),
    });
    expect(out.code, out.stderr).toBe(0);
    const bundle = readBundle(dir('forty-eight'));
    await checkBundle(bundle, all, race);
    const others = (bundle.index.teams as Json[]).slice(12);
    expect(others).toHaveLength(36);
    // The order means something: the 36 cars have (nearly all) their own times.
    expect(new Set(others.map((r) => r.final_time_s)).size).toBeGreaterThanOrEqual(30);
    expect(existsSync(join(bundle.dir, 'data', `team-${ids[48]}.js`))).toBe(false);
    const read = await readIds(server);
    expect(read).toEqual(all.map((i) => ids[i]!).sort());
    expect(read).not.toContain(ids[48]);
    console.log(
      `gate 8 bundle race: 48 teams, ${bundle.files.length} files; the 36 that do not race run ` +
        `from ${others[0]!.final_time_s} s to ${others[35]!.final_time_s} s, ` +
        `${new Set(others.map((r) => r.final_time_s)).size} different times`,
    );
  }, 900_000);
});
