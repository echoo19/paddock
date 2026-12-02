/**
 * Scroll position per route. The browser's own restoration runs before the new view has drawn,
 * so it lands in the wrong place; this restores once the view is drawn.
 */
import { focusIfEngaged } from '../interact/engaged';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { showcasePath, type ShowcaseRoute } from './route';

const positions = new Map<string, number>();

function keyOf(r: ShowcaseRoute): string {
  if (r.view === 'team') return `/team/${r.team}${r.inquiry ? '/inquiry' : ''}`;
  if (r.view === 'hero') return '/';
  return showcasePath(r);
}

/** Set after back or forward restored a position, so the view's own landing stands down once. */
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
    if (wasTraversal && saved !== undefined && route.view !== 'team') {
      window.scrollTo(0, saved);
      restored = true;
      return;
    }
    if (route.view === 'team') {
      // Otherwise focus lands on the All teams link, which keeps Space, and the first Space
      // scrolls the page instead of playing the build.
      if (focusLost()) focusIfEngaged(el);
      return;
    }
    if (route.view === 'analysis' && route.section) return;
    if (el && el.getBoundingClientRect().top < 0) el.scrollIntoView?.({ block: 'start' });
    // Never on load: the page may be embedded.
    if (!wasTraversal) focusIfEngaged(el);
  }, [key, route, region]);
}
