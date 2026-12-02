/**
 * The bundles are embedded as iframes. Until the reader presses or types inside one, it must never
 * take the focus, or the host page loses its keyboard to an iframe the reader never touched.
 */
let engaged = false;
let installed = false;

const EVENTS = ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'click'] as const;

function mark() {
  engaged = true;
  for (const e of EVENTS) window.removeEventListener(e, mark, true);
}

export function installEngagement(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  for (const e of EVENTS) window.addEventListener(e, mark, true);
}

export function hasEngaged(): boolean {
  installEngagement();
  return engaged;
}

/** True when it took the focus. */
export function focusIfEngaged(
  el: HTMLElement | null | undefined,
  opts: FocusOptions = { preventScroll: true },
): boolean {
  if (!el || !hasEngaged()) return false;
  el.focus(opts);
  return document.activeElement === el;
}

/** For tests. */
export function resetEngagement(): void {
  engaged = false;
  if (installed) for (const e of EVENTS) window.addEventListener(e, mark, true);
}

// At load, so a press before the first view drew counts too.
installEngagement();
