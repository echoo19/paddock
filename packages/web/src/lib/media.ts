import { useEffect, useState } from 'react';

/** Whether a media query matches, kept up to date as the window changes. */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches,
  );
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const set = () => setOn(m.matches);
    set();
    m.addEventListener('change', set);
    return () => m.removeEventListener('change', set);
  }, [query]);
  return on;
}
