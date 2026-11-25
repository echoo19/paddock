/**
 * Driving team sessions by hand in tests: seats as real in-process MCP
 * clients (TeamAgent), stepped turn by turn.
 */
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CreateTeamArgs, CreateTeamResult } from '@paddock/shared';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from '../src/mcp.js';
import type { Paddock } from '../src/paddock.js';
import { TeamAgent, type Behavior } from './team-agents.js';

export async function agent(
  pd: Paddock,
  prompt: string,
  behavior: Exclude<Behavior, 'saboteur'> | 'auto' = 'honest',
): Promise<TeamAgent> {
  const a = new TeamAgent(prompt, behavior);
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createMcpServer(inProcessToolCaller(pd), inProcessToolLister(pd)).connect(y);
  await a.connect(x);
  return a;
}

export interface Team {
  id: string;
  created: CreateTeamResult;
  seats: [TeamAgent, TeamAgent, TeamAgent, TeamAgent];
  steward: TeamAgent;
}

export async function team(pd: Paddock, args: CreateTeamArgs): Promise<Team> {
  const created = pd.teams.create(args);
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
