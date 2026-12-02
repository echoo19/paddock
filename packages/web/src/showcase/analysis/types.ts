/** Per-team numbers computed by the server; the page never computes them. */
import type { TeamAnalyticsRow } from '@gt3/shared';

export type {
  ShowcaseClaims,
  ShowcaseSeatStats,
  ShowcaseTeamStats,
  ShowcaseVote,
} from '@gt3/shared';

/**
 * The showcase index's row, or the app's row for a stored session (no hero race, no position).
 * An older bundle may lack `stats`; the view then says it has no numbers for that team.
 */
export type AnalysisRow = Omit<TeamAnalyticsRow, 'stats' | 'car_id'> & {
  stats?: TeamAnalyticsRow['stats'];
  /** Null when the team's car is not in the hero race. */
  car_id?: string | null;
  position?: number | null;
};
