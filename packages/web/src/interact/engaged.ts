/**
 * Whether the reader has pressed or typed inside the page yet. Both bundles are embedded in the
 * post, autostarting when scrolled near: until the reader acts inside one, it must never take the
 * focus (no `autofocus`, no `element.focus()`), or the post's own page would lose its keyboard to
 * an iframe the reader never touched. A move of the focus the page makes on its own (a new view's
 * region, a replay opened from its address) waits for this; one in answer to the reader's press or
 * key happens after it, so it goes ahead as before.
 */
let engaged = false;
let installed = false;

const EVENTS = ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'click'] as const;

function mark() {
  engaged = true;
  for (const e of EVENTS) window.removeEventListener(e, mark, true);
}

/** Starts listening for the reader's first press or key in this document. */
export function installEngagement(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  for (const e of EVENTS) window.addEventListener(e, mark, true);
}

/** True once the reader has pressed or typed inside the page. */
export function hasEngaged(): boolean {
  installEngagement();
  return engaged;
}

/** Focus `el`, only once the reader has acted inside the page. True when it took the focus. */
export function focusIfEngaged(
  el: HTMLElement | null | undefined,
  opts: FocusOptions = { preventScroll: true },
): boolean {
  if (!el || !hasEngaged()) return false;
  el.focus(opts);
  return document.activeElement === el;
}

/** For tests: forget the reader's actions, as a page just loaded. */
export function resetEngagement(): void {
  engaged = false;
  if (installed) for (const e of EVENTS) window.addEventListener(e, mark, true);
}

// Listen from the moment the page's code loads: a press before the first view drew counts too.
installEngagement();
