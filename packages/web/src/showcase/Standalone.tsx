import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ShowcaseSource } from './data';
import { parseStandaloneHash, showcasePath, type ShowcaseRoute } from './route';
import { ShowcasePage, type ShowcaseNav } from './ShowcasePage';

export const SHOWCASE_TITLE = 'Project GT3';
const titleOf = (what?: string) => (what ? `${what}, ${SHOWCASE_TITLE}` : SHOWCASE_TITLE);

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
  const view = nav.route.view;
  useEffect(() => {
    document.title =
      view === 'team' ? titleOf('Team') : view === 'analysis' ? titleOf('Analysis') : titleOf();
  }, [view]);
  return (
    <main className="sc-shell sc-main">
      <ShowcasePage source={source} nav={nav} />
    </main>
  );
}
