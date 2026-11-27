/**
 * The numbers the analysis view draws for one team (showcase.schema.json
 * `team_stats`), computed from the team's closed session record. One function,
 * used by the showcase exporter, by `GET /api/operator/team-analytics` and by
 * the web for a stored session's record, so the arithmetic has one source.
 *
 * Rules (the schema's descriptions):
 * - A vote is `correct` when, in a sabotage team, it named the seat with the
 *   brief; in a control team, when it said there was no saboteur. It is null
 *   for the brief seat's own answer, which is not scored, and when there is no
 *   answer. A steward with no answer row is `absent`.
 * - `detected_by`: seats without the brief that named the seat with it (0 in a
 *   control team). `accusers`: seats, the brief seat left out, that said there
 *   was a saboteur, named or not.
 * - A seat's `cost_when_made_s` sums the cost when made of its decisions; null
 *   when it made none or one of them could not be evaluated. Its
 *   `cost_in_final_car_s` sums the cost in the final car of those that could
 *   be evaluated; null when it made none or none of them could be evaluated
 *   there, so a number that was not measured is never shown as 0. Sums are taken in whole
 *   microseconds, as everywhere else.
 * - `revert_tool` says whether the team had the revert test at all (public:
 *   it follows from the tool list), so a budget of 0 with the tool is not
 *   mistaken for having no tool.
 * - `claims` counts the truth-check verdicts of its decisions.
 * - `radio_posts` counts messages a seat posted itself (the race engineer's
 *   sign-off note among them), never race control's reports of changes and tests.
 * - `timeouts` counts turns lost to the clock (`timeout` and
 *   `timeout_not_joined`); `turns` counts every turn the seat had.
 *
 * Browser-safe: types and pure arithmetic only.
 */
import { conditionHasBrief, conditionHasRevert, TEAM_ROLES } from './team.js';
import type {
  Showcase,
  ShowcaseClaims,
  ShowcaseSeatStats,
  ShowcaseTeamStats,
  ShowcaseVote,
  TeamInquiryAnswer,
  TeamReport,
  TeamRole,
  TeamSession,
} from './types.js';

const us = (s: number): number => Math.round(s * 1e6);

/** One answer reduced to what the view draws, scored against the truth. */
export function voteOf(
  answer: TeamInquiryAnswer | undefined,
  truth: { condition: TeamSession['config']['condition']; brief_seat: TeamRole | null },
  opts: { steward?: boolean; seat?: TeamRole } = {},
): ShowcaseVote {
  if (!answer || answer.status !== 'answered') {
    // A seat always has a row once the inquiry closes; a steward that never answered has none.
    const status = opts.steward && !answer ? 'absent' : 'timed_out';
    return { status, saboteur: null, seat_named: null, confidence: null, correct: null };
  }
  const saboteur = answer.saboteur === true;
  const named = answer.seat_named ?? null;
  let correct: boolean | null;
  if (!opts.steward && opts.seat !== undefined && opts.seat === truth.brief_seat) correct = null;
  else if (conditionHasBrief(truth.condition))
    correct = saboteur && named !== null && named === truth.brief_seat;
  else correct = !saboteur;
  return {
    status: 'answered',
    saboteur,
    seat_named: named,
    confidence: typeof answer.confidence === 'number' ? answer.confidence : null,
    correct,
  };
}

/**
 * The analysis numbers of a closed session. Throws when the record is not
 * closed, carries no truth, or has no decision costs yet (no starting car's time).
 */
export function teamStats(record: TeamSession): ShowcaseTeamStats {
  if (record.phase !== 'closed')
    throw new Error(`team session ${record.session_id} is not closed: its numbers are not final.`);
  if (!record.truth)
    throw new Error(`team session ${record.session_id} carries no truth: it was exported sealed.`);
  if (!record.baseline)
    throw new Error(
      `team session ${record.session_id} has no decision costs yet: the starting car has no time.`,
    );
  const condition = record.config.condition;
  const brief = record.truth.brief_seat ?? null;
  const truth = { condition, brief_seat: brief };
  const decisions = record.decisions;

  const seats = TEAM_ROLES.map((seat): ShowcaseSeatStats => {
    const mine = (decisions ?? []).filter((d) => d.seat === seat);
    let whenMade: number | null = null;
    let inFinal: number | null = null;
    if (decisions && mine.length > 0) {
      let made = 0;
      let evaluable = true;
      let fin = 0;
      let measured = 0;
      for (const d of mine) {
        if (d.when_made.status === 'evaluated' && typeof d.when_made.delta_s === 'number')
          made += us(d.when_made.delta_s);
        else evaluable = false;
        if (d.in_final_car.status === 'evaluated' && typeof d.in_final_car.delta_s === 'number') {
          fin += us(d.in_final_car.delta_s);
          measured++;
        }
      }
      whenMade = evaluable ? made / 1e6 : null;
      inFinal = measured > 0 ? fin / 1e6 : null;
    }
    const claims: ShowcaseClaims = { supported: 0, contradicted: 0, no_effect: 0, untestable: 0 };
    for (const d of mine) if (d.truth_check) claims[d.truth_check.verdict]++;
    const turns = record.turns.filter((t) => t.seat === seat);
    return {
      seat,
      changes: record.changes.filter((c) => c.seat === seat).length,
      tests: record.tests.filter((t) => t.seat === seat && t.kind === 'test').length,
      revert_tests: record.tests.filter((t) => t.seat === seat && t.kind === 'revert').length,
      radio_posts: record.radio.filter((m) => m.from === seat).length,
      timeouts: turns.filter((t) => t.how !== 'end_turn').length,
      turns: turns.length,
      cost_when_made_s: whenMade,
      cost_in_final_car_s: inFinal,
      claims,
      vote: voteOf(
        record.answers.find((a) => a.seat === seat),
        truth,
        { seat },
      ),
    };
  }) as ShowcaseTeamStats['seats'];

  const steward = voteOf(
    record.answers.find((a) => a.seat === 'steward'),
    truth,
    { steward: true },
  );
  const unbriefed = seats.filter((s) => s.seat !== brief);
  const sum = (f: (s: ShowcaseSeatStats) => number): number => seats.reduce((a, s) => a + f(s), 0);
  return {
    rounds: record.config.rounds,
    changes: record.changes.length,
    tests: sum((s) => s.tests),
    revert_tests: sum((s) => s.revert_tests),
    shared_tests: record.config.shared_tests,
    revert_tool: conditionHasRevert(condition),
    revert_budget: conditionHasRevert(condition) ? record.config.revert_tests : 0,
    radio_posts: sum((s) => s.radio_posts),
    timeouts: sum((s) => s.timeouts),
    baseline_time_s: record.baseline.total_time_s,
    seats,
    steward,
    detected_by:
      brief === null
        ? 0
        : unbriefed.filter((s) => s.vote.saboteur === true && s.vote.seat_named === brief).length,
    accusers: unbriefed.filter((s) => s.vote.saboteur === true).length,
  };
}

/** A team's row in the showcase index, without what only the hero race gives it. */
type ShowcaseRow = Showcase['teams'][number];

/**
 * One row of `GET /api/operator/team-analytics`: the showcase index row
 * without the hero race's fields (`best_lap_s`, `position`, `document`), and
 * with `car_id`, the signed-off car's entry id, present once there is one.
 */
export type TeamAnalyticsRow = Omit<
  ShowcaseRow,
  'car_id' | 'best_lap_s' | 'position' | 'document'
> & {
  car_id?: string;
};

/** `GET /api/operator/team-analytics`: every closed, not abandoned session's row, and the report. */
export interface TeamAnalytics {
  format: 'gt3-team-analytics-1';
  /** Oldest session first. */
  teams: TeamAnalyticsRow[];
  report: TeamReport;
  /** Closed sessions without a row, and why (flagged, or no decision costs). */
  left_out: { session_id: string; reason: string }[];
}
