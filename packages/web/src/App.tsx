import { CarChangeLab } from './screens/CarChangeLab';
import { ShowcaseScreen } from './screens/ShowcaseScreen';
import { pageTitle, PRODUCT_NAME } from './lib/brand';
import { TeamScreen, TeamsScreen } from './screens/TeamScreens';
import { RevealProvider } from './showcase/reveal';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chooseDataSource, type DataSource } from './data';
import { DataProvider, useData, useLiveEvents, useResource } from './data/hooks';
import { href, Link, navigate, type Route } from './lib/router';
import { useHeldRoute } from './data/prefetch';
import { useCommandItems } from './interact/actions';
import { EntryScreen } from './screens/EntryScreen';
import { GarageScreen } from './screens/GarageScreen';
import { HomeScreen } from './screens/HomeScreen';
import { RaceScreen } from './screens/RaceScreen';
import { StandingsScreen } from './screens/StandingsScreen';
import { WorkshopScreen } from './screens/WorkshopScreen';
import { EmptyState } from './components/ui';
import { IntegrityBanner } from './components/IntegrityBanner';
import { Wordmark } from './components/Wordmark';
import { SignedOutScreen } from './screens/SignedOutScreen';
import { RateLimitedScreen } from './screens/RateLimitedScreen';
import { CommandButton, InteractionRoot } from './interact/Interact';
import { FileX, IconContext, LockSimple } from '@phosphor-icons/react';
import type { HealthResponse } from '@gt3/shared';
import type { Resource } from './data/hooks';

export function App({ source }: { source?: DataSource }) {
  const ds = useMemo(
    () =>
      source ??
      chooseDataSource(
        window.location.search,
        import.meta.env as { DEV: boolean; VITE_GT3_API?: string; VITE_GT3_PROXY?: string },
      ),
    [source],
  );
  return (
    <IconContext.Provider value={ICONS}>
      <DataProvider source={ds}>
        <InteractionRoot>
          <Gate />
        </InteractionRoot>
      </DataProvider>
    </IconContext.Provider>
  );
}

/** One icon set at one weight (DESIGN.md 2.6). */
const ICONS = { weight: 'regular', size: 16 } as const;

/**
 * Against a server, decide between the app and the signed-out screen: health
 * (public) says whether this browser is the operator, and any operator call
 * answering 401 means the sign-in ended. Fixture mode is always signed in.
 */
function Gate() {
  const ds = useData();
  const health = useResource((d) => d.health(), []);
  const [refused, setRefused] = useState(false);
  const [limitedUntil, setLimitedUntil] = useState<number | null>(null);
  useEffect(() => ds.onUnauthorized(() => setRefused(true)), [ds]);
  useEffect(() => ds.onRateLimited((until) => setLimitedUntil(until)), [ds]);
  if (ds.kind === 'server' && limitedUntil !== null) {
    return (
      <div className="app app--signin">
        <header className="nav" data-testid="nav">
          <span className="wordmark">
            <Wordmark />
          </span>
        </header>
        <main id="main" className="app__main">
          <RateLimitedScreen
            until={limitedUntil}
            onRetry={() => {
              setLimitedUntil(null);
              setRefused(false);
              health.reload();
            }}
          />
        </main>
      </div>
    );
  }
  const healthSaysOut = ds.kind === 'server' && health.status === 'ok' && !health.data.operator;
  if (ds.kind === 'server' && (healthSaysOut || refused)) {
    return (
      <div className="app app--signin">
        <header className="nav" data-testid="nav">
          <span className="wordmark">
            <Wordmark />
          </span>
        </header>
        <main id="main" className="app__main">
          <SignedOutScreen
            checking={health.status === 'loading'}
            pausedS={health.status === 'ok' ? (health.data.sign_in_paused_s ?? 0) : 0}
            onRetry={() => {
              setRefused(false);
              health.reload();
            }}
          />
        </main>
      </div>
    );
  }
  return <Shell health={health} />;
}

const NAV: { to: Route; label: string; match: Route['name'][]; testId: string }[] = [
  { to: { name: 'garage' }, label: 'Garage', match: ['garage', 'entry'], testId: 'nav-garage' },
  { to: { name: 'workshop' }, label: 'Workshop', match: ['workshop'], testId: 'nav-workshop' },
  { to: { name: 'standings' }, label: 'Standings', match: ['standings'], testId: 'nav-standings' },
  { to: { name: 'race', id: '' }, label: 'Races', match: ['race'], testId: 'nav-race' },
  { to: { name: 'teams' }, label: 'Teams', match: ['teams', 'team'], testId: 'nav-teams' },
];

/** The showcase reads the fixture bundle, so it is in the navigation in fixture mode only. */
const SHOWCASE_NAV = {
  to: { name: 'showcase', sub: { view: 'hero' } } as Route,
  label: 'Showcase',
  match: ['showcase'] as Route['name'][],
  testId: 'nav-showcase',
};

function Shell({ health }: { health: Resource<HealthResponse> }) {
  const ds = useData();
  const labOpen = ds.kind === 'fixtures' || import.meta.env.MODE === 'development';
  const route = useHeldRoute(ds);
  const sessions = useResource((d) => d.listSessions(), []);
  const [sawLive, setSawLive] = useState(false);
  useLiveEvents((e) => {
    if (e.type === 'session_started') setSawLive(true);
  });
  useCommandItems(
    'app-nav',
    [...NAV, ...(ds.kind === 'fixtures' ? [SHOWCASE_NAV] : [])].map((item) => ({
      id: `nav:${item.testId}`,
      label: item.label,
      group: 'Go to',
      keywords: 'go screen page',
      run: () => navigate(item.to.name === 'race' ? { name: 'race', id: 'sample' } : item.to),
    })),
  );
  const liveCount = Math.max(
    sessions.status === 'ok' ? sessions.data.filter((s) => s.status === 'active').length : 0,
    sawLive ? 1 : 0,
  );

  useEffect(() => {
    const titles: Record<Route['name'], string> = {
      home: pageTitle(),
      race: pageTitle('Race'),
      garage: pageTitle('Garage'),
      entry: pageTitle('Entry'),
      standings: pageTitle('Standings'),
      workshop: pageTitle('Workshop'),
      'lab-car-change': pageTitle('Car change'),
      showcase: pageTitle(ds.kind === 'fixtures' ? 'Showcase' : 'Not found'),
      teams: pageTitle('Teams'),
      team: pageTitle('Team'),
      'not-found': pageTitle('Not found'),
    };
    document.title = titles[route.name];
  }, [route.name, ds.kind]);

  // A new screen opens at its top; back or forward puts the reader where they were on it.
  const scroll = useRef({ at: href(route), name: route.name, y: 0 });
  const positions = useRef(new Map<string, number>());
  const traversal = useRef(false);
  useEffect(() => {
    const onPop = () => {
      traversal.current = true;
    };
    const onScroll = () => {
      scroll.current.y = window.scrollY;
    };
    window.addEventListener('popstate', onPop);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  const at = href(route);
  useLayoutEffect(() => {
    const prev = scroll.current;
    if (prev.at === at) return;
    positions.current.set(prev.at, prev.y);
    const back = traversal.current;
    traversal.current = false;
    scroll.current = { at, name: route.name, y: window.scrollY };
    if (prev.name === route.name) return;
    const saved = positions.current.get(at);
    window.scrollTo(0, back && saved !== undefined ? saved : 0);
    scroll.current.y = window.scrollY;
  }, [at, route.name]);

  const chip =
    ds.kind === 'fixtures'
      ? {
          state: 'fixtures',
          text: 'Fixture data',
          title: 'Recorded sample data, no server',
        }
      : health.status === 'ok'
        ? {
            state: 'ok',
            text: `Sim ${health.data.sim_version}`,
            title: `${health.data.ruleset}${health.data.ruleset_hash ? ` (${health.data.ruleset_hash.slice(0, 12)})` : ''}, ${health.data.sim_backend}`,
          }
        : health.status === 'error'
          ? { state: 'error', text: 'Server offline', title: health.error.message }
          : { state: 'connecting', text: 'Connecting', title: `Connecting to ${PRODUCT_NAME}` };

  return (
    <div className="app">
      <header className="nav" data-testid="nav">
        <Link
          to={{ name: 'home' }}
          className="wordmark"
          data-testid="nav-home"
          aria-label={`${PRODUCT_NAME} home`}
        >
          <Wordmark />
        </Link>
        <nav className="nav__links" aria-label="Main">
          {[...NAV, ...(ds.kind === 'fixtures' ? [SHOWCASE_NAV] : [])].map((item) => {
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
                {/* On the workshop itself the session header carries the live state. */}
                {item.to.name === 'workshop' && liveCount > 0 && !active ? (
                  <span
                    className="nav__live"
                    role="img"
                    aria-label={`${liveCount} live session`}
                    title={`${liveCount} live`}
                  />
                ) : null}
              </Link>
            );
          })}
        </nav>
        <span className="nav__spacer" />
        <CommandButton className="nav__cmd" />
        {health.status === 'ok' && health.data.benchmark_locked ? (
          <span
            className="nav__lock"
            data-testid="benchmark-lock"
            title="Benchmark lock: sessions need an operator run token; free play and races are refused."
          >
            <LockSimple aria-hidden="true" /> Benchmark lock
          </span>
        ) : null}
        <span
          className="source-chip"
          data-state={chip.state}
          title={chip.title}
          data-testid="source-chip"
        >
          <span className="source-chip__mark" aria-hidden="true" />
          {chip.text}
        </span>
      </header>
      {health.status === 'ok' && health.data.integrity_problems > 0 ? (
        <IntegrityBanner count={health.data.integrity_problems} />
      ) : null}
      <main id="main" className="app__main">
        {/* The Teams analysis keeps what the operator revealed while they move between teams. */}
        <RevealProvider>
          {route.name === 'home' ? <HomeScreen live={liveCount} /> : null}
          {route.name === 'race' ? <RaceScreen id={route.id} key={route.id} /> : null}
          {route.name === 'garage' ? <GarageScreen /> : null}
          {route.name === 'entry' ? (
            <EntryScreen
              id={route.id}
              run={route.run}
              tab={route.tab}
              claim={route.claim}
              key={route.id}
            />
          ) : null}
          {route.name === 'standings' ? <StandingsScreen /> : null}
          {route.name === 'workshop' ? <WorkshopScreen session={route.session} /> : null}
          {/* A test page drawn from generated data: in fixture mode and the dev server only. */}
          {route.name === 'lab-car-change' && labOpen ? <CarChangeLab /> : null}
          {/* The app's showcase is the fixture bundle: only in fixture mode. A live app never
              shows fixture data, and the stored sessions' showcase is `gt3 export-showcase`. */}
          {route.name === 'showcase' && ds.kind === 'fixtures' ? (
            <ShowcaseScreen sub={route.sub} />
          ) : null}
          {route.name === 'teams' ? <TeamsScreen tab={route.tab} section={route.section} /> : null}
          {route.name === 'team' ? (
            <TeamScreen
              id={route.id}
              at={route.at}
              inquiry={route.inquiry}
              focus={route.focus}
              key={route.id}
            />
          ) : null}
          {route.name === 'not-found' ||
          (route.name === 'showcase' && ds.kind !== 'fixtures') ||
          (route.name === 'lab-car-change' && !labOpen) ? (
            <div className="page" data-testid="screen-not-found">
              <EmptyState
                icon={FileX}
                title={`No page at ${route.name === 'not-found' ? route.path : window.location.hash.slice(1).split('?')[0]}`}
                action={
                  <Link to={{ name: 'home' }} className="btn">
                    Go home
                  </Link>
                }
              />
            </div>
          ) : null}
        </RevealProvider>
      </main>
    </div>
  );
}
