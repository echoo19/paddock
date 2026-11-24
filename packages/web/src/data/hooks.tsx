import {
  createContext,
  useLayoutEffect,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type DependencyList,
  type ReactNode,
} from 'react';
import type { DataSource, LiveEvent } from './types';

const DataContext = createContext<DataSource | null>(null);

export function DataProvider({ source, children }: { source: DataSource; children: ReactNode }) {
  return <DataContext.Provider value={source}>{children}</DataContext.Provider>;
}

export function useData(): DataSource {
  const ds = useContext(DataContext);
  if (!ds) throw new Error('useData() outside <DataProvider>');
  return ds;
}

interface ResourceActions<T> {
  reload: () => void;
  /** Change the loaded data in place (from a push event); does nothing until it has loaded. */
  mutate: (fn: (data: T) => T) => void;
}

export type Resource<T> =
  | ({ status: 'loading'; data?: undefined; error?: undefined } & ResourceActions<T>)
  | ({ status: 'ok'; data: T; error?: undefined } & ResourceActions<T>)
  | ({ status: 'error'; data?: undefined; error: Error } & ResourceActions<T>);

/** Load something from the data source; reloads when deps change or reload() is called. */
export function useResource<T>(
  load: (ds: DataSource) => Promise<T>,
  deps: DependencyList,
): Resource<T> {
  const ds = useData();
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{
    status: 'loading' | 'ok' | 'error';
    data?: T;
    error?: Error;
  }>({
    status: 'loading',
  });
  const loadRef = useLatest(load);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const mutate = useCallback(
    (fn: (data: T) => T) =>
      setState((s) => (s.status === 'ok' ? { status: 'ok', data: fn(s.data as T) } : s)),
    [],
  );

  const depsKey = JSON.stringify(deps);
  const lastKey = useRef(depsKey);

  useEffect(() => {
    let alive = true;
    // A reload keeps showing the current data; new inputs show loading.
    const sameInputs = lastKey.current === depsKey;
    lastKey.current = depsKey;
    setState((s) => (sameInputs && s.status === 'ok' ? s : { status: 'loading' }));
    loadRef.current(ds).then(
      (data) => alive && setState({ status: 'ok', data }),
      (error: unknown) =>
        alive &&
        setState({
          status: 'error',
          error: error instanceof Error ? error : new Error(String(error)),
        }),
    );
    return () => {
      alive = false;
    };
  }, [ds, tick, depsKey, loadRef]);

  if (state.status === 'ok') return { status: 'ok', data: state.data as T, reload, mutate };
  if (state.status === 'error')
    return { status: 'error', error: state.error ?? new Error('Unknown error'), reload, mutate };
  return { status: 'loading', reload, mutate };
}

/** Subscribe to server push events while mounted. */
export function useLiveEvents(handler: (e: LiveEvent) => void): void {
  const ds = useData();
  const ref = useLatest(handler);
  useEffect(() => ds.subscribe((e) => ref.current(e)), [ds, ref]);
}

/** A ref that always holds the latest value, for callbacks used from effects. */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}
