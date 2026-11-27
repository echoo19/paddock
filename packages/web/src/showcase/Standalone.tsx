import { useCallback, useEffect, useMemo, useState } from 'react';
import { Wordmark } from '../components/Wordmark';
import { pageTitle, PRODUCT_NAME } from '../lib/brand';
import type { ShowcaseSource } from './data';
import { parseStandaloneHash, showcasePath, type ShowcaseRoute } from './route';
import { ShowcasePage, ViewTabs, type ShowcaseNav } from './ShowcasePage';
import { CommandButton } from '../interact/Interact';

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
  const view = nav.route.view;
  useEffect(() => {
    document.title =
      view === 'team'
        ? pageTitle('Team build')
        : view === 'analysis'
          ? pageTitle('Analysis')
          : pageTitle('Showcase');
  }, [view]);
  return (
    <div className="sc-shell">
      <header className="sc-mast">
        <a className="wordmark" href="#/" aria-label={`${PRODUCT_NAME} showcase, all teams`}>
          <Wordmark />
        </a>
        <ViewTabs nav={nav} className="sc-tabs--mast" />
        <CommandButton className="sc-mast__cmd" />
      </header>
      <main className="sc-main">
        <ShowcasePage source={source} nav={nav} tabs={false} />
      </main>
    </div>
  );
}
