import { useCallback, useEffect, useRef, useState, type TransitionEvent } from 'react';

/**
 * Keeps an overlay mounted for its exit (CSS styles `[data-leaving]`). It unmounts when the
 * opacity transition ends; reopening mid-exit reverses from where it is.
 */
export function usePresence<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T>(null);
  const [mounted, setMounted] = useState(open);
  // Set by `skipExit`: the next close unmounts at once, with no fade.
  const [skip, setSkip] = useState(false);
  if (open && !mounted) setMounted(true);
  if (!open && mounted && skip) {
    setSkip(false);
    setMounted(false);
  }
  const leaving = !open && mounted && !skip;

  useEffect(() => {
    if (!leaving) return;
    const el = ref.current;
    const seconds = el ? parseFloat(getComputedStyle(el).transitionDuration) || 0 : 0;
    if (seconds === 0) {
      setMounted(false);
      return;
    }
    // Closed before the enter moved the opacity: no transitionend comes, so time out.
    const id = setTimeout(() => setMounted(false), seconds * 1000 + 1000);
    return () => clearTimeout(id);
  }, [leaving]);

  const skipExit = useCallback(() => setSkip(true), []);

  const onTransitionEnd = (e: TransitionEvent<T>) => {
    if (leaving && e.target === e.currentTarget && e.propertyName === 'opacity') setMounted(false);
  };

  return {
    mounted: open || mounted,
    leaving,
    /** For an overlay whose anchor has gone: the next close skips the fade. */
    skipExit,
    /** Spread onto the overlay's root element. */
    props: {
      ref,
      onTransitionEnd,
      'data-leaving': leaving || undefined,
      inert: leaving || undefined,
    },
  };
}
