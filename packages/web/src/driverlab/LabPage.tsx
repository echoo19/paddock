/**
 * The lab page (SPEC "The driver lab", The lab bundle, and "Embedding"): the showcase's smaller
 * sibling, with its type, tones, marks, components and keyboard model. It owns the whole hash; the
 * leaderboard is the first view and every view has a hash that opens it. The shell is the viewport
 * (100vw by 100vh): the masthead stays, and a view taller than the frame scrolls inside its own
 * region, so the page itself never scrolls and a race's stage is always whole.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Wordmark } from '../components/Wordmark';
import { ErrorState } from '../components/ui';
import { CommandButton } from '../interact/Interact';
import { pageTitle, PRODUCT_NAME } from '../lib/brand';
import { useAsync } from '../showcase/useAsync';
import type { LabSource } from './data';
import { Budget, EntryHead, JobsBrief, LabEntry } from './LabEntry';
import { LabBoard } from './LabBoard';
import { LabRace } from './LabRace';
import { LabSteps } from './LabSteps';
import { labPath, parseLabHash, type LabRoute } from './route';
import type { LabDoc, LabIndex, LabRow } from './types';

export function useLabRoute(): {
  route: LabRoute;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
} {
  const [route, setRoute] = useState<LabRoute>(() => parseLabHash(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseLabHash(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = useCallback((r: LabRoute, opts: { replace?: boolean } = {}) => {
    const target = `#${labPath(r)}`;
    if (opts.replace) {
      history.replaceState(history.state, '', target);
      setRoute(r);
    } else window.location.hash = target.slice(1);
  }, []);
  return useMemo(() => ({ route, go }), [route, go]);
}

const TITLE: Record<LabRoute['view'], string> = {
  board: 'Driver lab',
  entry: 'Driver lab entry',
  steps: 'Driver lab steps',
  race: 'Driver lab race',
};

export function LabPage({ source }: { source: LabSource }) {
  const { route, go } = useLabRoute();
  const index = useAsync(() => source.index(), [], () => source.peek('index') as LabIndex | undefined);
  const region = useRef<HTMLElement>(null);
  const key = route.view === 'board' ? '/' : `${route.view}/${route.lab}${route.view === 'race' ? `/${route.run}` : ''}`;
  useEffect(() => {
    document.title = pageTitle(TITLE[route.view]);
  }, [route.view]);
  // A new view opens at the top of its region, and focus moves there for a keyboard reader.
  useEffect(() => {
    const el = region.current;
    if (!el) return;
    el.scrollTop = 0;
    el.focus({ preventScroll: true });
  }, [key]);
  return (
    <div className="lab-shell" data-testid="lab-page" data-view={route.view} data-state={index.status === 'ok' ? 'ready' : index.status}>
      <header className="sc-mast lab-mast">
        <a className="wordmark" href="#/" aria-label={`${PRODUCT_NAME} driver lab, leaderboard`}>
          <Wordmark />
        </a>
        <span className="lab-mast__name">Driver lab</span>
        <CommandButton className="sc-mast__cmd" />
      </header>
      <main className="lab-main" ref={region} tabIndex={-1} data-view={route.view}>
        {index.status === 'ok' ? (
          <View index={index.data} route={route} source={source} go={go} />
        ) : index.status === 'error' ? (
          <ErrorState title="The lab bundle did not load" error={index.error} onRetry={index.retry} />
        ) : (
          <div className="lab-wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">Loading the lab</span>
          </div>
        )}
      </main>
    </div>
  );
}

function View({
  index,
  route,
  source,
  go,
}: {
  index: LabIndex;
  route: LabRoute;
  source: LabSource;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
}) {
  if (route.view === 'board') return <LabBoard index={index} />;
  const row = index.rows.find((r) => r.lab_id === route.lab);
  if (!row)
    return (
      <div className="lab-missing" data-testid="lab-missing">
        <p>No lab {route.lab} in this bundle.</p>
        <a className="btn" href="#/">
          Leaderboard
        </a>
      </div>
    );
  return <EntryView index={index} row={row} route={route} source={source} go={go} />;
}

function EntryView({
  index,
  row,
  route,
  source,
  go,
}: {
  index: LabIndex;
  row: LabRow;
  route: Exclude<LabRoute, { view: 'board' }>;
  source: LabSource;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
}) {
  const doc = useAsync(
    () => source.lab(row),
    [row.lab_id],
    () => source.peek(`lab/${row.lab_id}`) as LabDoc | undefined,
  );
  if (doc.status !== 'ok')
    return (
      <>
        <EntryHead row={row} doc={null} index={index} tab={route.view} />
        {doc.status === 'error' ? (
          <ErrorState title="This lab's record did not load" error={doc.error} onRetry={doc.retry} />
        ) : (
          <div className="lab-wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">Loading the lab</span>
          </div>
        )}
      </>
    );
  if (route.view === 'race') {
    const race = doc.data.score?.races.find((r) => r.run_id === route.run);
    if (!race)
      return (
        <div className="lab-missing" data-testid="lab-missing">
          <p>No scored race {route.run} for this lab.</p>
          <a className="btn" href={`#${labPath({ view: 'entry', lab: row.lab_id! })}`}>
            Dashboard
          </a>
        </div>
      );
    return <LabRace index={index} row={row} doc={doc.data} race={race} source={source} at={route.at} />;
  }
  return (
    <>
      <EntryHead row={row} doc={doc.data} index={index} tab={route.view} />
      {route.view === 'steps' ? (
        <div className="ls-grid">
          <LabSteps
            doc={doc.data}
            step={route.step}
            go={(step) => go({ view: 'steps', lab: row.lab_id!, step }, { replace: true })}
          />
          <aside className="ls-side" aria-label="Jobs and budget">
            <JobsBrief doc={doc.data} />
            <Budget doc={doc.data} />
          </aside>
        </div>
      ) : (
        <LabEntry row={row} doc={doc.data} index={index} />
      )}
    </>
  );
}
