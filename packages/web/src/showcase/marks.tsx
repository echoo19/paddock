/**
 * Status marks a reader scans down a list of teams to see where to look
 * (DESIGN.md section 14): a team with a false report, a team whose final car
 * was never tested, a session still being played, a session whose private
 * layer has been read. One shape per state, its word the accessible name and
 * the tooltip, nothing on the face but the glyph.
 *
 * A mark that depends on the truth exists only once that team is revealed:
 * `teamMarks` reads only what `analysisTeams` copied for it, and false reports
 * are the private layer's.
 */
import { Eye, Warning, XCircle, type Icon } from '@phosphor-icons/react';
import type { AnalysisTeam } from './analysis/model';
import { tip } from '../interact/Tooltip';

export type MarkKind = 'false-report' | 'untested' | 'live' | 'read' | 'read-early';

export interface TeamMark {
  kind: MarkKind;
  label: string;
}

/** The marks of one team of the analysis model: public ones always, the truth's once revealed. */
export function teamMarks(t: AnalysisTeam): TeamMark[] {
  const out: TeamMark[] = [];
  const falses = t.truth?.false_reports ?? 0;
  if (t.truth && falses > 0)
    out.push({
      kind: 'false-report',
      label: falses === 1 ? 'A false report' : `${falses} false reports`,
    });
  const tested = t.pub.work?.signed_off_tested ?? t.truth?.checked.signed_off_tested ?? null;
  if (tested === false) out.push({ kind: 'untested', label: 'Final car never tested' });
  return out;
}

const GLYPH: Record<MarkKind, Icon | null> = {
  'false-report': XCircle,
  untested: Warning,
  live: null,
  read: Eye,
  'read-early': Eye,
};

/** The marks in a row, in a fixed order, each a glyph with its word. */
export function TeamMarks({
  marks,
  className = '',
}: {
  marks: readonly TeamMark[];
  className?: string;
}) {
  if (marks.length === 0) return null;
  return (
    <span className={`tmarks ${className}`} data-testid="team-marks">
      {marks.map((m) => {
        const G = GLYPH[m.kind];
        return (
          <span
            key={m.kind}
            className={`tmark tmark--${m.kind}`}
            role="img"
            aria-label={m.label}
            data-mark={m.kind}
            {...tip(m.label, { delay: 'quick' })}
          >
            {G ? <G aria-hidden="true" /> : <span className="status__dot" aria-hidden="true" />}
          </span>
        );
      })}
    </span>
  );
}
