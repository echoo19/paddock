import type { Replay } from '@gt3/shared';
import type { ShowcaseIndex, TeamRow } from './data';

/** Older bundles name only the file, data/replay-<run_id>.js. */
export function heroRunId(hero: ShowcaseIndex['hero']): string {
  return hero.run_id ?? /replay-([^/]+)\.js$/.exec(hero.replay)?.[1] ?? hero.replay;
}

/** Names each car for its team, so stage labels match the teams. */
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
