/**
 * The numbers the analysis view draws, one `stats` object per team row
 * (`schemas/showcase.schema.json`, `$defs/team_stats`), computed by the server
 * from the team's session record. The page never computes them itself.
 */
import type { TeamAnalyticsRow } from '@gt3/shared';

export type {
  ShowcaseClaims,
  ShowcaseSeatStats,
  ShowcaseTeamStats,
  ShowcaseVote,
} from '@gt3/shared';

/**
 * A team row as the analysis reads it: the showcase index's row, or the app's
 * row for a stored session, which has no hero race and so no position. A
 * bundle written before the contract carried `stats` may lack them; the view
 * then says it has no numbers for that team.
 */
export type AnalysisRow = Omit<TeamAnalyticsRow, 'stats' | 'car_id'> & {
  stats?: TeamAnalyticsRow['stats'];
  /** Null for a team of the bundle whose car is not in the hero race. */
  car_id?: string | null;
  position?: number | null;
};
