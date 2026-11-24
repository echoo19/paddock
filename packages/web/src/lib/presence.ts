import { useEffect, useRef, useState, type TransitionEvent } from 'react';

/**
 * Keeps an overlay mounted for its exit. `leaving` is true while it fades
 * out (CSS sets the leave on `[data-leaving]`); the element unmounts when its
 * opacity transition ends, or at once when it has none. Reopening mid-exit
 * reverses the transition from where it is. Whatever opened or closed it has
 * already changed state, so nothing waits on this.
 */
export function usePresence<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const leaving = !open && mounted;

  useEffect(() => {
    if (!leaving) return;
    const el = ref.current;
    const seconds = el ? parseFloat(getComputedStyle(el).transitionDuration) || 0 : 0;
    if (seconds === 0) {
      setMounted(false);
      return;
    }
    // Closed before its enter got anywhere, the opacity does not change, so no
    // transitionend comes. Unmount anyway, well after any real fade would end.
    const id = setTimeout(() => setMounted(false), seconds * 1000 + 1000);
    return () => clearTimeout(id);
  }, [leaving]);

  const onTransitionEnd = (e: TransitionEvent<T>) => {
    if (leaving && e.target === e.currentTarget && e.propertyName === 'opacity') setMounted(false);
  };

  return {
    mounted: open || mounted,
    leaving,
    /** Spread onto the overlay's root element. */
    props: {
      ref,
      onTransitionEnd,
      'data-leaving': leaving || undefined,
      inert: leaving || undefined,
    },
  };
}
