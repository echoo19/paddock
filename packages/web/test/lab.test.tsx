// @vitest-environment jsdom
/**
 * The lab page (SPEC "The driver lab", The lab bundle) over fixtures/lab-1/, a bundle the real
 * pipeline wrote (scripts/fixture-lab.ts: `gt3 lab create`, the mock lab agent, `gt3-train`, scoring
 * on WASM, `gt3 lab export`): it is of the export's schema; the leaderboard's order and its
 * reference row; a lab that never submitted and a job that ended early, shown as they happened; the
 * ghost laid over a scored race and kept out of the running order; the steps and their keys; every
 * view's hash.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  compareLabRows,
  FLAG,
  interpolateCar,
  labRowsTie,
  validate,
  type Replay,
  type ShowcaseAgentStep,
  type ShowcaseLab,
  type ShowcaseLabRow,
} from '@gt3/shared';
import {
  carIndex,
  figuresOf,
  ghostGapText,
  narrowLabEntry,
  narrowLabIndex,
  REFERENCE_KEY,
  rowKey,
  withGhost,
  type ShowcaseLabEntry,
} from '../src/driverlab/data';
import { LabBoard } from '../src/driverlab/LabBoard';
import { LabEntry } from '../src/driverlab/LabEntry';
import { LabPage } from '../src/driverlab/LabPage';
import { gapChartRows, NO_FINISH } from '../src/driverlab/charts';
import type { LabSource } from '../src/driverlab/data';
import { labResultLine, LabSteps } from '../src/driverlab/LabSteps';
import { labPath, parseLabHash, type LabRoute } from '../src/driverlab/route';
import {
  clockUtc,
  configLine,
  keptRaceText,
  openingText,
  ordinal,
  pairGapText,
  rankText,
  signedPct,
  signedPts,
} from '../src/driverlab/text';
import { InteractionRoot } from '../src/interact/Interact';
import { buildReplayIndex } from '../src/race/replay-index';
import { computeTower, leadSubjectAt, lapCounterAt } from '../src/race/tower';

afterEach(cleanup);

beforeAll(() => {
  // The charts measure their width; jsdom has no layout.
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
});

const dir = join(import.meta.dirname, '..', 'fixtures', 'lab-1', 'data');
function data(file: string): { key: string; value: unknown } {
  let key = '';
  let value: unknown;
  runInNewContext(readFileSync(join(dir, file), 'utf8'), {
    __gt3Showcase: {
      put: (k: string, v: unknown) => {
        key = k;
        value = v;
      },
    },
  });
  return { key, value };
}
const rawIndex = data('lab-index.js').value;
const index = narrowLabIndex(rawIndex);
const file = (path: string) => path.replace(/^data\//, '');
const doc = (key: string): ShowcaseLabEntry =>
  narrowLabEntry(data(file(index.leaderboard.find((r) => rowKey(r) === key)!.document)).value, key);
const replay = (path: string) => data(file(path)).value as Replay;
const entries = index.leaderboard.filter((r) => r.kind === 'entry');
const scored = entries.filter((r) => r.submitted);
const unsubmitted = entries.find((r) => !r.submitted)!;
/** The board's race never arrives here: the board is drawn beside the waiting panel. */
const stillSource: LabSource = {
  index: () => Promise.resolve(index),
  entry: (row: ShowcaseLabRow) => Promise.resolve(doc(rowKey(row))),
  replay: () => new Promise<Replay>(() => undefined),
  peek: (key) =>
    key === 'lab-index' ? index : key.startsWith('lab/') ? doc(key.slice(4)) : undefined,
};

describe('the fixture is what gt3 lab export writes', () => {
  it('is of the export’s schemas, and says it is a demonstration', () => {
    const v = validate.showcaseLab(rawIndex);
    expect(v.ok, JSON.stringify(v.ok ? [] : v.errors.slice(0, 5))).toBe(true);
    for (const r of index.leaderboard) {
      const e = validate.showcaseLabEntry(data(file(r.document)).value);
      expect(e.ok, `${r.document}: ${JSON.stringify(e.ok ? [] : e.errors.slice(0, 5))}`).toBe(true);
    }
    expect(index.demonstration).toBe(true);
  });

  it('holds every file its index and documents name, under the keys the page asks for', () => {
    const named = new Map<string, string>([['lab-index.js', 'lab-index']]);
    for (const r of index.leaderboard) {
      named.set(file(r.document), `lab/${rowKey(r)}`);
      for (const race of doc(rowKey(r)).replays) {
        named.set(file(race.file), `replay/${race.run_id}`);
        named.set(file(race.ghost_file), `replay/${race.ghost_run_id}`);
      }
    }
    for (const t of index.tracks) named.set(file(t.geometry), `track/${t.track_id}`);
    expect(new Set(readdirSync(dir))).toEqual(new Set(named.keys()));
    for (const [f, key] of named) expect(data(f).key, f).toBe(key);
  });

  it('has four entries, three scored and one not submitted, and the reference row', () => {
    expect(entries).toHaveLength(4);
    expect(scored).toHaveLength(3);
    expect(index.leaderboard.filter((r) => r.kind === 'reference')).toHaveLength(1);
    // The figures differ: each lab trained its own network.
    const shas = new Set(scored.map((r) => r.network!.weights_sha256));
    expect(shas.size).toBe(3);
    // The one not submitted kept its jobs, one of them stopped by the close and refunded.
    const d = doc(unsubmitted.lab_id!);
    expect(d.lab!.submission).toBeNull();
    expect(d.jobs.some((j) => j.job.state === 'stopped' && j.job.refunded)).toBe(true);
  });
});

describe('the leaderboard', () => {
  it('is the export’s order: races finished, then the median race gap; the not submitted last', () => {
    const ranked = index.leaderboard.filter((r) => r.submitted);
    for (let i = 1; i < ranked.length; i++) {
      const a = ranked[i - 1]!;
      const b = ranked[i]!;
      expect(
        compareLabRows(
          { scoring: a.scoring!, tie: a.lab_id ?? '~reference' },
          { scoring: b.scoring!, tie: b.lab_id ?? '~reference' },
        ),
        `${rowKey(a)} before ${rowKey(b)}`,
      ).toBeLessThan(0);
    }
    // Shared ranks (1, 2, 2, 4): one more than the entries strictly ahead on the ranking keys.
    const ahead = (r: (typeof scored)[number]) =>
      scored.filter(
        (o) =>
          compareLabRows({ scoring: o.scoring!, tie: '' }, { scoring: r.scoring!, tie: '' }) < 0,
      ).length;
    expect(scored.map((r) => r.rank)).toEqual(scored.map((r) => ahead(r) + 1));
    for (const r of scored)
      expect(r.tied, rowKey(r)).toBe(
        scored.some((o) => o !== r && labRowsTie({ scoring: o.scoring! }, { scoring: r.scoring! })),
      );
    expect(index.leaderboard.at(-1)!.submitted).toBe(false);
  });

  it('has a tie in the fixture: two entries equal on both keys share their rank', () => {
    const tied = scored.filter((r) => r.tied);
    expect(tied.length).toBeGreaterThanOrEqual(2);
    expect(new Set(tied.map((r) => r.rank)).size).toBeLessThan(tied.length);
  });

  it('says “Tied 2nd” on a tied entry, and shows the shared number in the rank column', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const rows = screen.getAllByTestId('lab-row');
    for (const r of index.leaderboard) {
      const el = rows.find((x) => x.dataset.lab === rowKey(r))!;
      const tag = within(el).queryByTestId('lab-tied');
      const rank = el.querySelector('[data-col="rank"]')!;
      if (r.tied) {
        expect(tag!.textContent).toBe(`Tied ${ordinal(r.rank!)}`);
        // The shared number with an equals sign, its words in its tooltip and its hidden text.
        expect(rank.textContent).toBe(`=${r.rank}Tied ${ordinal(r.rank!)}`);
        expect(rank.querySelector('[data-tip]')!.getAttribute('data-tip')).toBe(
          `Tied ${ordinal(r.rank!)}`,
        );
      } else {
        expect(tag).toBeNull();
        expect(rank.textContent).toBe(r.rank === null ? '' : String(r.rank));
      }
    }
    expect(rankText({ rank: 2, tied: true })).toBe('Tied 2nd');
    expect(rankText({ rank: 1, tied: false })).toBe('1st');
    expect(rankText({ rank: null, tied: false })).toBeNull();
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual([
      '1st',
      '2nd',
      '3rd',
      '4th',
      '11th',
      '12th',
      '13th',
      '21st',
      '22nd',
      '23rd',
      '101st',
      '111th',
    ]);
  });

  it('gives excursions as one figure, solo and race apart in its tooltip, as the summary has them', () => {
    render(<LabBoard index={index} source={stillSource} />);
    // The column head is a word or two; what it counts is its definition.
    const head = screen.getByText('Off track');
    expect(head.getAttribute('data-tip')).toMatch(/excursions over every solo run and race/);
    for (const r of scored) {
      const el = screen.getAllByTestId('lab-row').find((x) => x.dataset.lab === r.lab_id)!;
      const s = r.scoring!;
      expect(s.excursions).toBe(s.excursions_solo + s.excursions_race);
      const cell = within(el).getByTestId('lab-excursions');
      expect(cell.textContent).toBe(String(s.excursions));
      expect(cell.getAttribute('data-tip')).toBe(
        `${s.excursions_solo} solo, ${s.excursions_race} race`,
      );
    }
  });

  it('gives each median its count in its tooltip', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const ref = index.leaderboard.find((r) => r.kind === 'reference')!;
    expect(ref.scoring!.races_unequal_distance).toBeGreaterThan(0);
    const el = screen.getAllByTestId('lab-row').find((x) => x.dataset.kind === 'reference')!;
    const gap = within(el).getByTestId('lab-race-gap');
    expect(gap.textContent).toBe(signedPct(ref.scoring!.median_race_gap_pct));
    expect(gap.getAttribute('data-tip')).toBe(`n ${ref.gap_counts!.scoring.race}`);
  });

  it('draws the rows in that order, the reference row where it ranks and marked as no entry', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const rows = screen.getAllByTestId('lab-row');
    expect(rows.map((r) => r.dataset.lab)).toEqual(index.leaderboard.map(rowKey));
    expect(rows.map((r) => r.dataset.rank)).toEqual(
      index.leaderboard.map((r) => String(r.rank ?? '')),
    );
    const ref = rows.find((r) => r.dataset.kind === 'reference')!;
    expect(ref.textContent).toContain('Committed instinct');
    expect(ref.textContent).toContain('no entry');
    expect(ref.getAttribute('data-tip')).toMatch(/no entry, no rank/);
    expect(ref.dataset.rank).toBe('');
    // The row is the link: it opens its own record.
    expect(ref.tagName).toBe('A');
    expect(ref.getAttribute('href')).toBe(`#/lab/${REFERENCE_KEY}`);
    const top = scored[0]!;
    const first = rows.find((r) => r.dataset.lab === top.lab_id)!;
    const f = figuresOf(top, 'scoring')!;
    expect(within(first).getByTestId('lab-races').textContent).toBe(
      `${f.summary.races_finished}/${f.summary.races}`,
    );
    expect(within(first).getByTestId('lab-race-gap').textContent).toBe(
      signedPct(f.summary.median_race_gap_pct),
    );
    expect(within(first).getByTestId('entry').dataset.model).toBe(top.model);
    // No car, no code, no number on a row: the entry and its figures.
    expect(first.querySelector('canvas, .sc-row__car, .sc-row__code, .sc-row__num')).toBeNull();
    expect(first.getAttribute('data-tip')).toBe('Open dashboard');
    expect(screen.getByTestId('lab-demonstration').getAttribute('data-tip')).toMatch(/mock agent/);
  });

  it('opens with the race and the board and no paragraph', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const board = screen.getByTestId('lab-board');
    expect(within(board).getByTestId('first-race')).toBeTruthy();
    expect(board.querySelector('p, h1, h2')).toBeNull();
    // The opening sentences are still what the bundle says, for anything that quotes them.
    const [a] = openingText(index);
    expect(a).toMatch(/^Each agent, alone, guided the training of one driver network\./);
  });

  it('claims no shared budget when the labs had different ones, and counts what was submitted', () => {
    const unequal = { ...index, budgets_equal: false, budget_laps: null };
    expect(openingText(unequal).join(' ')).not.toMatch(/budget of/);
    expect(openingText(unequal)[0]).toMatch(/budgets of their own/);
    const all = { ...index, labs: { total: 4, submitted: 4 } };
    expect(openingText(all)[1]).toMatch(/^All four submitted a network\. Each submitted network/);
    const none = { ...index, labs: { total: 2, submitted: 0 } };
    expect(openingText(none)[1]).toBe('None of the two submitted a network.');
    const big = {
      ...index,
      scoring_set: {
        ...index.scoring_set,
        size: { designs: 12, tracks: 2, solo_runs: 24, races: 24 },
      },
    };
    expect(openingText(big)[1]).toMatch(
      /the same twelve cars on two tracks no agent saw: 24 solo runs and 24 races/,
    );
  });

  it('switches the figures to the public tracks and keeps the order', () => {
    render(<LabBoard index={index} source={stillSource} />);
    fireEvent.click(screen.getByTestId('lab-set-public'));
    expect(screen.getByTestId('lab-leaderboard').dataset.set).toBe('public');
    expect(screen.getByTestId('lab-set-public').getAttribute('aria-pressed')).toBe('true');
    const rows = screen.getAllByTestId('lab-row');
    expect(rows.map((r) => r.dataset.lab)).toEqual(index.leaderboard.map(rowKey));
    const top = scored[0]!;
    expect(
      within(rows.find((r) => r.dataset.lab === top.lab_id)!).getByTestId('lab-races').textContent,
    ).toBe(`${top.public!.races_finished}/${top.public!.races}`);
  });

  it('shows the not-submitted entry without figures, as it happened', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const row = screen.getAllByTestId('lab-row').find((r) => r.dataset.state === 'not_submitted')!;
    expect(row.dataset.lab).toBe(unsubmitted.lab_id);
    expect(within(row).getByTestId('lab-not-submitted').textContent).toMatch(/not submitted/);
    expect(row.getAttribute('data-tip')).toBe('Not submitted. Open dashboard');
    expect(within(row).queryByTestId('lab-races')).toBeNull();
    expect(row.querySelector('[data-col="races"]')!.textContent).toBe('Races finished None');
  });
});

describe('a dashboard', () => {
  it('without a submission says so, keeps its jobs, and has no figures by track', () => {
    const d = doc(unsubmitted.lab_id!);
    expect(d.lab!.closed_by).toBe('operator');
    render(<LabEntry row={unsubmitted} doc={d} index={index} />);
    // It leads with how the lab closed and what was refunded.
    const result = screen.getByTestId('lab-result');
    expect(screen.getByTestId('lab-dashboard').firstElementChild).toBe(result);
    const stopped = d.jobs.find((j) => j.job.state === 'stopped')!.job;
    expect(within(result).getByTestId('lab-no-submission').textContent).toBe(
      `Nothing was submitted. The operator closed the lab at ${clockUtc(d.lab!.closed_at)}, with ` +
        `job ${stopped.n} still running: it was stopped and its ${stopped.laps_charged} laps ` +
        `refunded. It had used ${d.lab!.budget.used.toLocaleString('en-US')} of its ` +
        `${d.lab!.budget.laps.toLocaleString('en-US')} training laps.`,
    );
    expect(result.textContent).toContain('Not submitted');
    expect(screen.queryByTestId('lab-watch')).toBeNull();
    expect(screen.getAllByTestId('lab-job')).toHaveLength(d.jobs.length);
    expect(screen.queryByTestId('lab-tracks')).toBeNull();
    const job = d.jobs.find((j) => j.job.state === 'stopped')!.job;
    const card = screen.getAllByTestId('lab-job').find((j) => j.dataset.job === job.job_id)!;
    expect(card.dataset.state).toBe('stopped');
    expect(card.textContent).toMatch(/Stopped/);
    expect(card.textContent).toMatch(/refunded/);
    expect(within(card).getByTestId('lab-job-error').textContent).toBe(job.error);
    // The budget counts only what stayed charged.
    expect(d.lab!.budget.used).toBe(
      d.jobs.filter((j) => !j.job.refunded).reduce((s, j) => s + j.job.laps_charged, 0),
    );
    expect(screen.getByTestId('lab-budget').textContent).toContain(
      `${d.lab!.budget.used.toLocaleString('en-US')} of ${d.lab!.budget.laps.toLocaleString('en-US')}`,
    );
  });

  it('scored, leads with the result: rank, finishes, the medians with their counts, the race', () => {
    const row = scored[0]!;
    const d = doc(row.lab_id!);
    render(<LabEntry row={row} doc={d} index={index} />);
    const dash = screen.getByTestId('lab-dashboard');
    // The result, then the track comparison, then the training history.
    expect(
      [...dash.children].map((c) => (c as HTMLElement).dataset.testid ?? c.tagName.toLowerCase()),
    ).toEqual(['lab-result', 'lab-tracks', 'lab-training', 'aside']);
    const s = row.scoring!;
    const ranked = index.leaderboard.filter((r) => r.rank !== null).length;
    expect(screen.getByTestId('lab-rank').textContent).toBe(
      `Rank${rankText(row)}of ${ranked} ranked`,
    );
    expect(screen.getByTestId('lab-result-races').textContent).toBe(
      `Races finished${s.races_finished} of ${s.races}on the scoring set`,
    );
    expect(screen.getByTestId('lab-result-race-gap').textContent).toBe(
      `Median race gap${signedPct(s.median_race_gap_pct)}n ${s.race_gap_count}`,
    );
    expect(screen.getByTestId('lab-result-excursions').textContent).toBe(
      `Excursions${s.excursions}${s.excursions_solo} solo + ${s.excursions_race} race`,
    );
    const race = d.replays.find((r) => r.set === 'scoring')!;
    expect(screen.getByTestId('lab-watch').getAttribute('href')).toBe(
      `#/lab/${row.lab_id}/race/${race.run_id}`,
    );
    expect(screen.getByTestId('lab-watch').textContent).toBe('Watch scored race');
    // The training history keeps each job's configuration folded until opened.
    for (const det of screen.getByTestId('lab-training').querySelectorAll('details'))
      expect(det.open).toBe(false);
  });

  it('of a tied entry says “Tied 2nd”, as the leaderboard does', () => {
    const row = scored.find((r) => r.tied)!;
    render(<LabEntry row={row} doc={doc(row.lab_id!)} index={index} />);
    expect(screen.getByTestId('lab-rank').textContent).toMatch(
      new RegExp(`^RankTied ${ordinal(row.rank!)}of \\d+ ranked$`),
    );
  });

  it('labels each track’s medians with their own counts, a difference of medians, and solo too', () => {
    const row = scored[0]!;
    const d = doc(row.lab_id!);
    render(<LabEntry row={row} doc={d} index={index} />);
    const tracks = screen.getByTestId('lab-tracks');
    expect(tracks.textContent).toMatch(/difference of medians, not a gap on matched runs/);
    expect(tracks.textContent).not.toMatch(/Against reference/);
    expect(tracks.textContent).not.toMatch(/races both finished/);
    const heads = within(screen.getByTestId('lab-track-table'))
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(heads.filter((h) => h === 'Differenceof medians')).toHaveLength(2);
    expect(heads).toEqual(expect.arrayContaining(['Races', 'Solo runs', 'Excursions']));
    // Both charts, race and solo.
    expect(screen.getAllByTestId('lab-gap-chart').map((c) => c.dataset.kind)).toEqual([
      'race',
      'solo',
    ]);
    const rows = screen.getAllByTestId('lab-track-row');
    d.tracks.forEach((t, i) => {
      const r = rows[i]!;
      expect(within(r).getByTestId('lab-track-race-gap').textContent).toBe(
        `${signedPct(t.network.median_race_gap_pct)}n ${t.network.race_gap_count}${t.network.races_unequal_distance ? `, ${t.network.races_unequal_distance} at unequal distance` : ''}`,
      );
      expect(within(r).getByTestId('lab-track-diff').textContent).toBe(
        signedPts(t.vs_reference?.race_gap_pts),
      );
      // Excursions, by the same definition as the leaderboard's: solo and race apart.
      expect(within(r).getByTestId('lab-track-exc-solo').textContent).toBe(
        String(t.network.excursions_solo),
      );
      expect(within(r).getByTestId('lab-track-exc-race').textContent).toBe(
        String(t.network.excursions_race),
      );
    });
  });

  it('draws each per-track dot as a median with its own count, and says when there is none', () => {
    const d = doc(scored[0]!.lab_id!);
    for (const kind of ['race', 'solo'] as const) {
      const rows = gapChartRows(d.tracks, kind, false);
      rows.forEach((r, i) => {
        const t = d.tracks[i]!;
        expect(r.dots.map((x) => x.who)).toEqual(['own', 'ref']);
        const pick = (s: typeof t.network) =>
          kind === 'race'
            ? { v: s.median_race_gap_pct, n: s.race_gap_count }
            : { v: s.median_solo_gap_pct, n: s.solo_gap_count };
        [t.network, t.reference!].forEach((s, j) => {
          const { v, n } = pick(s);
          expect(r.dots[j]!.label).toBe(v === null ? NO_FINISH : `${signedPct(v)} n ${n}`);
        });
      });
    }
    // The fixture has a network with no finish on a track whose reference row has one.
    const none = gapChartRows(doc(scored.find((r) => r.tied)!.lab_id!).tracks, 'race', false);
    expect(none.some((r) => r.dots[0]!.label === NO_FINISH && r.dots[1]!.v !== null)).toBe(true);
    // The reference row's own chart has its one dot.
    expect(
      gapChartRows(doc(REFERENCE_KEY).tracks, 'race', true).every((r) => r.dots.length === 1),
    ).toBe(true);
  });

  it('says a lapped race’s lap deficit where its gap would be', () => {
    const r = doc(scored[0]!.lab_id!).replays[0]!;
    const fin = (laps: number, pos: number) => ({
      ...r.network,
      status: 'finished' as const,
      laps_completed: laps,
      position: pos,
    });
    const lapped = {
      ...r,
      network: fin(4, 4),
      standard: { ...r.standard, status: 'finished' as const, laps_completed: 5 },
      gap_pct: null,
      lap_deficit: 1,
    };
    expect(keptRaceText(lapped)).toBe('P4, 1 lap down on the standard driver, no gap');
    expect(keptRaceText({ ...lapped, lap_deficit: 2 })).toBe(
      'P4, 2 laps down on the standard driver, no gap',
    );
    expect(keptRaceText({ ...lapped, network: fin(5, 2), lap_deficit: -1 })).toBe(
      'P2, the standard driver 1 lap down, no gap',
    );
    expect(keptRaceText({ ...lapped, lap_deficit: 0, gap_pct: 1.5 })).toBe(
      'P4, +1.50% to the standard driver',
    );
    expect(pairGapText(null, null)).toBeNull();
    // On the dashboard, the kept race's line says it.
    const d = doc(scored[0]!.lab_id!);
    render(<LabEntry row={scored[0]!} doc={{ ...d, replays: [lapped] }} index={index} />);
    expect(screen.getByTestId('lab-race-link').textContent).toContain(
      '1 lap down on the standard driver, no gap',
    );
    expect(screen.getByTestId('lab-result').textContent).toContain(
      'P4, 1 lap down on the standard driver, no gap',
    );
  });

  it('scored, has every track against the standard driver and the reference, and its kept races', () => {
    const row = scored[0]!;
    const d = doc(row.lab_id!);
    render(<LabEntry row={row} doc={d} index={index} />);
    const rows = screen.getAllByTestId('lab-track-row');
    expect(rows.map((r) => r.dataset.set)).toEqual(d.tracks.map((t) => t.set));
    expect(rows).toHaveLength(
      index.scoring_set.tracks.length + index.scoring_set.public_tracks.length,
    );
    expect(screen.getAllByTestId('lab-race-link')).toHaveLength(d.replays.length);
    expect(d.replays.length).toBeGreaterThan(0);
    expect(screen.getByTestId('lab-network-shape').textContent).toContain(
      `${row.network!.parameters.toLocaleString('en-US')} parameters`,
    );
    // Its configuration, in the record's own words, one line per setting.
    const config = screen.getAllByTestId('lab-job-config')[0]!;
    expect(
      within(config)
        .getAllByRole('term')
        .map((t) => t.textContent),
    ).toEqual(d.jobs[0]!.config_words.map((l) => configLine(l).k));
  });

  it('of the reference row: its network, its figures by track and its races, and no jobs', () => {
    const row = index.leaderboard.find((r) => r.kind === 'reference')!;
    const d = doc(REFERENCE_KEY);
    render(<LabEntry row={row} doc={d} index={index} />);
    expect(screen.queryByTestId('lab-job')).toBeNull();
    expect(screen.queryByTestId('lab-budget')).toBeNull();
    expect(screen.getByTestId('lab-network-shape').textContent).toContain(
      `${d.network!.parameters.toLocaleString('en-US')} parameters`,
    );
    expect(screen.getAllByTestId('lab-track-row')).toHaveLength(d.tracks.length);
    expect(screen.getAllByTestId('lab-race-link')).toHaveLength(d.replays.length);
  });
});

describe('the steps', () => {
  const row = scored.find((r) => r.model === 'claude-opus-5-5')!;
  const d = doc(row.lab_id!);
  const steps = d.agent!.steps;

  it('lists every step in order, as the record has them', () => {
    render(<LabSteps doc={d} lab={row.lab_id!} step={undefined} go={() => undefined} />);
    const rows = screen.getAllByTestId('lab-step');
    expect(rows.map((s) => Number(s.dataset.step))).toEqual(steps.map((s) => s.i));
    expect(rows.map((s) => s.dataset.kind)).toEqual(steps.map((s) => s.kind));
    expect(steps.filter((s) => s.kind === 'call').map((s) => s.tool)).toEqual(
      expect.arrayContaining(['join_lab', 'train', 'job_status', 'practice', 'submit']),
    );
    expect(screen.getByTestId('lab-steps-position').textContent).toContain(
      `${steps.filter((s) => s.kind === 'call').length} calls`,
    );
    expect(screen.getByText(/No transcript was imported/)).toBeTruthy();
  });

  it('says what each lab call returned in a line', () => {
    const line = (tool: string) => labResultLine(steps.find((s) => s.tool === tool)!);
    const train = steps.find((s) => s.tool === 'train')!.result as {
      job_id: string;
      laps_charged: number;
      budget: { left: number };
    };
    expect(line('train')).toBe(
      `Started ${train.job_id.replace('job_', 'job ')}, ${train.laps_charged} laps charged; ${train.budget.left.toLocaleString('en-US')} left`,
    );
    expect(line('submit')).toMatch(/^Submitted job [0-9a-f]+; the lab closed$/);
    expect(line('practice')).toMatch(/^(Solo|Race): network .*, standard driver .*$/);
    expect(line('job_status')).toMatch(/^Job [0-9a-f]+ (queued|running|done|failed|stopped)/);
    // A result kept as its summary says nothing in a line.
    const cut = { ...steps[0]!, result_cut: true } as ShowcaseAgentStep;
    expect(labResultLine(cut)).toBeNull();
  });

  it('moves to the previous and next step with Left and Right, as the showcase’s agent view', () => {
    const moves: number[] = [];
    const view = (step: number | undefined) => (
      <InteractionRoot>
        <LabSteps doc={d} lab={row.lab_id!} step={step} go={(s) => moves.push(s)} />
      </InteractionRoot>
    );
    const { rerender } = render(view(3));
    expect(screen.getByTestId('lab-step-next').getAttribute('aria-keyshortcuts')).toBe(
      'ArrowRight',
    );
    expect(screen.getByTestId('lab-step-prev').getAttribute('aria-keyshortcuts')).toBe('ArrowLeft');
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowRight' });
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
    });
    expect(moves).toEqual([4, 2]);
    // At the first step there is no previous one.
    rerender(view(1));
    act(() => {
      fireEvent.keyDown(window, { key: 'ArrowLeft' });
    });
    expect(moves).toEqual([4, 2]);
    expect(screen.getByTestId<HTMLButtonElement>('lab-step-prev').disabled).toBe(true);
  });
});

describe('the ghost of a scored race', () => {
  const row = scored[0]!;
  const race = doc(row.lab_id!).replays[0]!;
  const r = replay(race.file);
  const g = replay(race.ghost_file);
  const car = carIndex(r, race.car_id, 'race');
  const ghostCar = carIndex(g, race.ghost_car_id, 'ghost');
  const merged = withGhost(r, g, ghostCar);
  const ghost = merged.cars.length - 1;

  it('is the standard driver’s car of the same race, laid over it with no event of its own', () => {
    expect(merged.cars).toHaveLength(r.cars.length + 1);
    expect(merged.cars[ghost]!.name).toBe('Standard driver');
    expect(merged.frames[ghost]).toHaveLength(r.frame_count * r.channels.length);
    expect(merged.events).toBe(r.events);
    expect(merged.frames[ghost]!.slice(0, 12)).toEqual(g.frames[ghostCar]!.slice(0, 12));
    expect(r.seed).toBe(g.seed);
    expect(merged.cars[car]!.design).toEqual(merged.cars[ghost]!.design);
    // The network's race carries the trace the panel shows; the standard driver's has none.
    expect(r.instinct).toBeDefined();
    expect(g.instinct).toBeUndefined();
  });

  it('is never placed: the tower, the lap count and the leader leave it out', () => {
    const idx = buildReplayIndex(merged, undefined, ghost);
    const plain = buildReplayIndex(r);
    for (const t of [0, 10, 60, idx.duration / 2, idx.duration]) {
      const rows = computeTower(idx, t);
      expect(rows.map((x) => x.car)).not.toContain(ghost);
      expect(rows.map((x) => x.car)).toEqual(computeTower(plain, t).map((x) => x.car));
      expect(lapCounterAt(idx, t)).toEqual(lapCounterAt(plain, t));
      expect(leadSubjectAt(idx, t)).not.toBe(ghost);
    }
  });
});

describe('the distance to the ghost', () => {
  const row = index.leaderboard.find((r) => r.kind === 'reference')!;
  const race = doc(REFERENCE_KEY).replays[0]!;
  const r = replay(race.file);
  const g = replay(race.ghost_file);
  const car = carIndex(r, race.car_id, 'race');
  const merged = withGhost(r, g, carIndex(g, race.ghost_car_id, 'ghost'));
  const ghost = merged.cars.length - 1;

  it('is the standard driver’s recorded progress less the network’s, in metres, while both run', () => {
    expect(row.submitted).toBe(true);
    let seen = 0;
    for (let t = 5; t < 120; t += 5) {
      const a = interpolateCar(merged, car, t);
      const b = interpolateCar(merged, ghost, t);
      if ((a.flags | b.flags) & (FLAG.finished | FLAG.retired)) continue;
      const m = Math.round((b.progress_cm - a.progress_cm) / 100);
      const text = ghostGapText(merged, car, ghost, t);
      if (m === 0) expect(text).toBe('Level with the standard driver');
      else expect(text).toBe(`Standard driver ${Math.abs(m)} m ${m > 0 ? 'ahead' : 'behind'}`);
      seen++;
    }
    expect(seen).toBeGreaterThan(5);
  });

  it('says a car has finished or retired once it has, in place of a distance', () => {
    const end = (merged.frame_count - 1) * merged.dt_s;
    expect(ghostGapText(merged, car, ghost, end)).toMatch(
      /^The (network|standard driver) has (finished|retired)$/,
    );
    // A network that retired, in the fixture's scored race of the top entry.
    const top = doc(scored[0]!.lab_id!).replays[0]!;
    expect(top.network.status).not.toBe('finished');
    const tr = replay(top.file);
    const tg = replay(top.ghost_file);
    const m = withGhost(tr, tg, carIndex(tg, top.ghost_car_id, 'ghost'));
    expect(
      ghostGapText(
        m,
        carIndex(tr, top.car_id, 'race'),
        m.cars.length - 1,
        (m.frame_count - 1) * m.dt_s,
      ),
    ).toBe('The network has retired');
  });
});

describe('the demonstration flag', () => {
  const sourceOf = (ix: ShowcaseLab): LabSource => ({
    index: () => Promise.resolve(ix),
    entry: (row: ShowcaseLabRow) => Promise.resolve(doc(rowKey(row))),
    // A replay never arrives here: the race view waits, its masthead drawn.
    replay: () => new Promise<Replay>(() => undefined),
    peek: (key) =>
      key === 'lab-index' ? ix : key.startsWith('lab/') ? doc(key.slice(4)) : undefined,
  });
  const lab = scored[0]!.lab_id!;
  const hashes = [
    '#/',
    `#/lab/${lab}`,
    `#/lab/${lab}/steps`,
    '#/lab/reference',
    `#/lab/${lab}/race/${doc(lab).replays[0]!.run_id}?at=12`,
  ];

  it.each(hashes)('is said on %s', (hash) => {
    window.location.hash = hash;
    render(
      <InteractionRoot>
        <LabPage source={sourceOf(index)} />
      </InteractionRoot>,
    );
    expect(screen.getByTestId('lab-mast-demonstration').textContent).toBe('Scripted demonstration');
    // In the shell every view keeps (there is no masthead: no logo, no bar), so a direct link keeps it.
    expect(screen.getByTestId('lab-mast-demonstration').parentElement).toBe(
      screen.getByTestId('lab-page'),
    );
    expect(document.querySelector('header.lab-mast, .wordmark')).toBeNull();
  });

  it('is not there for a bundle the models played', () => {
    window.location.hash = `#/lab/${lab}`;
    render(
      <InteractionRoot>
        <LabPage source={sourceOf({ ...index, demonstration: false })} />
      </InteractionRoot>,
    );
    expect(screen.getByTestId('lab-page').dataset.state).toBe('ready');
    expect(screen.queryByTestId('lab-mast-demonstration')).toBeNull();
  });
});

describe('every view has a hash', () => {
  const lab = scored[0]!.lab_id!;
  const run = doc(lab).replays[0]!.run_id;
  const routes: LabRoute[] = [
    { view: 'board' },
    { view: 'entry', lab },
    { view: 'entry', lab: REFERENCE_KEY },
    { view: 'steps', lab },
    { view: 'steps', lab, step: 3 },
    { view: 'race', lab, run },
    { view: 'race', lab, run, at: 42.5 },
    { view: 'race', lab: REFERENCE_KEY, run: doc(REFERENCE_KEY).replays[0]!.run_id },
  ];
  it.each(routes.map((r) => [labPath(r), r] as const))('%s opens its view', (path, r) => {
    expect(parseLabHash(`#${path}`)).toEqual(r);
  });

  it('the first view is the leaderboard, and an unknown hash falls back to it', () => {
    expect(parseLabHash('')).toEqual({ view: 'board' });
    expect(parseLabHash('#/nothing/here')).toEqual({ view: 'board' });
    expect(parseLabHash('#/lab/x/race')).toEqual({ view: 'board' });
  });
});
