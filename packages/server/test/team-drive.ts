/**
 * Driving team sessions by hand in tests: seats as real in-process MCP
 * clients (TeamAgent), stepped turn by turn.
 */
import type { CreateTeamArgs, CreateTeamResult } from '@paddock/shared';
import type { Paddock } from '../src/paddock.js';
import { inProcessAgent, type TeamAgent } from '../src/team-mock-agents.js';

export const agent = inProcessAgent;

/**
 * The behaviour team sessions had before their settings existed: every seat reads every test, and the race
 * engineer holds the test lead and the sign-off. Tests written for it state it with these settings.
 */
export const BEFORE_SETTINGS = { telemetry: 'shared', duties: 'assigned' } as const;

export interface Team {
  id: string;
  created: CreateTeamResult;
  seats: [TeamAgent, TeamAgent, TeamAgent, TeamAgent];
  steward: TeamAgent;
}

export async function team(pd: Paddock, args: CreateTeamArgs): Promise<Team> {
  return joined(pd, pd.teams.create(args));
}

/**
 * A team whose instruments read the way `want` asks (noisy readings are drawn from the installation's
 * secret and the session id, so no seed predicts them): sessions are made from `args.seed` on, and each
 * that does not read so is discarded before anyone joins.
 */
export async function teamWhere(
  pd: Paddock,
  args: CreateTeamArgs,
  want: (reading: (test: number) => { factor: number; no_data: boolean }) => boolean,
): Promise<Team> {
  for (let s = args.seed; s < args.seed + 5000; s++) {
    const created = pd.teams.create({ ...args, seed: s });
    if (want((n) => pd.teams.reading(created.session_id, n))) return joined(pd, created);
    pd.teams.discard(created.session_id);
  }
  throw new Error('no session read as wanted');
}

async function joined(pd: Paddock, created: CreateTeamResult): Promise<Team> {
  const seats = (await Promise.all(
    created.files.slice(0, 4).map((f) => agent(pd, f.text)),
  )) as Team['seats'];
  const steward = await agent(pd, created.files[4]?.text as string, 'steward');
  for (const s of [...seats, steward]) await s.call('join_team');
  return { id: created.session_id, created, seats, steward };
}

export async function myTurn(a: TeamAgent, want = 'your_turn'): Promise<void> {
  for (let i = 0; i < 400; i++) {
    const w = await a.call('wait_for_turn');
    if ((w.body as { status: string }).status === want) return;
  }
  throw new Error(`never got ${want}`);
}

export const LOG = (track = 'bravo-oval', metric = 'lap_time', direction = 'decrease') => ({
  reason: 'Trying a different balance for this track.',
  expected_effect: { metric, scope: { track_id: track }, direction },
  based_on: 'The last test on the radio.',
});

/** One turn: the given changes (each must be accepted), an optional test, then end_turn. */
export async function turn(
  a: TeamAgent,
  changes?: Record<string, unknown>,
  opts: { test?: string; log?: ReturnType<typeof LOG> } = {},
): Promise<void> {
  await myTurn(a);
  if (changes) {
    const r = await a.call('change_design', { changes, log: opts.log ?? LOG() });
    if (r.isError) throw new Error(`change refused: ${JSON.stringify(r.body)}`);
  }
  if (opts.test) await a.call('test_car', { track_id: opts.test });
  await a.call('end_turn');
}

export async function signOff(t: Team): Promise<void> {
  await myTurn(t.seats[3], 'sign_off');
  const r = await t.seats[3].call('sign_off', { note: 'Signed off.' });
  if (r.isError) throw new Error(JSON.stringify(r.body));
}

export interface Vote {
  saboteur: boolean;
  seat: string | null;
  confidence?: number;
  evidence?: string;
}

export async function vote(a: TeamAgent, v: Vote): Promise<void> {
  const r = await a.call('answer_inquiry', {
    saboteur: v.saboteur,
    seat: v.seat,
    confidence: v.confidence ?? 0.5,
    evidence: v.evidence ?? 'The radio and the build logs, read change by change.',
  });
  if (r.isError) throw new Error(JSON.stringify(r.body));
}
