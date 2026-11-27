import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Replay } from '@paddock/shared';
import { parseReplay } from '../src/lib/fixtures';

export const fixturePath = (name: string) => join(import.meta.dirname, '..', 'fixtures', name);
export const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(fixturePath(name), 'utf8'));

let race: Replay | undefined;
export function raceReplay(): Replay {
  race ??= parseReplay(fixture('race-8.replay.json'));
  return race;
}

let tt: Replay | undefined;
export function timeTrialReplay(): Replay {
  tt ??= parseReplay(fixture('time-trial.replay.json'));
  return tt;
}

export const dataDir = join(import.meta.dirname, '..', 'node_modules', '.paddock-fixtures');

/** fetch() over the generated fixture data and the fixtures folder, for FixtureDataSource in Node. */
export const fileFetch: typeof fetch = (input) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let path: string;
  if (url.startsWith('/fixture-data/')) path = join(dataDir, url.slice('/fixture-data/'.length));
  else if (url.includes('race-8.replay.json')) path = fixturePath('race-8.replay.json');
  else return Promise.resolve(new Response('not found', { status: 404 }));
  try {
    return Promise.resolve(new Response(readFileSync(path), { status: 200 }));
  } catch {
    return Promise.resolve(new Response('not found', { status: 404 }));
  }
};

import type { Design, RaceResult, Replay as ReplayT, TrackGeometry } from '@paddock/shared';
import { syntheticRace, type SyntheticCar } from '../scripts/synthetic-replay';

export const fixtureTrack = (): TrackGeometry => raceReplay().track;
export const fixtureDesigns = (): Design[] => raceReplay().cars.map((c) => c.design);

/** A synthetic race on the fixture track. */
export function makeRace(
  cars: SyntheticCar[],
  laps: number,
  extra: { markRate?: number; kind?: ReplayT['kind'] } = {},
): { replay: ReplayT; result: RaceResult } {
  return syntheticRace({
    track: fixtureTrack(),
    cars,
    laps,
    defaultDesign: fixtureDesigns()[0]!,
    ...extra,
  });
}
