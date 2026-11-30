/**
 * Where the page was scrolled in each view, so back and forward return the
 * reader to the row they left, and a new view does not open mid-way down.
 *
 * The page's views share one document, and their heights differ, so the
 * browser's own restoration (taken when the hash changes, before the new view
 * has drawn) lands in the wrong place. This keeps the position per route and
 * puts it back once the view it belongs to has drawn.
 */
import { focusIfEngaged } from '../interact/engaged';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { showcasePath, type ShowcaseRoute } from './route';

const positions = new Map<string, number>();

/** The key a position is kept under: the view and the team, not the timeline position. */
function keyOf(r: ShowcaseRoute): string {
  if (r.view === 'team') return `/team/${r.team}${r.inquiry ? '/inquiry' : ''}`;
  if (r.view === 'hero') return '/';
  return showcasePath(r);
}

/**
 * Set when back or forward has just put a view back where the reader left it,
 * so the view's own landing (a section link scrolling to its section) stands
 * down once. Read and cleared by `takeRestored`.
 */
let restored = false;
export function takeRestored(): boolean {
  const r = restored;
  restored = false;
  return r;
}

let traversal = false;
let listening = false;
function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  // popstate comes before hashchange: the next route change is back or forward.
  window.addEventListener('popstate', () => {
    traversal = true;
  });
}

/** Nothing live has the focus: it was on an element the route change took off the page. */
function focusLost(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || a === document.documentElement || !a.isConnected;
}

export function useScrollMemory(route: ShowcaseRoute, region: RefObject<HTMLElement | null>) {
  const key = keyOf(route);
  const last = useRef({ key, y: typeof window === 'undefined' ? 0 : window.scrollY });
  useEffect(() => {
    listen();
    const before = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const on = () => {
      last.current = { key: last.current.key, y: window.scrollY };
    };
    window.addEventListener('scroll', on, { passive: true });
    return () => {
      window.removeEventListener('scroll', on);
      history.scrollRestoration = before;
    };
  }, []);
  useLayoutEffect(() => {
    const prev = last.current;
    if (prev.key === key) return;
    positions.set(prev.key, prev.y);
    last.current = { key, y: window.scrollY };
    const wasTraversal = traversal;
    traversal = false;
    restored = false;
    const el = region.current;
    const saved = positions.get(key);
    // Back or forward to a view drawn from the index alone: where the reader left it.
    if (wasTraversal && saved !== undefined && route.view !== 'team') {
      window.scrollTo(0, saved);
      restored = true;
      return;
    }
    // A team's build places itself once it has loaded; a section link scrolls to its section.
    if (route.view === 'team') {
      // What had the focus left with the old view (the row or the link that opened this team):
      // the focus goes to the new view, so its keys work at once. Left to the focus guard it
      // would land on the view's first control, the All teams link, which keeps Space for
      // itself, and the first Space would scroll the page instead of playing the build.
      if (focusLost()) focusIfEngaged(el);
      return;
    }
    if (route.view === 'analysis' && route.section) return;
    // A new view opens at its top when the reader was further down.
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView?.({ block: 'start' });
    // Never on load or a move the reader did not make: the page is embedded (interact/engaged.ts).
    if (!wasTraversal) focusIfEngaged(el);
  }, [key, route, region]);
}
