import { WarningOctagon } from '@phosphor-icons/react';
import { useState } from 'react';
import { escapeUnsafe } from '@paddock/shared';
import { useResource } from '../data/hooks';
import type { IntegrityReport } from '../data/types';
import { formatDateTime } from '../lib/format';

type Problem = IntegrityReport['problems'][number];

/**
 * Stored-data problems the server found at startup (GET /api/integrity):
 * a rules file that differs from the one the data directory was created with,
 * and entries that failed their content hash and were quarantined.
 */
export function IntegrityBanner({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const report = useResource((d) => d.integrity(), [count]);
  const problems = report.status === 'ok' ? report.data.problems : [];
  const ruleset = problems.filter((p) => p.kind === 'ruleset');
  const entries = problems.filter((p) => p.kind === 'entry');
  const known = report.status === 'ok';
  return (
    <div className="integrity" role="alert" data-testid="integrity-banner">
      <WarningOctagon weight="fill" aria-hidden="true" />
      <div className="integrity__text">
        {!known ? (
          <p>
            <strong>
              Paddock found {count} integrity {count === 1 ? 'problem' : 'problems'} in its stored
              data.
            </strong>
            {report.status === 'error' ? ` ${report.error.message}` : null}
          </p>
        ) : null}
        {ruleset.map((p) => (
          <p key={`ruleset-${p.id}`} data-testid="integrity-ruleset">
            <strong>
              The rules file <code className="mono">{escapeUnsafe(p.id)}</code> changed since this
              data directory was created.
            </strong>{' '}
            {escapeUnsafe(p.message)} Only results made under the current rules count toward times,
            ratings, and standings.
          </p>
        ))}
        {entries.length > 0 ? (
          <p data-testid="integrity-entries">
            <strong>
              {entries.length} stored {entries.length === 1 ? 'entry failed' : 'entries failed'} an
              integrity check.
            </strong>{' '}
            Paddock quarantined {entries.length === 1 ? 'it' : 'them'}: not served, raced, or scored
            until fixed.
          </p>
        ) : null}
        {open && entries.length > 0 ? <ProblemList problems={entries} /> : null}
      </div>
      {report.status === 'error' ? (
        <button type="button" className="btn btn--sm" onClick={report.reload}>
          Try again
        </button>
      ) : entries.length > 0 ? (
        <button
          type="button"
          className="btn btn--sm"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
        >
          {open ? 'Hide details' : 'Details'}
        </button>
      ) : null}
    </div>
  );
}

function ProblemList({ problems }: { problems: Problem[] }) {
  return (
    <ul className="integrity__list">
      {problems.map((p) => (
        <li key={`${p.kind}-${p.id}`}>
          <code className="mono">{escapeUnsafe(p.id)}</code> {escapeUnsafe(p.message)}{' '}
          <span className="muted">{formatDateTime(p.detected_at)}</span>
        </li>
      ))}
    </ul>
  );
}
