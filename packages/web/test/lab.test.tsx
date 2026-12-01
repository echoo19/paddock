// @vitest-environment jsdom
/**
 * The lab page (SPEC "The driver lab", The lab bundle) over fixtures/lab-1/, a bundle the real
 * pipeline wrote (scripts/fixture-lab.ts: `gt3 lab create`, the mock lab agent, `gt3-train`, scoring
 * on WASM, `gt3 lab export`): it is of the export's schema; the leaderboard's order and its
 * reference row; a lab that never submitted and a job that ended early, shown as they happened; the
 * ghost laid over a scored race and kept out of the running order; the steps and their keys; every
 * view's hash.
 */
import { resetEngagement } from '../src/interact/engaged';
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
import { boardLayout, figureTexts, LabBoard, widest } from '../src/driverlab/LabBoard';
import { LabEntry } from '../src/driverlab/LabEntry';
import { LabPage } from '../src/driverlab/LabPage';
import { LabRace } from '../src/driverlab/LabRace';
import { gapChartRows, NO_FINISH } from '../src/driverlab/charts';
import type { LabSource } from '../src/driverlab/data';
import { labResultLine, stepAt, StepsPlayer, stepTimes } from '../src/driverlab/LabSteps';
import { labPath, parseLabHash, type LabRoute } from '../src/driverlab/route';
import {
  clockUtc,
  configLine,
  designName,
  keptRaceText,
  openingText,
  ordinal,
  pairGapText,
  raceFigures,
  rankText,
  signedPct,
  signedPts,
  trackName,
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

  it('gives each median its count in its tooltip, and the lapped races apart', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const ref = index.leaderboard.find((r) => r.kind === 'reference')!;
    expect(ref.scoring!.races_unequal_distance).toBeGreaterThan(0);
    const el = screen.getAllByTestId('lab-row').find((x) => x.dataset.kind === 'reference')!;
    const gap = within(el).getByTestId('lab-race-gap');
    expect(gap.textContent).toBe(signedPct(ref.scoring!.median_race_gap_pct));
    expect(gap.getAttribute('data-tip')).toBe(
      `n ${ref.gap_counts!.scoring.race}, ${ref.scoring!.races_unequal_distance} lapped`,
    );
    const top = scored[0]!;
    const row = screen.getAllByTestId('lab-row').find((x) => x.dataset.lab === top.lab_id)!;
    expect(within(row).getByTestId('lab-race-gap').getAttribute('data-tip')).toBe(
      `n ${top.gap_counts!.scoring.race}${top.scoring!.races_unequal_distance ? `, ${top.scoring!.races_unequal_distance} lapped` : ''}`,
    );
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
    expect(ref.getAttribute('data-tip')).toBe(
      'Reference: the driver’s own network, no entry. Open dashboard',
    );
    expect(ref.dataset.rank).toBe('');
    // It reads as the reference without a sentence: the ring the charts draw it with, for a rank.
    expect(ref.querySelector('[data-col="rank"] .lab-ref-dot')).toBeTruthy();
    expect(ref.querySelector('[data-col="rank"]')!.textContent).toBe('');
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

  it('sizes each figure column to its widest figure, in the head and every row alike', () => {
    render(<LabBoard index={index} source={stillSource} />);
    const board = screen.getByTestId('lab-leaderboard');
    const rows = screen.getAllByTestId('lab-row');
    const texts = index.leaderboard.map((r) => figureTexts(r, 'scoring'));
    const heads = [...board.querySelectorAll<HTMLElement>('.db-head .db-cell')];
    const cols = ['rank', 'entry', 'races', 'gap', 'solo', 'exc'] as const;
    for (const col of ['races', 'gap', 'solo', 'exc'] as const) {
      const want = widest(texts.map((t) => t[col]));
      // The widest is one of the column's own figures, and no figure is longer.
      expect(texts.map((t) => t[col])).toContain(want);
      for (const t of texts) expect(t[col].length).toBeLessThanOrEqual(want.length);
      const head = heads[cols.indexOf(col)]!;
      expect(head.dataset.fit).toBe(want);
      expect(head.dataset.fitHead).toBe(head.textContent);
      for (const row of rows) {
        const cell = row.querySelector<HTMLElement>(`[data-col="${col}"]`)!;
        expect(cell.dataset.fit).toBe(want);
        expect(cell.dataset.fitHead).toBe(head.textContent);
      }
    }
    // Each row writes its figures as the sizer counts them.
    for (const [i, r] of index.leaderboard.entries()) {
      const row = rows.find((x) => x.dataset.lab === rowKey(r))!;
      if (figuresOf(r, 'scoring'))
        expect(within(row).getByTestId('lab-races').textContent).toBe(texts[i]!.races);
      else expect(row.querySelector('[data-col="races"]')!.textContent).toContain('None');
    }
    // The rank's column holds its widest rank; the entry's takes the rest of the row.
    const ranks = index.leaderboard.map((r) =>
      r.rank === null ? '' : `${r.tied ? '=' : ''}${r.rank}`,
    );
    expect(heads[0]!.dataset.fit).toBe(widest(ranks));
    expect(heads[1]!.dataset.fit).toBeUndefined();
    expect(widest(['30/30', '9/30', 'None'])).toBe('30/30');
    expect(widest(['+0.37%', '−0.04%', '+12.50%'])).toBe('+12.50%');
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

  it('holds the race and the board only: the scoring set’s figures, no switch, no words', () => {
    render(<LabBoard index={index} source={stillSource} />);
    // The public tracks' figures are on each entry's dashboard, not on the first screen.
    expect(screen.queryByTestId('lab-set-public')).toBeNull();
    expect(screen.queryByTestId('lab-set-scoring')).toBeNull();
    expect(screen.getByTestId('lab-leaderboard').dataset.set).toBe('scoring');
    const rows = screen.getAllByTestId('lab-row');
    expect(rows.map((r) => r.dataset.lab)).toEqual(index.leaderboard.map(rowKey));
    const top = scored[0]!;
    expect(
      within(rows.find((r) => r.dataset.lab === top.lab_id)!).getByTestId('lab-races').textContent,
    ).toBe(`${top.scoring!.races_finished}/${top.scoring!.races}`);
    // A demonstration says so by a glyph in the board's corner, its sentence in its tooltip.
    const demo = screen.getByTestId('lab-demonstration');
    expect(demo.getAttribute('role')).toBe('img');
    expect(demo.textContent).toBe('');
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
  const ranked = index.leaderboard.filter((r) => r.rank !== null).length;
  const dash = (row: ShowcaseLabRow, d: ShowcaseLabEntry = doc(rowKey(row))) =>
    render(
      <InteractionRoot>
        <LabEntry row={row} doc={d} index={index} source={stillSource} />
      </InteractionRoot>,
    );
  /** A chart's table view (the plots measure their box, which jsdom has not). */
  const table = (frame: HTMLElement) =>
    [...within(frame).getByTestId('chart-table').querySelectorAll('tr')].map((tr) =>
      [...tr.children].map((c) => c.textContent),
    );

  it('has a back button and the Steps control as its only chrome, and no paragraph', () => {
    const row = scored[0]!;
    dash(row);
    expect(screen.getByTestId('lab-back').getAttribute('href')).toBe('#/');
    expect(screen.getByTestId('lab-tab-steps').getAttribute('href')).toBe(
      `#/lab/${row.lab_id}/steps`,
    );
    expect(screen.getByTestId('lab-tab-steps').textContent).toBe(
      `Steps${doc(row.lab_id!).agent!.steps.length}`,
    );
    expect(document.querySelector('.lab-dash p, .lab-dash h1, .lab-dash h2, nav')).toBeNull();
    expect(document.querySelector('.ds p, .ds nav, .ds h1')).toBeNull();
  });

  it('leads with its scored race, then the KPI tiles, then the charts', () => {
    const row = scored[0]!;
    const d = doc(row.lab_id!);
    dash(row, d);
    const top = screen.getByTestId('lab-dashboard').firstElementChild!;
    expect([...top.children].map((c) => (c as HTMLElement).dataset.testid)).toEqual([
      'lab-result',
      'lab-kpis',
    ]);
    // The race the dashboard plays is the scoring set's kept race, and it opens full size.
    const race = d.replays.find((r) => r.set === 'scoring')!;
    expect(within(screen.getByTestId('lab-result')).getByTestId('lab-hero').dataset.run).toBe(
      race.run_id,
    );
    expect(screen.getByTestId('lab-watch').getAttribute('href')).toBe(
      `#/lab/${row.lab_id}/race/${race.run_id}`,
    );
    expect(screen.getByTestId('lab-hero-race').textContent).toBe(
      `${trackName(index, race.track_id)}${designName(race.design_id)}`,
    );
    expect(screen.getByTestId('lab-rank').textContent).toBe(`${rankText(row)}of ${ranked}`);
    // The charts: the gap by track, race and solo; the training record; the budget; the network;
    // the jobs.
    expect(
      [...screen.getByTestId('lab-charts').children].map((c) => (c as HTMLElement).dataset.testid),
    ).toEqual([
      'lab-tracks-race',
      'lab-tracks-solo',
      'lab-training',
      'lab-budget-cell',
      'lab-network-cell',
      'lab-jobs',
    ]);
  });

  it('gives the scoring set’s figures as tiles, each median with its count', () => {
    const row = index.leaderboard.find((r) => r.kind === 'reference')!;
    dash(row);
    const s = row.scoring!;
    const tile = (id: string) => screen.getByTestId(id);
    expect(tile('lab-kpi-races').textContent).toBe(`Finished${s.races_finished}of ${s.races}races`);
    // A lapped race has no time gap: its count is said apart.
    expect(s.races_unequal_distance).toBeGreaterThan(0);
    expect(tile('lab-kpi-race-gap').textContent).toBe(
      `Race gap${signedPct(s.median_race_gap_pct)}n ${s.race_gap_count}, ${s.races_unequal_distance} lapped`,
    );
    expect(tile('lab-kpi-solo-gap').textContent).toBe(
      `Solo gap${signedPct(s.median_solo_gap_pct)}n ${s.solo_gap_count}`,
    );
    expect(tile('lab-kpi-network').textContent).toContain(
      row.network!.parameters.toLocaleString('en-US'),
    );
    // Every definition is in its label's tooltip, not on the page.
    const def = tile('lab-kpi-race-gap').querySelector('[data-tip]')!.getAttribute('data-tip');
    expect(def).toMatch(/lapped in has no time gap and is counted apart/);
    // A missing median is no number: "None", with its count of nought.
    const none = scored.find((r) => r.scoring!.median_race_gap_pct === null)!;
    cleanup();
    dash(none);
    expect(screen.getByTestId('lab-kpi-race-gap').textContent).toBe('Race gapNonen 0');
  });

  it('of a tied entry says “Tied 2nd”, as the leaderboard does', () => {
    const row = scored.find((r) => r.tied)!;
    dash(row);
    expect(screen.getByTestId('lab-rank').textContent).toBe(
      `Tied ${ordinal(row.rank!)}of ${ranked}`,
    );
  });

  it('charts each track’s medians against the committed instinct’s, as a difference of medians', () => {
    const row = scored[0]!;
    const d = doc(row.lab_id!);
    dash(row, d);
    const charts = screen.getAllByTestId('lab-gap-chart');
    expect(charts).toHaveLength(2);
    // The definition says the two are each over their own finishes.
    expect(charts[0]!.querySelector('.dc-title [data-tip]')!.getAttribute('data-tip')).toMatch(
      /difference of medians/,
    );
    const [head, ...rows] = table(charts[0]!);
    expect(head).toEqual([
      'Track',
      'Network',
      'n',
      'Committed instinct',
      'n',
      'Difference of medians',
    ]);
    expect(rows).toHaveLength(d.tracks.length);
    d.tracks.forEach((t, i) => {
      expect(rows[i]).toEqual([
        // A scoring track by its place in the set ("Track 1"), never its generated seed name.
        `${trackName(index, t.track_id)}${t.set === 'public' ? ' (public)' : ''}`,
        t.network.median_race_gap_pct === null ? 'None' : signedPct(t.network.median_race_gap_pct),
        String(t.network.race_gap_count),
        t.reference!.median_race_gap_pct === null
          ? 'None'
          : signedPct(t.reference!.median_race_gap_pct),
        String(t.reference!.race_gap_count),
        signedPts(t.vs_reference?.race_gap_pts),
      ]);
    });
    // The solo chart is the same, of the solo runs.
    expect(
      table(charts[1]!)
        .slice(1)
        .map((r) => r[1]),
    ).toEqual(
      d.tracks.map((t) =>
        t.network.median_solo_gap_pct === null ? 'None' : signedPct(t.network.median_solo_gap_pct),
      ),
    );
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
            ? { v: s.median_race_gap_pct, n: s.race_gap_count, l: s.races_unequal_distance }
            : { v: s.median_solo_gap_pct, n: s.solo_gap_count, l: 0 };
        [t.network, t.reference!].forEach((s, j) => {
          const { v, n, l } = pick(s);
          expect(r.dots[j]!.label).toBe(v === null ? NO_FINISH : `${signedPct(v)} n ${n}`);
          expect(r.dots[j]!.lapped).toBe(l);
        });
        expect(r.diff).toBe(
          (kind === 'race' ? t.vs_reference?.race_gap_pts : t.vs_reference?.solo_gap_pts) ?? null,
        );
      });
    }
    // The fixture has a network with no finish on a track whose reference row has one.
    const none = gapChartRows(doc(scored.find((r) => r.tied)!.lab_id!).tracks, 'race', false);
    expect(none.some((r) => r.dots[0]!.label === NO_FINISH && r.dots[1]!.v !== null)).toBe(true);
    // The reference row's own chart has its one dot, and no difference.
    const own = gapChartRows(doc(REFERENCE_KEY).tracks, 'race', true);
    expect(own.every((r) => r.dots.length === 1 && r.diff === null)).toBe(true);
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
      standard: { ...r.standard, status: 'finished' as const, laps_completed: 5, position: 2 },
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
    expect(raceFigures(lapped)).toEqual({ network: 'P4', standard: 'P2', gap: '1 lap down' });
    expect(raceFigures({ ...lapped, lap_deficit: -2 }).gap).toBe('2 laps up');
    expect(raceFigures({ ...lapped, lap_deficit: 0, gap_pct: 1.5 }).gap).toBe('+1.50%');
    expect(raceFigures(r).network).toBe(`Retired, lap ${r.network.laps_completed + 1}`);
    // The race's own view says it as its final result.
    render(
      <InteractionRoot>
        <LabRace index={index} row={scored[0]!} race={lapped} source={stillSource} at={undefined} />
      </InteractionRoot>,
    );
    expect(screen.getByTestId('lab-race-outcome').textContent).toBe(
      'Final resultNetworkP4Standard driverP2Gap1 lap down',
    );
  });

  it('lists its jobs in order, the picked one opening its configuration in the record’s words', () => {
    const row = scored.find((r) => r.jobs > 1)!;
    const d = doc(row.lab_id!);
    dash(row, d);
    const jobs = screen.getAllByTestId('lab-job');
    expect(jobs.map((j) => j.dataset.job)).toEqual(d.jobs.map((j) => j.job.job_id));
    // The submitted job is open first, its configuration one line a setting.
    const sub = d.lab!.submission!.job_id;
    const open = () => within(screen.getByTestId('lab-jobs')).getByTestId('lab-job-config');
    expect(open().closest('[data-testid="lab-job"]')!.getAttribute('data-job')).toBe(sub);
    const words = d.jobs.find((j) => j.job.job_id === sub)!.config_words;
    expect(
      within(open())
        .getAllByRole('term')
        .map((t) => t.textContent),
    ).toEqual(words.map((l) => configLine(l).k));
    // Another, picked.
    const other = d.jobs.find((j) => j.job.job_id !== sub)!;
    fireEvent.click(
      within(jobs.find((j) => j.dataset.job === other.job.job_id)!).getByRole('button'),
    );
    expect(open().closest('[data-testid="lab-job"]')!.getAttribute('data-job')).toBe(
      other.job.job_id,
    );
    // The budget as parts of what was used, and the training record of every job with a line.
    const budget = table(screen.getByTestId('lab-budget'));
    expect(budget.at(-1)).toEqual([
      'Used',
      `${d.lab!.budget.used.toLocaleString('en-US')} of ${d.lab!.budget.laps.toLocaleString('en-US')}`,
    ]);
    expect(budget.slice(1, -1).map((r) => r[0])).toEqual(
      d.jobs.map((j) => `Job ${j.job.n}${j.job.refunded ? ', refunded' : ''}`),
    );
    const record = screen.getByTestId('lab-loss-chart');
    expect(record.querySelector('[data-tip]')!.getAttribute('data-tip')).toMatch(
      /the record of the training, not a score/,
    );
    // The submitted job is named so in the chart's labels, its line in the entry's colour.
    expect(table(record)[0]).toEqual([
      'x',
      ...d.jobs.map((j) => `Job ${j.job.n}${j.job.job_id === sub ? ', submitted' : ''}`),
    ]);
  });

  it('without a submission leads with how it closed, and has no figures by track', () => {
    const d = doc(unsubmitted.lab_id!);
    expect(d.lab!.closed_by).toBe('operator');
    dash(unsubmitted, d);
    const top = screen.getByTestId('lab-dashboard').firstElementChild!;
    expect(top.firstElementChild).toBe(screen.getByTestId('lab-result'));
    expect(within(screen.getByTestId('lab-result')).getByTestId('lab-session')).toBeTruthy();
    const stopped = d.jobs.find((j) => j.job.state === 'stopped')!.job;
    expect(screen.getByTestId('lab-no-submission').textContent).toBe(
      `ClosedBy the operator${clockUtc(d.lab!.closed_at)}StoppedJob ${stopped.n}Refunded${stopped.laps_charged} laps`,
    );
    expect(screen.getByTestId('lab-rank').textContent).toBe('Not submitted');
    expect(screen.queryByTestId('lab-watch')).toBeNull();
    expect(screen.queryByTestId('lab-gap-chart')).toBeNull();
    expect(screen.queryByTestId('lab-network-cell')).toBeNull();
    // Its jobs as they happened: the stopped one, muted, with its error once picked.
    const card = screen.getAllByTestId('lab-job').find((j) => j.dataset.job === stopped.job_id)!;
    expect(card.dataset.state).toBe('stopped');
    expect(card.className).toMatch(/da-item--muted/);
    fireEvent.click(within(card).getByRole('button'));
    expect(screen.getByTestId('lab-job-error').textContent).toBe(stopped.error);
    // The budget counts only what stayed charged.
    expect(d.lab!.budget.used).toBe(
      d.jobs.filter((j) => !j.job.refunded).reduce((s, j) => s + j.job.laps_charged, 0),
    );
    expect(screen.getByTestId('lab-kpi-budget').textContent).toBe(
      `Budget${d.lab!.budget.used}of ${d.lab!.budget.laps.toLocaleString('en-US')}laps`,
    );
    expect(screen.getByTestId('lab-kpi-jobs').textContent).toBe(
      `Jobs${d.jobs.length}1 ended early`,
    );
  });

  it('of the reference row: its race, its figures by track and its network, and no jobs', () => {
    const row = index.leaderboard.find((r) => r.kind === 'reference')!;
    const d = doc(REFERENCE_KEY);
    dash(row, d);
    expect(screen.getByTestId('lab-entry-title').textContent).toBe('Committed instinctReference');
    expect(screen.getByTestId('lab-hero').dataset.run).toBe(d.replays[0]!.run_id);
    expect(screen.queryByTestId('lab-job')).toBeNull();
    expect(screen.queryByTestId('lab-budget')).toBeNull();
    expect(screen.queryByTestId('lab-tab-steps')).toBeNull();
    expect(screen.getByTestId('lab-kpi-budget').textContent).toBe(
      `Training${row.budget_used!.toLocaleString('en-US')}laps`,
    );
    expect(table(screen.getByTestId('lab-network'))).toEqual([
      ['Layer', 'Units'],
      ...d.layers.map((l, i) => [
        l.kind === 'input'
          ? 'Inputs'
          : l.kind === 'output'
            ? 'Outputs'
            : `Hidden ${d.layers.slice(0, i + 1).filter((x) => x.kind === 'hidden').length}`,
        String(l.units),
      ]),
    ]);
    // Its own medians, with nothing beside them to subtract.
    const [head, ...rows] = table(screen.getAllByTestId('lab-gap-chart')[0]!);
    expect(head).toEqual(['Track', 'Committed instinct', 'n']);
    expect(rows).toHaveLength(d.tracks.length);
  });
});

describe('the board and the race share the stage', () => {
  it('beside each other on the inline and phone stages, stacked where the stage has room', () => {
    const n = index.leaderboard.length;
    expect(boardLayout(736, 460, n)).toBe('split');
    expect(boardLayout(327, 204, n)).toBe('split');
    expect(boardLayout(1600, 1000, n)).toBe('stack');
    expect(boardLayout(1280, 800, n)).toBe('stack');
    expect(boardLayout(1440, 900, n)).toBe('stack');
    // Many rows fill a tall stage beside the race; a portrait screen is the page's own layout.
    expect(boardLayout(1600, 1000, 14)).toBe('split');
    expect(boardLayout(800, 1200, n)).toBe('split');
  });
});

describe('the steps', () => {
  const row = scored.find((r) => r.model === 'claude-opus-5-5')!;
  const d = doc(row.lab_id!);
  const steps = d.agent!.steps;
  const player = (step: number | undefined, on: { step?: number[]; closed?: number[] } = {}) => (
    <InteractionRoot>
      <StepsPlayer
        doc={d}
        lab={d.lab!}
        title="Opus 5.5"
        tone="var(--entry-2)"
        step={step}
        onStep={(n) => on.step?.push(n)}
        onClose={() => on.closed?.push(1)}
      />
    </InteractionRoot>
  );

  it('lists every step in order, as the record has them, beside the session’s timeline', () => {
    render(player(undefined));
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-label')).toBe('Opus 5.5');
    expect(within(dialog).getByTestId('lab-session')).toBeTruthy();
    const rows = within(dialog).getAllByTestId('lab-step');
    expect(rows.map((s) => Number(s.dataset.step))).toEqual(steps.map((s) => s.i));
    expect(rows.map((s) => s.dataset.kind)).toEqual(steps.map((s) => s.kind));
    // Each call names its tool; its line says what it returned.
    steps.forEach((s, i) => {
      if (s.kind === 'call') expect(rows[i]!.textContent).toContain(s.tool!);
    });
    expect(steps.filter((s) => s.kind === 'call').map((s) => s.tool)).toEqual(
      expect.arrayContaining(['join_lab', 'train', 'job_status', 'practice', 'submit']),
    );
    // No transcript was imported: the player says the steps are the server's log.
    expect(d.agent!.transcript).toBeNull();
    expect(dialog.textContent).toContain(`${steps.length} steps, server log`);
  });

  it('puts each step at its moment of the session, each after the one before', () => {
    const times = stepTimes(d.lab!, steps);
    expect(times).toHaveLength(steps.length);
    expect(times[0]).toBeCloseTo(0, 3);
    for (let i = 1; i < times.length; i++) expect(times[i]!).toBeGreaterThan(times[i - 1]!);
    expect(stepAt(times, -1)).toBe(-1);
    expect(stepAt(times, times[3]!)).toBe(3);
    expect(stepAt(times, 1e9)).toBe(times.length - 1);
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

  it('opens at the step its hash names, paused, and moves with Left and Right', () => {
    const on = { step: [] as number[], closed: [] as number[] };
    // As a page just loaded: no press or key yet (the earlier tests pressed).
    resetEngagement();
    render(player(3, on));
    const current = () =>
      document.querySelector<HTMLElement>('[data-testid="lab-step"][data-current="true"]')!;
    expect(current().dataset.step).toBe('3');
    expect(screen.getByTestId('lab-step-card').dataset.step).toBe('3');
    expect(screen.getByTestId('player-toggle').dataset.state).toBe('paused');
    // Opened from its address with no press or key in the page yet (an embed that loaded by
    // itself), it does not take the focus; its keys still answer inside it.
    const close = screen.getByTestId('player-close');
    expect(document.activeElement).toBe(document.body);
    act(() => {
      fireEvent.keyDown(close, { key: 'ArrowRight' });
    });
    expect(current().dataset.step).toBe('4');
    act(() => {
      fireEvent.keyDown(close, { key: 'ArrowLeft' });
    });
    act(() => {
      fireEvent.keyDown(close, { key: 'ArrowLeft' });
    });
    expect(current().dataset.step).toBe('2');
    expect(on.step).toEqual([4, 3, 2]);
    // A step picked from the list is the current one.
    fireEvent.click(within(document.querySelector('[data-step="5"]')!).getByRole('button'));
    expect(current().dataset.step).toBe('5');
    expect(on.step.at(-1)).toBe(5);
    // Escape closes it.
    act(() => {
      fireEvent.keyDown(close, { key: 'Escape' });
    });
    expect(on.closed).toEqual([1]);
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
