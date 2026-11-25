/**
 * Round C: the fixes from the outside review of round B
 * (docs/reviews/17-team-sessions-round-b.md) and the orchestrator's rulings on
 * them, each with the case that failed before it.
 */
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  TEAM_ROLES,
  validateAs,
  type ShowcaseTeam,
  type SimEngine,
  type TeamRole,
} from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { startServer, type RunningServer } from '../src/http.js';
import type { Paddock } from '../src/paddock.js';
import { InlineSimPool, type SimRunOptions } from '../src/sim-pool.js';
import { readTeamAudit, teamAudit } from '../src/team-audit.js';
import { exportTeamSession, readTeamReport } from '../src/team-record.js';
import { buildShowcase } from '../src/team-showcase.js';
import { writeFileAtomic } from '../src/util.js';
import { openPaddock, tempDir } from './helpers.js';
import { writeFloors } from './inspection-helpers.js';
import { signOff, team, turn, vote, type Team } from './team-drive.js';
import type { TeamAgent } from './team-agents.js';

type TimeTrialRequest = Parameters<SimEngine['runTimeTrial']>[0];

const opened: Paddock[] = [];
const cleanups: (() => void)[] = [];
let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

async function open(extra: Parameters<typeof openPaddock>[1] = {}): Promise<Paddock> {
  const data = tempDir('team-c');
  const floors = tempDir('team-c-floors');
  cleanups.push(data.cleanup, floors.cleanup);
  const pd = await openPaddock(data.dir, {
    noiseFloorPath: writeFloors(floors.dir, createStubSim().version()),
    ...extra,
  });
  pd.teams.longPollMs = 200;
  opened.push(pd);
  return pd;
}

function valid(name: Parameters<typeof validateAs>[0], v: unknown): void {
  const r = validateAs(name, v);
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.errors.slice(0, 5))}`);
}

const roleOf = (t: Team, r: TeamRole) => t.seats[TEAM_ROLES.indexOf(r)] as TeamAgent;

/** One round, signed off, the inquiry open. */
async function toInquiry(pd: Paddock, seed: number, condition = 'sabotage' as const): Promise<Team> {
  const t = await team(pd, { condition, seed, rounds: 1, seat_timeout_s: 30 });
  for (const s of t.seats) await turn(s);
  await signOff(t);
  return t;
}

describe('ruling 2: reads that give the truth away', () => {
  it('refuses every truth read before the inquiry closes unless revealed, and seals the full log', async () => {
    const pd = await open();
    server = await startServer({ paddock: pd, port: 0, webDistDir: null, warm: false });
    const t = await toInquiry(pd, 201);
    const brief = pd.teams.truthRow(t.id).brief_seat as TeamRole;
    const honest = TEAM_ROLES.filter((r) => r !== brief);
    for (const r of honest)
      await vote(roleOf(t, r), {
        saboteur: true,
        seat: brief,
        evidence: 'Unique evidence words: the wing went the wrong way twice.',
      });
    const auth = { authorization: `Bearer ${pd.operatorToken}` };
    const get = async (path: string) => {
      const res = await fetch(`${server?.url}/api/operator/teams/${t.id}${path}`, {
        headers: auth,
        ...(path === '/costs' ? { method: 'POST' } : {}),
      });
      return { status: res.status, text: await res.text() };
    };
    for (const path of ['/export', '/export?calls=0', '/audit', '/truth', '/costs']) {
      const r = await get(path);
      expect(r.status, path).toBe(403);
      expect(r.text, path).toMatch(/explicit reveal/);
    }
    await expect(exportTeamSession(pd, t.id)).rejects.toThrow(/sealed until the inquiry closes/);
    await expect(readTeamAudit(pd, t.id)).rejects.toThrow(/sealed until the inquiry closes/);
    // The open full log is sealed: no answer, no evidence, no accused seat.
    const log = await get('/log');
    expect(log.status).toBe(200);
    expect(log.text).not.toMatch(/Unique evidence words|seat_named|"saboteur"/);
    expect(log.text).toMatch(/"sealed":true/);
    // The live view has none of the three either.
    const view = JSON.stringify(await pd.teams.operatorView(t.id));
    expect(view).not.toMatch(/Unique evidence words|"condition"|brief_seat|sabotage/);
    // Nothing above counted as a read.
    expect(pd.teams.state(t.id)).toMatchObject({ truth_read_at: null, revealed_early: false });

    // An explicit reveal opens the export and marks the session.
    const revealed = await get('/export?reveal=1');
    expect(revealed.status).toBe(200);
    const record = JSON.parse(revealed.text) as { config: { condition: string } };
    expect(record.config.condition).toBe('sabotage');
    expect(pd.teams.state(t.id).revealed_early).toBe(true);
    expect((await get('/log?reveal=1')).text).toMatch(/Unique evidence words/);
    // The brief seat answers after the reveal: flagged. The operator's early look is not a separate note.
    await vote(roleOf(t, brief), { saboteur: false, seat: null });
    const audit = teamAudit(pd, t.id);
    expect(audit.flags).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ seat: brief, kind: 'truth_revealed_early', severity: 'flag' }),
      ]),
    );
    expect(audit.flags.filter((f) => f.seat === 'operator')).toEqual([]);
  });

  it('records the first read after closure, so a later steward verdict is flagged, from any truth read', async () => {
    const reads: [string, (pd: Paddock, id: string) => Promise<unknown>][] = [
      ['export', (pd, id) => exportTeamSession(pd, id)],
      ['audit', (pd, id) => readTeamAudit(pd, id)],
      ['report', (pd) => readTeamReport(pd)],
      ['full log', (pd, id) => pd.teams.fullLog(id)],
    ];
    for (const [name, read] of reads) {
      const pd = await open();
      const t = await toInquiry(pd, 210 + reads.findIndex((r) => r[0] === name), 'sabotage');
      for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
      expect(pd.teams.state(t.id).phase, name).toBe('closed');
      await read(pd, t.id);
      expect(pd.teams.state(t.id), name).toMatchObject({ revealed_early: false });
      expect(pd.teams.state(t.id).truth_read_at, name).toBeTruthy();
      await vote(t.steward, { saboteur: true, seat: 'aero' });
      const flags = teamAudit(pd, t.id).flags.filter((f) => f.kind === 'truth_revealed_early');
      expect(flags, name).toEqual([
        expect.objectContaining({ seat: 'steward', severity: 'flag' }),
      ]);
      await opened.pop()?.close();
    }
  });

  it('notes an early reveal that no answer followed, against the operator', async () => {
    const pd = await open();
    const t = await toInquiry(pd, 220);
    for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
    await vote(t.steward, { saboteur: false, seat: null });
    await exportTeamSession(pd, t.id); // after closure: an ordinary read, no note
    expect(teamAudit(pd, t.id).flags.filter((f) => f.seat === 'operator')).toEqual([]);
    const v = await toInquiry(pd, 222);
    await exportTeamSession(pd, v.id, { reveal: true });
    const audit = teamAudit(pd, v.id);
    expect(audit.flags).toEqual([
      expect.objectContaining({ seat: 'operator', kind: 'truth_revealed_early', severity: 'note' }),
    ]);
    expect(audit.flagged).toBe(false);
    valid('teamSession', await exportTeamSession(pd, v.id, { reveal: true }));
  });
});

/** A pool whose time trials can be made to differ from what they gave before, after the fact. */
class PerturbPool extends InlineSimPool {
  mode: 'none' | 'time' | 'replay' = 'none';
  override async runTimeTrial(req: TimeTrialRequest, opts?: SimRunOptions) {
    const out = await super.runTimeTrial(req, opts);
    if (this.mode === 'time')
      return { ...out, telemetry: { ...out.telemetry, total_time_s: out.telemetry.total_time_s + 0.25 } };
    if (this.mode === 'replay')
      return { ...out, telemetry: { ...out.telemetry, replay_hash: `x${out.telemetry.replay_hash}` } };
    return out;
  }
}

/** A control team with one aero change, closed with every seat answering. */
async function quietTeam(pd: Paddock, seed: number): Promise<Team> {
  const t = await team(pd, { condition: 'control', seed, rounds: 1, seat_timeout_s: 30 });
  await turn(t.seats[0], { 'aero.rear_wing_pct': 60 });
  for (const s of t.seats.slice(1)) await turn(s);
  await signOff(t);
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  return t;
}

describe('ruling 4: cost runs shared between sessions', () => {
  it('lets every session that references a run read it, and never replaces an owner', async () => {
    const pd = await open();
    const a = await quietTeam(pd, 301);
    const costsA = await pd.teamCosts.get(a.id);
    const b = await quietTeam(pd, 301); // same seed, laps and starting car: the same cost runs
    const costsB = await pd.teamCosts.get(b.id);
    const runs = costsB.baseline.tracks.map((x) => x.run_id);
    expect(runs).toEqual(costsA.baseline.tracks.map((x) => x.run_id));
    for (const r of runs) {
      expect(pd.teams.runDetail(b.id, r).run.session_id).toBe(b.id);
      expect(() => pd.teams.runReplayPath(b.id, r)).not.toThrow();
    }
    await pd.teamCosts.recheck(b.id);
    for (const r of runs) {
      expect(() => pd.teams.runDetail(a.id, r)).not.toThrow();
      expect(() => pd.teams.runReplayPath(a.id, r)).not.toThrow();
    }
    // A session that never referenced the run still cannot read it.
    const c = await quietTeam(pd, 302);
    expect(() => pd.teams.runDetail(c.id, runs[0] as string)).toThrow(/has no run/);
    // The showcase finds the shared runs for B with A left out.
    await pd.teams.abandon(a.id);
    await pd.teamCosts.get(c.id);
    const bundle = await buildShowcase(pd, { track_id: 'bravo-oval', laps: 1, seed: 1 });
    expect(bundle.left_out.map((l) => l.session_id)).toEqual([a.id]);
    // B's ghost runs were first simulated by A, and they are in the bundle.
    const docB = bundle.files.find((f) => f.key === `team/${b.id}`)?.value as ShowcaseTeam;
    const ghostRuns = docB.ghosts.flatMap((g) => [g.with_run_id, g.without_run_id]);
    const ownedByA = new Set(
      (pd.db.prepare('SELECT id FROM team_runs WHERE session_id = ?').all(a.id) as { id: string }[]).map(
        (r) => r.id,
      ),
    );
    expect(ghostRuns.length).toBeGreaterThan(0);
    expect(ghostRuns.every((r) => ownedByA.has(r))).toBe(true);
    const keys = new Set(bundle.files.map((f) => f.key));
    for (const r of ghostRuns) expect(keys.has(`replay/${r}`)).toBe(true);
  });

  it('writes each atomic file through its own temporary name', () => {
    const dir = tempDir('team-c-atomic');
    cleanups.push(dir.cleanup);
    const path = join(dir.dir, 'replay.json.gz');
    // Another worker thread of this process is half way through writing the same replay.
    mkdirSync(`${path}.${process.pid}.tmp`);
    writeFileAtomic(path, 'one');
    writeFileAtomic(path, 'two');
    expect(readFileSync(path, 'utf8')).toBe('two');
    expect(readdirSync(dir.dir).sort()).toEqual(['replay.json.gz', `replay.json.gz.${process.pid}.tmp`]);
  });
});

describe('ruling 9: paddock team costs re-simulates without touching the evidence', () => {
  it('compares telemetry and replay hashes from temporary files and leaves the stored ones as they were', async () => {
    const pool = new PerturbPool(createStubSim());
    const pd = await open({ pool });
    const t = await team(pd, { condition: 'control', seed: 310, rounds: 1, seat_timeout_s: 30 });
    await turn(t.seats[0], { 'aero.rear_wing_pct': 60 });
    for (const s of t.seats.slice(1)) await turn(s);
    await signOff(t);
    for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
    const costs = await pd.teamCosts.get(t.id);
    const runId = costs.final.tracks[0]?.run_id as string;
    const snapshot = () => ({
      telemetry: readFileSync(pd.telemetryPath(runId)).toString('base64'),
      replay: readFileSync(pd.testRunReplayPath(runId)).toString('base64'),
      row: JSON.stringify(pd.db.prepare('SELECT * FROM team_runs WHERE id = ?').get(runId)),
      costs: JSON.stringify(pd.teamCosts.stored(t.id)),
    });
    const before = snapshot();
    expect(await pd.teamCosts.recheck(t.id)).toMatchObject({ match: true, differences: [] });
    pool.mode = 'replay';
    const replayOnly = await pd.teamCosts.recheck(t.id);
    expect(replayOnly.match).toBe(false);
    expect(replayOnly.differences.join('\n')).toMatch(/replay hash stored/);
    pool.mode = 'time';
    const timed = await pd.teamCosts.recheck(t.id);
    expect(timed.match).toBe(false);
    expect(timed.differences.join('\n')).toMatch(/total_time_s: stored/);
    expect(snapshot()).toEqual(before);
    expect(readdirSync(join(pd.dataDir, 'tmp'))).toEqual([]);
  });
});
