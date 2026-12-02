import { useCallback, useEffect, useState, type DependencyList } from 'react';
import { useLatest } from '../data/hooks';

export type Async<T> =
  | { status: 'loading'; retry: () => void }
  | { status: 'ok'; data: T; retry: () => void }
  | { status: 'error'; error: Error; retry: () => void };

/** `peek` returns data already in memory, so the view draws at once with no loading state. */
export function useAsync<T>(
  load: () => Promise<T>,
  deps: DependencyList,
  peek?: () => T | undefined,
): Async<T> {
  const [tick, setTick] = useState(0);
  const [settled, setSettled] = useState<
    { key: string; status: 'ok'; data: T } | { key: string; status: 'error'; error: Error } | null
  >(null);
  const loadRef = useLatest(load);
  const key = `${JSON.stringify(deps)}#${tick}`;
  useEffect(() => {
    let alive = true;
    loadRef.current().then(
      (data) => alive && setSettled({ key, status: 'ok', data }),
      (e: unknown) =>
        alive &&
        setSettled({
          key,
          status: 'error',
          error: e instanceof Error ? e : new Error(String(e)),
        }),
    );
    return () => {
      alive = false;
    };
  }, [key, loadRef]);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  if (!settled || settled.key !== key) {
    const held = tick === 0 ? peek?.() : undefined;
    return held !== undefined ? { status: 'ok', data: held, retry } : { status: 'loading', retry };
  }
  return settled.status === 'ok'
    ? { status: 'ok', data: settled.data, retry }
    : { status: 'error', error: settled.error, retry };
}
