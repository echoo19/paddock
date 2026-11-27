/**
 * One tooltip for the whole page (DESIGN.md section 14). Any element with a
 * `data-tip` gets it: an icon-only control's name, a mark's word, an
 * abbreviation in full, a truncated value whole, and the action's key when it
 * has one (`data-tip-keys`, in the registry's notation).
 *
 * Timing is by intent. The first tooltip waits (`data-tip-delay`: `quick` for
 * a mark or an abbreviation a reader does not know yet, the default for a
 * control, `long` for one used all the time, like Play), then fades in. Once
 * one has shown, the group is warm: moving to the next control along the
 * transport, the timeline's marks or a board's heads shows its tooltip at
 * once, with no fade, until the pointer has been away for a moment.
 *
 * An element that carries a plain `title` gets the same tooltip: while it is
 * pointed at, its title moves into the tooltip (so the browser's own, with its
 * fixed delay and no group, never shows) and is put back after, so a screen
 * reader still finds it at rest.
 *
 * It works from the keyboard (a focus-visible control shows its tooltip) and
 * for a screen reader (the tooltip is the trigger's description while shown,
 * unless it only repeats the accessible name). It never holds the only copy of
 * a fact: whatever it says is in the trigger's accessible name or its text.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { keyLabel } from './actions';
import { onDetach } from './focus';

/** Delays before the first tooltip of a group, in ms. */
export const TIP_DELAY = { quick: 250, normal: 500, long: 900 } as const;
/** How long the group stays warm after a tooltip hides, in ms. */
export const TIP_WARM_MS = 600;
export const TIP_ID = 'gt3-tip';
const GAP = 6;
const MARGIN = 8;

interface Shown {
  el: HTMLElement;
  text: string;
  keys: string[];
  instant: boolean;
  /** Counts shows, so a cold show remounts and its fade runs from the start. */
  n: number;
}

function tipTarget(node: EventTarget | null): HTMLElement | null {
  const el = node as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return null;
  const t = el.closest<HTMLElement>('[data-tip], [data-tip-title], [title]');
  if (!t || t instanceof SVGElement) return null;
  return textOf(t) ? t : null;
}

/** What an element's tooltip says: its `data-tip`, or its title (moved aside while shown). */
function textOf(el: HTMLElement): string {
  // A title written since it was moved aside is the newer one.
  if (el.dataset.tipFocus && el === document.activeElement) return el.dataset.tipFocus;
  return el.dataset.tip || el.getAttribute('title') || el.dataset.tipTitle || '';
}

/** Take a plain title off while its element is pointed at, so only this tooltip shows. */
function stash(el: HTMLElement) {
  const t = el.getAttribute('title');
  if (t === null || el.dataset.tip) return;
  el.dataset.tipTitle = t;
  el.removeAttribute('title');
}

function unstash(el: HTMLElement) {
  const t = el.dataset.tipTitle;
  if (t === undefined) return;
  delete el.dataset.tipTitle;
  // Re-rendered with a new title meanwhile: that one stands, the old one is dropped.
  if (!el.hasAttribute('title')) el.setAttribute('title', t);
}

function delayOf(el: HTMLElement): number {
  const d = el.dataset.tipDelay;
  return d === 'quick' ? TIP_DELAY.quick : d === 'long' ? TIP_DELAY.long : TIP_DELAY.normal;
}

export function TipLayer() {
  const [shown, setShown] = useState<Shown | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastHide = useRef(-Infinity);
  const current = useRef<Shown | null>(null);
  const count = useRef(0);
  const tipRef = useRef<HTMLDivElement>(null);
  const [placed, setPos] = useState<{
    n: number;
    text: string;
    left: number;
    top: number;
    side: 'top' | 'bottom';
  } | null>(null);

  useEffect(() => {
    const now = () => performance.now();
    let pending: HTMLElement | null = null;
    const clear = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      if (pending && pending !== current.current?.el) unstash(pending);
      pending = null;
    };
    const hide = () => {
      clear();
      if (current.current) {
        restoreDescription(current.current.el);
        unstash(current.current.el);
        lastHide.current = now();
      }
      current.current = null;
      setShown(null);
    };
    const show = (el: HTMLElement, instant: boolean) => {
      clear();
      if (current.current && current.current.el !== el) {
        restoreDescription(current.current.el);
        unstash(current.current.el);
      }
      stash(el);
      count.current += 1;
      const next: Shown = {
        el,
        text: textOf(el),
        keys: (el.dataset.tipKeys ?? '').split(/\s+/).filter(Boolean),
        instant,
        n: count.current,
      };
      current.current = next;
      setShown(next);
    };
    const warm = () => current.current !== null || now() - lastHide.current < TIP_WARM_MS;
    const want = (el: HTMLElement) => {
      if (current.current?.el === el) return;
      if (warm()) {
        pending = null;
        show(el, true);
        return;
      }
      if (pending === el && timer.current) return;
      clear();
      pending = el;
      stash(el);
      timer.current = setTimeout(() => {
        pending = null;
        if (el.isConnected) show(el, false);
      }, delayOf(el));
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = tipTarget(e.target);
      if (el) want(el);
    };
    const onOut = (e: PointerEvent) => {
      const from = tipTarget(e.target);
      if (!from) return;
      const to = tipTarget(e.relatedTarget);
      if (to === from) return;
      if (current.current?.el === from || !to) hide();
    };
    const onFocus = (e: FocusEvent) => {
      // A row whose marks cannot take the focus says their meanings when it has it.
      const own = e.target as HTMLElement | null;
      if (own?.dataset?.tipFocus && focusVisible(own)) {
        want(own);
        return;
      }
      const el = tipTarget(e.target);
      if (!el || el !== e.target) return;
      if (focusVisible(el)) want(el);
    };
    const onBlur = (e: FocusEvent) => {
      // A tooltip waiting for this trigger never shows once it has lost the focus.
      if (pending === e.target) clear();
      if (current.current && current.current.el === e.target) hide();
    };
    const onDown = () => {
      clear();
      if (current.current) hide();
      // A press ends the group: the next tooltip waits again.
      lastHide.current = -Infinity;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      clear();
      if (current.current) hide();
    };
    const onScroll = () => {
      if (current.current) hide();
    };

    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerout', onOut);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      clear();
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerout', onOut);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, []);

  // A trigger that leaves the page (a reveal, a filter, a route change, a re-render that
  // replaced it) takes its tooltip with it, before the next paint.
  const gone = shown?.el;
  useEffect(() => {
    if (!gone) return;
    return onDetach(gone, () => {
      if (current.current?.el !== gone) return;
      current.current = null;
      flushSync(() => setShown(null));
    });
  }, [gone]);

  // The words follow the trigger: when its tip or label changes (the pointer moved along the
  // timeline, or a reveal or a hide renamed it), the tooltip says the new words at once, so
  // nothing a hidden team's truth wrote can stay on screen.
  const el = shown?.el;
  useEffect(() => {
    if (!el || typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => {
      const cur = current.current;
      if (!cur || cur.el !== el) return;
      // A new plain title is moved aside like the first, so only this tooltip shows it.
      if (el.hasAttribute('title')) stash(el);
      const text = textOf(el);
      // Committed before the browser paints again: the old words never get another frame.
      if (!text) {
        current.current = null;
        flushSync(() => setShown(null));
        return;
      }
      if (text === cur.text && !cur.el.dataset.tipX) return;
      const next = { ...cur, text, instant: true };
      current.current = next;
      flushSync(() => setShown(next));
    });
    mo.observe(el, {
      attributes: true,
      attributeFilter: [
        'data-tip',
        'data-tip-x',
        'data-tip-keys',
        'data-tip-focus',
        'title',
        'aria-label',
      ],
    });
    return () => mo.disconnect();
  }, [el]);

  // Measured before the first paint, so the tooltip is drawn in its place from its first frame.
  useLayoutEffect(() => {
    if (!shown) return;
    const tip = tipRef.current;
    if (!tip) return;
    const r = shown.el.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const prefer = shown.el.dataset.tipSide === 'bottom' ? 'bottom' : 'top';
    const fitsTop = r.top - GAP - h >= MARGIN;
    const fitsBottom = r.bottom + GAP + h <= window.innerHeight - MARGIN;
    const side =
      prefer === 'top'
        ? fitsTop || !fitsBottom
          ? 'top'
          : 'bottom'
        : fitsBottom || !fitsTop
          ? 'bottom'
          : 'top';
    const top = side === 'top' ? r.top - GAP - h : r.bottom + GAP;
    const x = shown.el.dataset.tipX ? Number(shown.el.dataset.tipX) : r.left + r.width / 2;
    const left = Math.min(Math.max(MARGIN, x - w / 2), window.innerWidth - MARGIN - w);
    setPos({ n: shown.n, text: shown.text, left: Math.round(left), top: Math.round(top), side });
    describe(shown.el, shown.text);
  }, [shown, shown?.text]);

  if (!shown || typeof document === 'undefined') return null;
  const pos = placed && placed.n === shown.n && placed.text === shown.text ? placed : null;
  return createPortal(
    <div
      key={shown.n}
      ref={tipRef}
      id={TIP_ID}
      role="tooltip"
      className="tip"
      data-testid="tooltip"
      data-instant={shown.instant || undefined}
      data-side={pos?.side ?? 'top'}
      data-placed={pos ? 'true' : undefined}
      style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0 }}
    >
      <span className="tip__text">{shown.text}</span>
      {shown.keys.length ? (
        <span className="tip__keys">
          {shown.keys.map((k) => (
            <kbd key={k} className="kbd">
              {keyLabel(k)}
            </kbd>
          ))}
        </span>
      ) : null}
    </div>,
    document.body,
  );
}

function focusVisible(el: HTMLElement): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return false;
  }
}

/**
 * While shown, the tooltip describes its trigger for a screen reader, unless
 * it only says the trigger's accessible name again.
 */
function describe(el: HTMLElement, text: string) {
  const name = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim();
  const keys = el.dataset.tipKeys;
  if (name === text.trim() && !keys) return;
  const had = el.getAttribute('aria-describedby');
  if (had?.split(/\s+/).includes(TIP_ID)) return;
  el.dataset.tipHadDescribedby = had ?? '';
  el.setAttribute('aria-describedby', had ? `${had} ${TIP_ID}` : TIP_ID);
}

function restoreDescription(el: HTMLElement) {
  if (el.dataset.tipHadDescribedby === undefined) return;
  const had = el.dataset.tipHadDescribedby;
  delete el.dataset.tipHadDescribedby;
  if (had) el.setAttribute('aria-describedby', had);
  else el.removeAttribute('aria-describedby');
}

/** What a row says on keyboard focus: the meanings of the marks in it (they cannot take the focus). */
export function focusTip(words: readonly string[]): Record<string, string | undefined> {
  return { 'data-tip-focus': words.length ? words.join('; ') : undefined };
}

/** Props that give an element the page's tooltip: its words, and its key when it has one. */
export function tip(
  text: string,
  opts: { keys?: readonly string[]; delay?: 'quick' | 'long'; side?: 'bottom' } = {},
): Record<string, string | undefined> {
  return {
    'data-tip': text,
    'data-tip-keys': opts.keys?.length ? opts.keys.join(' ') : undefined,
    'data-tip-delay': opts.delay,
    'data-tip-side': opts.side,
  };
}
