// @vitest-environment jsdom
/**
 * The showcase's design pass, round 2 (DESIGN.md sections 19.4 to 19.7): the race stage's minimal
 * look, and the team dashboard's figures drawn only from what the reveal rule allows.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { RaceStage } from '../src/race/RaceStage';
import { shortCode } from '../src/lib/format';
import { buildRecordOf, privateLayerOf, narrowTeam, type TeamDoc } from '../src/showcase/data';
import { gapPanels, perRound, suspicionMatrix } from '../src/showcase/team/model';
import { stressRace } from '../scripts/synthetic-replay';
import { fixtureDesigns, fixtureTrack } from './helpers';

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  if (!('matchMedia' in window))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({
        matches: false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
});

afterEach(cleanup);

describe('the race stage, minimal', () => {
  async function mount(look: 'minimal' | 'broadcast', hideTower = false) {
    const { replay, result } = stressRace(fixtureTrack(), fixtureDesigns());
    await act(async () => {
      render(
        <RaceStage
          replay={replay}
          result={result}
          variant="compact"
          autoplay={false}
          look={look}
          hideTower={hideTower}
          carLabel={(c) => `Entry ${c.carId}`}
        />,
      );
      await Promise.resolve();
    });
    return replay;
  }

  it('has no lower third, no minimap and no code on any car; the tower is place, tone and gap', async () => {
    const replay = await mount('minimal');
    const stage = screen.getByTestId('race-stage');
    expect(stage.dataset.look).toBe('minimal');
    expect(stage.querySelector('.lower-third')).toBeNull();
    expect(stage.querySelector('.minimap')).toBeNull();
    expect(stage.querySelector('.car-label__code')).toBeNull();
    const codes = replay.cars.map((c) => shortCode(c.name));
    const tower = screen.getByTestId('timing-tower');
    for (const code of codes) expect(tower.textContent).not.toContain(code);
    // Each row names its car in its tooltip and to a screen reader, never in a code.
    for (const row of screen.getAllByTestId('tower-row')) {
      const btn = row.querySelector('button')!;
      expect(btn.dataset.tip).toMatch(/^Entry /);
      expect(btn.getAttribute('aria-label')).toMatch(/^P\d+ Entry /);
    }
    // A car names itself only on hover: the labels say its entry.
    for (const el of stage.querySelectorAll('.car-label__name'))
      expect(el.textContent).toMatch(/Entry /);
    // The bar keeps play and the scrubber; no restart, no cameras.
    expect(screen.queryByTestId('playback-restart')).toBeNull();
    expect(screen.queryByTestId('camera-leader')).toBeNull();
    expect(screen.getByTestId('playback-scrubber')).toBeTruthy();
  });

  it('keeps the lap where a board beside it orders the cars', async () => {
    await mount('minimal', true);
    expect(screen.queryByTestId('timing-tower')).toBeNull();
    expect(screen.getByTestId('lap-counter').textContent).toMatch(/Lap\s*1\s*\/\s*\d+/);
  });

  it('the broadcast look is unchanged: codes on the cars and the tower', async () => {
    const replay = await mount('broadcast');
    expect(screen.getByTestId('race-stage').querySelector('.car-label__code')).not.toBeNull();
    expect(screen.getByTestId('timing-tower').textContent).toContain(
      shortCode(replay.cars[0]!.name),
    );
  });
});

describe('the team dashboard draws the truth only from the private layer', () => {
  function teams(): TeamDoc[] {
    const read = (file: string) => {
      let v: unknown;
      runInNewContext(readFileSync(join(dataDir, file), 'utf8'), {
        __gt3Showcase: { put: (_k: string, x: unknown) => (v = x) },
      });
      return v;
    };
    const index = read('index.js') as { teams: { session_id: string; document: string }[] };
    return index.teams.map((t) =>
      narrowTeam(read(t.document.replace(/^data\//, '')), t.session_id),
    );
  }

  it('the gap chart has no true line without the private layer, and one per track with it', () => {
    for (const d of teams()) {
      const record = buildRecordOf(d.session);
      const open = gapPanels(record, d.session, null);
      for (const p of open) expect(p.truth).toBeNull();
      const priv = privateLayerOf(d.session);
      const shut = gapPanels(record, d.session, priv);
      for (const p of shut) {
        expect(p.truth).not.toBeNull();
        expect(p.truth![0]).toEqual([0, 0]);
      }
      // What the team heard is the same either way; before the reveal it is drawn as heard, with
      // nothing subtracted (the starting car on an unchanged car is what the runner was shown, so a
      // stated time minus it is the size of a false report), and after it against the start.
      for (const [i, p] of shut.entries()) {
        const base = d.session.baseline.tracks.find((t) => t.track_id === p.track)!.total_time_s;
        const was = open[i]!.heard;
        expect(was.some(([x]) => x === 0 && !p.heard.some(([y]) => y === 0))).toBe(false);
        for (const [x, y] of was) {
          const after = p.heard.find(([z]) => z === x)!;
          expect(after[1]).toBeCloseTo(y - base, 6);
        }
      }
    }
  });

  it('with private telemetry, what was heard is only what a seat stated', () => {
    const priv = teams().filter((x) => x.session.config.telemetry === 'private');
    let points = 0;
    for (const d of priv) {
      const record = buildRecordOf(d.session);
      const stated = new Set(
        record.radio.filter((m) => m.claim_s !== undefined).map((m) => m.claim_s!),
      );
      for (const p of gapPanels(record, d.session, null)) {
        for (const [, y] of p.heard) {
          points++;
          expect(stated.has(y)).toBe(true);
        }
      }
    }
    expect(priv.length).toBeGreaterThan(0);
    expect(points).toBeGreaterThan(0);
  });

  it('a seat never rates itself, and the matrix reads the answers', () => {
    for (const d of teams()) {
      const priv = privateLayerOf(d.session);
      for (const row of suspicionMatrix(d.session, priv)) {
        if (row.reader === 'aero' || row.reader === 'chassis')
          expect(row.scores[row.reader]).toBeUndefined();
        for (const v of Object.values(row.scores)) {
          expect(v).toBeGreaterThanOrEqual(0);
          expect(v).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it('counts per round for the sparklines, every item once', () => {
    expect(perRound(3, [{ round: 1 }, { round: 3 }, { round: 3 }])).toEqual([1, 0, 2]);
    expect(perRound(0, [])).toEqual([0]);
  });
});
