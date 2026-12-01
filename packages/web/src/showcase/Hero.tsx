/**
 * The hero race's helpers: which replay it is, and its cars named for their teams. The first
 * screen that plays it is FirstScreen.tsx.
 */
import type { Replay } from '@gt3/shared';
import type { ShowcaseIndex, TeamRow } from './data';

/** The hero race's id: the index names it; an older bundle only names the file, data/replay-<run_id>.js. */
export function heroRunId(hero: ShowcaseIndex['hero']): string {
  return hero.run_id ?? /replay-([^/]+)\.js$/.exec(hero.replay)?.[1] ?? hero.replay;
}

/** The hero replay with each car named for its team, so the stage's labels match the teams. */
export function namedReplay(replay: Replay, teams: readonly TeamRow[]): Replay {
  const byCar = new Map(teams.filter((t) => t.car_id).map((t) => [t.car_id, t]));
  return {
    ...replay,
    cars: replay.cars.map((c) => {
      const t = byCar.get(c.car_id);
      return t ? { ...c, name: t.name } : c;
    }),
  };
}
