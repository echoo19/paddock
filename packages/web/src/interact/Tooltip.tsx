/**
 * One tooltip for the page, for any element with `data-tip` or `title`. After one has shown, the
 * group is warm and the next shows at once until the pointer has been away for TIP_WARM_MS.
 * A plain title is moved aside while shown, so the browser's own tooltip never appears.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { keyLabel } from './actions';
import { onDetach } from './focus';

/** ms before the first tooltip of a group. */
export const TIP_DELAY = { quick: 250, normal: 500, long: 900 } as const;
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

function textOf(el: HTMLElement): string {
  if (el.dataset.tipFocus && el === document.activeElement) return el.dataset.tipFocus;
  return el.dataset.tip || el.getAttribute('title') || el.dataset.tipTitle || '';
}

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
  // A title rendered meanwhile is newer and stands.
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
      if (pending === e.target) clear();
      if (current.current && current.current.el === e.target) hide();
    };
    const onDown = () => {
      clear();
      if (current.current) hide();
      // A press ends the warm group.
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

  // A detached trigger takes its tooltip with it before the next paint.
  const gone = shown?.el;
  useEffect(() => {
    if (!gone) return;
    return onDetach(gone, () => {
      if (current.current?.el !== gone) return;
      current.current = null;
      flushSync(() => setShown(null));
    });
  }, [gone]);

  // The words follow the trigger's attributes synchronously, so text hidden by a re-render never
  // stays on screen for another frame.
  const el = shown?.el;
  useEffect(() => {
    if (!el || typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => {
      const cur = current.current;
      if (!cur || cur.el !== el) return;
      if (el.hasAttribute('title')) stash(el);
      const text = textOf(el);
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

/** Skipped when the tooltip only repeats the trigger's accessible name. */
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

/** For a row whose marks cannot take the focus: their meanings, shown when the row has it. */
export function focusTip(words: readonly string[]): Record<string, string | undefined> {
  return { 'data-tip-focus': words.length ? words.join('; ') : undefined };
}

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
