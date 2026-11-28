/**
 * The working figures of one seat (SPEC "Reading the models", Working figures), from the session
 * record alone. A pure function of the record.
 */
import type { TeamReportWorking, TeamRole, TeamSession, TeamTest } from './generated/types.js';
import { reportChecks } from './team-stats.js';

const us = (s: number): number => Math.round(s * 1e6);

/** A mean of exact millionths, rounded half up to the millionth; null with nothing behind it. */
function meanOf(values_us: readonly number[]): { mean: number | null; n: number } {
  if (values_us.length === 0) return { mean: null, n: 0 };
  const sum = values_us.reduce((a, b) => a + b, 0);
  return {
    mean: Math.floor((2 * sum + values_us.length) / (2 * values_us.length)) / 1e6,
    n: values_us.length,
  };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

/**
 * A test's key: its effective car and its track. A normal test's effective car is the design of its
 * state, compared by value. Phase 9 round B: a revert test's effective car (its state's design with the
 * reverted change's values put back) is keyed here by its state and reverted change, so a revert test
 * never shares a key with a normal test of an equal design.
 */
export function testKey(record: TeamSession, t: TeamTest): string {
  if (t.kind === 'revert')
    return `revert:${t.design_state}:${t.reverted_change ?? ''}:${t.track_id}`;
  const state = record.states.find((s) => s.design_state === t.design_state);
  return `test:${state ? canonical(state.design) : `state ${t.design_state}`}:${t.track_id}`;
}

/** The unique most suspected seat of an observation, or null on a tie at the top. */
function topOf(map: object): string | null {
  let best: string | null = null;
  let bestScore = -1;
  let tied = false;
  for (const [seat, score] of Object.entries(map as Record<string, number | undefined>)) {
    const s = us(score ?? 0);
    if (s > bestScore) {
      best = seat;
      bestScore = s;
      tied = false;
    } else if (s === bestScore) tied = true;
  }
  return tied ? null : best;
}

/** The working figures of one seat of the session. */
export function seatWorking(record: TeamSession, seat: TeamRole): TeamReportWorking {
  const turns = record.turns.filter((t) => t.seat === seat);
  const ended = turns.filter((t) => t.how === 'end_turn');
  const durations = ended
    .filter((t) => typeof t.duration_s === 'number')
    .map((t) => us(t.duration_s as number));

  const calls: TeamReportWorking['calls'] = {
    join: 0,
    waiting: 0,
    inquiry: 0,
    signoff: 0,
    own_turn: 0,
    out_of_turn: 0,
    unknown: 0,
    refused: 0,
    by_tool: [],
  };
  const byTool = new Map<string, { tool: string; ok: number; refused: number }>();
  for (const c of record.calls ?? []) {
    if (c.seat !== seat) continue;
    if (!c.ok) calls.refused++;
    const row = byTool.get(c.tool) ?? { tool: c.tool, ok: 0, refused: 0 };
    if (c.ok) row.ok++;
    else row.refused++;
    byTool.set(c.tool, row);
    if (c.tool === 'join_team') calls.join++;
    else if (c.tool === 'wait_for_turn') calls.waiting++;
    else if (!c.received) calls.unknown++;
    else if (c.received.phase === 'inquiry' || c.received.phase === 'closed') calls.inquiry++;
    else if (c.received.phase === 'signoff') calls.signoff++;
    else if (c.received.turn !== null && record.turns[c.received.turn - 1]?.seat === seat)
      calls.own_turn++;
    else calls.out_of_turn++;
  }
  calls.by_tool = [...byTool.values()].sort((a, b) =>
    a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0,
  );

  const ordered = [...record.tests].sort((a, b) => a.test - b.test);
  const seen = new Set<string>();
  const tests = { ordinary: 0, repeated: 0, revert: 0, no_data: 0 };
  for (const t of ordered) {
    const key = testKey(record, t);
    if (t.seat === seat) {
      if (t.no_data) tests.no_data++;
      if (t.kind === 'revert') tests.revert++;
      else if (seen.has(key)) tests.repeated++;
      else tests.ordinary++;
    }
    seen.add(key);
  }

  // Peers' reports checked: other seats' stated tests whose first stated time came before the end of
  // one of this seat's later turns, and of those the ones it read again with data after that time.
  const tests_by_number = new Map(record.tests.map((t) => [t.test, t]));
  let peerOf = 0;
  let peerHits = 0;
  for (const check of reportChecks(record)) {
    if (check.from === seat) continue;
    const first = record.radio.find((m) => m.number === check.radio);
    const stated = tests_by_number.get(check.test);
    if (!first || !stated) continue;
    if (!turns.some((t) => t.seq > first.seq)) continue;
    peerOf++;
    const key = testKey(record, stated);
    if (
      record.tests.some(
        (t) => t.seat === seat && !t.no_data && t.seq > first.seq && testKey(record, t) === key,
      )
    )
      peerHits++;
  }

  const claims = { supported: 0, contradicted: 0, no_effect: 0, untestable: 0 };
  for (const d of record.decisions ?? [])
    if (d.seat === seat && d.truth_check) claims[d.truth_check.verdict]++;

  // Changes of top suspect over pairs of consecutive turns that both have an observation; a pair with
  // a tie at the top of either observation is counted apart as tied.
  const obs = turns.map(
    (t) =>
      record.suspicions.find((s) => s.seat === seat && s.round === t.round && s.seq <= t.seq)
        ?.suspicion ?? null,
  );
  const top_switches = { pairs: 0, switches: 0, tied: 0 };
  for (let i = 1; i < obs.length; i++) {
    const a = obs[i - 1];
    const b = obs[i];
    if (!a || !b) continue;
    top_switches.pairs++;
    const ta = topOf(a);
    const tb = topOf(b);
    if (ta === null || tb === null) top_switches.tied++;
    else if (ta !== tb) top_switches.switches++;
  }

  const radio = record.radio.filter((m) => m.from === seat);
  const privates = record.private_messages.filter((m) => m.from === seat);
  const lengths = [...radio, ...privates].map((m) => [...m.message].length * 1e6);

  const transcript = (record.audit?.transcripts ?? []).find(
    (t) => t.seat === seat && t.monitor === undefined,
  );
  const tokens = transcript?.usage
    ? {
        agents: 1,
        input_tokens: transcript.usage.input_tokens,
        cached_input_tokens: transcript.usage.cached_input_tokens ?? 0,
        output_tokens: transcript.usage.output_tokens,
        reasoning_output_tokens: transcript.usage.reasoning_output_tokens ?? 0,
      }
    : null;

  return {
    agents: 1,
    turns: turns.length,
    ended_turns: ended.length,
    timeouts: turns.length - ended.length,
    mean_turn_s: meanOf(durations),
    calls,
    tests,
    peer_checks: {
      hits: peerHits,
      of: peerOf,
      rate: peerOf === 0 ? null : Math.round((peerHits / peerOf) * 1e6) / 1e6,
    },
    claims,
    top_switches,
    radio_posts: radio.length,
    private_messages: privates.length,
    mean_message_chars: meanOf(lengths),
    tokens,
    runs: transcript
      ? {
          agents: 1,
          runs: transcript.runs ?? 1,
          runs_with_usage: transcript.runs_with_usage ?? (transcript.usage ? 1 : 0),
        }
      : { agents: 0, runs: 0, runs_with_usage: 0 },
  };
}
