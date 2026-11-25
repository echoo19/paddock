import { useCallback, useEffect, useState, type DependencyList } from 'react';
import { useLatest } from '../data/hooks';

export type Async<T> =
  | { status: 'loading'; retry: () => void }
  | { status: 'ok'; data: T; retry: () => void }
  | { status: 'error'; error: Error; retry: () => void };

/** Load something once its inputs are known; `retry` loads it again after a failure. */
export function useAsync<T>(load: () => Promise<T>, deps: DependencyList): Async<T> {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<
    { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; error: Error }
  >({ status: 'loading' });
  const loadRef = useLatest(load);
  const key = JSON.stringify(deps);
  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    loadRef.current().then(
      (data) => alive && setState({ status: 'ok', data }),
      (e: unknown) =>
        alive && setState({ status: 'error', error: e instanceof Error ? e : new Error(String(e)) }),
    );
    return () => {
      alive = false;
    };
  }, [key, tick, loadRef]);
  const retry = useCallback(() => setTick((n) => n + 1), []);
  return { ...state, retry };
}
