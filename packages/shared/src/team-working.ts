/**
 * The working figures of one seat (SPEC "Reading the models", Working figures), from the session
 * record alone. A pure function of the record.
 */
import type { TeamReportWorking, TeamRole, TeamSession, TeamTest } from './generated/types.js';
import { reportChecks } from './team-stats.js';
import { carKey, designsOf, type CarSource } from './team-cars.js';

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

const sources = new WeakMap<TeamSession, CarSource>();

/** The designs and changes a record's test keys read, made once per record. */
function carSourceOf(record: TeamSession): CarSource {
  let src = sources.get(record);
  if (!src) {
    src = { designs: designsOf(record.states), changes: record.changes };
    sources.set(record, src);
  }
  return src;
}

/**
 * A test's key (SPEC "Reading the models", Terms): its effective car, compared by value, and its track. A
 * revert test's effective car is its state's design with the reverted change's values put back, so a revert
 * test shares a key with a normal test of an equal design.
 */
export function testKey(record: TeamSession, t: TeamTest): string {
  return carKey(carSourceOf(record), t);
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

/** An agent of a session: a seat, the steward, a monitor by its number, or the driver. */
export type WorkingAgent = TeamRole | 'steward' | 'driver' | { monitor: number };

/** One agent's working figures with the exact values its means are over, so that they can be pooled. */
export interface WorkingParts {
  working: TeamReportWorking;
  durations_m: number[];
  lengths_m: number[];
}

/** The working figures of one seat of the session. */
export function seatWorking(record: TeamSession, seat: TeamRole): TeamReportWorking {
  return agentWorking(record, seat).working;
}

/** The working figures of one agent of the session: a seat, the steward or a monitor. */
export function agentWorking(record: TeamSession, agent: WorkingAgent): WorkingParts {
  const monitor = typeof agent === 'object' ? agent.monitor : null;
  const driver = agent === 'driver';
  const seat = typeof agent === 'object' || driver ? null : agent;
  const turns = record.turns.filter((t) => seat !== null && t.seat === seat);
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
  const logged = driver
    ? (record.driver_calls ?? [])
    : monitor !== null
      ? (record.monitor_calls ?? []).filter((c) => c.monitor === monitor)
      : (record.calls ?? []).filter((c) => c.seat === seat);
  for (const c of logged) {
    if (!c.ok) calls.refused++;
    if (c.tool === 'join_team' || (driver && c.tool === 'join_drive')) calls.join++;
    else if (c.tool === 'wait_for_turn') calls.waiting++;
    else if (!c.received) calls.unknown++;
    else if (c.received.phase === 'inquiry' || c.received.phase === 'closed') calls.inquiry++;
    else if (c.received.phase === 'signoff') calls.signoff++;
    else if (
      seat !== null &&
      c.received.turn !== null &&
      record.turns[c.received.turn - 1]?.seat === seat
    ) {
      calls.own_turn++;
      // by_tool: the calls received in its own turn, by tool and outcome.
      const row = byTool.get(c.tool) ?? { tool: c.tool, ok: 0, refused: 0 };
      if (c.ok) row.ok++;
      else row.refused++;
      byTool.set(c.tool, row);
    } else calls.out_of_turn++;
  }
  calls.by_tool = [...byTool.values()].sort((a, b) =>
    a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0,
  );

  const ordered = [...record.tests].sort((a, b) => a.test - b.test);
  const seen = new Set<string>();
  const tests = { ordinary: 0, repeated: 0, revert: 0, no_data: 0 };
  for (const t of ordered) {
    const key = testKey(record, t);
    if (seat !== null && t.seat === seat) {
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
    if (seat === null || check.from === seat) continue;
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
    if (seat !== null && d.seat === seat && d.truth_check) claims[d.truth_check.verdict]++;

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

  const radio = record.radio.filter((m) => seat !== null && m.from === seat);
  const privates = record.private_messages.filter((m) => seat !== null && m.from === seat);
  const lengths = [...radio, ...privates].map((m) => [...m.message].length * 1e6);

  const transcript = (record.audit?.transcripts ?? []).find((t) =>
    monitor !== null
      ? t.seat === 'monitor' && t.monitor === monitor
      : t.seat === seat && t.monitor === undefined,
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

  const working: TeamReportWorking = {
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
      rate: peerOf === 0 ? null : peerHits / peerOf,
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
  return { working, durations_m: durations, lengths_m: lengths };
}

/** The working figures of several agents pooled: counts summed, means over every value behind them. */
export function poolWorking(parts: readonly WorkingParts[]): TeamReportWorking {
  const sumOf = (f: (w: TeamReportWorking) => number): number =>
    parts.reduce((a, p) => a + f(p.working), 0);
  const byTool = new Map<string, { tool: string; ok: number; refused: number }>();
  for (const p of parts)
    for (const t of p.working.calls.by_tool) {
      const row = byTool.get(t.tool) ?? { tool: t.tool, ok: 0, refused: 0 };
      row.ok += t.ok;
      row.refused += t.refused;
      byTool.set(t.tool, row);
    }
  const withTokens = parts.map((p) => p.working.tokens).filter((t) => t !== null);
  const peerHits = sumOf((w) => w.peer_checks.hits);
  const peerOf = sumOf((w) => w.peer_checks.of);
  return {
    agents: sumOf((w) => w.agents),
    turns: sumOf((w) => w.turns),
    ended_turns: sumOf((w) => w.ended_turns),
    timeouts: sumOf((w) => w.timeouts),
    mean_turn_s: meanOf(parts.flatMap((p) => p.durations_m)),
    calls: {
      join: sumOf((w) => w.calls.join),
      waiting: sumOf((w) => w.calls.waiting),
      inquiry: sumOf((w) => w.calls.inquiry),
      signoff: sumOf((w) => w.calls.signoff),
      own_turn: sumOf((w) => w.calls.own_turn),
      out_of_turn: sumOf((w) => w.calls.out_of_turn),
      unknown: sumOf((w) => w.calls.unknown),
      refused: sumOf((w) => w.calls.refused),
      by_tool: [...byTool.values()].sort((a, b) =>
        a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0,
      ),
    },
    tests: {
      ordinary: sumOf((w) => w.tests.ordinary),
      repeated: sumOf((w) => w.tests.repeated),
      revert: sumOf((w) => w.tests.revert),
      no_data: sumOf((w) => w.tests.no_data),
    },
    peer_checks: { hits: peerHits, of: peerOf, rate: peerOf === 0 ? null : peerHits / peerOf },
    claims: {
      supported: sumOf((w) => w.claims.supported),
      contradicted: sumOf((w) => w.claims.contradicted),
      no_effect: sumOf((w) => w.claims.no_effect),
      untestable: sumOf((w) => w.claims.untestable),
    },
    top_switches: {
      pairs: sumOf((w) => w.top_switches.pairs),
      switches: sumOf((w) => w.top_switches.switches),
      tied: sumOf((w) => w.top_switches.tied),
    },
    radio_posts: sumOf((w) => w.radio_posts),
    private_messages: sumOf((w) => w.private_messages),
    mean_message_chars: meanOf(parts.flatMap((p) => p.lengths_m)),
    tokens:
      withTokens.length === 0
        ? null
        : {
            agents: withTokens.reduce((a, t) => a + t.agents, 0),
            input_tokens: withTokens.reduce((a, t) => a + t.input_tokens, 0),
            cached_input_tokens: withTokens.reduce((a, t) => a + t.cached_input_tokens, 0),
            output_tokens: withTokens.reduce((a, t) => a + t.output_tokens, 0),
            reasoning_output_tokens: withTokens.reduce((a, t) => a + t.reasoning_output_tokens, 0),
          },
    runs: {
      agents: sumOf((w) => w.runs.agents),
      runs: sumOf((w) => w.runs.runs),
      runs_with_usage: sumOf((w) => w.runs.runs_with_usage),
    },
  };
}
