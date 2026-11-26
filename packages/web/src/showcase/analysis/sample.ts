/**
 * Until the server's showcase bundle carries `stats` on each team row, the
 * fixture bundle's rows borrow a sample shaped exactly like the schema
 * (`scripts/sample-team-stats.ts` wrote it, at development time, from the
 * fixture bundle). A row that already has `stats` keeps its own; a row with
 * neither draws as "no analysis numbers" rather than as zeros.
 *
 * The switch to the real bundle is one line: drop `.then(withSampleStats)` in
 * `bundleSource` (src/showcase/data.ts), then delete this file, the JSON and
 * the script.
 */
import type { ShowcaseIndex } from '../data';
import SAMPLE from './sample-stats.json';
import type { AnalysisRow, ShowcaseTeamStats } from './types';

const sample = SAMPLE as unknown as Record<string, ShowcaseTeamStats>;

export function withSampleStats(index: ShowcaseIndex): ShowcaseIndex {
  const teams = (index.teams as AnalysisRow[]).map((t) =>
    t.stats || !sample[t.session_id] ? t : { ...t, stats: sample[t.session_id] },
  );
  return { ...index, teams };
}
