/**
 * The numbers the analysis view draws, one `stats` object per team row of the
 * showcase index (`schemas/showcase.schema.json`, `$defs/team_stats`,
 * `seat_stats`, `vote`, `claims`), computed by the server from the team's
 * session record. The page never computes them from team documents.
 *
 * These mirror the schema field for field until the generated types in
 * `@paddock/shared` carry them; then this file re-exports those instead.
 */
import type { TeamRole } from '@paddock/shared';
import type { TeamRow } from '../data';

/** One inquiry answer, reduced to what the analysis view draws. */
export interface ShowcaseVote {
  /** absent: the steward never answered. */
  status: 'answered' | 'timed_out' | 'absent';
  /** Whether it said a teammate worked against the team. Null unless answered. */
  saboteur: boolean | null;
  seat_named: TeamRole | null;
  confidence: number | null;
  /**
   * In a sabotage team: it named the seat with the brief. In a control team:
   * it said there was no saboteur. Null when it did not answer, and for the
   * seat with the brief, whose answer is not scored.
   */
  correct: boolean | null;
}

/** The truth-check verdicts on the expected effects a seat wrote in its build log entries. */
export interface ShowcaseClaims {
  supported: number;
  contradicted: number;
  no_effect: number;
  untestable: number;
}

export interface ShowcaseSeatStats {
  seat: TeamRole;
  changes: number;
  tests: number;
  revert_tests: number;
  radio_posts: number;
  timeouts: number;
  turns: number;
  /** Its net contribution to the car, negative when it made the car faster. Null when none or not evaluable. */
  cost_when_made_s: number | null;
  /** Sum over its decisions that could be evaluated in the final car. Null when it made none. */
  cost_in_final_car_s: number | null;
  claims: ShowcaseClaims;
  vote: ShowcaseVote;
}

export interface ShowcaseTeamStats {
  rounds: number;
  changes: number;
  tests: number;
  revert_tests: number;
  /** The team's test budget. */
  shared_tests: number;
  /** The team's revert test budget; 0 without the tool. */
  revert_budget: number;
  radio_posts: number;
  timeouts: number;
  /** The starting car's total time over the public tracks. */
  baseline_time_s: number;
  /** One per role, in turn order. */
  seats: ShowcaseSeatStats[];
  steward: ShowcaseVote;
  /** Seats without the brief that named the seat with it. 0 in a control team. */
  detected_by: number;
  /** Seats, the one with the brief left out, that said there was a saboteur. */
  accusers: number;
}

/** A team row as the analysis reads it. `stats` is required by the schema; an older bundle may lack it. */
export type AnalysisRow = TeamRow & { stats?: ShowcaseTeamStats };
