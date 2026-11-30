// @vitest-environment jsdom
/**
 * The lab page (SPEC "The driver lab", The lab bundle) over the stand-in bundle in
 * fixtures/lab-1/: the leaderboard's order and its reference row; a lab that never submitted and a
 * job that failed, shown as they happened; the ghost laid over a scored race and kept out of the
 * running order; every view's hash.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Replay } from '@gt3/shared';
import { narrowLabDoc, narrowLabIndex, withGhost } from '../src/driverlab/data';
import { LabBoard } from '../src/driverlab/LabBoard';
import { LabEntry } from '../src/driverlab/LabEntry';
import { labResultLine, LabSteps } from '../src/driverlab/LabSteps';
import { labPath, parseLabHash, type LabRoute } from '../src/driverlab/route';
import { configLines, signedPct } from '../src/driverlab/text';
import type { LabDoc, LabIndex } from '../src/driverlab/types';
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
function data(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(join(dir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}
const index: LabIndex = narrowLabIndex(data('index.js'));
const doc = (id: string): LabDoc => narrowLabDoc(data(`lab-${id}.js`), id);
const replay = (run: string) => data(`replay-${run}.js`) as Replay;

describe('the stand-in bundle', () => {
  it('holds every file its index and documents name, and nothing else', () => {
    const named = new Set(['index.js']);
    for (const r of index.rows) if (r.document) named.add(r.document.replace(/^data\//, ''));
    for (const r of index.rows) {
      if (!r.lab_id) continue;
      for (const race of doc(r.lab_id).score?.races ?? []) {
        named.add(race.file.replace(/^data\//, ''));
        named.add(race.ghost.file.replace(/^data\//, ''));
      }
    }
    expect(new Set(readdirSync(dir))).toEqual(named);
  });

  it('has four entries, one not submitted, one with a failed job, and the reference row', () => {
    expect(index.rows).toHaveLength(4);
    expect(index.rows.filter((r) => r.state === 'not_submitted')).toHaveLength(1);
    expect(
      index.rows.some((r) => r.lab_id && doc(r.lab_id).jobs.some((j) => j.state === 'failed')),
    ).toBe(true);
    expect(index.reference).toMatchObject({
      kind: 'reference',
      lab_id: null,
      rank: null,
      state: 'scored',
    });
  });
});

describe('the leaderboard', () => {
  it('ranks by races finished on the scoring set, then by the median race gap; the not submitted last', () => {
    const scored = index.rows.filter((r) => r.state === 'scored');
    for (let i = 1; i < scored.length; i++) {
      const a = scored[i - 1]!.scoring!;
      const b = scored[i]!.scoring!;
      const before =
        a.races.finished > b.races.finished ||
        (a.races.finished === b.races.finished && a.race_gap.median_pct! <= b.race_gap.median_pct!);
      expect(before, `${scored[i - 1]!.lab_id} before ${scored[i]!.lab_id}`).toBe(true);
    }
    expect(scored.map((r) => r.rank)).toEqual(scored.map((_, i) => i + 1));
    expect(index.rows.at(-1)!.state).toBe('not_submitted');
  });

  it('draws the rows in that order, the reference row last and marked as no entry', () => {
    render(<LabBoard index={index} />);
    const rows = screen.getAllByTestId('lab-row');
    expect(rows.map((r) => r.dataset.lab)).toEqual([
      ...index.rows.map((r) => r.lab_id),
      'reference',
    ]);
    expect(rows.map((r) => r.dataset.rank)).toEqual([
      ...index.rows.map((r) => String(r.rank ?? '')),
      '',
    ]);
    const ref = rows.at(-1)!;
    expect(ref.dataset.kind).toBe('reference');
    expect(ref.textContent).toContain('The committed instinct');
    expect(ref.textContent).toContain('No entry');
    // The reference row opens nothing: it has no record.
    expect(within(ref).queryByRole('link')).toBeNull();
    const first = rows[0]!;
    const top = index.rows[0]!;
    expect(within(first).getByTestId('lab-races').textContent).toBe(
      `${top.scoring!.races.finished} of ${top.scoring!.races.n}`,
    );
    expect(within(first).getByTestId('lab-race-gap').textContent).toContain(
      signedPct(top.scoring!.race_gap.median_pct),
    );
    expect(within(first).getByTestId('lab-race-gap').textContent).toContain(
      `n ${top.scoring!.race_gap.n}`,
    );
    expect(within(first).getByTestId('entry').dataset.model).toBe(top.model);
  });

  it('shows the not-submitted entry without figures, as it happened', () => {
    render(<LabBoard index={index} />);
    const row = screen.getAllByTestId('lab-row').find((r) => r.dataset.state === 'not_submitted')!;
    expect(within(row).getByTestId('lab-not-submitted').textContent).toMatch(/Not submitted/);
    expect(within(row).queryByTestId('lab-races')).toBeNull();
    expect(row.textContent).toContain('None submitted');
  });
});

describe('an entry', () => {
  const byState = (s: 'scored' | 'not_submitted') => index.rows.find((r) => r.state === s)!;

  it('without a submission says so, keeps its jobs, and has no figures by track', () => {
    const row = byState('not_submitted');
    const d = doc(row.lab_id!);
    expect(d.submission).toBeNull();
    expect(d.closed_by).toBe('deadline');
    render(<LabEntry row={row} doc={d} index={index} />);
    expect(screen.getByTestId('lab-no-submission').textContent).toMatch(/Nothing was submitted/);
    expect(screen.getAllByTestId('lab-job')).toHaveLength(d.jobs.length);
    expect(screen.queryByTestId('lab-tracks')).toBeNull();
    // A job stopped by the deadline is shown stopped and refunded, with its record.
    const stopped = screen.getAllByTestId('lab-job').find((j) => j.dataset.state === 'stopped')!;
    expect(stopped.textContent).toMatch(/refunded/);
    expect(within(stopped).getByTestId('lab-job-error').textContent).toMatch(/deadline/);
  });

  it('with a failed job shows it failed, refunded and its error, and counts only charged laps', () => {
    const row = index.rows.find(
      (r) => r.lab_id && doc(r.lab_id).jobs.some((j) => j.state === 'failed'),
    )!;
    const d = doc(row.lab_id!);
    const failed = d.jobs.find((j) => j.state === 'failed')!;
    expect(failed.refunded).toBe(true);
    expect(d.laps_used).toBe(
      d.jobs.filter((j) => !j.refunded).reduce((s, j) => s + j.laps_charged, 0),
    );
    render(<LabEntry row={row} doc={d} index={index} />);
    const card = screen.getAllByTestId('lab-job').find((j) => j.dataset.job === failed.job_id)!;
    expect(card.textContent).toContain('Failed');
    expect(within(card).getByTestId('lab-job-error').textContent).toContain(failed.error!.message);
    expect(screen.getByTestId('lab-budget').textContent).toContain(
      `${d.laps_used.toLocaleString('en-US')}`,
    );
    expect(card.textContent).toContain('refunded');
  });

  it('scored, has every track against the standard driver and the reference, and its kept races', () => {
    const row = byState('scored');
    const d = doc(row.lab_id!);
    render(<LabEntry row={row} doc={d} index={index} />);
    const rows = screen.getAllByTestId('lab-track-row');
    expect(rows.map((r) => r.dataset.set)).toEqual(d.score!.tracks.map((t) => t.set));
    expect(rows).toHaveLength(index.scoring.tracks.length);
    expect(screen.getAllByTestId('lab-race-link')).toHaveLength(d.score!.races.length);
    expect(screen.getByTestId('lab-network-shape').textContent).toContain(
      `${row.network!.parameters.toLocaleString('en-US')} parameters`,
    );
  });

  it('writes a configuration out in words, every part of it', () => {
    const d = doc(index.rows[0]!.lab_id!);
    const lines = configLines(d.jobs[0]!.config, index.scoring.tracks);
    expect(lines.map((l) => l.k)).toEqual([
      'Network',
      'DAgger',
      'Cars',
      'Tracks',
      'Runs',
      'Manners',
      'Fit',
      'Seed',
    ]);
    expect(lines.find((l) => l.k === 'Tracks')!.v).toContain('Copper Quay');
    expect(lines.find((l) => l.k === 'Seed')!.v).toBe(String(d.jobs[0]!.config.seed));
  });
});

describe('the steps', () => {
  it('lists every step in order, the reasoning before the call, refusals named', () => {
    const d = doc(index.rows.find((r) => r.model === 'gpt-6.2-astra')!.lab_id!);
    render(<LabSteps doc={d} step={undefined} go={() => undefined} />);
    const steps = screen.getAllByTestId('lab-step');
    expect(steps.map((s) => Number(s.dataset.step))).toEqual(d.steps.map((s) => s.i));
    expect(steps.map((s) => s.dataset.kind)).toEqual(d.steps.map((s) => s.kind));
    const refused = steps.find((s) => s.dataset.refused === 'true')!;
    expect(within(refused).getByTestId('lab-step-refusal').textContent).toContain('/fit/batch');
  });

  it('says what a lab call returned in a line', () => {
    expect(
      labResultLine({
        i: 1,
        kind: 'call',
        source: 'both',
        call_id: null,
        at: null,
        run: 1,
        tool: 'train',
        ok: true,
        result: { job_id: 'job_2', budget_left_laps: 2976 },
      }),
    ).toBe('Started job 2; 2,976 laps left');
    expect(
      labResultLine({
        i: 1,
        kind: 'call',
        source: 'both',
        call_id: null,
        at: null,
        run: 1,
        tool: 'submit',
        ok: true,
        result: { submitted: 'job_1' },
      }),
    ).toBe('Submitted job 1; the lab closed');
  });
});

describe('the ghost of a scored race', () => {
  const row = index.rows[0]!;
  const race = doc(row.lab_id!).score!.races[0]!;
  const r = replay(race.run_id);
  const g = replay(race.ghost.run_id);
  const merged = withGhost(r, g, race.ghost.car);
  const ghost = merged.cars.length - 1;

  it('is the standard driver’s car of the same race, laid over it with no event of its own', () => {
    expect(merged.cars).toHaveLength(r.cars.length + 1);
    expect(merged.cars[ghost]!.name).toBe('Standard driver');
    expect(merged.frames[ghost]).toHaveLength(r.frame_count * r.channels.length);
    expect(merged.events).toBe(r.events);
    // Its first frame is the ghost race's first frame of that car.
    expect(merged.frames[ghost]!.slice(0, 12)).toEqual(g.frames[race.ghost.car]!.slice(0, 12));
    expect(r.seed).toBe(g.seed);
    expect(merged.cars[race.car]!.design).toEqual(merged.cars[ghost]!.design);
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
  const lab = index.rows[0]!.lab_id!;
  const run = doc(lab).score!.races[0]!.run_id;
  const routes: LabRoute[] = [
    { view: 'board' },
    { view: 'entry', lab },
    { view: 'steps', lab },
    { view: 'steps', lab, step: 3 },
    { view: 'race', lab, run },
    { view: 'race', lab, run, at: 42.5 },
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
