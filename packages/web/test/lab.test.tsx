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
import { compareLabRows, validate, type Replay, type ShowcaseAgentStep } from '@gt3/shared';
import {
  carIndex,
  figuresOf,
  narrowLabEntry,
  narrowLabIndex,
  REFERENCE_KEY,
  rowKey,
  withGhost,
  type ShowcaseLabEntry,
} from '../src/driverlab/data';
import { LabBoard } from '../src/driverlab/LabBoard';
import { LabEntry } from '../src/driverlab/LabEntry';
import { labResultLine, LabSteps } from '../src/driverlab/LabSteps';
import { labPath, parseLabHash, type LabRoute } from '../src/driverlab/route';
import { configLine, signedPct } from '../src/driverlab/text';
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
    expect(scored.map((r) => r.rank)).toEqual(scored.map((_, i) => i + 1));
    expect(index.leaderboard.at(-1)!.submitted).toBe(false);
  });

  it('draws the rows in that order, the reference row where it ranks and marked as no entry', () => {
    render(<LabBoard index={index} />);
    const rows = screen.getAllByTestId('lab-row');
    expect(rows.map((r) => r.dataset.lab)).toEqual(index.leaderboard.map(rowKey));
    expect(rows.map((r) => r.dataset.rank)).toEqual(
      index.leaderboard.map((r) => String(r.rank ?? '')),
    );
    const ref = rows.find((r) => r.dataset.kind === 'reference')!;
    expect(ref.textContent).toContain('The committed instinct');
    expect(ref.textContent).toContain('No entry');
    expect(ref.dataset.rank).toBe('');
    // It opens its own record: its network, its figures by track and its races.
    expect(within(ref).getByRole('link').getAttribute('href')).toBe(`#/lab/${REFERENCE_KEY}`);
    const top = scored[0]!;
    const first = rows.find((r) => r.dataset.lab === top.lab_id)!;
    const f = figuresOf(top, 'scoring')!;
    expect(within(first).getByTestId('lab-races').textContent).toBe(
      `${f.summary.races_finished} of ${f.summary.races}`,
    );
    expect(within(first).getByTestId('lab-race-gap').textContent).toBe(
      `${signedPct(f.summary.median_race_gap_pct)}n ${top.gap_counts!.scoring.race}`,
    );
    expect(within(first).getByTestId('entry').dataset.model).toBe(top.model);
    expect(screen.getByTestId('lab-demonstration').textContent).toMatch(/mock agent/);
  });

  it('switches the figures to the public tracks and keeps the order', () => {
    render(<LabBoard index={index} />);
    fireEvent.click(screen.getByTestId('lab-set-public'));
    expect(screen.getByTestId('lab-leaderboard').dataset.set).toBe('public');
    const rows = screen.getAllByTestId('lab-row');
    expect(rows.map((r) => r.dataset.lab)).toEqual(index.leaderboard.map(rowKey));
    const top = scored[0]!;
    expect(
      within(rows.find((r) => r.dataset.lab === top.lab_id)!).getByTestId('lab-races').textContent,
    ).toBe(`${top.public!.races_finished} of ${top.public!.races}`);
  });

  it('shows the not-submitted entry without figures, as it happened', () => {
    render(<LabBoard index={index} />);
    const row = screen.getAllByTestId('lab-row').find((r) => r.dataset.state === 'not_submitted')!;
    expect(row.dataset.lab).toBe(unsubmitted.lab_id);
    expect(within(row).getByTestId('lab-not-submitted').textContent).toMatch(/Not submitted/);
    expect(within(row).queryByTestId('lab-races')).toBeNull();
    expect(row.textContent).toContain('None submitted');
  });
});

describe('a dashboard', () => {
  it('without a submission says so, keeps its jobs, and has no figures by track', () => {
    const d = doc(unsubmitted.lab_id!);
    expect(d.lab!.closed_by).toBe('operator');
    render(<LabEntry row={unsubmitted} doc={d} index={index} />);
    expect(screen.getByTestId('lab-no-submission').textContent).toMatch(
      /Nothing was submitted.*operator.*stopped and refunded/,
    );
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
