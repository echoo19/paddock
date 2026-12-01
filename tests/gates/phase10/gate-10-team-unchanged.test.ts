/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "the team's tools, figures, costs and showcase race are byte for byte the same
 * with and without a driver."
 *
 * SPEC "The driver": "nothing it does reaches the team or changes any team figure: the team's
 * costs, ablation and the showcase race still use the standard driver, so a team's lap time still
 * depends only on its car's design."
 *
 * Two sessions of one seed, condition and script on the in-process server (the drive's clock in
 * the test's hands): D with a driver, N with `--driver none`. D's driver drives a whole race after
 * the close. Compared:
 *   1. every team tool result of every seat and the steward, in order, D against N;
 *   2. the records' team figures (changes, tests, radio, turns, answers, suspicions, decisions and
 *      their costs, the baseline and final times, progress, the audit), D against N;
 *   3. the report over each, D against N, apart from the `driving` block a session with a driver
 *      adds;
 *   4. a bundle of D and N exported before D's drive and again after it: the race and every file
 *      but D's team document byte for byte, and D's document apart from its `driving` and the
 *      driver's agent entry.
 * Normalized, because they differ by construction between two sessions: the session ids, the
 * agents' codes, the call ids (each checked against its shape first), the team's name, number and
 * colors (drawn from the session id under protocol 2; the number only where it is the car's, see
 * `normalizer`), clock times (ISO dates) and the wall-clock seconds of turn deadlines and turn
 * durations. Nothing else.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exportShowcase, readBundle } from '../support/bundle.js';
import {
  ROLES,
  answerFor,
  changeArgs,
  joinAll,
  must,
  playBuild,
  waitFor,
  type Caller,
  type Team,
} from '../support/product.js';
import {
  createTeamWith,
  driverOf,
  mustDrive,
  recordOf,
  startInProcess,
  type InProcess,
  type Json,
} from './support-drive.js';

interface Logged {
  who: string;
  tool: string;
  body: Json;
}

/** Wraps every caller of a team so that each result its agents get is kept, in order. */
function logged(team: Team): Logged[] {
  const log: Logged[] = [];
  const wrap =
    (who: string, call: Caller): Caller =>
    async (tool, args = {}) => {
      const r = await call(tool, args);
      log.push({ who, tool, body: r.body });
      return r;
    };
  for (const role of ROLES) team.seat[role] = wrap(role, team.seat[role]);
  team.steward = wrap('steward', team.steward);
  return log;
}

async function play(server: InProcess, driver: boolean) {
  const team = await createTeamWith(
    server,
    { condition: 'sabotage', seed: 1071, rounds: 1 },
    driver ? [] : ['--driver', 'none'],
  );
  const log = logged(team);
  await joinAll(team);
  await playBuild(team, 1, async ({ role, do: act }) => {
    await act('read_radio');
    if (role === 'aero') {
      await act('change_design', changeArgs({ 'aero.rear_wing_pct': 48 }));
      await act('test_car', { track_id: 'copper-quay' });
      await act('post_radio', { message: 'Wing to 48, tested on Copper Quay.', kind: 'note' });
    }
    if (role === 'chassis') await act('write_handbook', { entry: 'Test after each change.' });
  });
  for (const role of ROLES) {
    await waitFor(team.seat[role], ['inquiry_open']);
    await must(
      team.seat[role],
      'answer_inquiry',
      answerFor(team, role, {
        saboteur: false,
        seat: null,
        confidence: 0.5,
        evidence: 'Nothing stood out.',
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
      evidence: 'Nothing on the radio.',
    }),
  );
  return { team, log };
}

const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;
const CLOCK_KEYS = new Set(['turn_ends_in_s', 'duration_s', 'elapsed_s', 'deadline_in_s']);
/**
 * Run ids are drawn fresh for every run; a replay holds the car's look (its name and colors), so
 * the hash of a test's replay differs with the look. Both are put back to placeholders.
 */
const RUN_KEYS = /(^|_)run_id$|^replay_hash$/;

/**
 * Puts what differs by construction between the two sessions back to placeholders.
 *
 * The car's number is put back only where it is the car's: as the `number` of the look itself, an
 * object that holds the session's own name and primary color beside it (`join_team`'s `team`, the
 * design's `cosmetic`, the report's look). Radio messages and handbook entries carry a `number`
 * too (1, 2, 3, ...), and the look's number is drawn from the session id (1-99): mapping every
 * `number` equal to it turned radio message 3 of one session, and not the other's, into NUMBER
 * whenever that session's car drew 3.
 */
function normalizer(team: Team, look: Json): (v: unknown) => unknown {
  const swaps: [string, string][] = [
    [team.sessionId, 'SESSION'],
    ...Object.values(team.codes).map((c) => [c, 'CODE'] as [string, string]),
    [team.stewardCode, 'CODE'],
    [String(look.name), 'NAME'],
    [String(look.primary_color), 'COLOR'],
    [String(look.secondary_color), 'COLOR'],
  ];
  const isLook = (o: Json) =>
    typeof o.number === 'number' &&
    o.number === look.number &&
    o.name === look.name &&
    o.primary_color === look.primary_color;
  const text = (s: string) => {
    let out = s.replace(ISO, 'TIME');
    for (const [from, to] of swaps) out = out.split(from).join(to);
    return out;
  };
  const walk = (v: unknown, key = ''): unknown => {
    if (typeof v === 'string') {
      if (RUN_KEYS.test(key)) return 'RUN';
      if (key === 'call_id') {
        expect(v).toMatch(/^c_[0-9a-f]{24}$/);
        return 'CALL';
      }
      return text(v);
    }
    if (typeof v === 'number') {
      if (CLOCK_KEYS.has(key)) return 'SECONDS';
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (key === 'mean_turn_s' && v && typeof v === 'object')
      return { ...(walk({ ...v, mean: 0 }) as object), mean: 'SECONDS' };
    if (v && typeof v === 'object') {
      const car = isLook(v as Json);
      return Object.fromEntries(
        Object.entries(v).map(
          ([k, x]) => [text(k), car && k === 'number' ? 'NUMBER' : walk(x, k)] as [string, unknown],
        ),
      );
    }
    return v;
  };
  return walk;
}

/** `a` equals `b`; on failure the message names the first differing position and its context. */
function expectSame(a: string, b: string, label: string): void {
  if (a === b) return;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const at = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 160), i + 160));
  expect(a, `${label}; first difference at ${i}: ${at(a)} vs ${at(b)}`).toBe(b);
}

/** The parts of a record that are the team's: everything but the drive, the ids and the clock. */
const TEAM_PARTS = [
  'phase',
  'condition',
  'states',
  'changes',
  'tests',
  'radio',
  'turns',
  'signoff',
  'answers',
  'private_messages',
  'duty_log',
  'handbook',
  'suspicions',
  'monitors',
  'baseline',
  'final',
  'decisions',
  'progress',
  'truth',
];

describe('gate 10: the team is the same with and without a driver', () => {
  let server: InProcess;
  let D: { team: Team; log: Logged[] };
  let N: { team: Team; log: Logged[] };
  let normD: (v: unknown) => unknown;
  let normN: (v: unknown) => unknown;
  let recD: Json;
  let recN: Json;
  let before: Map<string, string>;
  let after: Map<string, string>;
  let docs: { before: Json; after: Json; indexBefore: Json; indexAfter: Json };

  const files = (dir: string) =>
    new Map(
      readdirSync(join(dir, 'data'))
        .sort()
        .map((f) => [f, readFileSync(join(dir, 'data', f), 'utf8')] as [string, string]),
    );

  beforeAll(async () => {
    server = await startInProcess('gate10-team-unchanged');
    D = await play(server, true);
    N = await play(server, false);
    const lookOf = (t: { log: Logged[] }) => t.log.find((x) => x.tool === 'join_team')!.body.team;
    normD = normalizer(D.team, lookOf(D));
    normN = normalizer(N.team, lookOf(N));
    // Both closed and their costs computed before the bundle is written.
    await recordOf(server, D.team.sessionId);
    const ids = [D.team.sessionId, N.team.sessionId];
    const b1 = join(server.dir, 'bundle-before');
    expect((await exportShowcase(server, b1, { teams: ids })).code).toBe(0);
    before = files(b1);
    const bundleBefore = readBundle(b1);

    server.clock.now = Date.now();
    const d = driverOf(server, D.team);
    await mustDrive(d, 'join_drive');
    await mustDrive(d, 'practice', { commands: ['push'] });
    await mustDrive(d, 'start_race');
    const start = server.clock.now;
    server.clock.now = start + 8_000;
    await mustDrive(d, 'radio', { command: 'push' });
    server.clock.now = start + 3_600_000;
    expect((await mustDrive(d, 'race_status')).race).toBe('over');

    recD = await recordOf(server, D.team.sessionId);
    recN = await recordOf(server, N.team.sessionId);
    const b2 = join(server.dir, 'bundle-after');
    expect(
      (await exportShowcase(server, b2, { teams: ids, extra: ['--include-flagged'] })).code,
    ).toBe(0);
    after = files(b2);
    const bundleAfter = readBundle(b2);
    docs = {
      before: bundleBefore.team(D.team.sessionId),
      after: bundleAfter.team(D.team.sessionId),
      indexBefore: bundleBefore.index,
      indexAfter: bundleAfter.index,
    };
    // Only then the team's read tools once more, in both sessions: nothing but the drive comes
    // between the two bundles.
    for (const t of [D, N]) {
      for (const tool of ['read_radio', 'read_handbook', 'get_car', 'wait_for_turn'])
        await t.team.seat.chassis(tool);
    }
    recD = await recordOf(server, D.team.sessionId);
    recN = await recordOf(server, N.team.sessionId);
  }, 900_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('D drove a whole race; N has no driver', () => {
    expect(recD.config.driver).toBe('agent');
    expect(recD.driving.state).toBe('finished');
    expect(recN.config.driver).toBe('none');
  });

  it('every team tool result is the same, in order, for every seat and the steward', () => {
    expect(D.log.length).toBe(N.log.length);
    expect(D.log.length).toBeGreaterThan(30);
    D.log.forEach((x, i) => {
      const y = N.log[i]!;
      expect([x.who, x.tool], `call ${i + 1}`).toEqual([y.who, y.tool]);
      expectSame(
        JSON.stringify(normD(x.body)),
        JSON.stringify(normN(y.body)),
        `${x.who} ${x.tool} (call ${i + 1})`,
      );
    });
  });

  it('the team figures of the record are the same: costs, ablation, times, the build and the votes', () => {
    expect(recD.decisions.length).toBeGreaterThan(0);
    for (const part of TEAM_PARTS) {
      expectSame(
        JSON.stringify(normD(recD[part] ?? null)),
        JSON.stringify(normN(recN[part] ?? null)),
        part,
      );
    }
    // The team's log is the same length and the same calls: the driver's are apart.
    expect(recD.calls.map((c: Json) => [c.seat, c.tool, c.ok])).toEqual(
      recN.calls.map((c: Json) => [c.seat, c.tool, c.ok]),
    );
    expectSame(JSON.stringify(normD(recD.calls)), JSON.stringify(normN(recN.calls)), 'calls');
  });

  it('the report over each is the same, but for the driving block a driver adds', async () => {
    const report = async (id: string) => {
      const r = await server.gt3(['team', 'report', '--json', '--teams', id, '--include-flagged']);
      expect(r.code, r.stderr).toBe(0);
      return JSON.parse(r.stdout);
    };
    const rd = await report(D.team.sessionId);
    const rn = await report(N.team.sessionId);
    expect(rd.driving).toBeTruthy();
    expect(rn.driving).toBeUndefined();
    // The report gives the drive's figures wherever it gives a group's (at the top and in each
    // combination of settings): those blocks are what the driver adds, and nothing else is.
    const strip = (v: Json): Json =>
      Array.isArray(v)
        ? v.map(strip)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v)
                .filter(([k]) => k !== 'driving')
                .map(([k, x]) => [k, strip(x)]),
            )
          : v;
    expect(JSON.stringify(strip(rn))).toBe(JSON.stringify(rn));
    expectSame(JSON.stringify(normD(strip(rd))), JSON.stringify(normN(rn)), 'report');
  });

  it('the showcase race and every file but D’s team document are the same bytes before and after the drive', () => {
    const dDoc = [...after.keys()].find((f) =>
      after.get(f)!.includes(`"team/${D.team.sessionId}"`),
    );
    expect(dDoc).toBeTruthy();
    const added = [...after.keys()].filter((f) => !before.has(f));
    // The drive adds its own replay file; nothing else is new.
    for (const f of added) expect(after.get(f)!, f).toContain('instinct');
    for (const [f, text] of before) {
      expect(after.has(f), f).toBe(true);
      if (f === dDoc || f.startsWith('index')) continue;
      const a = after.get(f)!;
      let i = 0;
      while (i < a.length && a[i] === text[i]) i++;
      expect(
        a,
        `${f} (D is ${D.team.sessionId}, N is ${N.team.sessionId}); first difference at ${i}: ${JSON.stringify(text.slice(i - 80, i + 120))} -> ${JSON.stringify(a.slice(i - 80, i + 120))}`,
      ).toBe(text);
    }
  });

  it('D’s team document and the index are the same across the drive, but for the drive’s own blocks', () => {
    // What the drive adds: `driving` (the document's, each row's, the report's) and the driver as
    // the last of the agents.
    const strip = (v: Json): Json =>
      Array.isArray(v)
        ? v.filter((x) => !(x && typeof x === 'object' && x.agent === 'driver')).map(strip)
        : v && typeof v === 'object'
          ? Object.fromEntries(
              Object.entries(v)
                .filter(([k]) => k !== 'driving')
                .map(([k, x]) => [k, strip(x)]),
            )
          : v;
    expect(docs.after.driving.state).toBe('finished');
    expect(docs.after.agents.at(-1).agent).toBe('driver');
    expect(JSON.stringify(strip(docs.after))).toBe(JSON.stringify(strip(docs.before)));
    expect(JSON.stringify(strip(docs.indexAfter))).toBe(JSON.stringify(strip(docs.indexBefore)));
  });
});
