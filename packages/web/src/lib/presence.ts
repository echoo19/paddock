import { useEffect, useState } from 'react';

/** Mirrors --dur-exit in tokens.css: how long a leaving overlay stays mounted. */
export const EXIT_MS = 120;

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Keeps an overlay mounted for its exit. `leaving` is true while it fades
 * out; reopening mid-exit just reverses the transition (no restart, no jump).
 * The trigger never waits on this: whatever opened or closed it has already
 * changed state.
 */
export function usePresence(open: boolean): { mounted: boolean; leaving: boolean } {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open || !mounted) return;
    const id = setTimeout(() => setMounted(false), reducedMotion() ? 0 : EXIT_MS);
    return () => clearTimeout(id);
  }, [open, mounted]);
  return { mounted: open || mounted, leaving: !open && mounted };
}
