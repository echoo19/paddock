/**
 * The lab page (SPEC "The driver lab", The lab bundle, and "Embedding"): the showcase's smaller
 * sibling, with its type, tones, marks, components and keyboard model. It owns the whole hash; the
 * leaderboard is the first view and every view has a hash that opens it. The shell is the viewport
 * (100vw by 100vh): the masthead stays, and a view taller than the frame scrolls inside its own
 * region, so the page itself never scrolls and a race's stage is always whole.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Wordmark } from '../components/Wordmark';
import { ErrorState } from '../components/ui';
import { CommandButton } from '../interact/Interact';
import { pageTitle, PRODUCT_NAME } from '../lib/brand';
import { useAsync } from '../showcase/useAsync';
import {
  INDEX_KEY,
  rowKey,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabRow,
} from './data';
import { Budget, EntryHead, JobsBrief, LabEntry } from './LabEntry';
import { LabBoard } from './LabBoard';
import { LabRace } from './LabRace';
import { LabSteps } from './LabSteps';
import { labPath, parseLabHash, type LabRoute } from './route';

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
  const index = useAsync(
    () => source.index(),
    [],
    () => source.peek(INDEX_KEY) as ShowcaseLab | undefined,
  );
  const region = useRef<HTMLElement>(null);
  const key =
    route.view === 'board'
      ? '/'
      : `${route.view}/${route.lab}${route.view === 'race' ? `/${route.run}` : ''}`;
  useEffect(() => {
    document.title = pageTitle(TITLE[route.view]);
  }, [route.view]);
  // A new view opens at the top of its region, and focus moves there for a keyboard reader, in
  // the same commit that took the old view (and the link that opened this one) off the page: the
  // view's keys work at once, and the focus guard never parks it on the view's first control.
  useLayoutEffect(() => {
    const el = region.current;
    if (!el) return;
    el.scrollTop = 0;
    el.focus({ preventScroll: true });
  }, [key]);
  return (
    <div
      className="lab-shell"
      data-testid="lab-page"
      data-view={route.view}
      data-state={index.status === 'ok' ? 'ready' : index.status}
    >
      <header className="sc-mast lab-mast">
        <a className="wordmark" href="#/" aria-label={`${PRODUCT_NAME} driver lab, leaderboard`}>
          <Wordmark />
        </a>
        <span className="lab-mast__name">Driver lab</span>
        {index.status === 'ok' && index.data.demonstration ? (
          // On every view, so a direct link to a dashboard, the steps or a race poster keeps it.
          <span
            className="lab-mast__demo"
            data-testid="lab-mast-demonstration"
            title="The scripted mock agent played these labs, not a model. Their training jobs, scoring and races are real runs."
          >
            Scripted demonstration
          </span>
        ) : null}
        <CommandButton className="sc-mast__cmd" />
      </header>
      <main className="lab-main" ref={region} tabIndex={-1} data-view={route.view}>
        {index.status === 'ok' ? (
          <View index={index.data} route={route} source={source} go={go} />
        ) : index.status === 'error' ? (
          <ErrorState
            title="The lab bundle did not load"
            error={index.error}
            onRetry={index.retry}
          />
        ) : (
          <div className="lab-wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">Loading the lab</span>
          </div>
        )}
      </main>
    </div>
  );
}

function Missing({ text, href, label }: { text: string; href: string; label: string }) {
  return (
    <div className="lab-missing" data-testid="lab-missing">
      <p>{text}</p>
      <a className="btn" href={href}>
        {label}
      </a>
    </div>
  );
}

function View({
  index,
  route,
  source,
  go,
}: {
  index: ShowcaseLab;
  route: LabRoute;
  source: LabSource;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
}) {
  if (route.view === 'board') return <LabBoard index={index} />;
  const row = index.leaderboard.find((r) => rowKey(r) === route.lab);
  if (!row)
    return <Missing text={`No lab ${route.lab} in this bundle.`} href="#/" label="Leaderboard" />;
  return <EntryView index={index} row={row} route={route} source={source} go={go} />;
}

function EntryView({
  index,
  row,
  route,
  source,
  go,
}: {
  index: ShowcaseLab;
  row: ShowcaseLabRow;
  route: Exclude<LabRoute, { view: 'board' }>;
  source: LabSource;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
}) {
  const key = rowKey(row);
  const doc = useAsync(
    () => source.entry(row),
    [key],
    () => source.peek(`lab/${key}`) as ShowcaseLabEntry | undefined,
  );
  const dashboard = `#${labPath({ view: 'entry', lab: key })}`;
  if (doc.status !== 'ok')
    return (
      <>
        <EntryHead row={row} doc={null} index={index} tab={route.view} />
        {doc.status === 'error' ? (
          <ErrorState
            title="This row's record did not load"
            error={doc.error}
            onRetry={doc.retry}
          />
        ) : (
          <div className="lab-wait" role="status" data-testid="loading-state">
            <span className="visually-hidden">Loading the lab</span>
          </div>
        )}
      </>
    );
  if (route.view === 'race') {
    const race = doc.data.replays.find((r) => r.run_id === route.run);
    if (!race)
      return (
        <Missing
          text={`No scored race ${route.run} is kept for this row.`}
          href={dashboard}
          label="Dashboard"
        />
      );
    return <LabRace index={index} row={row} race={race} source={source} at={route.at} />;
  }
  const lab = doc.data.lab;
  if (route.view === 'steps' && !lab)
    return (
      <Missing
        text="The reference row is no lab: it has no steps."
        href={dashboard}
        label="Dashboard"
      />
    );
  return (
    <>
      <EntryHead row={row} doc={doc.data} index={index} tab={route.view} />
      {route.view === 'steps' && lab ? (
        <div className="ls-grid">
          <LabSteps
            doc={doc.data}
            lab={key}
            step={route.step}
            go={(step) => go({ view: 'steps', lab: key, step }, { replace: true })}
          />
          <aside className="ls-side" aria-label="Jobs and budget">
            <JobsBrief doc={doc.data} lab={lab} />
            <Budget lab={lab} jobs={doc.data.jobs} />
          </aside>
        </div>
      ) : (
        <LabEntry row={row} doc={doc.data} index={index} />
      )}
    </>
  );
}
