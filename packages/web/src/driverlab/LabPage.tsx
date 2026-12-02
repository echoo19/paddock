/**
 * The lab page. It owns the whole hash. A view taller than the frame scrolls inside its own region,
 * so the page never scrolls and a race's stage is always whole.
 */
import { focusIfEngaged } from '../interact/engaged';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DashShell } from '../dash/DashShell';
import { ErrorState } from '../components/ui';
import { useAsync } from '../showcase/useAsync';
import {
  INDEX_KEY,
  rowKey,
  type LabSource,
  type ShowcaseLab,
  type ShowcaseLabEntry,
  type ShowcaseLabRow,
} from './data';
import { LabEntry } from './LabEntry';
import { LabBoard } from './LabBoard';
import { LabRace } from './LabRace';
import { labHref, labPath, parseLabHash, type LabRoute } from './route';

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

export const LAB_TITLE = 'Project GT3 driver lab';
const TITLE: Record<LabRoute['view'], string> = {
  board: LAB_TITLE,
  entry: `Entry, ${LAB_TITLE}`,
  steps: `Steps, ${LAB_TITLE}`,
  race: `Race, ${LAB_TITLE}`,
};

export function LabPage({ source }: { source: LabSource }) {
  const { route, go } = useLabRoute();
  const index = useAsync(
    () => source.index(),
    [],
    () => source.peek(INDEX_KEY) as ShowcaseLab | undefined,
  );
  const region = useRef<HTMLElement>(null);
  // The steps open over the dashboard, so they share its key and its place is kept.
  const key =
    route.view === 'board'
      ? '/'
      : `${route.view === 'steps' ? 'entry' : route.view}/${route.lab}${route.view === 'race' ? `/${route.run}` : ''}`;
  // Opened from their own dashboard, closing the steps goes back in the history.
  const fromDash = useRef(false);
  const last = useRef<LabRoute | null>(null);
  useLayoutEffect(() => {
    const prev = last.current;
    if (route.view === 'steps' && prev?.view !== 'steps')
      fromDash.current = prev?.view === 'entry' && prev.lab === route.lab;
    last.current = route;
  }, [route]);
  useEffect(() => {
    document.title = TITLE[route.view];
  }, [route.view]);
  // Layout effect: focus moves in the same commit that removed the old view, so the focus guard
  // never parks it on the new view's first control.
  useLayoutEffect(() => {
    const el = region.current;
    if (!el) return;
    el.scrollTop = 0;
    focusIfEngaged(el);
  }, [key]);
  const closeSteps = useCallback(
    (lab: string) => {
      if (fromDash.current) history.back();
      else go({ view: 'entry', lab }, { replace: true });
    },
    [go],
  );
  return (
    <div
      className="lab-shell"
      data-testid="lab-page"
      data-view={route.view}
      data-state={index.status === 'ok' ? 'ready' : index.status}
    >
      {index.status === 'ok' && index.data.demonstration ? (
        // On every view, so a direct link keeps it.
        <p className="visually-hidden" data-testid="lab-mast-demonstration">
          Scripted demonstration
        </p>
      ) : null}
      <main
        className="lab-main"
        ref={region}
        tabIndex={-1}
        data-view={route.view === 'steps' ? 'entry' : route.view}
      >
        {index.status === 'ok' ? (
          <View index={index.data} route={route} source={source} go={go} closeSteps={closeSteps} />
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
    <DashShell back={{ href, label }} testid="lab-missing-dash">
      <p className="lab-missing" data-testid="lab-missing">
        {text}
      </p>
    </DashShell>
  );
}

function View({
  index,
  route,
  source,
  go,
  closeSteps,
}: {
  index: ShowcaseLab;
  route: LabRoute;
  source: LabSource;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
  closeSteps: (lab: string) => void;
}) {
  if (route.view === 'board') return <LabBoard index={index} source={source} />;
  const row = index.leaderboard.find((r) => rowKey(r) === route.lab);
  if (!row) return <Missing text={`No lab ${route.lab}`} href="#/" label="Leaderboard" />;
  return (
    <EntryView
      index={index}
      row={row}
      route={route}
      source={source}
      go={go}
      closeSteps={closeSteps}
    />
  );
}

function EntryView({
  index,
  row,
  route,
  source,
  go,
  closeSteps,
}: {
  index: ShowcaseLab;
  row: ShowcaseLabRow;
  route: Exclude<LabRoute, { view: 'board' }>;
  source: LabSource;
  go: (r: LabRoute, opts?: { replace?: boolean }) => void;
  closeSteps: (lab: string) => void;
}) {
  const key = rowKey(row);
  const doc = useAsync(
    () => source.entry(row),
    [key],
    () => source.peek(`lab/${key}`) as ShowcaseLabEntry | undefined,
  );
  const dashboard = labHref({ view: 'entry', lab: key });
  if (doc.status !== 'ok')
    return (
      <DashShell
        back={
          route.view === 'race'
            ? { href: dashboard, label: 'Dashboard', testid: 'lab-race-back' }
            : { href: '#/', label: 'Leaderboard', testid: 'lab-back' }
        }
        testid="lab-wait-dash"
      >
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
      </DashShell>
    );
  if (route.view === 'race') {
    const race = doc.data.replays.find((r) => r.run_id === route.run);
    if (!race) return <Missing text={`No race ${route.run}`} href={dashboard} label="Dashboard" />;
    return <LabRace index={index} row={row} race={race} source={source} at={route.at} />;
  }
  return (
    <LabEntry
      row={row}
      doc={doc.data}
      index={index}
      source={source}
      stepsOpen={route.view === 'steps' && !!doc.data.lab}
      step={route.view === 'steps' ? route.step : undefined}
      onStep={(step) => go({ view: 'steps', lab: key, step }, { replace: true })}
      onCloseSteps={() => closeSteps(key)}
    />
  );
}
