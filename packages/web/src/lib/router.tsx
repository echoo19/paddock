/**
 * A tiny hash router. Hash routes keep the app servable from any static path
 * (including dist/ opened with ?fixtures=1) without server rewrites.
 */
import { useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'race'; id: string }
  | { name: 'garage' }
  | { name: 'entry'; id: string; run?: string }
  | { name: 'standings' }
  | { name: 'workshop'; session?: string }
  | { name: 'not-found'; path: string };

export function parseHash(hash: string): Route {
  const raw = hash.replace(/^#/, '') || '/';
  const [pathPart = '/', queryPart = ''] = raw.split('?');
  const parts = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(queryPart);
  const [head, arg] = parts;
  if (parts.length === 0) return { name: 'home' };
  if (head === 'race' && arg) return { name: 'race', id: arg };
  if (head === 'garage' && parts.length === 1) return { name: 'garage' };
  if (head === 'entries' && arg) {
    const run = query.get('run');
    return { name: 'entry', id: arg, ...(run ? { run } : {}) };
  }
  if (head === 'standings' && parts.length === 1) return { name: 'standings' };
  if (head === 'workshop') return { name: 'workshop', ...(arg ? { session: arg } : {}) };
  return { name: 'not-found', path: pathPart };
}

export function href(route: Route): string {
  switch (route.name) {
    case 'home':
      return '#/';
    case 'race':
      return `#/race/${encodeURIComponent(route.id)}`;
    case 'garage':
      return '#/garage';
    case 'entry':
      return `#/entries/${encodeURIComponent(route.id)}${route.run ? `?run=${encodeURIComponent(route.run)}` : ''}`;
    case 'standings':
      return '#/standings';
    case 'workshop':
      return route.session ? `#/workshop/${encodeURIComponent(route.session)}` : '#/workshop';
    case 'not-found':
      return `#${route.path}`;
  }
}

export function navigate(route: Route, opts: { replace?: boolean } = {}): void {
  const target = href(route);
  if (opts.replace) {
    history.replaceState(null, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target.slice(1);
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseHash(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function Link({
  to,
  children,
  ...rest
}: { to: Route; children: ReactNode } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  return (
    <a href={href(to)} {...rest}>
      {children}
    </a>
  );
}
