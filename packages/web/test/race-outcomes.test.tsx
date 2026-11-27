// @vitest-environment jsdom
/**
 * Races that do not end tidily, built as synthetic replays on the fixture
 * track (scripts/synthetic-replay.ts follows the SIM_API finish and
 * classification rules): a penalised first finisher who is not the winner, a
 * retired car, a car flagged with 0 laps, a lapped car, and a race nobody
 * finishes. The tower built from the replay alone, the tower built with the
 * result, and the results panel must agree with RaceResult.classification.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { RaceResult, Replay } from '@paddock/shared';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import type { DataSource, RaceDetail } from '../src/data/types';
import { buildReplayIndex } from '../src/race/replay-index';
import { TimingTower } from '../src/race/TimingTower';
import {
  computeTower,
  gapLabel,
  lapCounterAt,
  resultGapText,
  towerGapText,
  type TowerRow,
} from '../src/race/tower';
import { RaceScreen } from '../src/screens/RaceScreen';
import { fileFetch, fixtureTrack, makeRace } from './helpers';

beforeAll(() => {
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

const L = () => fixtureTrack().length_m;

/**
 * car_0 crosses the line first with a 5 s penalty from lap 1; car_1 crosses
 * about a second later and wins. car_2 is lapped and flagged at its next
 * crossing; car_3 retires on lap 2; car_4 starts 600 m back, has not reached
 * the line when the flag falls, and is flagged there with 0 laps; car_5
 * finishes clean on the lead lap.
 */
function untidyRace(): { replay: Replay; result: RaceResult } {
  return makeRace(
    [
      { speed: 40, penalties: [{ atProgress: L() * 0.5, seconds: 5 }] },
      { speed: 39.6 },
      { speed: 18 },
      { speed: 39, retireAtProgress: L() * 1.4 },
      { speed: 5, gridBehind: 600 },
      { speed: 38 },
    ],
    3,
  );
}

/** Every car retires before anyone completes the distance. */
function nobodyFinishes(): { replay: Replay; result: RaceResult } {
  return makeRace(
    [
      { speed: 40, retireAtProgress: L() * 2.2 },
      { speed: 39, retireAtProgress: L() * 1.3 },
      { speed: 38, retireAtProgress: L() * 0.5 },
    ],
    3,
  );
}

const ids = (replay: Replay, rows: TowerRow[]) => rows.map((r) => replay.cars[r.car]!.car_id);
const finishT = (replay: Replay, car: number) =>
  replay.events.find((e) => e.type === 'finish' && e.car === car)!.t_s;

describe('the untidy race is the case it claims to be', () => {
  const { replay, result } = untidyRace();
  const byId = new Map(result.classification.map((r) => [r.car_id, r]));

  it('has a penalised first finisher classified behind the winner', () => {
    expect(finishT(replay, 0)).toBeLessThan(finishT(replay, 1));
    expect(finishT(replay, 1) - finishT(replay, 0)).toBeLessThan(5);
    expect(result.classification[0]!.car_id).toBe('car_1');
    expect(byId.get('car_0')).toMatchObject({ position: 2, penalty_s: 5 });
  });

  it('has a lapped car, a retired car, and a car flagged with 0 laps', () => {
    expect(byId.get('car_2')).toMatchObject({ status: 'finished', laps_completed: 2 });
    expect(byId.get('car_2')!.gap_s).toBeUndefined();
    expect(byId.get('car_3')).toMatchObject({ status: 'dnf', laps_completed: 1 });
    expect(byId.get('car_4')).toMatchObject({
      status: 'finished',
      laps_completed: 0,
      total_time_s: 0,
    });
    expect(byId.get('car_4')!.best_lap_s).toBeUndefined();
    expect(replay.events.some((e) => e.type === 'finish' && e.car === 4)).toBe(false);
  });

  it('writes the finish total with the penalty in it, as the simulator does', () => {
    const e = replay.events.find((x) => x.type === 'finish' && x.car === 0)!;
    expect(e.time_s).toBeCloseTo(e.t_s + 5, 3);
  });
});

describe.each([
  ['from the replay alone', false],
  ['with the official result', true],
])('the tower %s', (_name, withResult) => {
  const { replay, result } = untidyRace();
  const index = buildReplayIndex(replay, withResult ? result : undefined);
  const winnerLaps = result.classification[0]!.laps_completed;

  it('matches the classification row for row at the last frame', () => {
    const rows = computeTower(index, index.duration);
    expect(ids(replay, rows)).toEqual(result.classification.map((r) => r.car_id));
    rows.forEach((row, i) => {
      const official = result.classification[i]!;
      const text = towerGapText(row, false, winnerLaps);
      const want = resultGapText(official, winnerLaps);
      if (withResult || official.gap_s === undefined) expect(text).toBe(want);
      // Replay event times are rounded to the millisecond, so a gap rebuilt
      // from them can differ from the official one in its last digit.
      else expect(Math.abs(Number(text) - official.gap_s)).toBeLessThanOrEqual(0.0011);
      expect(row.status).toBe(official.status === 'dnf' ? 'retired' : 'finished');
      expect(row.penaltyS).toBe(official.penalty_s ?? 0);
    });
  });

  it('runs on the road before the flag, and from the flag is the classification as it stands', () => {
    const t0 = finishT(replay, 0);
    const t1 = finishT(replay, 1);
    // On the road car_0 leads, its penalty pending.
    const road = computeTower(index, t0 - 0.05);
    expect(road[0]).toMatchObject({ car: 0, status: 'running', penaltyS: 5 });
    expect(lapCounterAt(index, t0 - 0.05).finished).toBe(false);
    // The flag falls: car_0 has crossed first, but car_1 is inside its penalty,
    // so car_1 is the provisional winner before it crosses.
    const flag = computeTower(index, (t0 + t1) / 2);
    expect(lapCounterAt(index, (t0 + t1) / 2).finished).toBe(true);
    expect(flag.slice(0, 2).map((r) => [r.car, r.status])).toEqual([
      [1, 'running'],
      [0, 'finished'],
    ]);
    // Its gap is to the car shown in P1, not yet the official text.
    const settled = flag[1]!;
    expect(towerGapText(settled, false, index.winnerLaps)).toBe(gapLabel(settled.gap));
    const second = computeTower(index, t1 + 0.01)[1]!;
    expect(second.car).toBe(0);
    expect(second.gap.kind).toBe('seconds');
    if (second.gap.kind === 'seconds')
      expect(second.gap.seconds).toBeCloseTo(result.classification[1]!.gap_s!, 2);
  });

  it('keeps the gap column in order: no car shows less time than a car above it on its lap', () => {
    for (let t = 0; t <= index.duration; t += 0.5) {
      const rows = computeTower(index, t);
      let prev = 0;
      let prevLaps = 0;
      for (const r of rows.slice(1)) {
        if (r.gap.kind === 'laps') {
          expect(r.gap.laps).toBeGreaterThanOrEqual(prevLaps);
          prevLaps = r.gap.laps;
          prev = Infinity;
        } else if (r.gap.kind === 'seconds') {
          expect(prevLaps).toBe(0);
          expect(r.gap.seconds).toBeGreaterThanOrEqual(prev - 1e-9);
          prev = r.gap.seconds;
        }
      }
    }
  });

  it('shows the penalty in the row from the moment it is given', () => {
    const pen = replay.events.find((e) => e.type === 'penalty')!;
    const row = (t: number) => computeTower(index, t).find((r) => r.car === 0)!;
    expect(row(pen.t_s - 0.01).penaltyS).toBe(0);
    expect(row(pen.t_s).penaltyS).toBe(5);
    // Running cars stay in road order: the penalty does not move car_0 down while it races.
    expect(computeTower(index, pen.t_s + 1)[0]!.car).toBe(0);
  });

  it('never shows NaN or an empty gap once a car has stopped', () => {
    for (let t = 0; t <= index.duration; t += 2) {
      for (const row of computeTower(index, t)) {
        const text = towerGapText(row, false, index.winnerLaps);
        expect(text).not.toMatch(/NaN|undefined|Infinity/);
        if (row.status === 'finished' || row.status === 'retired') expect(text).not.toBe('');
      }
    }
  });
});

describe.each([
  ['from the replay alone', false],
  ['with the official result', true],
])('a race nobody finishes, %s', (_name, withResult) => {
  const { replay, result } = nobodyFinishes();
  const index = buildReplayIndex(replay, withResult ? result : undefined);

  it('is classified by laps, every car out, and the tower agrees', () => {
    expect(result.classification.every((r) => r.status === 'dnf')).toBe(true);
    expect(result.classification.map((r) => r.car_id)).toEqual(['car_0', 'car_1', 'car_2']);
    const rows = computeTower(index, index.duration);
    expect(ids(replay, rows)).toEqual(['car_0', 'car_1', 'car_2']);
    expect(rows.map((r) => towerGapText(r, false, index.winnerLaps))).toEqual([
      'DNF',
      'DNF',
      'DNF',
    ]);
    expect(lapCounterAt(index, index.duration).finished).toBe(false);
  });
});

function detailOf(replay: Replay, result: RaceResult): RaceDetail {
  return {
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
}

async function showResults(replay: Replay, result: RaceResult): Promise<HTMLElement> {
  const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
  const ds = Object.assign(
    Object.create(Object.getPrototypeOf(base) as object) as DataSource,
    base,
    {
      getRace: () => Promise.resolve(detailOf(replay, result)),
      getRaceReplay: () => Promise.resolve(replay),
    },
  );
  await act(async () => {
    render(
      <DataProvider source={ds}>
        <RaceScreen id="r" />
      </DataProvider>,
    );
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40));
  });
  await act(async () => {
    screen.getByTestId('results-toggle').click();
    await Promise.resolve();
  });
  return screen.getByTestId('race-results');
}

describe('the results panel on untidy races', () => {
  it('reads every row without blanks, NaN, or a zero standing in for no lap', async () => {
    const { replay, result } = untidyRace();
    const panel = await showResults(replay, result);
    const rows = within(panel).getAllByTestId('result-row');
    expect(rows.map((r) => r.getAttribute('data-car-id'))).toEqual(
      result.classification.map((r) => r.car_id),
    );
    const gaps = within(panel)
      .getAllByTestId('result-gap')
      .map((g) => g.textContent);
    const best = within(panel)
      .getAllByTestId('result-best')
      .map((g) => g.textContent);
    const byCar = (id: string) => result.classification.findIndex((r) => r.car_id === id);
    expect(gaps[byCar('car_1')]).toMatch(/^\d+:\d\d\.\d{3}$/);
    expect(gaps[byCar('car_0')]).toMatch(/^\+\d\.\d{3}$/);
    expect(gaps[byCar('car_2')]).toBe('+1 Lap');
    expect(gaps[byCar('car_3')]).toBe('DNF');
    expect(gaps[byCar('car_4')]).toBe('+3 Laps');
    expect(best[byCar('car_4')]).toBe('No lap');
    expect(panel.textContent).not.toMatch(/NaN|undefined|n\/a/);
    for (const g of gaps) expect(g).not.toBe('');
    expect(within(panel).getAllByTestId('result-penalty')[byCar('car_0')]!.textContent).toBe(
      '+5 s',
    );
  });

  it('says when no car finished, and names no winner', async () => {
    const { replay, result } = nobodyFinishes();
    const panel = await showResults(replay, result);
    expect(within(panel).getByTestId('no-winner').textContent).toBe('No finishers');
    expect(
      within(panel)
        .getAllByTestId('result-gap')
        .map((g) => g.textContent),
    ).toEqual(['DNF', 'DNF', 'DNF']);
    expect(panel.textContent).not.toMatch(/Leader|NaN/);
  });

  it('the tower shows the penalty amount beside its mark, in the row, while racing', async () => {
    const { replay, result } = untidyRace();
    const index = buildReplayIndex(replay, result);
    const pen = replay.events.find((e) => e.type === 'penalty')!;
    const t = pen.t_s + 1;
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
    const mark = screen.getByTestId('tower-penalty');
    expect(mark.textContent).toBe('+5');
    expect(mark.getAttribute('aria-label')).toBe('Track-limits penalty +5 s');
  });
});

describe('the tower after the flag', () => {
  it('flags every car that has finished, and raises the row the leader camera is on', async () => {
    const { replay, result } = untidyRace();
    const index = buildReplayIndex(replay, result);
    const t = (finishT(replay, 0) + finishT(replay, 1)) / 2;
    const rows = computeTower(index, t);
    await act(async () => {
      render(
        <TimingTower
          index={index}
          rows={rows}
          lap={lapCounterAt(index, t)}
          compact={false}
          focusCar={null}
          cameraCar={1}
          onSelectCar={() => undefined}
          animate={false}
        />,
      );
      await Promise.resolve();
    });
    const els = screen.getAllByTestId('tower-row');
    const flagged = els
      .filter((el) => within(el).queryByRole('img', { name: 'Finished' }))
      .map((el) => el.getAttribute('data-car-id'));
    expect(flagged).toEqual(rows.filter((r) => r.status === 'finished').map((r) => `car_${r.car}`));
    expect(flagged).toContain('car_0');
    expect(
      els.filter((el) => el.classList.contains('is-camera')).map((el) => el.dataset.car),
    ).toEqual(['1']);
  });
});
