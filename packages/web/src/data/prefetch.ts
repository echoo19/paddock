/**
 * What each screen needs before it can draw (DESIGN.md section 14), named once
 * so that the screen's own `useResource` and the loads made ahead of it share
 * a cache key. The shell loads a screen's needs when a link to it is pointed
 * at or focused, and the main screens' needs once the first screen has
 * painted; a route change waits behind the old screen until they are in.
 */
import { settingsOf } from '../showcase/data';
import type { TeamListRow } from '../team/live';
import { useEffect, useState } from 'react';
import { href, parseHash, useRoute, type Route } from '../lib/router';
import { cacheOf, prefetch } from './hooks';
import type { DataSource } from './types';

export interface Load<T = unknown> {
  key: string;
  load: (ds: DataSource) => Promise<T>;
}

/** The sessions with their settings: from the list, or from each one's live view when the list has none. */
export async function teamRows(ds: DataSource): Promise<TeamListRow[]> {
  const list = await ds.listTeams();
  // Two sessions of one seed share a name; their numbers tell them apart, as on the leaderboard.
  const names = new Map<string, number>();
  for (const s of list) names.set(s.team, (names.get(s.team) ?? 0) + 1);
  return Promise.all(
    list.map(async (s) => {
      const needLive = !s.settings || (s.number === undefined && (names.get(s.team) ?? 0) > 1);
      const live = needLive ? await ds.getTeamLive(s.session_id).catch(() => undefined) : undefined;
      const settings = s.settings ?? (live ? settingsOf(live.config) : undefined);
      const number = s.number ?? live?.config.team.number;
      return {
        ...s,
        round: s.round ?? 0,
        turn: s.turn ?? null,
        ...(settings ? { settings } : {}),
        ...(number !== undefined ? { number } : {}),
      };
    }),
  );
}

export const LOADS = {
  entries: (archived: boolean) => ({
    key: `entries:${archived ? 'archived' : 'active'}`,
    load: (d: DataSource) => d.listEntries({ archived }),
  }),
  allEntries: { key: 'entries', load: (d: DataSource) => d.listEntries() },
  tracks: { key: 'tracks', load: (d: DataSource) => d.listTracks() },
  standings: { key: 'standings', load: (d: DataSource) => d.standings() },
  rules: { key: 'rules', load: (d: DataSource) => d.rules() },
  races: { key: 'races', load: (d: DataSource) => d.listRaces() },
  sessions: { key: 'sessions', load: (d: DataSource) => d.listSessions() },
  entry: (id: string) => ({ key: `entry:${id}`, load: (d: DataSource) => d.getEntry(id) }),
  teamRows: { key: 'team-rows', load: teamRows },
  teamLive: (id: string) => ({
    key: `team-live:${id}`,
    load: (d: DataSource) => d.getTeamLive(id),
  }),
  /** A race to watch: its detail, result and replay (the sample race by its alias). */
  race: (id: string) => ({
    key: `race:${id || 'sample'}`,
    load: async (d: DataSource) => {
      const raceId = id === 'sample' || id === '' ? (await d.sampleRace()).race_id : id;
      // The renderer's code comes with the race, and the race's opening frame is drawn into its
      // kept scene, so the stage draws its first frame as soon as it mounts and the old screen
      // holds until then (DESIGN.md section 14).
      // The GPU renderer's code is asked for too, but the race does not wait for it.
      void import('../race/renderer').catch(() => undefined);
      const [detail, replay, first, idx] = await Promise.all([
        d.getRace(raceId),
        d.getRaceReplay(raceId),
        import('../race/first-frame'),
        import('../race/replay-index'),
      ]);
      if (typeof window !== 'undefined' && replay.frames.length > 0) {
        try {
          const index = idx.buildReplayIndex(replay, detail.result);
          // The stage fills the page under the masthead.
          first.warmRace(index, window.innerWidth, window.innerHeight - 52);
        } catch {
          // Only a head start: the stage draws it anyway.
        }
      }
      return { race: detail.race, result: detail.result, replay };
    },
  }),
} as const;

/** The loads a route's screen draws its first frame from. */
export function needsOf(route: Route): Load[] {
  switch (route.name) {
    case 'home':
      return [LOADS.allEntries, LOADS.standings, LOADS.races];
    case 'garage':
      return [LOADS.entries(false), LOADS.tracks];
    case 'standings':
      return [LOADS.standings, LOADS.rules];
    case 'entry':
      return [LOADS.entry(route.id), LOADS.rules];
    case 'workshop':
      return [LOADS.sessions];
    case 'teams':
      return [LOADS.teamRows];
    case 'team':
      return [LOADS.teamLive(route.id), LOADS.tracks];
    case 'race':
      return [LOADS.race(route.id)];
    default:
      return [];
  }
}

/** Whether a route's screen can draw from memory now. */
export function isReady(ds: DataSource, route: Route): boolean {
  const cache = cacheOf(ds);
  return needsOf(route).every((l) => cache.has(l.key));
}

/** Load a route's needs; resolves when they are all in, or have failed (the screen shows the failure). */
export function loadAhead(ds: DataSource, route: Route): Promise<void> {
  return Promise.allSettled(needsOf(route).map((l) => prefetch(ds, l.key, l.load))).then(
    () => undefined,
  );
}

/**
 * The route the app draws. A route whose screen can draw from memory is drawn
 * at once; one that cannot keeps the old screen up until its needs are in
 * (the address already says where the reader is going), so a reader never
 * sees a loading state between screens. The first screen of a cold link has
 * no old screen to keep and is drawn as asked. Links are loaded ahead when
 * pointed at or focused, and the main screens once the first has painted.
 */
export function useHeldRoute(ds: DataSource): Route {
  const asked = useRoute();
  const want = href(asked);
  const [shown, setShown] = useState(asked);
  const [first] = useState(want);
  const ready = isReady(ds, asked);
  if (ready && href(shown) !== want) setShown(asked);
  useEffect(() => {
    if (ready) return;
    let alive = true;
    void loadAhead(ds, asked).then(() => alive && setShown(asked));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `want` is the route's identity
  }, [ds, want, ready]);

  useEffect(() => {
    const onIntent = (e: Event) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a[href^="#/"]');
      if (a) void loadAhead(ds, parseHash(a.getAttribute('href') ?? ''));
    };
    document.addEventListener('pointerover', onIntent, { passive: true });
    document.addEventListener('focusin', onIntent);
    // The screens in the navigation, once the first has painted, one after another while idle.
    const order: Route[] = [
      { name: 'garage' },
      { name: 'standings' },
      { name: 'teams' },
      { name: 'home' },
    ];
    let stop = false;
    const idle =
      typeof requestIdleCallback === 'function'
        ? (f: () => void) => requestIdleCallback(f, { timeout: 2000 })
        : (f: () => void) => setTimeout(f, 200);
    const next = () => {
      const r = order.shift();
      if (stop || !r) return;
      void loadAhead(ds, r).then(() => idle(next));
    };
    const start = setTimeout(() => idle(next), 0);
    return () => {
      stop = true;
      clearTimeout(start);
      document.removeEventListener('pointerover', onIntent);
      document.removeEventListener('focusin', onIntent);
    };
  }, [ds]);

  return ready || want === first ? asked : shown;
}
