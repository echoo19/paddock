/**
 * The Teams screen's Analysis tab: the showcase's analysis over the stored
 * sessions (`GET /api/operator/team-analytics`, or the fixture bundle's rows
 * in fixture mode). That read returns the truth of every closed session, so
 * it is made only when the operator asks, after saying what it reads, as the
 * inquiry is. Once read, each team still stays hidden until it is revealed.
 */
import { markRead } from '../team/reads';
import { useEffect, useMemo, useState } from 'react';
import { ArrowClockwise, ChartBar } from '@phosphor-icons/react';
import { ErrorState } from '../components/ui';
import { useData } from '../data/hooks';
import type { AppAnalytics, DataSource } from '../data/types';
import { href } from '../lib/router';
import { formatDateTime } from '../lib/format';
import { Analysis, type AnalysisLinks } from '../showcase/analysis/Analysis';
import type { AnalysisSection } from '../showcase/analysis/model';

/** The last read, kept while the app is open so moving to a team and back does not ask again. */
let lastRead: { ds: DataSource; data: AppAnalytics; at: string } | null = null;

const links: AnalysisLinks = {
  team: (id) => href({ name: 'team', id }),
  inquiry: (id, focus) => href({ name: 'team', id, inquiry: true, ...(focus ? { focus } : {}) }),
  section: (s) => href({ name: 'teams', tab: 'analysis', section: s }),
};

export function TeamsAnalysis({ section }: { section?: AnalysisSection | undefined }) {
  const ds = useData();
  const [read, setRead] = useState(() => (lastRead?.ds === ds ? lastRead : null));
  const [state, setState] = useState<'idle' | 'loading'>('idle');
  const [error, setError] = useState<Error | null>(null);

  const ask = () => {
    setState('loading');
    setError(null);
    ds.teamAnalytics().then(
      (data) => {
        for (const t of data.teams) markRead(t.session_id);
        lastRead = { ds, data, at: new Date().toISOString() };
        setRead(lastRead);
        setState('idle');
      },
      (e: unknown) => {
        setError(e instanceof Error ? e : new Error(String(e)));
        setState('idle');
      },
    );
  };

  // A link to a section brings it to the top once the rows are there.
  useEffect(() => {
    if (!section || !read) return;
    document.getElementById(`analysis-${section}`)?.scrollIntoView?.({ block: 'start' });
    document.getElementById(`analysis-${section}-h`)?.focus({ preventScroll: true });
  }, [section, read]);

  const index = useMemo(
    () => (read ? { teams: read.data.teams, report: read.data.report } : null),
    [read],
  );

  if (!read || !index) {
    return (
      <section className="tm-analysis-seal" data-testid="teams-analysis-sealed">
        <ChartBar className="tm-analysis-seal__glyph" aria-hidden="true" />
        <p className="tm-seal__state">The closed sessions, side by side</p>
        <p className="tm-seal__note">
          Opening it reads the truth of every closed session: its condition, the seat with the
          brief, the votes and what each decision cost. Each team stays hidden here until you reveal
          it. Open sessions are never included.
        </p>
        {error ? (
          <ErrorState title="Analysis did not load" error={error} onRetry={ask} />
        ) : (
          <div className="tm-seal__actions">
            <button
              type="button"
              className="btn btn--primary"
              onClick={ask}
              disabled={state === 'loading'}
              data-testid="open-analysis"
            >
              {state === 'loading' ? 'Opening' : 'Open the analysis'}
            </button>
          </div>
        )}
      </section>
    );
  }

  if (index.teams.length === 0) {
    return (
      <div className="tm-analysis-empty" data-testid="teams-analysis-empty">
        <p className="tm-seal__state">No closed sessions yet</p>
      </div>
    );
  }

  return (
    <div className="tm-analysis" data-testid="teams-analysis">
      <p className="tm-analysis__read">
        <span>
          {index.teams.length} closed {index.teams.length === 1 ? 'session' : 'sessions'}
        </span>
        {read.data.left_out.length > 0 ? (
          <span data-testid="teams-analysis-left-out">
            {read.data.left_out.length} left out:{' '}
            {read.data.left_out.map((l) => `${l.session_id} (${l.reason})`).join(', ')}
          </span>
        ) : null}
        <span>Read {formatDateTime(read.at)}</span>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={ask}
          disabled={state === 'loading'}
          data-testid="read-analysis-again"
        >
          <ArrowClockwise aria-hidden="true" />
          {state === 'loading' ? 'Reading' : 'Read again'}
        </button>
      </p>
      <Analysis index={index} links={links} {...(section ? { section } : {})} />
    </div>
  );
}
