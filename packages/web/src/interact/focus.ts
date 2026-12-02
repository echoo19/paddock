/**
 * Where the focus goes when what had it goes away. Focus inside a popover returns to its trigger,
 * since a closed popover's contents are gone. When the focused element leaves the page, the focus
 * goes to the nearest live container it was in instead of falling to `body`.
 */

const ANCHOR = new WeakMap<Element, HTMLElement>();

export function registerAnchor(popover: Element, anchor: HTMLElement | null) {
  if (anchor) ANCHOR.set(popover, anchor);
  else ANCHOR.delete(popover);
}

/** Out of every popover the element sits in, to the trigger of the outermost. */
export function returnTarget(el: Element | null): HTMLElement | null {
  let cur = el as HTMLElement | null;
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
  // Excludes a closed popover's leaving copy.
  return el.getClientRects().length > 0 || el === document.activeElement;
}

/**
 * Nearest first: a `data-focus-home` in the candidate, then its first control, then `main`.
 * True when one took the focus.
 */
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

export function guardFocus(): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined;
  let had: HTMLElement | null = null;
  let path: Element[] = [];
  const onIn = (e: FocusEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t || t === document.body || !(t instanceof HTMLElement)) return;
    had = t;
    // Recorded now, while it is still on the page.
    path = [];
    for (let p = t.parentElement; p && p !== document.body; p = p.parentElement) path.push(p);
    const pop = t.closest('.pop');
    const anchor = pop ? ANCHOR.get(pop) : undefined;
    if (anchor) path.push(anchor, ...ancestors(anchor));
  };
  const check = () => {
    // A press on empty page also leaves the focus on body, but the control is still there.
    if (!had || (had.isConnected && !had.matches(':disabled'))) return;
    const a = document.activeElement;
    if (a && a !== document.body && a !== document.documentElement && a !== had) {
      had = null;
      return;
    }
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
 * Focus what `find` names as soon as it can take it. The target may only exist, or leave a hidden
 * panel, a render later, so waiting for the next frame is not enough. A key, a press or `ms`
 * ends the wait. Returns the stop.
 */
export function focusWhenThere(
  find: () => HTMLElement | null,
  { ms = 4000, scroll = true }: { ms?: number; scroll?: boolean } = {},
): () => void {
  const land = () => {
    const el = find();
    if (!el || !el.isConnected) return false;
    // It can be on the page but still in a hidden panel.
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

/** Calls `gone` before the next paint once `el` has left the page. Returns the stop. */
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
