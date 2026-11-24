import { useEffect, useMemo, useState } from 'react';
import { chooseDataSource, type DataSource } from './data';
import { DataProvider, useData, useLiveEvents, useResource } from './data/hooks';
import { Link, useRoute, type Route } from './lib/router';
import { EntryScreen } from './screens/EntryScreen';
import { GarageScreen } from './screens/GarageScreen';
import { HomeScreen } from './screens/HomeScreen';
import { RaceScreen } from './screens/RaceScreen';
import { StandingsScreen } from './screens/StandingsScreen';
import { WorkshopScreen } from './screens/WorkshopScreen';
import { EmptyState } from './components/ui';
import { ensureTestApi } from './race/test-api';

export function App({ source }: { source?: DataSource }) {
  const ds = useMemo(
    () =>
      source ??
      chooseDataSource(
        window.location.search,
        import.meta.env as { DEV: boolean; VITE_PADDOCK_API?: string },
      ),
    [source],
  );
  useEffect(() => ensureTestApi(), []);
  return (
    <DataProvider source={ds}>
      <Shell />
    </DataProvider>
  );
}

const NAV: { to: Route; label: string; match: Route['name'][]; testId: string }[] = [
  { to: { name: 'garage' }, label: 'Garage', match: ['garage', 'entry'], testId: 'nav-garage' },
  { to: { name: 'workshop' }, label: 'Workshop', match: ['workshop'], testId: 'nav-workshop' },
  { to: { name: 'standings' }, label: 'Standings', match: ['standings'], testId: 'nav-standings' },
  { to: { name: 'race', id: '' }, label: 'Races', match: ['race'], testId: 'nav-race' },
];

function Shell() {
  const route = useRoute();
  const ds = useData();
  const health = useResource((d) => d.health(), []);
  const sessions = useResource((d) => d.listSessions(), []);
  const [sawLive, setSawLive] = useState(false);
  useLiveEvents((e) => {
    if (e.type === 'session_started') setSawLive(true);
  });
  const liveCount = Math.max(
    sessions.status === 'ok' ? sessions.data.filter((s) => s.status === 'active').length : 0,
    sawLive ? 1 : 0,
  );

  useEffect(() => {
    const titles: Record<Route['name'], string> = {
      home: 'Paddock',
      race: 'Race · Paddock',
      garage: 'Garage · Paddock',
      entry: 'Entry · Paddock',
      standings: 'Standings · Paddock',
      workshop: 'Workshop · Paddock',
      'not-found': 'Not found · Paddock',
    };
    document.title = titles[route.name];
    window.scrollTo(0, 0);
  }, [route.name]);

  const chip =
    ds.kind === 'fixtures'
      ? {
          state: 'fixtures',
          text: 'Fixture data',
          title: 'Running on recorded sample data. No server needed.',
        }
      : health.status === 'ok'
        ? {
            state: 'ok',
            text: `Local server · sim ${health.data.sim_version}`,
            title: `${health.data.ruleset}, ${health.data.sim_backend}`,
          }
        : health.status === 'error'
          ? { state: 'error', text: 'Server offline', title: health.error.message }
          : { state: 'connecting', text: 'Connecting', title: 'Connecting to the Paddock server' };

  return (
    <div className="app">
      <header className="nav" data-testid="nav">
        <Link
          to={{ name: 'home' }}
          className="wordmark"
          data-testid="nav-home"
          aria-label="Paddock home"
        >
          <span className="wordmark__mark" aria-hidden="true" />
          Paddock
        </Link>
        <nav className="nav__links" aria-label="Main">
          {NAV.map((item) => {
            const active = item.match.includes(route.name);
            const to: Route = item.to.name === 'race' ? { name: 'race', id: 'sample' } : item.to;
            return (
              <Link
                key={item.label}
                to={to}
                className="nav__link"
                data-testid={item.testId}
                aria-current={active ? 'page' : undefined}
              >
                {item.label}
                {item.to.name === 'workshop' && liveCount > 0 ? (
                  <span className="nav__live" aria-label={`${liveCount} live session`} />
                ) : null}
              </Link>
            );
          })}
        </nav>
        <span className="nav__spacer" />
        <span
          className="source-chip"
          data-state={chip.state}
          title={chip.title}
          data-testid="source-chip"
        >
          <span className="source-chip__dot" aria-hidden="true" />
          {chip.text}
        </span>
      </header>
      <main id="main" className="app__main">
        {route.name === 'home' ? <HomeScreen /> : null}
        {route.name === 'race' ? <RaceScreen id={route.id} key={route.id} /> : null}
        {route.name === 'garage' ? <GarageScreen /> : null}
        {route.name === 'entry' ? (
          <EntryScreen id={route.id} run={route.run} key={route.id} />
        ) : null}
        {route.name === 'standings' ? <StandingsScreen /> : null}
        {route.name === 'workshop' ? <WorkshopScreen session={route.session} /> : null}
        {route.name === 'not-found' ? (
          <div className="page" data-testid="screen-not-found">
            <EmptyState
              title="Nothing here"
              action={
                <Link to={{ name: 'home' }} className="btn">
                  Back to the paddock
                </Link>
              }
            >
              <p>There is no page at {route.path}.</p>
            </EmptyState>
          </div>
        ) : null}
      </main>
    </div>
  );
}
