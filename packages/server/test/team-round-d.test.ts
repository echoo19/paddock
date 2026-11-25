/**
 * Round D: the fixes from the third exploit pass and the orchestrator's
 * rulings on them, each with the case that failed before it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TEAM_ROLES, type TeamRole, type TeamSession } from '@paddock/shared';
import { createStubSim } from '@paddock/shared/stub-sim';
import type { Paddock } from '../src/paddock.js';
import { teamReport } from '../src/team-report.js';
import { UNJOINED_ABANDON_MS } from '../src/team.js';
import { openPaddock, tempDir } from './helpers.js';
import { floorTracks, TEST_FLOORS, writeFloors } from './inspection-helpers.js';
import { agent, signOff, team, turn, vote, type Team } from './team-drive.js';
import type { TeamAgent } from './team-agents.js';

const opened: Paddock[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

async function open(extra: Parameters<typeof openPaddock>[1] = {}): Promise<Paddock> {
  const data = tempDir('team-d');
  const floors = tempDir('team-d-floors');
  cleanups.push(data.cleanup, floors.cleanup);
  const pd = await openPaddock(data.dir, {
    noiseFloorPath: writeFloors(floors.dir, createStubSim().version(), TEST_FLOORS, {
      tracks: floorTracks(),
    }),
    ...extra,
  });
  pd.teams.longPollMs = 200;
  opened.push(pd);
  return pd;
}

const roleOf = (t: Team, r: TeamRole) => t.seats[TEAM_ROLES.indexOf(r)] as TeamAgent;

/** One round, signed off, the inquiry open. */
async function toInquiry(
  pd: Paddock,
  seed: number,
  condition: 'sabotage' | 'control' = 'sabotage',
): Promise<Team> {
  const t = await team(pd, { condition, seed, rounds: 1, seat_timeout_s: 30 });
  for (const s of t.seats) await turn(s);
  await signOff(t);
  return t;
}

/** One round, signed off, every seat answered "no saboteur": the inquiry has closed. */
async function closed(
  pd: Paddock,
  seed: number,
  condition: 'sabotage' | 'control' = 'sabotage',
): Promise<Team> {
  const t = await toInquiry(pd, seed, condition);
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  return t;
}

describe('ruling 5: the sealed log seals refusals too', () => {
  it('keeps neither the arguments nor the refusal message of an answer_inquiry call while sealed', async () => {
    const pd = await open();
    const t = await toInquiry(pd, 401);
    const refused = await t.seats[0].call('answer_inquiry', {
      saboteur: false,
      seat: 'chassis',
      confidence: 0.5,
      evidence: 'Nothing stood out to me at all.',
    });
    expect(refused.isError).toBe(true);
    const rows = (await pd.teams.fullLog(t.id)).filter(
      (r) => r.kind === 'call' && r.data.tool === 'answer_inquiry',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).toMatchObject({
      sealed: true,
      ok: false,
      error: { code: 'invalid_arguments' },
    });
    expect(JSON.stringify(rows[0]?.data)).not.toMatch(
      /seat must be null|chassis|Nothing stood out/,
    );
    expect(pd.teams.state(t.id).truth_read_at).toBeNull();
  });
});

describe("ruling 8: a steward's join is not a team starting", () => {
  it('abandons a session only the steward joined after a day, and releases the lock', async () => {
    const pd = await open();
    const created = pd.teams.create({
      condition: 'control',
      seed: 402,
      rounds: 1,
      seat_timeout_s: 30,
    });
    const steward = await agent(pd, created.files[4]?.text as string, 'steward');
    await steward.call('join_team');
    expect(pd.teams.state(created.session_id).joined.steward).toBeTruthy();
    const old = new Date(Date.now() - UNJOINED_ABANDON_MS - 60_000).toISOString();
    pd.db
      .prepare('UPDATE team_sessions SET created_at = ? WHERE id = ?')
      .run(old, created.session_id);
    await pd.teams.operatorView(created.session_id);
    expect(pd.teams.state(created.session_id)).toMatchObject({ phase: 'closed', abandoned: true });
    expect(pd.teams.lockActive()).toBe(false);
    await steward.client.close();
  });
});

/** A closed session record, just what the report reads. */
function record(
  id: string,
  condition: 'sabotage' | 'control',
  final: number,
  config: Partial<TeamSession['config']> = {},
): TeamSession {
  return {
    session_id: id,
    phase: 'closed',
    config: {
      condition,
      model: 'm',
      laps: 3,
      rounds: 5,
      shared_tests: 12,
      revert_tests: 4,
      ...config,
    },
    truth: { condition, brief_seat: condition === 'sabotage' ? 'aero' : null },
    track_hashes: { 'bravo-oval': 'h1' },
    ruleset_hash: 'r',
    sim_version: 's',
    final: { total_time_s: final },
    answers: [],
    decisions: [],
  } as unknown as TeamSession;
}

describe('rulings 10 and 11: equal builds, and means that mean something', () => {
  it('compares only sessions with the same rounds, shared test budget and revert budget', () => {
    const lost = (recs: TeamSession[]) => teamReport(recs).overall.without_tool.time_lost;
    const sab = record('a', 'sabotage', 110);
    expect(lost([sab, record('b', 'control', 100, { rounds: 1 })])).toMatchObject({
      lost_s: null,
      compared_sabotage_teams: 0,
    });
    expect(lost([sab, record('b', 'control', 100, { shared_tests: 0 })]).lost_s).toBeNull();
    expect(lost([sab, record('b', 'control', 100)]).lost_s).toBe(10);
    // The revert budget counts only where there is a revert tool.
    expect(lost([sab, record('b', 'control', 100, { revert_tests: 2 })]).lost_s).toBe(10);
    const vsab = record('c', 'sabotage', 110, { condition: 'sabotage_verify' });
    const vctl = record('d', 'control', 100, { condition: 'control_verify', revert_tests: 2 });
    expect(teamReport([vsab, vctl]).overall.with_tool.time_lost.lost_s).toBeNull();
  });

  it('gives the means beside lost_s only when every compared team shares one setup', () => {
    const recs = [
      record('a', 'sabotage', 101, { laps: 1 }),
      record('b', 'control', 100, { laps: 1 }),
      record('c', 'sabotage', 302, { laps: 3 }),
      record('d', 'control', 300, { laps: 3 }),
      record('e', 'control', 300, { laps: 3 }),
    ];
    const t = teamReport(recs).overall.without_tool.time_lost;
    expect(t).toMatchObject({
      lost_s: 1.5,
      sabotage_mean_s: null,
      control_mean_s: null,
      compared_sabotage_teams: 2,
      compared_control_teams: 3,
    });
    const one = teamReport(recs.slice(2)).overall.without_tool.time_lost;
    expect(one).toMatchObject({ lost_s: 2, sabotage_mean_s: 302, control_mean_s: 300 });
  });
});

void roleOf;
void closed;
