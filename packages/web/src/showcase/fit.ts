// Sets `--stage-top` to the element's offset from the document top, so CSS can cap the stage
// at `100dvh - var(--stage-top)` and a 16:10 embed shows the race without scrolling.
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
