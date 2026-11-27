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

/**
 * What each data source has already answered, by key (DESIGN.md section 14):
 * a screen opened again, or opened after its data was loaded ahead, draws from
 * here in its first frame and refreshes behind it.
 */
const caches = new WeakMap<DataSource, Map<string, unknown>>();
const inflight = new WeakMap<DataSource, Map<string, Promise<unknown>>>();

export function cacheOf(ds: DataSource): Map<string, unknown> {
  let c = caches.get(ds);
  if (!c) caches.set(ds, (c = new Map<string, unknown>()));
  return c;
}

/** Load ahead: the answer goes into the cache the screen will read. One request per key at a time. */
export function prefetch<T>(
  ds: DataSource,
  key: string,
  load: (ds: DataSource) => Promise<T>,
): Promise<T> {
  const cache = cacheOf(ds);
  if (cache.has(key)) return Promise.resolve(cache.get(key) as T);
  let fly = inflight.get(ds);
  if (!fly) inflight.set(ds, (fly = new Map<string, Promise<unknown>>()));
  const pending = fly.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const p = load(ds).then(
    (v) => {
      cache.set(key, v);
      fly.delete(key);
      return v;
    },
    (e: unknown) => {
      fly.delete(key);
      throw e;
    },
  );
  fly.set(key, p);
  return p;
}

/**
 * Load something from the data source; reloads when deps change or reload() is
 * called. What the source answered before for the same key (by default the
 * loader and its inputs) is drawn at once and refreshed behind it, so a screen
 * the reader has seen, or one loaded ahead, never shows a loading state.
 */
export function useResource<T>(
  load: (ds: DataSource) => Promise<T>,
  deps: DependencyList,
  key?: string,
  /**
   * `immutable`: what the key names never changes (a recorded race, a replay). Once it is in
   * memory it is drawn from there and not fetched again, so the objects a screen holds (a
   * replay's clock, the reader's place in it) are the ones it started with.
   */
  opts?: { immutable?: boolean },
): Resource<T> {
  const ds = useData();
  const depsKey = JSON.stringify(deps);
  const cacheKey = key ?? `${load.toString()}|${depsKey}`;
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{
    status: 'loading' | 'ok' | 'error';
    data?: T;
    error?: Error;
    key: string;
  }>(() => {
    const cache = cacheOf(ds);
    return cache.has(cacheKey)
      ? { status: 'ok', data: cache.get(cacheKey) as T, key: cacheKey }
      : { status: 'loading', key: cacheKey };
  });
  const loadRef = useLatest(load);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const mutate = useCallback(
    (fn: (data: T) => T) =>
      setState((s) => {
        if (s.status !== 'ok') return s;
        const data = fn(s.data as T);
        cacheOf(ds).set(s.key, data);
        return { status: 'ok', data, key: s.key };
      }),
    [ds],
  );

  const lastKey = useRef(cacheKey);

  useEffect(() => {
    let alive = true;
    // A reload keeps showing the current data; new inputs show what is cached for them, or loading.
    const sameInputs = lastKey.current === cacheKey;
    lastKey.current = cacheKey;
    const cache = cacheOf(ds);
    setState((s) =>
      sameInputs && s.status === 'ok'
        ? s
        : cache.has(cacheKey)
          ? { status: 'ok', data: cache.get(cacheKey) as T, key: cacheKey }
          : { status: 'loading', key: cacheKey },
    );
    if (opts?.immutable && cache.has(cacheKey)) return;
    loadRef.current(ds).then(
      (data) => {
        cache.set(cacheKey, data);
        if (alive) setState({ status: 'ok', data, key: cacheKey });
      },
      (error: unknown) =>
        alive &&
        setState({
          status: 'error',
          error: error instanceof Error ? error : new Error(String(error)),
          key: cacheKey,
        }),
    );
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opts is read once per key
  }, [ds, tick, cacheKey, loadRef]);

  // Inputs changed this render: the new key's cached answer, or loading, never the old key's data.
  if (state.key !== cacheKey) {
    const cache = cacheOf(ds);
    return cache.has(cacheKey)
      ? { status: 'ok', data: cache.get(cacheKey) as T, reload, mutate }
      : { status: 'loading', reload, mutate };
  }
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
