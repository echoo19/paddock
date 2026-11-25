// @vitest-environment jsdom
/**
 * Every screen's data path with awkward data: odd field sizes, missing
 * optional blocks, pending metrics, and degenerate replays. Each case must
 * render without throwing and show something sensible.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  sessionModeOf,
  type BuildHistoryItem,
  type Design,
  type Entry,
  type RaceResult,
  type Replay,
} from '@paddock/shared';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import type { DataSource, EntrySummary, SessionDetail, Standings } from '../src/data/types';
import { buildReplayIndex } from '../src/race/replay-index';
import { cameraAt } from '../src/race/camera';
import { ParticleBuffer, particlesAt } from '../src/race/effects';
import { RaceStage } from '../src/race/RaceStage';
import { buildMarkData, QuadBuffer, writeMarkQuads } from '../src/race/tire-marks';
import { computeTower, lapCounterAt, towerGapText } from '../src/race/tower';
import { gtModel } from '../src/race/car-art';
import { buildMaster } from '../src/pixel/car-sprite';
import { costBreakdown, designDiff, designGroups, designHeadline } from '../src/lib/design';
import { shortCode } from '../src/lib/format';
import { EntryScreen } from '../src/screens/EntryScreen';
import { GarageScreen } from '../src/screens/GarageScreen';
import { HomeScreen } from '../src/screens/HomeScreen';
import { StandingsScreen } from '../src/screens/StandingsScreen';
import { WorkshopScreen } from '../src/screens/WorkshopScreen';
import { fileFetch, fixture, fixtureDesigns, makeRace, raceReplay } from './helpers';
import type { SyntheticCar } from '../scripts/synthetic-replay';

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

const entries = fixture('entries.json') as Entry[];
const ruleset = fixture('../../../rules/formula-a-v1.json');
const LONG_NAME = 'An Extraordinarily Long Car Name That Fills Sixty Characters';

function noCosmetic(d: Design): Design {
  const { cosmetic: _c, ...rest } = d;
  return rest;
}

function oneGear(d: Design): Design {
  return { ...d, powertrain: { ...d.powertrain, gear_ratios: [2.4] } };
}

function summaryOf(e: Entry, over: Partial<EntrySummary> = {}): EntrySummary {
  return {
    id: e.id,
    name: e.name,
    kind: e.kind,
    ...(e.baseline ? { baseline: e.baseline } : {}),
    agent: e.agent,
    mode: sessionModeOf(e.mode),
    design: e.design,
    submitted_at: e.submitted_at,
    archived: false,
    verification: 'self_declared',
    trusted_baseline: false,
    stats: {
      best_laps: [],
      time_trial_score_s: null,
      race_rating: null,
      rated_races: 0,
      test_runs_used: null,
    },
    ...over,
  };
}

/** Fixture data source with selected methods replaced. */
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
  // Let pending loads settle.
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}

const awkwardEntries = (): Entry[] => {
  const [a, b, c, d] = entries;
  return [
    { ...a!, id: 'no_cosmetic', name: 'No Cosmetic', design: noCosmetic(a!.design) },
    { ...b!, id: 'one_gear', name: 'One Gear', design: oneGear(b!.design) },
    { ...c!, id: 'long_name', name: LONG_NAME },
    { ...d!, id: 'empty_history', name: 'Empty History', build_history: [] },
  ];
};

describe('race logic with awkward replays', () => {
  const designs = fixtureDesigns();
  const cars = (n: number, extra: Partial<SyntheticCar> = {}): SyntheticCar[] =>
    Array.from({ length: n }, (_, i) => ({
      speed: 40 - i * 0.7,
      gridBehind: 6 + i * 6,
      name: i === 0 ? LONG_NAME : `Car ${i + 1}`,
      design:
        i % 3 === 0
          ? noCosmetic(designs[i % designs.length]!)
          : oneGear(designs[i % designs.length]!),
      ...extra,
    }));

  const cases: [string, () => { replay: Replay; result: RaceResult }][] = [
    ['2 cars', () => makeRace(cars(2), 2)],
    ['12 cars', () => makeRace(cars(12), 2)],
    ['1 lap', () => makeRace(cars(4), 1)],
    ['10 laps', () => makeRace(cars(3), 10, { markRate: 0.3 })],
    [
      'a retired car',
      () =>
        makeRace(
          [...cars(3), { speed: 30, retireAtProgress: 700, name: 'Quitter', design: designs[0]! }],
          2,
        ),
    ],
  ];

  it.each(cases)(
    '%s: tower, lap counter, camera, marks, and effects work through the whole race',
    (_name, build) => {
      const { replay, result } = build();
      const index = buildReplayIndex(replay, result);
      const vp = { width: 1280, height: 720 };
      for (const t of [
        0,
        index.duration * 0.25,
        index.duration * 0.5,
        index.duration * 0.9,
        index.duration,
      ]) {
        const rows = computeTower(index, t);
        expect(rows).toHaveLength(replay.cars.length);
        expect(new Set(rows.map((r) => r.position)).size).toBe(replay.cars.length);
        rows.forEach((r) =>
          expect(typeof towerGapText(r, replay.cars.length === 1, index.winnerLaps)).toBe('string'),
        );
        const lap = lapCounterAt(index, t);
        expect(lap.lap).toBeGreaterThanOrEqual(1);
        expect(lap.lap).toBeLessThanOrEqual(replay.laps);
        for (const mode of [
          { kind: 'leader' },
          { kind: 'pack' },
          { kind: 'track' },
          { kind: 'car', car: 1 },
        ] as const) {
          const v = cameraAt(index, mode, t, vp);
          expect(Number.isFinite(v.cx) && Number.isFinite(v.cy) && v.zoom > 0).toBe(true);
        }
        particlesAt(index, t, new ParticleBuffer());
      }
      const marks = buildMarkData(index);
      expect(writeMarkQuads(index, marks, 0, replay.frame_count, new QuadBuffer())).toBe(
        marks.total,
      );
      // At the end the tower is the official classification.
      expect(computeTower(index, index.duration).map((r) => replay.cars[r.car]!.car_id)).toEqual(
        result.classification.map((c) => c.car_id),
      );
    },
  );

  it('a zero-frame or truncated replay shows an empty state instead of throwing', async () => {
    const base = raceReplay();
    for (const bad of [
      { ...base, frame_count: 0, frames: base.cars.map(() => []) },
      { ...base, frames: base.frames.map((f) => f.slice(0, 24)) },
      { ...base, cars: [], frames: [] },
    ]) {
      await act(async () => {
        render(<RaceStage replay={bad} variant="compact" autoplay={false} />);
        await Promise.resolve();
      });
      expect(screen.getByTestId('empty-replay').textContent).toMatch(/no frames/);
      cleanup();
    }
  });

  it('a replay where every car is behind the line (lap -1) at frame 0', () => {
    const { replay, result } = makeRace(cars(6, {}), 2);
    expect(replay.frames.every((f) => f[8] === -1)).toBe(true);
    const index = buildReplayIndex(replay, result);
    const rows = computeTower(index, 0);
    expect(rows.map((r) => r.car)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(rows.slice(1).every((r) => towerGapText(r, false, index.winnerLaps) === '')).toBe(true);
    expect(lapCounterAt(index, 0)).toMatchObject({ lap: 1, finished: false });
  });

  it('designs without cosmetics, with one gear, or a 60-character name still draw and read', () => {
    for (const d of designs.map(noCosmetic).concat(designs.map(oneGear))) {
      expect(buildMaster(gtModel(d), 8).mat.some((m) => m !== 0)).toBe(true);
      expect(designGroups(d).length).toBe(5);
      expect(designHeadline(d)).toHaveLength(4);
      expect(costBreakdown(d, ruleset as never).total).toBeGreaterThan(0);
    }
    expect(designDiff(designs[0], oneGear(designs[0]!)).map((c) => c.label)).toEqual([
      'Powertrain: Gears',
    ]);
    expect(shortCode(LONG_NAME)).toBe('ANE');
    expect(shortCode('')).toHaveLength(3);
  });

  it('the race stage mounts with 2 and 12 cars, a retired car, and no cosmetics, and falls back without WebGL', async () => {
    for (const [, build] of cases) {
      const { replay, result } = build();
      await act(async () => {
        render(<RaceStage replay={replay} result={result} variant="compact" autoplay={false} />);
        await Promise.resolve();
      });
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      expect(screen.getAllByTestId('tower-row')).toHaveLength(replay.cars.length);
      expect(screen.getByTestId('lap-counter').textContent).toMatch(/1\s*\/\s*\d+/);
      cleanup();
    }
  });
});

describe('screens with awkward data', () => {
  it('garage: no cosmetic block, one gear, a 60-character name, pending stats', async () => {
    const list = awkwardEntries().map((e) => summaryOf(e));
    await show(<GarageScreen />, source({ listEntries: () => Promise.resolve(list) }));
    const cards = screen.getAllByTestId('garage-card');
    expect(cards).toHaveLength(4);
    expect(screen.getByText(LONG_NAME)).toBeTruthy();
    // Pending stats read as missing, never as zero.
    expect(within(cards[0]!).getByText('No lap')).toBeTruthy();
    expect(within(cards[0]!).getByText('Unrated')).toBeTruthy();
  });

  it('garage: an empty garage teaches how to add a car', async () => {
    await show(<GarageScreen />, source({ listEntries: () => Promise.resolve([]) }));
    expect(screen.getByTestId('empty-state').textContent).toMatch(/garage is empty/i);
  });

  it('entry: an empty build history says so instead of failing', async () => {
    const e = awkwardEntries()[3]!;
    await show(
      <EntryScreen id={e.id} />,
      source({
        getEntry: () =>
          Promise.resolve({
            entry: e,
            stats: summaryOf(e).stats,
            archived: false,
            verification: 'self_declared',
            trusted_baseline: false,
          }),
      }),
    );
    expect(screen.getByTestId('build-history').textContent).toMatch(/No test runs/);
  });

  it('entry: a run with no completed lap shows its status and leaves a gap in the trend', async () => {
    const base = entries.find((x) => x.id === 'ent_grip_monster')!;
    const history: BuildHistoryItem[] = base.build_history.map((h, i) =>
      h.tool === 'run_test' && i === base.build_history.findIndex((x) => x.tool === 'run_test')
        ? { ...h, result: { status: 'dnf', total_time_s: 42.5 } }
        : h,
    );
    const e: Entry = {
      ...base,
      name: LONG_NAME,
      design: noCosmetic(base.design),
      build_history: history,
    };
    const firstRun = history.find((h) => h.tool === 'run_test')!.test_run_id!;
    await show(
      <EntryScreen id={e.id} run={firstRun} />,
      source({
        getEntry: () =>
          Promise.resolve({
            entry: e,
            stats: summaryOf(e).stats,
            archived: false,
            verification: 'operator_locked',
            trusted_baseline: false,
          }),
      }),
    );
    expect(screen.getByTestId('run-best').textContent).toBe('DNF, no lap');
    expect(screen.getAllByTestId('history-step')[0]!.textContent).toMatch(/DNF, no lap/);
    expect(screen.getByTestId('benchmark-run')).toBeTruthy();
  });

  it('standings: one pending and one scored entry, no baselines, either sort direction', async () => {
    const [a, b] = awkwardEntries();
    const data: Standings = {
      protocol: {
        id: 'paddock-standard-v1',
        ruleset: 'r',
        sim_version: 's',
        status: 'complete',
        tracks: [],
      },
      pending: 1,
      rows: [
        {
          rank: 1,
          entry: summaryOf(a!),
          time_trial_score_s: null,
          tracks: [],
          race_rating: null,
          rated_races: 0,
          gap_closed_pct: null,
          inspection: null,
        },
        {
          rank: 2,
          entry: summaryOf(b!),
          time_trial_score_s: 210.4,
          tracks: [],
          race_rating: 1503.2,
          rated_races: 3,
          gap_closed_pct: 12.5,
          inspection: null,
        },
      ],
      baselines: {},
      pairs: null,
    };
    await show(<StandingsScreen />, source({ standings: () => Promise.resolve(data) }));
    const order = () =>
      screen.getAllByTestId('standings-row').map((r) => r.getAttribute('data-entry-id'));
    expect(order()).toEqual(['one_gear', 'no_cosmetic']);
    const ranks = screen.getAllByTestId('standings-rank').map((r) => r.textContent);
    expect(ranks).toEqual(['1', '']);
    expect(screen.getAllByTestId('pending').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId('standings-pending').textContent).toMatch(
      /1 time trial is still running/,
    );
    // Only the entry with a server gap value is plotted.
    expect(screen.getAllByTestId('gap-dot').map((d) => d.getAttribute('data-entry-id'))).toEqual([
      'one_gear',
    ]);
    expect(
      screen.getAllByTestId('baseline-row').every((r) => r.getAttribute('data-missing') === 'true'),
    ).toBe(true);
    for (const key of ['score', 'gap', 'rating']) {
      for (let i = 0; i < 2; i++) {
        await act(async () => {
          screen.getByTestId(`sort-${key}`).click();
          await Promise.resolve();
        });
        expect(order().at(-1)).toBe('no_cosmetic');
      }
    }
  });

  it('standings: an incomplete protocol publishes no scores and says why', async () => {
    const [a] = awkwardEntries();
    const data: Standings = {
      protocol: {
        id: 'p',
        ruleset: 'r',
        sim_version: 's',
        status: 'incomplete',
        error: 'Held-out seed 271828 failed.',
        tracks: [],
      },
      pending: 0,
      rows: [
        {
          rank: 1,
          entry: summaryOf(a!),
          time_trial_score_s: null,
          tracks: [],
          race_rating: null,
          rated_races: 0,
          gap_closed_pct: null,
          inspection: null,
        },
      ],
      baselines: {},
      pairs: null,
    };
    await show(<StandingsScreen />, source({ standings: () => Promise.resolve(data) }));
    expect(screen.getByTestId('standings-incomplete').textContent).toMatch(
      /Held-out seed 271828 failed/,
    );
    expect(screen.getByTestId('gap-scale-empty')).toBeTruthy();
  });

  it('home: a pending entry never leads the time trial', async () => {
    const [a, b] = awkwardEntries();
    const data: Standings = {
      protocol: { id: 'p', ruleset: 'r', sim_version: 's', status: 'complete', tracks: [] },
      pending: 1,
      rows: [
        {
          rank: 1,
          entry: summaryOf(a!),
          time_trial_score_s: null,
          tracks: [],
          race_rating: null,
          rated_races: 0,
          gap_closed_pct: null,
          inspection: null,
        },
        {
          rank: 2,
          entry: summaryOf(b!),
          time_trial_score_s: 210.4,
          tracks: [],
          race_rating: null,
          rated_races: 0,
          gap_closed_pct: null,
          inspection: null,
        },
      ],
      baselines: {},
      pairs: null,
    };
    await show(<HomeScreen />, source({ standings: () => Promise.resolve(data) }));
    // The leader is shown as facts (label, name, time), not a sentence.
    expect(screen.getByTestId('home-standings-link').textContent).toMatch(
      /Leader\s*One Gear\s*3:30\.400/,
    );
  });

  it('workshop: an expired session with no runs and a free-play budget', async () => {
    const e = entries[0]!;
    const detail: SessionDetail = {
      session: {
        id: 'pub_1',
        mode: 'free_play',
        agent: { model: 'm', harness: 'h' },
        status: 'expired',
        closed_reason: 'ruleset changed',
        verification: 'self_declared',
        sim_version: '0.1.0',
        ruleset: 'formula-a-v1',
        ruleset_hash: 'a'.repeat(64),
        protocol: 'paddock-standard-v1',
        created_at: e.created_at,
        last_call_at: e.created_at,
        calls: 1,
        test_budget: null,
        test_runs_used: 0,
        entry_id: null,
      },
      inspection_announced: false,
      log: [{ seq: 1, at: e.created_at, tool: 'begin_session', ok: true }],
      test_runs: [],
    };
    await show(
      <WorkshopScreen session="pub_1" />,
      source({
        listSessions: () => Promise.resolve([detail.session]),
        getSession: () => Promise.resolve(detail),
      }),
    );
    expect(screen.getByTestId('session-view').textContent).toMatch(/Expired: ruleset changed/);
    expect(screen.getByTestId('waiting-for-run')).toBeTruthy();
    expect(screen.getByTestId('budget-meter').textContent).toMatch(/unlimited/);
    expect(screen.getByTestId('session-pins').textContent).toMatch(/0\.1\.0/);
  });
});
