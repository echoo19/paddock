// @vitest-environment jsdom
/**
 * Track-limits penalties (schemas/SIM_API.md, "Track limits"): the stub
 * simulator applies none, so these use the synthetic race with excursions
 * (scripts/synthetic-replay.ts) and the fixture test run that carries one
 * (scripts/fixture-data.ts, PENALTY_RUN).
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Entry, RaceResult, Replay, Telemetry } from '@paddock/shared';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import type { DataSource, RaceDetail } from '../src/data/types';
import { buildReplayIndex } from '../src/race/replay-index';
import { TimingTower } from '../src/race/TimingTower';
import {
  computeTower,
  lapCounterAt,
  penaltiesAt,
  penaltyAt,
  towerGapText,
} from '../src/race/tower';
import { RunSummary } from '../src/components/RunSummary';
import { RaceScreen } from '../src/screens/RaceScreen';
import { EntryScreen } from '../src/screens/EntryScreen';
import { penaltyRace } from '../scripts/synthetic-replay';
import { PENALTY_RUN } from '../scripts/fixture-data';
import { fileFetch, fixture, fixtureDesigns, fixtureTrack, makeRace } from './helpers';

beforeAll(() => {
  // jsdom has no layout or WebGL; give the screens what they need to mount.
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  if (!('matchMedia' in window)) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    });
  }
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext;
});
afterEach(() => cleanup());

const race = (): { replay: Replay; result: RaceResult } =>
  penaltyRace(fixtureTrack(), fixtureDesigns());

function source(over: Partial<DataSource>): DataSource {
  const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
  return Object.assign(
    Object.create(Object.getPrototypeOf(base) as object) as DataSource,
    base,
    over,
  );
}

async function show(ui: React.ReactElement, ds: DataSource) {
  await act(async () => {
    render(<DataProvider source={ds}>{ui}</DataProvider>);
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
}

describe('penalties in the race logic', () => {
  it('the synthetic race follows SIM_API: totals include penalties, and they decide the order', () => {
    const { replay, result } = race();
    const pen = replay.events.filter((e) => e.type === 'penalty');
    expect(pen).toHaveLength(3);
    expect(pen.every((e) => e.lap !== undefined && e.time_s === 5)).toBe(true);
    const byCar = new Map(result.classification.map((r) => [r.car_id, r]));
    expect(byCar.get('car_1')?.penalty_s).toBe(10);
    expect(byCar.get('car_4')?.penalty_s).toBe(5);
    expect(result.incidents.filter((i) => i.type === 'track_limits')).toHaveLength(3);
    // On the road car_1 runs second; with 10 s added it is classified last.
    expect(result.classification.at(-1)?.car_id).toBe('car_1');
    const sorted = [...result.classification].sort((a, b) => a.total_time_s - b.total_time_s);
    expect(sorted.map((r) => r.car_id)).toEqual(result.classification.map((r) => r.car_id));
  });

  it('the tower carries each car its penalties as they are given, then the official total', () => {
    const { replay, result } = race();
    const index = buildReplayIndex(replay, result);
    const [first, second, third] = index.penalties;
    expect(first && second && third).toBeTruthy();
    const penaltyOf = (t: number, car: number) =>
      computeTower(index, t).find((r) => r.car === car)?.penaltyS;
    expect(penaltyOf(first!.t_s - 0.01, first!.car)).toBe(0);
    expect(penaltyOf(first!.t_s, first!.car)).toBe(5);
    expect(penaltiesAt(index, third!.t_s)[1]).toBe(10);
    // At the end every row is official, and the official totals are what it shows.
    const end = computeTower(index, index.duration);
    expect(end.map((r) => replay.cars[r.car]!.car_id)).toEqual(
      result.classification.map((r) => r.car_id),
    );
    for (const r of end) {
      const row = result.classification.find((c) => c.car_id === replay.cars[r.car]!.car_id)!;
      expect(r.penaltyS).toBe(row.penalty_s ?? 0);
      if (r.position > 1)
        expect(towerGapText(r, false, index.winnerLaps)).toBe(`+${row.gap_s!.toFixed(3)}`);
    }
  });

  it('the broadcast moment names the latest penalty, by replay time', () => {
    const { replay, result } = race();
    const index = buildReplayIndex(replay, result);
    const [first, second] = index.penalties;
    expect(penaltyAt(index, first!.t_s - 0.01)).toBeUndefined();
    expect(penaltyAt(index, first!.t_s)).toMatchObject({ car: first!.car, time: 5 });
    expect(penaltyAt(index, second!.t_s + 1)).toMatchObject({ car: second!.car, lap: 2 });
  });

  it('a race without penalties is unchanged: no penalty anywhere', () => {
    const { replay, result } = makeRace(
      Array.from({ length: 4 }, (_, i) => ({ speed: 40 - i, gridBehind: 6 + i * 6 })),
      2,
    );
    const index = buildReplayIndex(replay, result);
    expect(index.penalties).toEqual([]);
    expect(computeTower(index, index.duration).every((r) => r.penaltyS === 0)).toBe(true);
    expect(result.classification.every((r) => r.penalty_s === undefined)).toBe(true);
  });
});

describe('penalties on screen', () => {
  it('a tower row with a penalty carries one mark, with the total as its name', async () => {
    const { replay, result } = race();
    const index = buildReplayIndex(replay, result);
    const t = index.penalties[1]!.t_s + 0.5;
    await act(async () => {
      render(
        <TimingTower
          index={index}
          rows={computeTower(index, t)}
          lap={lapCounterAt(index, t)}
          compact={false}
          focusCar={null}
          onSelectCar={() => undefined}
          animate={false}
        />,
      );
      await Promise.resolve();
    });
    const marks = screen.getAllByTestId('tower-penalty');
    expect(marks).toHaveLength(2);
    expect(marks.map((m) => m.getAttribute('aria-label')).sort()).toEqual([
      'Track-limits penalty +5 s',
      'Track-limits penalty +5 s',
    ]);
    const penalised = screen
      .getAllByTestId('tower-row')
      .filter((r) => Number(r.getAttribute('data-penalty')) > 0);
    expect(penalised.map((r) => r.getAttribute('data-car-id')).sort()).toEqual(['car_1', 'car_4']);
  });

  it('the results panel has a penalty column only when a car was given one', async () => {
    for (const [build, expected] of [
      [race, 2],
      [
        () =>
          makeRace(
            Array.from({ length: 3 }, (_, i) => ({ speed: 40 - i, gridBehind: 6 + i * 6 })),
            1,
          ),
        0,
      ],
    ] as const) {
      const { replay, result } = build();
      const detail: RaceDetail = {
        race: {
          id: 'r',
          created_at: '2026-11-24T00:00:00.000Z',
          source: 'manual',
          track_id: replay.track.track_id,
          track_name: replay.track.name,
          laps: replay.laps,
          seed: 1,
          contact: true,
          sim_version: replay.sim_version,
          ruleset: replay.ruleset,
          cars: replay.cars.map((c) => ({
            car_id: c.car_id,
            entry_id: c.car_id,
            name: c.name,
            in_garage: false,
            penalty_s: 0,
            inspection_status: null,
          })),
          winner: null,
          result_hash: result.result_hash,
          replay_available: true,
        },
        result,
      };
      await show(
        <RaceScreen id="r" />,
        source({
          getRace: () => Promise.resolve(detail),
          getRaceReplay: () => Promise.resolve(replay),
        }),
      );
      await act(async () => {
        screen.getByTestId('results-toggle').click();
        await Promise.resolve();
      });
      const panel = screen.getByTestId('race-results');
      const cells = within(panel).queryAllByTestId('result-penalty');
      if (expected === 0) {
        expect(cells).toHaveLength(0);
        expect(panel.textContent).not.toMatch(/Penalty/);
      } else {
        expect(cells).toHaveLength(result.classification.length);
        expect(cells.filter((c) => c.textContent !== '').map((c) => c.textContent)).toEqual([
          '+5 s',
          '+10 s',
        ]);
      }
      cleanup();
    }
  });

  it('the run summary shows total time as time on track plus the penalty', () => {
    const telemetry = {
      total_time_s: 114.988,
      penalty_s: 5,
      laps: [
        { lap: 1, time_s: 40.1, penalty_s: 5 },
        { lap: 2, time_s: 35.0 },
        { lap: 3, time_s: 34.888 },
      ],
    } as unknown as Telemetry;
    render(
      <RunSummary
        result={{ status: 'finished', total_time_s: 109.988, best_lap_s: 34.888 }}
        telemetry={telemetry}
        isPersonalBest
        trackId="example-ring"
        laps={3}
        seed={2}
      />,
    );
    expect(screen.getByTestId('run-total').textContent).toMatch(/Total\s*1:54\.988/);
    expect(screen.getByTestId('run-total').textContent).toMatch(/1:49\.988\s*on track/);
    expect(screen.getByTestId('run-penalty').textContent).toMatch(/\+5 s/);
    expect(screen.getAllByRole('img', { name: 'Track-limits penalty +5 s' })).toHaveLength(1);
  });

  it('entry detail lists the penalised lap and the track_limits incident (fixture run)', async () => {
    const entries = fixture('entries.json') as Entry[];
    const grip = entries.find((e) => e.id === 'ent_grip_monster')!;
    expect(grip.build_history.some((h) => h.test_run_id === PENALTY_RUN)).toBe(true);
    await show(<EntryScreen id={grip.id} run={PENALTY_RUN} />, source({}));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 80));
    });
    const lapTable = screen.getByTestId('lap-table');
    expect(lapTable.textContent).toMatch(/Penalty/);
    expect(lapTable.textContent).toMatch(/\+5 s/);
    const incidents = screen.getByTestId('incident-list');
    expect(within(incidents).getByText('Track limits')).toBeTruthy();
    expect(screen.getByTestId('run-penalty').textContent).toMatch(/\+5 s/);
  });
});
