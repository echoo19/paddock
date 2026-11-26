/**
 * A tiny hash router. Hash routes keep the app servable from any static path
 * (including dist/ opened with ?fixtures=1) without server rewrites.
 */
import { useEffect, useState, type AnchorHTMLAttributes, type ReactNode } from 'react';
import { SECTIONS, type AnalysisSection } from '../showcase/analysis/model';
import {
  focusOf,
  parseShowcasePath,
  showcasePath,
  type InquiryFocus,
  type ShowcaseRoute,
} from '../showcase/route';

export type Route =
  | { name: 'home' }
  | { name: 'race'; id: string }
  | { name: 'garage' }
  | { name: 'entry'; id: string; run?: string; tab?: EntryTab; claim?: number }
  | { name: 'standings' }
  | { name: 'workshop'; session?: string }
  | { name: 'lab-car-change' }
  | { name: 'showcase'; sub: ShowcaseRoute }
  | { name: 'teams'; tab?: 'analysis'; section?: AnalysisSection }
  | { name: 'team'; id: string; at?: number; inquiry?: boolean; focus?: InquiryFocus }
  | { name: 'not-found'; path: string };

/** Entry detail's tabs: the build (design, budget, history) and the rationale audit. */
export type EntryTab = 'build' | 'audit';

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
    const tab = query.get('tab') === 'audit' ? ('audit' as const) : undefined;
    const claim = Number(query.get('claim'));
    return {
      name: 'entry',
      id: arg,
      ...(run ? { run } : {}),
      ...(tab ? { tab } : {}),
      ...(tab && Number.isInteger(claim) && claim > 0 ? { claim } : {}),
    };
  }
  if (head === 'standings' && parts.length === 1) return { name: 'standings' };
  if (head === 'lab' && arg === 'car-change') return { name: 'lab-car-change' };
  if (head === 'showcase') {
    const sub = parseShowcasePath(parts.slice(1), query);
    if (sub) return { name: 'showcase', sub };
  }
  if (head === 'teams' && parts.length === 1) {
    if (query.get('tab') !== 'analysis') return { name: 'teams' };
    const section = query.get('section');
    return {
      name: 'teams',
      tab: 'analysis',
      ...(section && (SECTIONS as readonly string[]).includes(section)
        ? { section: section as AnalysisSection }
        : {}),
    };
  }
  if (
    head === 'teams' &&
    arg &&
    (parts.length === 2 || (parts.length === 3 && parts[2] === 'inquiry'))
  ) {
    const atRaw = query.get('at');
    const at = atRaw !== null && /^\d+$/.test(atRaw) ? Number(atRaw) : undefined;
    const focus = parts[2] === 'inquiry' ? focusOf(query) : undefined;
    return {
      name: 'team',
      id: arg,
      ...(at !== undefined ? { at } : {}),
      ...(parts[2] === 'inquiry' ? { inquiry: true } : {}),
      ...(focus ? { focus } : {}),
    };
  }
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
    case 'entry': {
      const q = new URLSearchParams();
      if (route.tab === 'audit') {
        q.set('tab', 'audit');
        if (route.claim) q.set('claim', String(route.claim));
      } else if (route.run) q.set('run', route.run);
      const qs = q.toString();
      return `#/entries/${encodeURIComponent(route.id)}${qs ? `?${qs}` : ''}`;
    }
    case 'standings':
      return '#/standings';
    case 'workshop':
      return route.session ? `#/workshop/${encodeURIComponent(route.session)}` : '#/workshop';
    case 'lab-car-change':
      return '#/lab/car-change';
    case 'showcase': {
      const path = showcasePath(route.sub);
      return `#/showcase${path === '/' ? '' : path}`;
    }
    case 'teams': {
      if (route.tab !== 'analysis') return '#/teams';
      return `#/teams?tab=analysis${route.section ? `&section=${route.section}` : ''}`;
    }
    case 'team': {
      const q = new URLSearchParams();
      if (route.inquiry && route.focus) q.set(route.focus.kind, route.focus.seat);
      if (route.at !== undefined) q.set('at', String(route.at));
      const qs = q.toString();
      return `#/teams/${encodeURIComponent(route.id)}${route.inquiry ? '/inquiry' : ''}${qs ? `?${qs}` : ''}`;
    }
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
