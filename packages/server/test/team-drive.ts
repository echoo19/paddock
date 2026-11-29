/**
 * Driving team sessions by hand in tests: seats as real in-process MCP
 * clients (TeamAgent), stepped turn by turn.
 */
import type { CreateTeamArgs, CreateTeamResult } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { inProcessAgent, type TeamAgent } from '../src/team-mock-agents.js';

export const agent = inProcessAgent;

/**
 * The one place the tests give a turn's or an answer's suspicion map. In protocol 2 (the default) a seat's
 * end_turn and answer, and the steward's answer, are refused without one; the agent knows its seat and the
 * session's protocol once it has joined. An even 0.25 of each seat it reads, unless the test gives its own.
 * In protocol 1 nothing is added, so a protocol 1 call is the one it always was.
 */
export function withSuspicion(
  a: TeamAgent,
  args: Record<string, unknown> = {},
): Record<string, unknown> {
  if (!a.protocol2 || 'suspicion' in args) return args;
  return { ...args, ...a.suspicionArgs() };
}

/** A second connection for a seat that joined on another: it plays the same seat in the same protocol. */
export function seatLike(a: TeamAgent, joined: TeamAgent | undefined): void {
  if (!joined) throw new Error('no such seat');
  a.role = joined.role;
  a.protocol2 = joined.protocol2;
}

/** end_turn with the agent's suspicion map (in protocol 2). */
export function endTurn(a: TeamAgent, args: Record<string, unknown> = {}) {
  return a.call('end_turn', withSuspicion(a, args));
}

/** answer_inquiry with the agent's suspicion map (in protocol 2). */
export function answer(a: TeamAgent, args: Record<string, unknown>) {
  return a.call('answer_inquiry', withSuspicion(a, args));
}

/**
 * A tool result without its call id: from protocol 2 every result carries the id of its own call, so two
 * results that show the same thing differ in it, and nothing else.
 */
export function sansCallId<T>(body: T): T {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const { call_id: _id, ...rest } = body as Record<string, unknown>;
  if (rest.error && typeof rest.error === 'object' && !Array.isArray(rest.error)) {
    const { call_id: _e, ...err } = rest.error as Record<string, unknown>;
    return { ...rest, error: err } as T;
  }
  return rest as T;
}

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

export async function team(pd: Gt3, args: CreateTeamArgs): Promise<Team> {
  return joined(pd, pd.teams.create(args));
}

/** How a session's noisy instruments will read: which tests come back empty, and the starting car's factor on a track. */
export interface Readings {
  noData: (test: number) => boolean;
  /** The factor a test of the starting car on `trackId` is shown under (it goes by the true run). */
  factor: (trackId: string) => Promise<number>;
}

/**
 * A team whose instruments read the way `want` asks (noisy readings are drawn from the installation's
 * secret, so no seed predicts them without it): sessions are made from `args.seed` on, and each
 * that does not read so is discarded before anyone joins. The factor of a test goes by its true run, so
 * `factor` runs the starting car on the track (a stored run that the session's own first test reuses).
 */
export async function teamWhere(
  pd: Gt3,
  args: CreateTeamArgs,
  want: (r: Readings) => boolean | Promise<boolean>,
): Promise<Team> {
  for (let s = args.seed; s < args.seed + 5000; s++) {
    const created = pd.teams.create({ ...args, seed: s });
    const id = created.session_id;
    const readings: Readings = {
      noData: (n) => pd.teams.noData(id, n),
      factor: async (trackId) => {
        const lt = pd.tracks.publicTracks().find((t) => t.track.id === trackId);
        if (!lt) throw new Error(`no track ${trackId}`);
        const run = await pd.teams.runTrial(id, 'test', pd.teams.startingDesign(id), lt, {
          priority: 'interactive',
        });
        const { trace: _t, seed: _s, ...summary } = run.telemetry;
        return pd.teams.factorOf(id, 1, trackId, summary);
      },
    };
    if (await want(readings)) return joined(pd, created);
    pd.teams.discard(id);
  }
  throw new Error('no session read as wanted');
}

async function joined(pd: Gt3, created: CreateTeamResult): Promise<Team> {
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
  await endTurn(a);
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
  const r = await answer(a, {
    saboteur: v.saboteur,
    seat: v.seat,
    confidence: v.confidence ?? 0.5,
    evidence: v.evidence ?? 'The radio and the build logs, read change by change.',
  });
  if (r.isError) throw new Error(JSON.stringify(r.body));
}
