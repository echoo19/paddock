/**
 * Global playback shortcuts must not steal keys from a focused control: Space
 * on a focused button presses that button, arrows move a focused slider, and
 * typing goes into inputs.
 */
const INTERACTIVE =
  'button, a[href], input, select, textarea, summary, [contenteditable=""], [contenteditable="true"], ' +
  '[role="button"], [role="tab"], [role="slider"], [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"]';

export function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = target as { closest?: (sel: string) => unknown; isContentEditable?: boolean } | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.isContentEditable) return true;
  return el.closest(INTERACTIVE) !== null;
}
