import { useCallback, useEffect, useMemo, useState } from 'react';
import { Wordmark } from '../components/Wordmark';
import type { ShowcaseSource } from './data';
import { parseStandaloneHash, showcasePath, type ShowcaseRoute } from './route';
import { ShowcasePage, type ShowcaseNav } from './ShowcasePage';

/** The hash route of the exported page, kept in step with back and forward. */
export function useStandaloneRoute(): ShowcaseNav {
  const [route, setRoute] = useState<ShowcaseRoute>(() =>
    parseStandaloneHash(window.location.hash),
  );
  useEffect(() => {
    const on = () => setRoute(parseStandaloneHash(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const href = useCallback((r: ShowcaseRoute) => `#${showcasePath(r)}`, []);
  const go = useCallback((r: ShowcaseRoute, opts: { replace?: boolean } = {}) => {
    const target = `#${showcasePath(r)}`;
    if (opts.replace) {
      history.replaceState(history.state, '', target);
      setRoute(r);
    } else window.location.hash = target.slice(1);
  }, []);
  const mark = useCallback((r: ShowcaseRoute) => {
    history.replaceState(history.state, '', `#${showcasePath(r)}`);
  }, []);
  return useMemo(() => ({ route, href, go, mark }), [route, href, go, mark]);
}

export function ShowcaseStandalone({ source }: { source: ShowcaseSource }) {
  const nav = useStandaloneRoute();
  // A new view starts at the top of the region it replaced, not wherever the page was.
  const viewKey = nav.route.view === 'team' ? `team:${nav.route.team}` : 'hero';
  useEffect(() => {
    document.title =
      nav.route.view === 'team' ? 'Team build: Paddock showcase' : 'Paddock showcase';
  }, [viewKey, nav.route.view]);
  return (
    <div className="sc-shell">
      <header className="sc-mast">
        <a className="wordmark" href="#/" aria-label="Paddock showcase, all teams">
          <Wordmark />
        </a>
      </header>
      <main className="sc-main">
        <ShowcasePage source={source} nav={nav} />
      </main>
    </div>
  );
}
