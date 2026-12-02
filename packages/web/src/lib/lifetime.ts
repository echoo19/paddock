/** Work a screen starts must not outlive it. */
import { useEffect, useMemo } from 'react';

export function useLifetime(): AbortSignal {
  const controller = useMemo(() => new AbortController(), []);
  useEffect(() => () => controller.abort(), [controller]);
  return controller.signal;
}

/** Resolves after `ms`, or early (without error) when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Nothing is fetched or reported after an abort. */
export async function pollUntil<T>(
  fetchStatus: () => Promise<T>,
  isDone: (s: T) => boolean,
  onUpdate: (s: T) => void,
  opts: {
    signal: AbortSignal;
    intervalMs: number;
    wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  },
): Promise<T | undefined> {
  const wait = opts.wait ?? sleep;
  while (!opts.signal.aborted) {
    const s = await fetchStatus();
    if (opts.signal.aborted) return undefined;
    onUpdate(s);
    if (isDone(s)) return s;
    await wait(opts.intervalMs, opts.signal);
  }
  return undefined;
}

/** Still mounted, and the user has not navigated elsewhere meanwhile. */
export function shouldStillNavigate(
  signal: AbortSignal,
  startedAt: string,
  currentHash: string,
): boolean {
  return !signal.aborted && currentHash === startedAt;
}
