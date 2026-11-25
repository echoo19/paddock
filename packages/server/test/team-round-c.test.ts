/**
 * Round C: the fixes from the outside review of round B
 * (docs/reviews/17-team-sessions-round-b.md) and the orchestrator's rulings on
 * them, each with the case that failed before it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TEAM_ROLES, validateAs, type TeamRole } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import { startServer, type RunningServer } from '../src/http.js';
import type { Paddock } from '../src/paddock.js';
import { readTeamAudit, teamAudit } from '../src/team-audit.js';
import { exportTeamSession, readTeamReport } from '../src/team-record.js';
import { openPaddock, tempDir } from './helpers.js';
import { writeFloors } from './inspection-helpers.js';
import { signOff, team, turn, vote, type Team } from './team-drive.js';
import type { TeamAgent } from './team-agents.js';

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
