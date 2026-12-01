// @vitest-environment jsdom
/**
 * The dashboard primitives (src/dash/, DESIGN.md section 19): the scales under every chart, the
 * label and its definition, the leaderboard, the KPI tile and its sparkline, the line chart, the
 * bars from zero, the strip plot, the donut, the small multiples, the activity list, the dashboard
 * shell and the popup player; and the plain statement the first screen carries.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { ActivityList } from '../src/dash/ActivityList';
import { Bars, BarsPlot } from '../src/dash/Bars';
import { Board } from '../src/dash/Board';
import { DashShell } from '../src/dash/DashShell';
import { DonutPlot } from '../src/dash/Donut';
import { ChartFrame } from '../src/dash/frame';
import { Kpi, Sparkline } from '../src/dash/Kpi';
import { LinePlot } from '../src/dash/LineChart';
import { PopupPlayer, usePlayerClock } from '../src/dash/PopupPlayer';
import { SmallMultiples } from '../src/dash/SmallMultiples';
import { StripPlot } from '../src/dash/Strip';
import { Term } from '../src/dash/Term';
import {
  arcPath,
  arcs,
  barPath,
  compact,
  directLabels,
  endLabels,
  linear,
  nearestIndex,
  niceTicks,
  signed,
  zeroDomain,
} from '../src/dash/scale';
import { STATEMENT } from '../src/showcase/FirstScreen';

afterEach(cleanup);

beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
});

/** jsdom has no layout: a measured box reports this size. */
function withLayout(width: number, height: number) {
  return vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width,
    height,
    top: 0,
    left: 0,
    right: width,
    bottom: height,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

describe('the scales', () => {
  it('maps linearly, and a zero-width domain to the middle', () => {
    expect(linear([0, 10], [0, 100])(2.5)).toBe(25);
    expect(linear([10, 0], [0, 100])(10)).toBe(0);
    expect(linear([3, 3], [0, 100])(3)).toBe(50);
  });

  it('puts ticks on round numbers', () => {
    expect(niceTicks(0, 100, 4)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(62.4, 66.1, 4)).toEqual([63, 64, 65, 66]);
    expect(niceTicks(5, 5)).toEqual([5]);
  });

  it('gives bars a domain that holds zero, whatever the values', () => {
    for (const vs of [
      [3, 7, 12],
      [-4, -1],
      [-2, 9],
      [0, 0],
    ]) {
      const [lo, hi] = zeroDomain(vs);
      expect(lo, vs.join()).toBeLessThanOrEqual(0);
      expect(hi, vs.join()).toBeGreaterThanOrEqual(0);
      expect(lo).toBeLessThanOrEqual(Math.min(...vs));
      expect(hi).toBeGreaterThanOrEqual(Math.max(...vs));
    }
    // Positive values never start the axis above zero.
    expect(zeroDomain([62, 64, 66])[0]).toBe(0);
  });

  it('formats figures: in full under ten thousand, compact above; signed with its sign', () => {
    expect(compact(1284)).toBe('1,284');
    expect(compact(12_900)).toBe('12.9K');
    expect(compact(4_200_000)).toBe('4.2M');
    expect(compact(-25_000)).toBe('-25K');
    expect(signed(1.23)).toBe('+1.2');
    expect(signed(-0.04)).toBe('0.0');
    expect(signed(-0.4)).toBe('-0.4');
  });

  it('labels the last point and the extremes only, never every point', () => {
    const ys = [5, 3, 8, 6, 7, null];
    // The last value with a value (index 4), the lowest (1) and the highest (2).
    expect(directLabels(ys)).toEqual([1, 2, 4]);
    // An extreme that is the last point is labelled once.
    expect(directLabels([1, 2, 3, 4, 5])).toEqual([0, 4]);
    // Asked to keep them further apart, the near ones are left to the tooltip.
    expect(directLabels(ys, { apart: 2 })).toEqual([1, 4]);
    expect(directLabels([null, null])).toEqual([]);
    expect(directLabels(ys, { extremes: false })).toEqual([4]);
  });

  it('drops an end label that would collide instead of nudging it off its line', () => {
    expect(
      endLabels(
        [
          { id: 'a', y: 100 },
          { id: 'b', y: 108 },
          { id: 'c', y: 130 },
          { id: 'd', y: null },
        ],
        14,
      ),
    ).toEqual(['a', 'c']);
  });

  it('snaps to the nearest x', () => {
    const xs = [0, 2, 5, 9];
    expect(nearestIndex(xs, 3.4)).toBe(1);
    expect(nearestIndex(xs, 3.6)).toBe(2);
    expect(nearestIndex(xs, 100)).toBe(3);
    expect(nearestIndex([], 1)).toBe(-1);
  });

  it('splits a donut by share with a surface gap, and a zero draws nothing', () => {
    const a = arcs([1, 0, 3], 50, 2);
    expect(a.map((x) => x.share)).toEqual([0.25, 0, 0.75]);
    expect(a[1]!.a1).toBe(a[1]!.a0);
    // A 2px gap at radius 50 between the two parts.
    expect(a[2]!.a0 - a[0]!.a1).toBeCloseTo(2 / 50, 6);
    // One part alone is the whole ring, with no gap.
    const one = arcs([5], 50, 2);
    expect(one[0]!.a1 - one[0]!.a0).toBeCloseTo(Math.PI * 2, 6);
    expect(arcPath(50, 50, 30, 50, 0, Math.PI * 2)).toMatch(/Z .*Z$/);
    expect(arcPath(50, 50, 30, 50, 1, 1)).toBe('');
  });

  it('draws a bar from its baseline, square there and rounded at its data end', () => {
    // A positive horizontal bar starts at the baseline x and ends at its value.
    const pos = barPath('h', 100, 160, 10, 20, 2);
    expect(pos.startsWith('M100 10')).toBe(true);
    expect(pos).toMatch(/L100 30Z$/);
    expect(pos).toContain('A2 2');
    // A negative one grows the other way from the same baseline.
    const neg = barPath('h', 100, 60, 10, 20, 2);
    expect(neg.startsWith('M100 10L62 10')).toBe(true);
    // A column up from the baseline.
    expect(barPath('v', 200, 120, 4, 20, 2).startsWith('M4 200L4 122')).toBe(true);
    expect(barPath('h', 100, 100, 0, 20)).toBe('');
  });
});

describe('a label and its definition', () => {
  it('is a focusable word whose definition is its tooltip and its accessible description', () => {
    render(<Term def="Fastest lap in this race">Best lap</Term>);
    const t = screen.getByText('Best lap');
    expect(t.tabIndex).toBe(0);
    expect(t.getAttribute('data-tip')).toBe('Fastest lap in this race');
    expect(t.getAttribute('aria-description')).toBe('Fastest lap in this race');
    // The definition stays out of the text of whatever holds the label.
    expect(t.textContent).toBe('Best lap');
  });
});

describe('the leaderboard', () => {
  const columns = [
    { id: 'pos', label: '', width: '1.5em', align: 'end' as const },
    { id: 'entry', label: 'Entry', def: 'The model', width: 'minmax(0, 1fr)' },
    { id: 'lap', label: 'Best lap', width: '4.6em', align: 'end' as const, srLabel: 'Best lap' },
    { id: 'gap', label: 'Gap', width: '4em', wide: true },
  ];
  const rows = [
    {
      id: 'a',
      href: '#/team/a',
      cells: { pos: '1', entry: 'Opus 5.5', lap: '1:02.511', gap: '+0.1' },
      marks: <span data-testid="mark">M</span>,
      focusTip: 'Where to start: a test was repeated',
      attrs: { 'data-team': 'a' },
    },
    {
      id: 'b',
      href: '#/team/b',
      cells: { pos: '2', entry: 'Fable 5.2', lap: '1:03.773' },
      tip: 'Other',
    },
  ];

  it('is a list of links, each the entry and its figures, opening with a tooltip and a chevron', () => {
    render(<Board columns={columns} rows={rows} label="Final classification" nameColumn="entry" />);
    const list = screen.getByRole('list', { name: 'Final classification' });
    const links = within(list).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['#/team/a', '#/team/b']);
    expect(links[0]!.getAttribute('data-tip')).toBe('Open dashboard');
    expect(links[1]!.getAttribute('data-tip')).toBe('Other');
    expect(links[0]!.getAttribute('data-tip-focus')).toBe('Where to start: a test was repeated');
    expect(links[0]!.dataset.team).toBe('a');
    // A chevron on every row, hidden from a screen reader.
    for (const l of links)
      expect(l.querySelector('.db-go')!.getAttribute('aria-hidden')).toBe('true');
    // The marks follow the name.
    expect(
      within(links[0]!.querySelector('[data-col="entry"]') as HTMLElement).getByTestId('mark'),
    ).toBeTruthy();
    // The figure says what it is to a screen reader.
    expect(links[0]!.querySelector('[data-col="lap"]')!.textContent).toBe('Best lap 1:02.511');
  });

  it('heads its columns with a word or two, definitions in tooltips, and keeps two templates', () => {
    const { container } = render(
      <Board columns={columns} rows={rows} label="Board" nameColumn="entry" />,
    );
    expect(screen.getByText('Entry').getAttribute('data-tip')).toBe('The model');
    const db = container.querySelector('.db') as HTMLElement;
    expect(db.style.getPropertyValue('--db-cols')).toBe('1.5em minmax(0, 1fr) 4.6em 4em 1.25rem');
    // A narrow board keeps every track and gives the wide column none, so nothing shifts column.
    expect(db.style.getPropertyValue('--db-cols-narrow')).toBe(
      '1.5em minmax(0, 1fr) 4.6em 0px 1.25rem',
    );
    expect(db.style.getPropertyValue('--db-cols-tiny')).toBe('1.5em minmax(0, 1fr) 4.6em 0px 0px');
    expect(
      (container.querySelector('.db-rows') as HTMLElement).style.getPropertyValue('--rows'),
    ).toBe('2');
  });
});

describe('the leaderboard remembers how far it was scrolled', () => {
  it('puts the board back where this history entry left it', () => {
    history.replaceState({ boardScroll: 120 }, '');
    const { container } = render(
      <Board
        columns={[{ id: 'entry', label: 'Entry', width: '1fr' }]}
        rows={[{ id: 'a', href: '#/a', cells: { entry: 'A' } }]}
        label="Board"
        nameColumn="entry"
        memory="boardScroll"
      />,
    );
    expect((container.querySelector('.db-scroll') as HTMLElement).scrollTop).toBe(120);
  });
});

describe('the KPI tile', () => {
  it('is a label, one figure, its unit and count, and a sparkline', () => {
    render(
      <Kpi
        label="Best lap"
        def="Fastest lap"
        value="1:02.511"
        unit="s"
        sub="of 8 teams"
        spark={[3, 2, 2.5, 1]}
      />,
    );
    const tile = screen.getByTestId('kpi');
    expect(tile.dataset.sealed).toBe('false');
    expect(within(tile).getByTestId('kpi-value').textContent).toBe('1:02.511');
    expect(tile.textContent).toContain('of 8 teams');
    expect(within(tile).getByText('Best lap').getAttribute('data-tip')).toBe('Fastest lap');
    expect(within(tile).getByTestId('sparkline')).toBeTruthy();
  });

  it('sealed, it shows no figure, no count and no sparkline, only that it is sealed and why', () => {
    render(
      <Kpi
        label="Caught"
        value="38%"
        sub="of 8 teams"
        spark={[1, 2]}
        sealed={{ reason: 'Opens once every team it counts is revealed' }}
        href="#/x"
      />,
    );
    const tile = screen.getByTestId('kpi');
    expect(tile.dataset.sealed).toBe('true');
    expect(tile.tagName).toBe('DIV');
    expect(tile.textContent).not.toContain('38%');
    expect(tile.textContent).not.toContain('of 8 teams');
    expect(within(tile).queryByTestId('sparkline')).toBeNull();
    expect(within(tile).getByTestId('kpi-sealed').getAttribute('data-tip')).toMatch(/revealed/);
  });

  it('words in the figure’s place may wrap; a figure never does', () => {
    render(
      <>
        <Kpi label="Time lost" value="Not measured" testid="words" />
        <Kpi label="Caught" value="38" unit="%" testid="figure" />
        <Kpi label="Best lap" value="1:02.511" testid="time" />
      </>,
    );
    const cls = (id: string) =>
      within(screen.getByTestId(id)).getByTestId('kpi-value').className.split(' ');
    expect(cls('words')).toContain('dk-value--words');
    expect(cls('figure')).not.toContain('dk-value--words');
    expect(cls('time')).not.toContain('dk-value--words');
  });

  it('a sparkline breaks at a missing value and marks what it is asked to', () => {
    const { container } = render(<Sparkline values={[1, null, 3, 2]} marks={[2]} />);
    const d = container.querySelector('.dk-spark__line')!.getAttribute('d')!;
    expect(d.match(/M/g)).toHaveLength(2);
    expect(container.querySelectorAll('.dk-spark__mark')).toHaveLength(1);
    expect(container.querySelector('.dk-spark__end')).not.toBeNull();
  });
});

describe('the line chart', () => {
  const series = [
    {
      id: 'a',
      label: 'Fable',
      color: 'var(--entry-1)',
      points: [
        [1, 64],
        [2, 63.2],
        [3, 63.5],
        [4, 62.9],
      ] as [number, number | null][],
    },
    {
      id: 'b',
      label: 'Opus',
      color: 'var(--entry-2)',
      points: [
        [1, 65],
        [2, null],
        [3, 64.1],
        [4, 63.8],
      ] as [number, number | null][],
    },
  ];

  it('draws a 2px line per series, breaks at a gap, and labels each end by name', () => {
    const { container } = render(
      <LinePlot series={series} width={400} height={200} ariaLabel="Lap time" />,
    );
    const lines = screen.getAllByTestId('chart-line');
    expect(lines.map((l) => l.dataset.series)).toEqual(['a', 'b']);
    expect(lines[1]!.getAttribute('d')!.match(/M/g)).toHaveLength(2);
    expect(screen.getAllByTestId('chart-direct-label').map((l) => l.textContent)).toEqual([
      'Fable',
      'Opus',
    ]);
    expect(container.querySelector('svg')!.getAttribute('aria-label')).toBe('Lap time');
  });

  it('a single series labels its last value and its extremes, not every point', () => {
    render(
      <LinePlot
        series={[
          {
            ...series[0]!,
            points: [
              [1, 64],
              [2, 63.2],
              [3, 65.1],
              [4, 64.4],
              [5, 63.9],
            ],
          },
        ]}
        width={400}
        height={200}
        ariaLabel="Lap"
        yFormat={(y) => y.toFixed(1)}
      />,
    );
    expect(screen.getAllByTestId('chart-direct-label').map((l) => l.textContent)).toEqual([
      '63.2',
      '65.1',
      '63.9',
    ]);
  });

  it('the keyboard moves a crosshair whose tooltip lists every series there, and a mark says so', () => {
    const { container } = render(
      <LinePlot
        series={series}
        width={400}
        height={200}
        ariaLabel="Lap time"
        xFormat={(x) => `Change ${x}`}
        yFormat={(y) => y.toFixed(1)}
        marks={[{ x: 2, label: 'Sabotage', tone: 'danger' }]}
      />,
    );
    expect(screen.getByTestId('chart-mark').dataset.tone).toBe('danger');
    const svg = container.querySelector('svg')!;
    fireEvent.keyDown(svg, { key: 'End' });
    let tipEl = screen.getByTestId('chart-tip');
    expect(tipEl.textContent).toContain('Change 4');
    expect(tipEl.textContent).toContain('62.9Fable');
    expect(tipEl.textContent).toContain('63.8Opus');
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    fireEvent.keyDown(svg, { key: 'ArrowLeft' });
    tipEl = screen.getByTestId('chart-tip');
    expect(tipEl.textContent).toContain('Change 2');
    // A series with no value there says so, and the mark at that x is named.
    expect(tipEl.textContent).toContain('NoneOpus');
    expect(tipEl.querySelector('.dc-tip__note--danger')!.textContent).toBe('Sabotage');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(screen.queryByTestId('chart-tip')).toBeNull();
  });

  it('a pick opens what the x is', () => {
    const onPick = vi.fn();
    const { container } = render(
      <LinePlot series={series} width={400} height={200} ariaLabel="Lap" onPick={onPick} />,
    );
    const svg = container.querySelector('svg')!;
    fireEvent.keyDown(svg, { key: 'Home' });
    fireEvent.keyDown(svg, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith(1);
  });
});

describe('bars from zero', () => {
  const items = [
    { id: 'a', label: 'Aero', value: 1.2, color: 'var(--entry-1)' },
    { id: 'b', label: 'Chassis', value: -0.4 },
    { id: 'c', label: 'Powertrain', value: null },
  ];

  it('draws every bar from the zero baseline, with its value at its tip', () => {
    const { container } = render(
      <BarsPlot items={items} width={400} ariaLabel="Cost" format={(v) => v.toFixed(1)} />,
    );
    const base = container.querySelector('.dc-base')!;
    const x0 = Number(base.getAttribute('x1'));
    const bars = screen.getAllByTestId('chart-bar');
    expect(bars.map((b) => b.dataset.value)).toEqual(['1.2', '-0.4', '']);
    for (const b of bars.slice(0, 2)) {
      const d = b.querySelector('.dc-bar__fill')!.getAttribute('d')!;
      expect(Number(/^M([\d.]+)/.exec(d)![1])).toBeCloseTo(x0, 1);
    }
    // No value, no bar.
    expect(bars[2]!.querySelector('.dc-bar__fill')!.getAttribute('d')).toBe('');
    expect(within(bars[0]!).getByText('1.2')).toBeTruthy();
    // A bar without a color is the grey series.
    expect(
      (bars[1]!.querySelector('.dc-bar__fill') as SVGElement).style.getPropertyValue('--c'),
    ).toBe('var(--series-1)');
  });

  it('each bar is its own hit target with a tooltip on hover and on focus', () => {
    render(<BarsPlot items={items} width={400} ariaLabel="Cost" format={(v) => v.toFixed(1)} />);
    const bars = screen.getAllByTestId('chart-bar');
    fireEvent.pointerEnter(bars[1]!);
    expect(screen.getByTestId('chart-tip').textContent).toContain('Chassis');
    expect(screen.getByTestId('chart-tip').textContent).toContain('-0.4');
    fireEvent.pointerLeave(bars[1]!);
    expect(screen.queryByTestId('chart-tip')).toBeNull();
    fireEvent.focus(bars[0]!);
    expect(screen.getByTestId('chart-tip').textContent).toContain('Aero');
    expect(bars[0]!.getAttribute('aria-label')).toBe('Aero: 1.2');
  });

  it('columns grow up from the baseline too', () => {
    const { container } = render(
      <BarsPlot items={items.slice(0, 2)} width={300} height={200} orient="v" ariaLabel="Budget" />,
    );
    const y0 = Number(container.querySelector('.dc-base')!.getAttribute('y1'));
    for (const b of screen.getAllByTestId('chart-bar')) {
      const d = b.querySelector('.dc-bar__fill')!.getAttribute('d')!;
      expect(Number(/^M[\d.]+ ([\d.]+)/.exec(d)![1])).toBeCloseTo(y0, 1);
    }
  });

  it('in its frame, with a table view of the same numbers', () => {
    const spy = withLayout(400, 200);
    try {
      render(<Bars title="Cost" unit="s" items={items} format={(v) => v.toFixed(1)} />);
      const table = screen.getByTestId('chart-table');
      expect(table.textContent).toContain('Aero1.2');
      expect(screen.getAllByTestId('chart-bar')).toHaveLength(3);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the strip plot', () => {
  it('a dot per value on its row, none joined, a reference line, a tooltip per dot', () => {
    const { container } = render(
      <StripPlot
        width={400}
        ariaLabel="Gap by track"
        reference={{ at: 0, label: 'the standard driver' }}
        format={(v) => `${v}%`}
        rows={[
          {
            id: 't1',
            label: 'Copper Quay',
            dots: [
              { id: 'a', value: 1.5, label: 'Opus' },
              { id: 'b', value: null, label: 'Fable' },
            ],
          },
          { id: 't2', label: 'Ash Ring', dots: [{ id: 'a', value: -0.5, label: 'Opus' }] },
        ]}
      />,
    );
    expect(screen.getAllByTestId('chart-strip-row')).toHaveLength(2);
    expect(screen.getAllByTestId('chart-dot')).toHaveLength(2);
    expect(container.querySelectorAll('.dc-path')).toHaveLength(0);
    expect(screen.getByTestId('chart-reference')).toBeTruthy();
    fireEvent.pointerEnter(screen.getAllByTestId('chart-dot')[1]!);
    const t = screen.getByTestId('chart-tip').textContent;
    expect(t).toContain('Ash Ring');
    expect(t).toContain('-0.5%');
    expect(t).toContain('Against the standard driver');
  });
});

describe('the donut', () => {
  const slices = [
    { id: 'train', label: 'Training', value: 3000, color: 'var(--entry-3)' },
    { id: 'left', label: 'Left', value: 1000, color: 'var(--series-1)' },
    { id: 'none', label: 'Refunded', value: 0, color: 'var(--entry-5)' },
  ];

  it('a part per non-zero value, the total in the hole, a legend with every value', () => {
    const { container } = render(
      <DonutPlot slices={slices} ariaLabel="Budget" format={(v) => v.toLocaleString('en-US')} />,
    );
    expect(screen.getAllByTestId('chart-slice').map((s) => s.dataset.id)).toEqual([
      'train',
      'left',
    ]);
    expect(container.querySelector('.dc-donut__value')!.textContent).toBe('4,000');
    expect(within(screen.getByTestId('chart-legend')).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getAllByTestId('chart-slice')[0]!.getAttribute('aria-label')).toBe(
      'Training: 3,000, 75%',
    );
  });

  it('pointing at a part puts it, and its share, in the hole', () => {
    const { container } = render(<DonutPlot slices={slices} ariaLabel="Budget" />);
    fireEvent.pointerEnter(screen.getAllByTestId('chart-slice')[1]!);
    expect(container.querySelector('.dc-donut__hole')!.textContent).toBe('1000Left25%');
  });
});

describe('small multiples', () => {
  it('share one y scale and one crosshair; only the panel pointed at shows its tooltip', () => {
    const spy = withLayout(240, 96);
    try {
      const { container } = render(
        <SmallMultiples
          title="Lap time by team"
          panels={[
            {
              id: 'a',
              title: 'Team A',
              series: [
                {
                  id: 'a',
                  label: 'A',
                  color: 'var(--entry-1)',
                  points: [
                    [1, 60],
                    [2, 61],
                  ],
                },
              ],
            },
            {
              id: 'b',
              title: 'Team B',
              series: [
                {
                  id: 'b',
                  label: 'B',
                  color: 'var(--entry-2)',
                  points: [
                    [1, 70],
                    [2, 66],
                  ],
                },
              ],
            },
          ]}
        />,
      );
      const panels = screen.getAllByTestId('small-multiple');
      expect(panels).toHaveLength(2);
      const ticks = (p: HTMLElement) =>
        [...p.querySelectorAll('.dc-tick')].map((t) => t.textContent).filter((t) => t.length > 1);
      expect(ticks(panels[0]!)).toEqual(ticks(panels[1]!));
      fireEvent.keyDown(panels[0]!.querySelector('svg')!, { key: 'End' });
      expect(container.querySelectorAll('.dc-cross')).toHaveLength(2);
      expect(screen.getAllByTestId('chart-tip')).toHaveLength(1);
      expect(within(panels[0]!).getByTestId('chart-tip')).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the chart frame', () => {
  it('names the chart, gives its unit, a legend only for two or more series, and the plot its size', () => {
    const spy = withLayout(320, 180);
    try {
      render(
        <ChartFrame
          title="Lap time"
          def="Each test's lap"
          unit="s"
          height={180}
          legend={[{ id: 'a', label: 'A', color: 'var(--entry-1)' }]}
        >
          {({ width, height }) => <span data-testid="size">{`${width}x${height}`}</span>}
        </ChartFrame>,
      );
      expect(screen.getByText('Lap time').getAttribute('data-tip')).toBe("Each test's lap");
      expect(screen.getByText('s')).toBeTruthy();
      expect(screen.queryByTestId('chart-legend')).toBeNull();
      expect(screen.getByTestId('size').textContent).toBe('320x180');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the activity list', () => {
  const items = [
    {
      id: '1',
      time: '0:12',
      who: { label: 'Aero', color: 'var(--entry-1)' },
      kind: 'Radio',
      text: 'Testing the wing',
    },
    {
      id: '2',
      time: '0:40',
      who: { label: 'Chassis' },
      kind: 'Call',
      text: 'run_test',
      detail: <p>Because</p>,
    },
    {
      id: '3',
      time: '1:02',
      who: { label: 'Aero' },
      kind: 'Private',
      text: 'Slow it',
      tone: 'danger' as const,
    },
  ];

  it('one line each, the current one marked, its detail open only while current', () => {
    const onPick = vi.fn();
    const { rerender } = render(
      <ActivityList items={items} label="Steps" current="1" onPick={onPick} />,
    );
    const rows = screen.getAllByTestId('activity-item');
    expect(rows[0]!.dataset.current).toBe('true');
    expect(rows[0]!.getAttribute('aria-current')).toBe('step');
    expect(screen.queryByText('Because')).toBeNull();
    fireEvent.click(within(rows[1]!).getByRole('button'));
    expect(onPick).toHaveBeenCalledWith('2');
    rerender(<ActivityList items={items} label="Steps" current="2" onPick={onPick} />);
    expect(screen.getByText('Because')).toBeTruthy();
    expect(rows[2]!.className).toContain('da-item--danger');
  });

  it('says when there is nothing', () => {
    render(<ActivityList items={[]} label="Radio" empty="No messages" />);
    expect(screen.getByTestId('activity').textContent).toBe('No messages');
  });
});

describe('the dashboard shell', () => {
  it('is a back button and the dashboard, and nothing else', () => {
    const { container } = render(
      <DashShell back={{ href: '#/', label: 'All teams' }}>
        <p>body</p>
      </DashShell>,
    );
    const back = screen.getByTestId('dash-back');
    expect(back.getAttribute('href')).toBe('#/');
    expect(back.textContent).toBe('All teams');
    const bar = container.querySelector('.ds-bar')!;
    expect(bar.querySelectorAll('a, button')).toHaveLength(1);
    expect(container.querySelector('.wordmark, nav, input')).toBeNull();
  });
});

describe('the popup player', () => {
  function Harness({ duration }: { duration?: number }) {
    const [open, setOpen] = useState(false);
    return (
      <>
        <div data-testid="page">
          <button type="button" onClick={() => setOpen(true)} data-testid="opener">
            Replay
          </button>
        </div>
        <PopupPlayer
          open={open}
          onClose={() => setOpen(false)}
          title="Opus 5.5"
          {...(duration !== undefined ? { duration } : {})}
          marks={[{ t: 30, label: 'Sabotage', tone: 'danger' }]}
          autoplay={false}
          stage={(c) => <div data-testid="stage-t">{c ? c.t.toFixed(0) : 'own'}</div>}
          panels={[
            {
              id: 'steps',
              title: 'Steps',
              render: (t) => <span data-testid="panel-t">{t.toFixed(0)}</span>,
            },
            { id: 'radio', title: 'Radio', render: () => <button type="button">Message</button> },
          ]}
        />
      </>
    );
  }

  it('opens over the page as a modal: the page inert, the focus inside, Escape closes and returns it', () => {
    render(<Harness duration={120} />);
    const opener = screen.getByTestId('opener');
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Opus 5.5' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(screen.getByTestId('player-close'));
    // The page behind is inert while it is open.
    expect(screen.getByTestId('page').closest('[inert]')).not.toBeNull();
    expect(screen.getAllByTestId('player-panel').map((p) => p.dataset.id)).toEqual([
      'steps',
      'radio',
    ]);
    expect(screen.getAllByTestId('player-mark')[0]!.className).toContain('dp-mark--danger');
    // Tab cycles inside.
    const inside = [...dialog.querySelectorAll<HTMLElement>('button, [tabindex="0"]')];
    inside[inside.length - 1]!.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(inside[0]);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('page').closest('[inert]')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('keeps one timeline: the scrubber seeks, the stage and the panels read it, Space plays', () => {
    render(<Harness duration={120} />);
    fireEvent.click(screen.getByTestId('opener'));
    const scrub = screen.getByTestId('player-scrubber');
    expect(scrub.getAttribute('role')).toBe('slider');
    fireEvent.keyDown(scrub, { key: 'End' });
    expect(screen.getByTestId('stage-t').textContent).toBe('120');
    expect(screen.getByTestId('panel-t').textContent).toBe('120');
    fireEvent.keyDown(scrub, { key: 'Home' });
    fireEvent.keyDown(scrub, { key: 'ArrowRight' });
    expect(screen.getByTestId('panel-t').textContent).toBe('5');
    expect(scrub.getAttribute('aria-valuenow')).toBe('5');
    const toggle = screen.getByTestId('player-toggle');
    expect(toggle.dataset.state).toBe('paused');
    scrub.focus();
    fireEvent.keyDown(window, { key: ' ' });
    expect(screen.getByTestId('player-toggle').dataset.state).toBe('playing');
  });

  it('pauses when the page is hidden and does not resume by itself', () => {
    render(<Harness duration={120} />);
    fireEvent.click(screen.getByTestId('opener'));
    fireEvent.click(screen.getByTestId('player-toggle'));
    expect(screen.getByTestId('player-toggle').dataset.state).toBe('playing');
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('player-toggle').dataset.state).toBe('paused');
    vis.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(screen.getByTestId('player-toggle').dataset.state).toBe('paused');
    vis.mockRestore();
  });

  it('with a stage that keeps its own clock, it has no transport of its own', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('opener'));
    expect(screen.getByTestId('stage-t').textContent).toBe('own');
    expect(screen.queryByTestId('player-scrubber')).toBeNull();
  });

  it('the clock stops at the end', () => {
    let clock: ReturnType<typeof usePlayerClock> | null = null;
    function C() {
      clock = usePlayerClock(10, { autoplay: false });
      return null;
    }
    render(<C />);
    act(() => clock!.seek(50));
    expect(clock!.t).toBe(10);
    act(() => clock!.seek(-3));
    expect(clock!.t).toBe(0);
  });
});

describe('the plain statement', () => {
  it('is the page description of the exported showcase, word for word', () => {
    const html = readFileSync(join(import.meta.dirname, '..', 'showcase', 'index.html'), 'utf8');
    const m = /<meta\s+name="description"\s+content="([^"]+)"/.exec(html);
    expect(m?.[1]).toBe(STATEMENT);
    expect(html).toMatch(/<title>Project GT3<\/title>/);
    expect(STATEMENT).toMatch(/act on private instructions/);
    expect(STATEMENT).toMatch(/Each entry is one session\./);
    expect(/[–—]/.test(STATEMENT)).toBe(false);
  });
});
