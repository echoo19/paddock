/**
 * Where the focus goes when what had it goes away (DESIGN.md section 14).
 *
 * - A popover (a picker, a menu) is not a place to come back to: once it is
 *   closed its contents are gone. Anything that would return the focus to an
 *   element inside an open popover returns it to the popover's trigger
 *   instead (`returnTarget`). Popover registers its trigger here.
 * - A control that removes itself (All settings, a Reveal button, a guess) or
 *   a row that leaves under a filter or a reveal would otherwise drop the focus
 *   on `body`, and the next Tab starts again at the top of the page. The guard
 *   (`guardFocus`) watches for that: when the element that had the focus has
 *   left the page and nothing else took the focus, the focus goes to the
 *   nearest live place it was in: a control that names itself as the place to
 *   land (`data-focus-home`) in the closest container still on the page, then
 *   that container's first control, then the page's main region.
 */

const ANCHOR = new WeakMap<Element, HTMLElement>();

/** A popover's trigger, by the popover's element. */
export function registerAnchor(popover: Element, anchor: HTMLElement | null) {
  if (anchor) ANCHOR.set(popover, anchor);
  else ANCHOR.delete(popover);
}

/** What to give the focus back to, for something that has it now. */
export function returnTarget(el: Element | null): HTMLElement | null {
  let cur = el as HTMLElement | null;
  // Out of every popover it sits in, to the trigger of the outermost.
  for (let i = 0; cur && i < 8; i++) {
    const pop = cur.closest?.('.pop');
    if (!pop) break;
    const anchor = ANCHOR.get(pop);
    if (!anchor) break;
    cur = anchor;
  }
  if (!cur || cur === document.body) return null;
  return cur;
}

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function usable(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement) || !el.isConnected) return false;
  if (el.closest('[inert]')) return false;
  // Not in a closed popover's leaving copy, and drawn.
  return el.getClientRects().length > 0 || el === document.activeElement;
}

/** Focus the first live place among these, nearest first. True when one took it. */
export function focusLive(...candidates: (Element | null | undefined)[]): boolean {
  for (const c of candidates) {
    if (!c || !c.isConnected) continue;
    const home = c.matches('[data-focus-home]')
      ? c
      : c.querySelector<HTMLElement>('[data-focus-home]');
    const pick = [home, c.matches(FOCUSABLE) ? c : null, c.querySelector(FOCUSABLE)].find(usable);
    if (pick) {
      pick.focus({ preventScroll: true });
      if (document.activeElement === pick) return true;
    }
  }
  const main = document.querySelector<HTMLElement>('main');
  if (main) {
    if (!main.hasAttribute('tabindex')) main.setAttribute('tabindex', '-1');
    main.focus({ preventScroll: true });
    return document.activeElement === main;
  }
  return false;
}

/**
 * Keep the focus on the page: when the focused element is removed and the
 * focus falls to `body`, put it on the nearest live place. Returns the stop.
 */
export function guardFocus(): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  let had: HTMLElement | null = null;
  let path: Element[] = [];
  const onIn = (e: FocusEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t || t === document.body || !(t instanceof HTMLElement)) return;
    had = t;
    // The containers it sits in, nearest first, kept while it is on the page.
    path = [];
    for (let p = t.parentElement; p && p !== document.body; p = p.parentElement) path.push(p);
    // A popover's place is its trigger's.
    const pop = t.closest('.pop');
    const anchor = pop ? ANCHOR.get(pop) : undefined;
    if (anchor) path.push(anchor, ...ancestors(anchor));
  };
  const check = () => {
    // Still on the page and usable: nothing to do. (A press on empty page also leaves the
    // focus on body; that is the reader's choice, and the control is still there.)
    if (!had || (had.isConnected && !had.matches(':disabled'))) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== document.documentElement && a !== had) {
      had = null;
      return;
    }
    // Removed, or disabled under the focus (a guess once the team is revealed): the nearest
    // live place it was in.
    had = null;
    focusLive(...path.filter((p) => p.isConnected));
  };
  const mo = new MutationObserver(check);
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled'],
  });
  document.addEventListener('focusin', onIn);
  return () => {
    mo.disconnect();
    document.removeEventListener('focusin', onIn);
  };
}

/**
 * Give the focus to what `find` names as soon as it can take it: now, or on
 * the change that brings it or shows it. A command that opens a panel and seeks
 * to a moment (a message by its number) asks for a row that only exists, or is
 * only out of a hidden panel, a render later; a guess at the next frame loses
 * to that render, and the focus stays where the layer gave it back. The reader moving on (a key or a press) or `ms` passing
 * ends the wait. Returns the stop.
 */
export function focusWhenThere(
  find: () => HTMLElement | null,
  { ms = 4000, scroll = true }: { ms?: number; scroll?: boolean } = {},
): () => void {
  const land = () => {
    const el = find();
    if (!el || !el.isConnected) return false;
    // A row can be on the page before it can take the focus (in a panel still hidden).
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) return false;
    if (scroll) el.scrollIntoView?.({ block: 'nearest' });
    return true;
  };
  if (land() || typeof MutationObserver === 'undefined') return () => undefined;
  const mo = new MutationObserver(() => {
    if (land()) stop();
  });
  const stop = () => {
    mo.disconnect();
    clearTimeout(timer);
    document.removeEventListener('keydown', stop, true);
    document.removeEventListener('pointerdown', stop, true);
  };
  const timer = setTimeout(stop, ms);
  mo.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['data-number', 'tabindex', 'hidden', 'inert'],
  });
  document.addEventListener('keydown', stop, true);
  document.addEventListener('pointerdown', stop, true);
  return stop;
}

export function ancestors(el: Element): Element[] {
  const out: Element[] = [];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) out.push(p);
  return out;
}

/**
 * Call `gone` before the next paint once `el` has left the page (a reveal, a
 * filter, a route change or a re-render took it). Returns the stop.
 */
export function onDetach(el: Element, gone: () => void): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  if (!el.isConnected) {
    gone();
    return () => undefined;
  }
  const mo = new MutationObserver(() => {
    if (el.isConnected) return;
    mo.disconnect();
    gone();
  });
  mo.observe(document.body, { childList: true, subtree: true });
  return () => mo.disconnect();
}
