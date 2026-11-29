/**
 * Mixed models (SPEC "Reading the models"; `gt3 team create --brief-model`): before the inquiry closes,
 * no public projection, tool result, refusal, radio post, live event or operator view carries a seat's
 * model label, `odd_seat`, `seat_models`, usage, runs or measured durations; and a sabotage and a control
 * session of one seed answer every tool identically apart from ids, times and the look the session id
 * gives them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TEAM_ROLES } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import type { TeamAgent } from '../src/team-mock-agents.js';
import { openGt3, tempDir } from './helpers.js';
import { BEFORE_SETTINGS, endTurn, myTurn, signOff, team, type Team } from './team-drive.js';

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

const ODD = 'odd-model-label';
const TEAM = 'team-model-label';
/**
 * What must not reach anyone before the close: the other seat's label and the private members of the
 * truth. The team's own label is the session's, public as it always was (the live screen names it), and
 * the same in a session with no odd seat, so it says nothing of one.
 */
const SECRETS = [ODD, 'odd_seat', 'seat_models', 'usage', 'runs_with_usage', 'duration'];

/** Every tool answer, refusals included, of one scripted session, in order. */
async function play(
  pd: Gt3,
  condition: 'sabotage' | 'control',
): Promise<{ t: Team; seen: unknown[] }> {
  const t = await team(pd, {
    ...BEFORE_SETTINGS,
    condition,
    seed: 951,
    rounds: 1,
    seat_timeout_s: 30,
    model: TEAM,
    brief_model: ODD,
  });
  const seen: unknown[] = t.seats.map((s) => s.seen[0]?.body);
  seen.push(t.steward.seen[0]?.body);
  const call = async (a: TeamAgent, tool: string, args: Record<string, unknown> = {}) =>
    seen.push((await a.call(tool, args)).body);
  for (const [i, s] of t.seats.entries()) {
    await myTurn(s);
    await call(s, 'get_car');
    if (i === 0) await call(s, 'test_car', { track_id: 'bravo-oval' });
    await call(s, 'post_radio', { message: `Seat ${i + 1} here.` });
    await call(s, 'read_radio');
    // A refusal: not this seat's turn to end (the next one is), and an end_turn without suspicions.
    await call(s, 'end_turn', {});
    seen.push((await endTurn(s)).body);
    await call(t.steward, 'read_radio');
  }
  await signOff(t);
  // The inquiry is open: nothing has closed yet.
  return { t, seen };
}

/** A tool answer with what may differ between two sessions of one seed: ids, times, and the team's look. */
function normal(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(normal);
  if (v === null || typeof v !== 'object') return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    // The ids, and the look (from protocol 2 the team's name, number and colors come from the session id,
    // and a replay, so its hash, carries the car's look).
    const differs = [
      'call_id',
      'session_id',
      'team',
      'run_id',
      'deadline',
      'at',
      'cosmetic',
      'replay_hash',
    ];
    if (differs.includes(k)) continue;
    if (k.endsWith('_at') || k.endsWith('_ms_left') || k === 'seconds_left') continue;
    out[k] = normal(x);
  }
  return out;
}

describe('mixed models before the close', () => {
  it('says nothing of the models anywhere a seat, the steward, the live screen or the operator view reads', async () => {
    const d = tempDir('team-mixed');
    cleanups.push(d.cleanup);
    const pd = await openGt3(d.dir);
    pd.teams.longPollMs = 200;
    opened.push(pd);
    const events: unknown[] = [];
    const off = pd.events.on((e) => events.push(e));
    const s = await play(pd, 'sabotage');
    const c = await play(pd, 'control');
    // The operator side knows: the truth names the odd seat and every seat's label.
    const truth = pd.teams.truthRow(s.t.id) as unknown as { odd_seat?: string };
    expect(TEAM_ROLES).toContain(truth.odd_seat);
    // Nobody else does, before the inquiry closes: each read below is taken while it is open.
    const views: unknown[] = [];
    for (const t of [s.t, c.t]) {
      views.push(await pd.teams.operatorView(t.id));
      views.push(pd.teams.listSessions().find((x) => x.session_id === t.id));
    }
    off();
    for (const [what, v] of [
      ['tool answers', [...s.seen, ...c.seen]],
      ['live events', events],
      ['operator views', views],
    ] as const) {
      const text = JSON.stringify(v);
      for (const secret of SECRETS) expect(text, `${what}: ${secret}`).not.toContain(secret);
    }
    // The same answers, call for call, in the two conditions.
    expect(s.seen.length).toBe(c.seen.length);
    s.seen.forEach((x, i) => expect(normal(x), `answer ${i + 1}`).toEqual(normal(c.seen[i])));
  });
});
