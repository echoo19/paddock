// @vitest-environment jsdom
/**
 * The DESIGN.md rules that live in what a screen renders, not in its CSS:
 * a score's short definition matches what the column shows, a session's live
 * state is shown once, and the garage's race builder docks only while cars
 * are picked, with every card's lap on the race's track.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import { GarageScreen } from '../src/screens/GarageScreen';
import { StandingsScreen } from '../src/screens/StandingsScreen';
import { WorkshopScreen } from '../src/screens/WorkshopScreen';
import { buildReplayIndex } from '../src/race/replay-index';
import { TimingTower } from '../src/race/TimingTower';
import { computeTower, lapCounterAt } from '../src/race/tower';
import { liveryRim } from '../src/lib/palette';
import { fileFetch, raceReplay } from './helpers';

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

async function show(ui: React.ReactElement) {
  const ds = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
  await act(async () => {
    render(<DataProvider source={ds}>{ui}</DataProvider>);
    await Promise.resolve();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
}

describe('a score says what it measures', () => {
  it('fixture standings call their column a best lap and name the track under the title', async () => {
    await show(<StandingsScreen />);
    await screen.findAllByTestId('standings-row');
    const summary = await screen.findByTestId('scoring-summary');
    expect(summary.textContent).toBe('Best lap on Example Ring, fastest of 3 laps');
    // One short line: the protocol is behind the disclosure, not in it.
    expect(summary.textContent.length).toBeLessThanOrEqual(80);
    expect(screen.getByTestId('sort-score').textContent).toBe('Best lap');
    expect(screen.queryByText(/standing-start/)).toBeNull();
    fireEvent.click(screen.getByTestId('scoring-toggle'));
    expect(screen.getByText(/standing-start time trials/)).toBeTruthy();
  });
});

describe('live state', () => {
  it('a visible session shows its live state once', async () => {
    await show(<WorkshopScreen />);
    const view = await screen.findByTestId('session-view');
    expect(view).toBeTruthy();
    // The rail, the header and any arrival notice together: one live dot.
    expect(document.querySelectorAll('.status__dot')).toHaveLength(1);
    expect(within(view).getAllByText('Live')).toHaveLength(1);
    expect(within(screen.getByTestId('session-list')).queryAllByText('Live')).toHaveLength(0);
  });
});

describe('garage race builder', () => {
  it('stays out of the way until a car is picked, then docks', async () => {
    await show(<GarageScreen />);
    const cards = await screen.findAllByTestId('garage-card');
    expect(screen.queryByTestId('race-builder')).toBeNull();
    // The settings sit in the page and say what fixture data can play.
    const setup = screen.getByTestId('race-setup');
    expect(within(setup).getByTestId('race-track-fixed').textContent).toMatch(/Example Ring/);
    expect(setup.textContent).toMatch(/The recorded race has 8 cars/);
    await act(async () => {
      fireEvent.click(within(cards[0]!).getByTestId('garage-card-select'));
      await Promise.resolve();
    });
    const dock = screen.getByTestId('race-builder');
    expect(dock.textContent).toMatch(/1\s*car/);
    // Fixture data holds one race: Start stays off until its cars are picked,
    // and the dock offers to pick the rest without scrolling back up.
    expect(screen.getByTestId<HTMLButtonElement>('start-race').disabled).toBe(true);
    expect(screen.getByTestId('pick-lineup').textContent).toBe('Pick the other 7');
    await act(async () => {
      fireEvent.click(screen.getByTestId('pick-lineup'));
      await Promise.resolve();
    });
    expect(screen.getByTestId<HTMLButtonElement>('start-race').disabled).toBe(false);
  });

  it('in fixture mode plays the recorded line-up, not every car in the garage', async () => {
    const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const list = await base.listEntries();
    const extra = { ...list[0]!, id: 'ent_imported', name: 'Imported Car' };
    const ds = Object.assign(Object.create(Object.getPrototypeOf(base) as object), base, {
      listEntries: () => Promise.resolve([...list, extra]),
    }) as FixtureDataSource;
    await act(async () => {
      render(
        <DataProvider source={ds}>
          <GarageScreen />
        </DataProvider>,
      );
      await new Promise((r) => setTimeout(r, 60));
    });
    await screen.findAllByTestId('garage-card');
    expect(screen.getByTestId('race-setup').textContent).toMatch(/The recorded race has 8 cars/);
    expect(screen.getByTestId('select-all').textContent).toBe('Pick its 8');
    await act(async () => {
      fireEvent.click(screen.getByTestId('select-all'));
      await Promise.resolve();
    });
    expect(screen.getByTestId<HTMLButtonElement>('start-race').disabled).toBe(false);
    expect(screen.getByTestId('race-builder').textContent).toMatch(/8\s*cars/);
  });

  it('every card shows its lap on the race track, the one large figure', async () => {
    await show(<GarageScreen />);
    const laps = await screen.findAllByTestId('garage-card-lap');
    expect(laps).toHaveLength(8);
    for (const l of laps) expect(l.textContent).toMatch(/^\d+\.\d{3}$/);
    // The pick box is beside the name, not over the artwork.
    for (const card of screen.getAllByTestId('garage-card')) {
      expect(card.querySelector('.car-card__bay [data-testid=garage-card-select]')).toBeNull();
    }
  });
});

describe('every tower row has a visible identity mark', () => {
  it('a livery too dark for the row gets a rim in a lifted tint of itself, others none', async () => {
    const replay = raceReplay();
    const dark = '#1f2a44';
    const darkCar = replay.cars[2]!;
    darkCar.design = {
      ...darkCar.design,
      cosmetic: { ...darkCar.design.cosmetic, primary_color: dark },
    } as typeof darkCar.design;
    const index = buildReplayIndex(replay);
    await act(async () => {
      render(
        <TimingTower
          index={index}
          rows={computeTower(index, 10)}
          lap={lapCounterAt(index, 10)}
          compact={false}
          focusCar={null}
          onSelectCar={() => undefined}
          title="Example Ring"
          titleDetail="3 laps"
          animate={false}
        />,
      );
      await Promise.resolve();
    });
    const rims = new Map(
      screen.getAllByTestId('tower-row').map((row) => {
        const swatch = row.querySelector<HTMLElement>('.tower-row__swatch')!;
        return [row.getAttribute('data-car-id'), swatch.style.getPropertyValue('--car-rim')];
      }),
    );
    const rim = liveryRim(dark);
    expect(rim).toBe('#9a9fab');
    expect(rims.get(darkCar.car_id)).toBe(rim);
    for (const [id, value] of rims) if (id !== darkCar.car_id) expect(value).toBe('');
    // The title's paired fact sits in its own quieter span, with no glyph between.
    const title = screen.getByTestId('lap-counter').querySelector('.tower__title')!;
    expect(title.querySelector('.tower__title-detail')?.textContent).toBe('3 laps');
    expect(title.textContent).toBe('Example Ring3 laps');
  });
});
