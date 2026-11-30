/**
 * A stage whole in the first screen (SPEC "Embedding"): the page in a 16:10 iframe must show a race
 * without being scrolled. `useStageFit` keeps `--stage-top` on an element at its distance from the
 * top of the document, so its stylesheet can cap the stage at the viewport's height less that
 * (`max-height: calc(100dvh - var(--stage-top) - gap)`). Measured again when the page reflows.
 */
import { useLayoutEffect, type RefObject } from 'react';

export function useStageFit(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = -1;
    const measure = () => {
      const top = Math.max(0, Math.round(el.getBoundingClientRect().top + window.scrollY));
      if (top === last) return;
      last = top;
      el.style.setProperty('--stage-top', `${top}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(document.body);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [ref]);
}
