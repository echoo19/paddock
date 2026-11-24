import { WarningOctagon } from '@phosphor-icons/react';
import { useState } from 'react';
import { escapeUnsafe } from '@paddock/shared';
import { useResource } from '../data/hooks';
import { formatDateTime } from '../lib/format';

/** Stored-data problems the server found at startup (GET /api/integrity). */
export function IntegrityBanner({ count }: { count: number }) {
  const [open, setOpen] = useState(false);
  const report = useResource((d) => (open ? d.integrity() : Promise.resolve(null)), [open]);
  return (
    <div className="integrity" role="alert" data-testid="integrity-banner">
      <WarningOctagon weight="fill" aria-hidden="true" />
      <div className="integrity__text">
        <strong>
          {count} stored {count === 1 ? 'entry failed' : 'entries failed'} an integrity check.
        </strong>{' '}
        Paddock quarantined {count === 1 ? 'it' : 'them'}: not served, raced, or scored until fixed.
        {open && report.status === 'ok' && report.data ? (
          <ul className="integrity__list">
            {report.data.problems.map((p) => (
              <li key={p.id}>
                <code className="mono">{escapeUnsafe(p.id)}</code> {escapeUnsafe(p.message)}{' '}
                <span className="muted">{formatDateTime(p.detected_at)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {open && report.status === 'error' ? <p>{report.error.message}</p> : null}
      </div>
      <button
        type="button"
        className="btn btn--sm"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open ? 'Hide details' : 'Details'}
      </button>
    </div>
  );
}
