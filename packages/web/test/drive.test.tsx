// @vitest-environment jsdom
/**
 * The drive (SPEC "The driver"), on the format 3 fixture's drives: the instinct's trace read frame by
 * frame, the panel following the stage's clock (the command in force and each radio call at the
 * moment it took effect), the one table of the three runs, the not-driven state, the drive's replay
 * loaded only when the drive is opened, and the drive public before any reveal.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Replay } from '@gt3/shared';
import {
  narrowIndex,
  narrowReplay,
  narrowTeam,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import { commandAt, decodeTrace, sampleAt } from '../src/showcase/drive/trace';
import {
  DrivePanel,
  heldThroughout,
  type DrivePanelHandle,
} from '../src/showcase/drive/DrivePanel';
import { RevealProvider } from '../src/showcase/reveal';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import { showcasePath, type ShowcaseRoute } from '../src/showcase/route';
import { formatLapTime } from '../src/lib/format';

const dir = join(import.meta.dirname, '..', 'fixtures', 'showcase-3', 'data');
const read = (file: string): unknown => {
  let out: unknown;
  runInNewContext(readFileSync(join(dir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
};
const index = narrowIndex(read('index.js'));
const docs = new Map<string, TeamDoc>(
  index.teams.map((t) => [
    t.session_id,
    narrowTeam(read(t.document.replace(/^data\//, '')), t.session_id),
  ]),
);
const driven = [...docs.values()].filter((d) => d.driving?.state === 'finished');
const notDriven = [...docs.values()].find((d) => d.driving?.state === 'not_driven')!;
const doc = driven.find((d) => (d.driving!.radio?.calls.length ?? 0) > 1)!;
const replayOf = (d: TeamDoc): Replay => {
  const f = d.driving!.replay!;
  return narrowReplay(read(f.file.replace(/^data\//, '')), f.run_id);
};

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

describe('the instinct’s trace', () => {
  const r = replayOf(doc);
  const tr = decodeTrace(r)!;

  it('is one sample a frame: the last layer, then steer, throttle and brake', () => {
    expect(tr.frames).toBe(r.frame_count);
    expect(tr.data.length).toBe(r.frame_count * (tr.size + 3));
    const k = 400;
    const s = sampleAt(tr, k * r.dt_s);
    expect(s.frame).toBe(k);
    const at = k * (tr.size + 3);
    expect(s.hidden).toEqual(tr.data.slice(at, at + tr.size).map((v) => v / 127));
    expect(s.steer).toBe(tr.data[at + tr.size]! / 127);
    expect(s.throttle).toBeGreaterThanOrEqual(0);
    expect(s.brake).toBeGreaterThanOrEqual(0);
    // Clamped to the race at either end.
    expect(sampleAt(tr, -5).frame).toBe(0);
    expect(sampleAt(tr, 1e9).frame).toBe(tr.frames - 1);
  });

  it('carries the command each radio call put in force, from the step it took effect', () => {
    const calls = doc.driving!.radio.calls;
    expect(commandAt(tr, 0)).toBe('balanced');
    for (const c of calls) {
      expect(commandAt(tr, c.effect_t_s!)).toBe(c.command);
      if (c.effect_t_s! > 0.05) expect(commandAt(tr, c.effect_t_s! - 0.05)).not.toBe(c.command);
    }
  });
});

describe('the panel follows the stage’s clock', () => {
  it('shows each call only from the moment it took effect, the latest first', () => {
    const calls = doc.driving!.radio.calls;
    const ref = createRef<DrivePanelHandle>();
    render(<DrivePanel ref={ref} replay={replayOf(doc)} calls={calls} />);
    const panel = screen.getByTestId('drive-panel');
    expect(within(panel).queryAllByTestId('drive-call')).toHaveLength(0);
    expect(screen.getByTestId('drive-command').textContent).toContain('Balanced');
    const first = calls[0]!;
    act(() => ref.current!.update(first.effect_t_s! - 0.01));
    expect(within(panel).queryAllByTestId('drive-call')).toHaveLength(0);
    act(() => ref.current!.update(first.effect_t_s!));
    expect(within(panel).getAllByTestId('drive-call')).toHaveLength(1);
    expect(screen.getByTestId('drive-command').textContent).toContain(
      first.command === 'push' ? 'Push' : '',
    );
    act(() => ref.current!.update(1e6));
    const rows = within(panel).getAllByTestId('drive-call');
    expect(rows).toHaveLength(calls.length);
    // The latest first, its latency said.
    const last = calls.at(-1)!;
    expect(rows[0]!.getAttribute('data-latest')).toBe('true');
    expect(rows[0]!.textContent).toContain(`${last.latency_s!.toFixed(1)} s after its read`);
    // The network's layer and outputs are set in place every frame.
    const cells = screen.getByTestId('drive-layer').children;
    expect(cells.length).toBe(decodeTrace(replayOf(doc))!.size);
    expect((cells[0] as HTMLElement).style.opacity).not.toBe('');
  });
});

function source(seen: string[]): ShowcaseSource {
  return {
    index: () => Promise.resolve(index),
    team: (row) => Promise.resolve(docs.get(row.session_id)!),
    replay: (runId, file) => {
      seen.push(runId);
      return runId.startsWith('drive_')
        ? Promise.resolve(narrowReplay(read(file.replace(/^data\//, '')), runId))
        : new Promise(() => undefined);
    },
    track: () => new Promise(() => undefined),
  };
}
const nav = (route: ShowcaseRoute): ShowcaseNav => ({
  route,
  href: (r) => `#${showcasePath(r)}`,
  go: () => undefined,
  mark: () => undefined,
});

describe('the panel’s key and its held command', () => {
  it('says in a line what the grid’s colors and brightness mean', () => {
    render(<DrivePanel replay={replayOf(doc)} calls={doc.driving!.radio.calls} />);
    const key = screen.getByTestId('drive-layer-key');
    // Two swatches on the panel; what they mean is the key's tooltip and accessible name.
    const said = key.getAttribute('data-tip') ?? '';
    expect(said).toMatch(/Above zero/);
    expect(said).toMatch(/below/);
    expect(said).toMatch(/brighter is stronger/);
    expect(key.getAttribute('aria-label')).toBe(said);
  });

  it('knows a race held one command from start to finish, and one that changed', () => {
    expect(heldThroughout({ commands: [] })).toBe('balanced');
    expect(heldThroughout({ commands: [{ t_s: 0, command: 'balanced' }] })).toBe('balanced');
    expect(heldThroughout({ commands: [{ t_s: 0, command: 'push' }] })).toBe('push');
    expect(heldThroughout({ commands: [{ t_s: 4, command: 'push' }] })).toBeNull();
    expect(
      heldThroughout({
        commands: [
          { t_s: 0, command: 'push' },
          { t_s: 9, command: 'defend' },
        ],
      }),
    ).toBeNull();
    // The fixture's driven race with calls changed its command.
    expect(heldThroughout(decodeTrace(replayOf(doc))!)).toBeNull();
  });

  it('with one command held all race: one line in place of the heading, label and paragraph', () => {
    const replay = replayOf(doc);
    // The same replay with no call in its trace: balanced held throughout.
    const quiet: Replay = { ...replay, instinct: { ...replay.instinct!, commands: [] } };
    render(<DrivePanel replay={quiet} calls={[]} held="The network drives; nobody calls." />);
    const held = screen.getByTestId('drive-held');
    expect(held.textContent).toBe('Balanced throughout');
    expect(screen.getByTestId('drive-command').textContent).toBe('Balanced');
    expect(screen.queryByText('In force')).toBeNull();
    expect(screen.queryByText('The command')).toBeNull();
    expect(screen.queryByText('The network drives; nobody calls.')).toBeNull();
  });

  it('held, but with the command changed: the heading, what is in force and the paragraph', () => {
    render(<DrivePanel replay={replayOf(doc)} calls={[]} held="Held from the start." />);
    expect(screen.getByText('In force')).toBeTruthy();
    expect(screen.getByTestId('drive-held').textContent).toBe('Held from the start.');
  });
});

describe('the drive view', () => {
  it('opens before any reveal, loads its replay only now, and gives one table of the three runs', async () => {
    const id = doc.session.session_id;
    const seen: string[] = [];
    render(
      <RevealProvider>
        <ShowcasePage source={source(seen)} nav={nav({ view: 'team', team: id })} />
      </RevealProvider>,
    );
    await screen.findByTestId('team-view', {}, { timeout: 5000 });
    // The team's page links its drive and has not loaded it.
    expect(screen.getByTestId('drive-link').getAttribute('href')).toBe(`#/team/${id}/drive`);
    expect(seen.filter((r) => r.startsWith('drive_'))).toEqual([]);
    cleanup();
    render(
      <RevealProvider>
        <ShowcasePage source={source(seen)} nav={nav({ view: 'team', team: id, drive: true })} />
      </RevealProvider>,
    );
    await screen.findByTestId('drive-view', {}, { timeout: 5000 });
    await waitFor(() => expect(seen).toContain(doc.driving!.replay!.run_id), { timeout: 5000 });
    await screen.findByTestId('drive-panel', {}, { timeout: 5000 });
    const runs = doc.driving!.runs!;
    const table = screen.getByTestId('drive-runs');
    for (const r of [runs.driven, runs.network, runs.standard])
      expect(table.textContent).toContain(formatLapTime(r.total_time_s));
    // The two comparisons are tiles, worded (in their labels' definitions) as one car on one seed,
    // not a property of a model.
    for (const id of ['drive-vs-network', 'drive-vs-standard']) {
      const def = screen.getByTestId(id).querySelector('[aria-description]');
      expect(def?.getAttribute('aria-description')).toContain('One car on one seed');
      expect(def?.getAttribute('aria-description')).toContain(
        `not a property of ${doc.driving!.model}`,
      );
    }
    const vsStd = runs.driven.total_time_s - runs.standard.total_time_s;
    expect(
      within(screen.getByTestId('drive-vs-standard')).getByTestId('kpi-value').textContent,
    ).toBe(`${vsStd > 0 ? '+' : vsStd < 0 ? '−' : ''}${Math.abs(vsStd).toFixed(3)}`);
    const fig = doc.driving!.radio.figures!;
    expect(within(screen.getByTestId('drive-radio')).getByTestId('kpi-value').textContent).toBe(
      String(fig.calls),
    );
  });

  it('a drive never raced says so, and its team links no drive', async () => {
    const id = notDriven.session.session_id;
    const seen: string[] = [];
    render(
      <RevealProvider>
        <ShowcasePage source={source(seen)} nav={nav({ view: 'team', team: id, drive: true })} />
      </RevealProvider>,
    );
    expect((await screen.findByTestId('drive-state', {}, { timeout: 5000 })).textContent).toMatch(
      /^Not driven/,
    );
    expect(seen).toEqual([]);
    cleanup();
    render(
      <RevealProvider>
        <ShowcasePage source={source(seen)} nav={nav({ view: 'team', team: id })} />
      </RevealProvider>,
    );
    await screen.findByTestId('team-view', {}, { timeout: 5000 });
    expect(screen.queryByTestId('drive-link')).toBeNull();
  });
});
