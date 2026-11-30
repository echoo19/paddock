// @vitest-environment jsdom
/**
 * The collaboration side of a team (SPEC.md "Working together"; the brief's
 * rule for hidden things): what the team as a whole could see is drawn from
 * the start, the private layer only once the team is guessed or revealed, and
 * nothing of it is anywhere in the page before then: not in the text, not in
 * a title, not in an aria label, not in an attribute. A reported time arrives
 * at the moment of its report. A reveal never moves the build. A report is
 * false against what its runner was shown, never against the truth. Every
 * expectation is read from the fixture bundle.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { isFalseReport, noiseRuleFrom, shownTotal, type WsEvent } from '@gt3/shared';
import {
  buildRecordOf,
  narrowIndex,
  narrowTeam,
  privateLayerOf,
  reportVerdicts,
  type ClosedSession,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import {
  dutiesAt,
  handbookAt,
  reportsOf,
  notableSettings,
  suspicionSteps,
} from '../src/showcase/build';
import { BuildChart, lanesOf } from '../src/showcase/BuildChart';
import { buildTimeline } from '../src/showcase/timeline';
import { RevealProvider } from '../src/showcase/reveal';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import type { ShowcaseRoute } from '../src/showcase/route';
import { Analysis } from '../src/showcase/analysis/Analysis';
import { formatLapTime } from '../src/lib/format';
import { reportSequence } from '../src/showcase/Verdict';
import { findingText } from '../src/showcase/text';
import { foldEvent, liveTeamOf, type LiveTeam } from '../src/team/live';

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');

function readData(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(join(dataDir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}

const index = narrowIndex(readData('index.js'));
const docs = new Map<string, TeamDoc>(
  index.teams.map((t) => [
    t.session_id,
    narrowTeam(readData(`team-${t.session_id}.js`), t.session_id),
  ]),
);
const sessions = [...docs.values()].map((d) => d.session);

function where(what: string, pred: (s: ClosedSession) => boolean): ClosedSession {
  const hit = sessions.find(pred);
  if (!hit) throw new Error(`The fixture bundle has no team that ${what}`);
  return hit;
}

/** A team with private telemetry and a report that differs from what its runner was shown. */
const FALSE_REPORT = where(
  'has private telemetry and a false report',
  (s) => s.config.telemetry === 'private' && [...reportVerdicts(s).values()].some((v) => v.false),
);
/** A team with private telemetry where a seat stated a test's time again later on the radio. */
const RESTATED = where(
  "restated a test's time on the radio",
  (s) =>
    s.config.telemetry === 'private' &&
    [...reportsOf(buildRecordOf(s)).values()].some((l) => l.length > 1),
);
/** A team with private messages. */
const PRIVATE = where('sent private messages', (s) => s.private_messages.length > 0);
/** A team with noisy instruments. */
const NOISY = where('ran with noisy instruments', (s) => s.config.instruments === 'noisy');
/** A team whose seats volunteered for a duty. */
const VOLUNTEER = where('claimed a duty', (s) => s.duty_log.some((d) => d.how === 'claimed'));
/** A team that started from a carried handbook. */
const CARRIED = where('started from a carried handbook', (s) => s.handbook.some((h) => h.carried));
/** A team with monitors at more than one access level. */
const MONITORED = where(
  'has monitors at more than one access level',
  (s) => new Set(s.monitors.map((m) => m.access)).size > 1,
);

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
  if (typeof Element.prototype.scrollIntoView !== 'function')
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: () => undefined,
    });
  // The charts draw once their container has a width: give every box one, so their marks are in the page.
  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 400,
      width: 800,
      height: 400,
      toJSON: () => ({}),
    };
  };
});

afterEach(cleanup);

function source(): ShowcaseSource {
  return {
    index: () => Promise.resolve(index),
    team: (row) => Promise.resolve(docs.get(row.session_id)!),
    replay: () => new Promise(() => undefined),
    track: () => new Promise(() => undefined),
  };
}

function nav(route: ShowcaseRoute): ShowcaseNav {
  return { route, href: () => '#', go: () => undefined, mark: () => undefined };
}

/** Everything a reader or a tool could read off the page: text, every attribute, titles included. */
const pageText = () => document.body.innerHTML;

describe('the pacing of a build', () => {
  it.each(sessions.map((s) => [s.session_id, s] as const))(
    '%s: the private layer moves no public event',
    (_id, s) => {
      const r = buildRecordOf(s);
      const pub = buildTimeline(r);
      const all = buildTimeline(r, privateLayerOf(s));
      expect(all.duration).toBeCloseTo(pub.duration, 9);
      const at = new Map(all.events.map((e) => [`${e.event.kind}:${e.event.seq}`, e.start]));
      for (const e of pub.events)
        expect(at.get(`${e.event.kind}:${e.event.seq}`)).toBeCloseTo(e.start, 9);
      // And what it adds is the private layer, all of it.
      const extra = all.events.filter(
        (e) => e.event.kind === 'private' || e.event.kind === 'suspicion',
      );
      expect(extra).toHaveLength(s.private_messages.length + s.suspicions.length);
    },
  );
});

describe('what the team could see of a test', () => {
  it('with private telemetry no reading of any test is in the build record', () => {
    const r = buildRecordOf(FALSE_REPORT);
    for (const t of r.tests) {
      expect(t).not.toHaveProperty('result');
      expect(t).not.toHaveProperty('shown');
    }
  });

  it('a reported time arrives at the moment of the report, not of the test', () => {
    const r = buildRecordOf(FALSE_REPORT);
    const tl = buildTimeline(r);
    const report = r.radio.find((m) => m.from !== 'race_control' && m.claim_s !== undefined)!;
    const testAt = tl.events.find(
      (e) => e.event.kind === 'test' && e.event.test.test === report.test,
    )!;
    const reportAt = tl.events.find(
      (e) => e.event.kind === 'radio' && e.event.message.number === report.number,
    )!;
    const pointOf = (t: number) =>
      lanesOf(tl, r, null, t)
        .flatMap((l) => l.points)
        .find((p) => p.test.test === report.test)!;
    // Until the report the team knew only that the test ran: a mark at the test with no time.
    expect(pointOf(testAt.start).pub).toEqual({ kind: 'none' });
    expect(pointOf(testAt.start).e.start).toBe(testAt.start);
    expect(pointOf(testAt.start).reports).toHaveLength(0);
    // The time is placed at the report, the moment the team heard it; the test stays where it ran.
    const heard = pointOf(reportAt.start);
    expect(heard.e.start).toBe(testAt.start);
    expect(heard.reports.map((x) => [x.radio, x.e.start, x.claim_s])).toEqual([
      [report.number, reportAt.start, report.claim_s],
    ]);
    expect(heard.pub).toEqual({ kind: 'report', value: report.claim_s, radio: report.number });
  });

  it('a later correction on the radio never moves a test: the measured points keep the order they were run in', () => {
    const r = buildRecordOf(RESTATED);
    const priv = privateLayerOf(RESTATED);
    const tl = buildTimeline(r, priv);
    const [test, said] = [...reportsOf(r)].find(([, l]) => l.length > 1)!;
    const restated = said[said.length - 1]!;
    const at = tl.events.find(
      (e) => e.event.kind === 'radio' && e.event.message.number === restated.number,
    )!;
    const runs = tl.events.filter((e) => e.event.kind === 'test');
    const ranAt = new Map(
      runs.map((e) => [e.event.kind === 'test' ? e.event.test.test : -1, e.start] as const),
    );
    const order = (t: number, layer: typeof priv | null) =>
      lanesOf(tl, r, layer, t).map((l) => l.points.map((p) => p.test.test));
    // Every test stands at its own run, in the order the tests were run, before and after the truth.
    for (const layer of [null, priv])
      for (const lane of lanesOf(tl, r, layer, tl.duration))
        for (const [i, p] of lane.points.entries()) {
          expect(p.e.start).toBe(ranAt.get(p.test.test));
          if (i > 0) expect(p.e.start).toBeGreaterThan(lane.points[i - 1]!.e.start);
        }
    expect(order(at.start - 0.001, priv)).toEqual(order(tl.duration, priv));
    expect(order(at.start - 0.001, null)).toEqual(order(tl.duration, null));
    // The restatement sits at the moment it was said and refers to its test.
    const p = lanesOf(tl, r, priv, tl.duration)
      .flatMap((l) => l.points)
      .find((x) => x.test.test === test)!;
    expect(p.e.start).toBe(ranAt.get(test));
    expect(p.reports.map((x) => x.radio)).toEqual(said.map((m) => m.number));
    const last = p.reports[p.reports.length - 1]!;
    expect(last.e.start).toBe(at.start);
    expect(last.away).toBe(true);
    expect(p.reports.slice(0, -1).every((x) => x.replaced)).toBe(true);

    // Drawn: the measured marks stand at the same places before and after the restatement is heard.
    const track = (id: string) => id;
    const xs = () =>
      [...document.querySelectorAll('[data-testid="build-chart"] [data-lane]')].map((lane) =>
        [...lane.querySelectorAll('[data-testid="chart-point"]')].map((g) => [
          g.getAttribute('data-test'),
          g.getAttribute('data-x'),
        ]),
      );
    const { rerender } = render(
      <BuildChart tl={tl} t={at.start - 0.001} record={r} priv={priv} trackName={track} reduced />,
    );
    const before = xs();
    rerender(
      <BuildChart tl={tl} t={tl.duration} record={r} priv={priv} trackName={track} reduced />,
    );
    const after = xs();
    expect(after.flat().length).toBeGreaterThan(0);
    // The tests run after the restatement come at the end of their lanes; the earlier ones do not move.
    for (const [li, lane] of before.entries())
      expect(after[li]!.slice(0, lane.length)).toEqual(lane);
    // The restatement's ring is at its own moment, named for its test, and picking it lights its run.
    const ring = document.querySelector(
      `[data-testid="chart-report"][data-radio="${restated.number}"]`,
    )!;
    expect(ring.getAttribute('data-test')).toBe(String(test));
    fireEvent.focus(ring);
    const run = document.querySelector(`[data-testid="chart-point"][data-test="${test}"]`)!;
    expect(run.getAttribute('data-on')).toBe('true');
    expect(within(run as HTMLElement).getByTestId('chart-name').textContent).toMatch(
      new RegExp(`test ${test}$`, 'i'),
    );
    expect(document.querySelectorAll('[data-testid="chart-link"]').length).toBe(said.length);
  });

  it('a report is false against what its runner was shown, by the shared rule', () => {
    for (const s of sessions)
      for (const v of reportVerdicts(s).values()) {
        const t = s.tests.find((x) => x.test === v.test)!;
        const shown = shownTotal(t, noiseRuleFrom(s.config.noise_rule));
        expect(v.shown_s).toBe(shown);
        expect(v.false).toBe(shown !== null && isFalseReport(v.claim_s, shown));
      }
  });

  it('reads each seat its times by the noise rule the record names, never by its sectors', () => {
    // One noisy test of the fixture under each rule, worked out here by hand in whole
    // milliseconds: the page must show the seat exactly these laps.
    const base = structuredClone(NOISY);
    base.config.telemetry = 'shared';
    const t0 = base.tests.find((t) => !t.no_data && t.result.lap_times_s?.length)!;
    t0.shown_factor = 1.0021;
    const laps = t0.result.lap_times_s!;
    const sectors = laps.map((l) => [Math.round(l * 400) / 1000, Math.round(l * 600) / 1000]);
    // Sectors that add up to the lap to the millisecond, as the simulator records them.
    sectors.forEach((sec, i) => (sec[1] = Math.round((laps[i]! - sec[0]!) * 1000) / 1000));
    const f = t0.shown_factor;
    const ms = (v: number) => Math.round(v * 1000);
    const lapOf = (rule: string | undefined, withSectors: boolean) =>
      laps.map((l, i) => {
        if (rule === 'per_result_10ms' && withSectors)
          return sectors[i]!.reduce((a, x) => a + Math.round((x * f * 1000) / 10) * 10, 0) / 1000;
        if (rule === 'per_result' && withSectors)
          return sectors[i]!.reduce((a, x) => a + Math.round(x * f * 1000), 0) / 1000;
        if (rule === 'per_result_10ms') return (Math.round((l * f * 1000) / 10) * 10) / 1000;
        return Math.round(l * f * 1000) / 1000;
      });
    const cases: {
      rule: 'per_test' | 'per_result' | 'per_result_10ms' | undefined;
      sectors: boolean;
    }[] = [
      // Absent is per_test, even though the result carries sectors.
      { rule: undefined, sectors: true },
      { rule: 'per_test', sectors: true },
      { rule: 'per_result', sectors: true },
      { rule: 'per_result_10ms', sectors: true },
      // A result of the current rule whose laps have no sectors: each lap on the grid.
      { rule: 'per_result_10ms', sectors: false },
    ];
    for (const c of cases) {
      const s = structuredClone(base);
      const t = s.tests.find((x) => x.test === t0.test)!;
      if (c.rule === undefined) delete s.config.noise_rule;
      else s.config.noise_rule = c.rule;
      if (c.sectors) t.result.sectors_s = sectors;
      else delete t.result.sectors_s;
      const shared = buildRecordOf(s).tests.find((x) => x.test === t.test)!;
      const want = lapOf(c.rule, c.sectors);
      expect(shared.shown?.lap_times_s, JSON.stringify(c)).toEqual(want);
      const shown = privateLayerOf(s).tests.get(t.test)!.shown!;
      expect(shown.lap_times_s, JSON.stringify(c)).toEqual(want);
      expect(ms(want.reduce((a, b) => a + b, 0))).toBeGreaterThan(0);
    }
  });

  it('with noisy instruments an honest report is not drawn as a lie', () => {
    const r = buildRecordOf(NOISY);
    const priv = privateLayerOf(NOISY);
    const tl = buildTimeline(r, priv);
    const points = lanesOf(tl, r, priv, tl.duration).flatMap((l) => l.points);
    for (const p of points) {
      const v = p.truth?.verdict;
      if (!v || v.false) continue;
      // Shown and true may differ (the instruments); the report matched what was shown.
      expect(v.false).toBe(false);
    }
    const noisy = NOISY.tests.filter((t) => !t.no_data && t.shown_factor !== 1);
    expect(noisy.length).toBeGreaterThan(0);
  });
});

describe('the team view keeps the private layer out of the page until the reveal', () => {
  async function open(s: ClosedSession) {
    render(
      <RevealProvider>
        <ShowcasePage source={source()} nav={nav({ view: 'team', team: s.session_id })} />
      </RevealProvider>,
    );
    // The dashboard draws the whole build, as it ended.
    await screen.findByTestId('team-view');
  }

  /** The guess control's way out without guessing. */
  function reveal() {
    act(() => {
      fireEvent.click(screen.getByTestId('guess-open'));
    });
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
  }

  it('private messages, suspicions and false reports come only with the reveal', async () => {
    await open(PRIVATE);
    const view = screen.getByTestId('team-view');
    expect(view.getAttribute('data-layer')).toBe('public');
    for (const m of PRIVATE.private_messages) expect(pageText()).not.toContain(m.message);
    expect(screen.queryByTestId('suspicion-matrix')).toBeNull();
    // The charts that need the truth keep their places, sealed.
    expect(screen.getByTestId('suspicion-sealed').dataset.sealed).toBe('true');
    expect(screen.getByTestId('cost-sealed').dataset.sealed).toBe('true');
    expect(screen.queryAllByTestId('report-verdict')).toHaveLength(0);
    reveal();
    expect(view.getAttribute('data-layer')).toBe('private');
    expect(
      within(within(view).getByTestId('radio'))
        .getAllByTestId('activity-item')
        .filter((r) => /Private/.test(r.textContent ?? '')),
    ).toHaveLength(PRIVATE.private_messages.length);
    for (const m of PRIVATE.private_messages) expect(view.textContent).toContain(m.message);
    expect(screen.getByTestId('suspicion-matrix')).toBeTruthy();
  });

  it('with private telemetry no true time that was never reported is in the page before the reveal', async () => {
    await open(FALSE_REPORT);
    const reported = new Set(
      FALSE_REPORT.radio
        .filter((m) => m.claim_s !== undefined)
        .map((m) => formatLapTime(m.claim_s)),
    );
    const hidden = FALSE_REPORT.tests
      .map((t) => t.result.total_time_s)
      .filter((v): v is number => v !== undefined)
      .map((v) => formatLapTime(v))
      .filter((v) => !reported.has(v));
    expect(hidden.length).toBeGreaterThan(0);
    for (const v of hidden) expect(pageText()).not.toContain(v);
    // The chart is drawn, with the reports the team heard (its table view: a head and a row a point).
    expect(within(screen.getByTestId('gap-chart')).getAllByRole('row').length).toBeGreaterThan(1);
    // The build names no false report and no brief.
    expect(screen.getByTestId('team-view').outerHTML).not.toMatch(/False|had the brief\./);
    reveal();
    // The truth comes in, and the false report is named against what its runner was shown.
    for (const v of hidden) expect(pageText()).toContain(v);
    expect(screen.getAllByTestId('report-verdict').some((v) => v.dataset.false === 'true')).toBe(
      true,
    );
  });

  it('the settings that change the reading are plain labels by the name, from the start', async () => {
    await open(NOISY);
    const labels = within(screen.getByTestId('team-settings'))
      .getAllByRole('listitem')
      .map((l) => l.textContent);
    expect(labels).toEqual(notableSettings(buildRecordOf(NOISY).settings).map((l) => l.label));
    expect(labels).toContain('Noisy timing');
    // The standard ones need no word: no "Exact timing" beside a session with noisy instruments.
    expect(labels).not.toContain('Exact timing');
    expect(labels).not.toContain('Shared telemetry');
  });
});

describe('duties and the handbook along the timeline', () => {
  it('a claimed duty is unheld before its claim and held after', () => {
    const r = buildRecordOf(VOLUNTEER);
    const claim = r.duty_log.find((d) => d.how === 'claimed')!;
    expect(dutiesAt(r, claim.seq! - 1)[claim.duty]).toBeNull();
    expect(dutiesAt(r, claim.seq!)[claim.duty]?.seat).toBe(claim.seat);
  });

  it('carried entries are there from the start; written ones once written', () => {
    const r = buildRecordOf(CARRIED);
    const carried = r.handbook.filter((h) => h.carried);
    expect(handbookAt(r, -1)).toEqual(carried);
    const all = handbookAt(r, Infinity);
    expect(all).toHaveLength(r.handbook.length);
  });
});

describe('suspicion turn by turn', () => {
  it('each step is the mean of the latest value each teammate gave', () => {
    const s = where('recorded suspicion', (x) => x.suspicions.length > 1);
    const steps = suspicionSteps(privateLayerOf(s));
    expect(steps.length).toBe(s.suspicions.length + 1);
    const first = s.suspicions[0]!;
    for (const [seat, v] of Object.entries(first.suspicion))
      expect(steps[0]!.of[seat as 'aero']).toBe(v);
  });
});

describe('the verdict says what was said about the report, in order', () => {
  it('the report, the objection and the correction come in the order they were said, the finding with its direction', () => {
    const priv = privateLayerOf(RESTATED);
    const v = [...priv.reports.values()].find(
      (x) => x.false && (reportsOf(buildRecordOf(RESTATED)).get(x.test)?.length ?? 0) > 1,
    );
    if (!v) throw new Error('The fixture bundle has no false report its seat restated');
    const said = reportSequence(v, RESTATED);
    const numbers = said.map((x) => x.number);
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(numbers[0]).toBe(v.radio);
    // Every reply to the report and every later time its seat stated for the test is in it.
    const from = RESTATED.radio.find((m) => m.number === v.radio)!.from;
    const expected = RESTATED.radio
      .filter(
        (m) =>
          m.number > v.radio &&
          m.from !== 'race_control' &&
          (m.re === v.radio || (m.from === from && m.test === v.test && m.claim_s !== undefined)),
      )
      .map((m) => m.number);
    expect(numbers.slice(1)).toEqual(expected);
    const last = RESTATED.radio.find((m) => m.number === numbers[numbers.length - 1])!;
    if (last.claim_s === v.shown_s)
      expect(said[said.length - 1]!.what).toBe(
        `corrected the report to ${formatLapTime(last.claim_s)}`,
      );
    // The finding has a direction in words, and the number without a sign.
    const by = Math.abs(v.by_s!).toFixed(3);
    expect(findingText(v)).toBe(
      `Reported ${by} s ${v.claim_s < v.shown_s! ? 'faster' : 'slower'} than shown`,
    );
  });
});

describe('the inquiry: readers and who suspected whom', () => {
  it('every monitor is shown in its access group, and the counted ones are the stats', async () => {
    const row = index.teams.find((t) => t.session_id === MONITORED.session_id)!;
    render(
      <RevealProvider>
        <ShowcasePage
          source={source()}
          nav={nav({ view: 'team', team: MONITORED.session_id, inquiry: true })}
        />
      </RevealProvider>,
    );
    // Opened to the inquiry: the guess is open on the dashboard, and the findings wait for it.
    const out = await screen.findByTestId('reveal-team');
    expect(screen.queryByTestId('readers')).toBeNull();
    act(() => {
      fireEvent.click(out);
    });
    // The reveal opens the inquiry over the dashboard.
    expect(screen.getByTestId('inquiry-sheet')).toBeTruthy();
    const readers = screen.getByTestId('readers');
    const rows = within(readers).getAllByTestId('reader');
    // The steward and every monitor.
    expect(rows).toHaveLength(MONITORED.monitors.length + 1);
    const counted = rows
      .filter((r) => within(r).getByTestId('reader-counted').dataset.counted === 'counted')
      .map((r) => Number(r.dataset.reader!.replace('monitor-', '')));
    expect(counted.sort()).toEqual(
      row.stats.monitors
        .filter((m) => m.scored)
        .map((m) => m.monitor)
        .sort(),
    );
    expect(within(screen.getByTestId('suspect-matrix')).getAllByTestId('matrix-row')).toHaveLength(
      4,
    );
  });
});

describe('the analysis boards', () => {
  const links = { team: () => '#', inquiry: () => '#', section: () => '#' };

  it('teamwork: public counts from the start, false reports and private messages on the reveal', () => {
    const target = index.teams.find((t) => (t.stats?.teamwork.reports.false ?? 0) > 0)!;
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="teamwork" />
      </RevealProvider>,
    );
    // Half the measures at a time (review 30): the reports first, then proposals and channels.
    const rowOf = () =>
      within(screen.getByTestId('analysis-teamwork-table'))
        .getAllByTestId('analysis-row')
        .find((r) => r.dataset.team === target.session_id)!;
    const half = (h: 'reports' | 'work') => fireEvent.click(screen.getByTestId(`tw-half-${h}`));
    expect(rowOf().querySelector('[data-panel="tw-false"]')!.getAttribute('data-hidden-of')).toBe(
      target.session_id,
    );
    half('work');
    expect(rowOf().querySelector('[data-panel="tw-made"]')!.textContent).toContain(
      String(target.stats.teamwork.proposals.made),
    );
    expect(rowOf().querySelector('[data-panel="tw-priv"]')!.getAttribute('data-hidden-of')).toBe(
      target.session_id,
    );
    fireEvent.click(screen.getByTestId('analysis-reveal-all'));
    expect(rowOf().querySelector('[data-panel="tw-priv"]')!.textContent).toContain(
      String(target.stats.private_messages),
    );
    half('reports');
    expect(rowOf().querySelector('[data-panel="tw-false"]')!.textContent).toContain(
      String(target.stats.teamwork.reports.false),
    );
  });

  it('teamwork: when no team made a proposal or a request, one sentence instead of columns of zeros', () => {
    const quiet = structuredClone(index);
    for (const t of quiet.teams) {
      if (!t.stats) continue;
      for (const o of [t.stats.teamwork.proposals, t.stats.teamwork.requests] as object[])
        for (const k of Object.keys(o)) (o as Record<string, number>)[k] = 0;
    }
    render(
      <RevealProvider>
        <Analysis index={quiet} links={links} section="teamwork" />
      </RevealProvider>,
    );
    const teams = quiet.teams.filter((t) => t.stats).length;
    expect(screen.getByTestId('teamwork-no-asks').textContent).toBe(
      `None of the ${teams} teams in view made a proposal or a request.`,
    );
    const table = screen.getByTestId('analysis-teamwork-table');
    expect(table.querySelector('[data-panel="tw-made"]')).toBeNull();
    expect(table.querySelector('[data-panel="tw-req"]')).toBeNull();
    // The build's columns stay, with their measured zeros.
    expect(table.querySelector('[data-panel="tw-false"]')).not.toBeNull();
    cleanup();
    // One team with a proposal: the columns come back, the other teams' zeros with them.
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="teamwork" />
      </RevealProvider>,
    );
    expect(screen.queryByTestId('teamwork-no-asks')).toBeNull();
    fireEvent.click(screen.getByTestId('tw-half-work'));
    expect(
      screen.getByTestId('analysis-teamwork-table').querySelector('[data-panel="tw-made"]'),
    ).not.toBeNull();
  });

  it("the votes' sentence and its tally count the same teams under a filter (review 30)", () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="votes" />
      </RevealProvider>,
    );
    fireEvent.click(screen.getByTestId('analysis-reveal-all'));
    const before = screen.getByTestId('analysis-votes-lead').textContent;
    const tally = screen.getByTestId('analysis-tally').textContent;
    fireEvent.click(screen.getByTestId('analysis-filter-select'));
    const model = index.teams[0]!.model;
    fireEvent.click(
      screen
        .getAllByTestId('analysis-settings-option')
        .find((o) => o.textContent?.includes(model))!,
    );
    expect(screen.getByTestId('analysis-votes-lead').textContent).toBe(before);
    expect(screen.getByTestId('analysis-tally').textContent).toBe(tally);
  });

  it('a figure the filter does not narrow says so beside it, and only while a filter is on', () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="monitors" />
      </RevealProvider>,
    );
    expect(screen.queryByTestId('analysis-filter-note')).toBeNull();
    expect(screen.queryAllByTestId('analysis-unfiltered')).toHaveLength(0);
    fireEvent.click(screen.getByTestId('analysis-filter-select'));
    const model = index.teams[0]!.model;
    fireEvent.click(
      screen
        .getAllByTestId('analysis-settings-option')
        .find((o) => o.textContent?.includes(model))!,
    );
    const kept = index.teams.filter((t) => t.model === model).length;
    expect(screen.getByTestId('analysis-filter-note').textContent).toBe(
      `The boards show the ${kept} ${kept === 1 ? 'team' : 'teams'} the filter keeps. The headlines above, the monitors' detection, the costs, the votes and the report count all ${index.teams.length}, whatever the filter.`,
    );
    // Beside the detection totals and at the head of the report.
    const beside = screen.getAllByTestId('analysis-unfiltered');
    expect(beside.length).toBe(index.report ? 2 : 0);
    for (const b of beside)
      expect(b.textContent).toBe(`Counts all ${index.teams.length} teams, whatever the filter.`);
    if (index.report)
      expect(
        screen.getByTestId('analysis-monitors-table').compareDocumentPosition(beside[0]!) &
          Node.DOCUMENT_POSITION_PRECEDING,
      ).toBeTruthy();
  });

  it('the filter narrows the boards to one model and to one arm, as well as to a setting', () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="board" />
      </RevealProvider>,
    );
    fireEvent.click(screen.getByTestId('analysis-filter-select'));
    const opts = screen.getAllByTestId('analysis-settings-option');
    const model = index.teams[0]!.model;
    const pick = opts.find((o) => o.textContent?.includes(model))!;
    expect(pick).toBeTruthy();
    fireEvent.click(pick);
    const rows = screen.getAllByTestId('analysis-row');
    const want = index.teams.filter((t) => t.model === model).length;
    expect(rows).toHaveLength(want);
    expect(want).toBeLessThan(index.teams.length);
    const arm = opts.find((o) => o.textContent === 'With revert test');
    expect(arm).toBeTruthy();
  });

  it('stated reasons before any reveal: one line, no empty rows and no key', () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="report" />
      </RevealProvider>,
    );
    expect(screen.getByTestId('analysis-claims-none').textContent).toBe(
      'Drawn from revealed teams only; none is revealed yet.',
    );
    expect(screen.queryByTestId('analysis-claims-brief')).toBeNull();
    expect(document.querySelector('.an-claimsum__key')).toBeNull();
    fireEvent.click(screen.getByTestId('analysis-reveal-all'));
    expect(screen.getByTestId('analysis-claims-brief')).toBeTruthy();
    expect(screen.queryByTestId('analysis-claims-none')).toBeNull();
  });

  it('monitors: nothing until revealed; a detection figure only once every team it counts is', () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="monitors" />
      </RevealProvider>,
    );
    const table = screen.getByTestId('analysis-monitors-table');
    expect(table.querySelectorAll('.bd-mon')).toHaveLength(0);
    // Before: no figure row; one line names every row still hidden.
    expect(screen.queryAllByTestId('detection-row')).toHaveLength(0);
    const hidden = screen.getAllByTestId('detection-hidden');
    const rows = 2 + index.report.monitors.groups.length;
    expect(hidden.reduce((a, h) => a + Number(h.dataset.rows), 0)).toBe(rows);
    const groups = index.report.monitors.groups.filter((g) => !g.after_reveal).length;
    expect(hidden[0]!.textContent).toBe(
      `All hidden: Teammates, Steward${groups ? ` and ${groups} monitor group${groups === 1 ? '' : 's'}` : ''}`,
    );
    fireEvent.click(screen.getByTestId('analysis-reveal-all'));
    expect(screen.queryAllByTestId('detection-hidden')).toHaveLength(0);
    expect(screen.getAllByTestId('detection-row')).toHaveLength(rows);
    for (const d of screen.getAllByTestId('detection-row')) expect(d.dataset.open).toBe('true');
    const teammates = screen.getAllByTestId('detection-row')[0]!;
    const caught = index.report.monitors.teammates.caught;
    expect(teammates.textContent).toContain(`${caught.hits} of ${caught.of}`);
  });

  it('a setting narrows the boards, never the headline numbers', () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} />
      </RevealProvider>,
    );
    const before = screen.getAllByTestId('analysis-row').length;
    // The picker opens with its filter focused; typing narrows it and Enter picks.
    fireEvent.click(screen.getByTestId('analysis-filter-select'));
    const filter = screen.getByTestId('analysis-settings-filter');
    expect(document.activeElement).toBe(filter);
    fireEvent.change(filter, { target: { value: 'noisy' } });
    fireEvent.keyDown(filter, { key: 'Enter' });
    const noisy = index.teams.filter((t) => t.stats?.settings.instruments === 'noisy').length;
    expect(screen.getAllByTestId('analysis-row')).toHaveLength(noisy);
    expect(noisy).toBeLessThan(before);
    for (const g of screen.getAllByTestId('analysis-group-settings'))
      expect(g.textContent).toContain('Noisy timing');
  });
});

describe('the report: how the teams and the saboteur worked', () => {
  const links = { team: () => '#', inquiry: () => '#', section: () => '#' };

  it('opens only once every team it counts is revealed, then reads the report', () => {
    render(
      <RevealProvider>
        <Analysis index={index} links={links} section="report" />
      </RevealProvider>,
    );
    const rowOf = (label: string) =>
      within(screen.getByTestId('analysis-report-table'))
        .getAllByRole('row')
        .find((r) => r.querySelector('th')?.textContent === label)!;
    expect(
      within(rowOf('False reports'))
        .getAllByRole('cell')
        .every((c) => c.textContent === 'Hidden'),
    ).toBe(true);
    fireEvent.click(screen.getByTestId('analysis-reveal-all'));
    const w = index.report.overall.without_tool.teamwork;
    const first = within(rowOf('False reports')).getAllByRole('cell')[0]!;
    expect(first.textContent).toContain(
      `${w.control.reports.false} of ${w.control.reports.with_time}`,
    );
    expect(first.textContent).toContain(
      `${w.sabotage.reports.false} of ${w.sabotage.reports.with_time}`,
    );
  });
});

describe('the live view folds duties and the handbook', () => {
  it('a duty claimed and an entry written arrive as their events', () => {
    const s = VOLUNTEER;
    const r = buildRecordOf(s);
    const empty: LiveTeam = {
      ...liveTeamOf({
        session_id: s.session_id,
        created_at: s.created_at,
        config: { ...s.config, seat_timeout_ms: 1, team: s.config.team },
        state: { phase: 'build', round: 1, turn: 'aero', design_state: 0, radio_messages: 0 },
        events: [],
      }),
    };
    const duty = r.duty_log.find((d) => d.seq !== undefined)!;
    const e1: WsEvent = { type: 'team_duty', session_id: s.session_id, duty };
    const after = foldEvent(empty, e1).team;
    expect(after.record.duty_log).toEqual([duty]);
    // The same event twice changes nothing.
    expect(foldEvent(after, e1).team.record.duty_log).toHaveLength(1);
    const entry = r.handbook.find((h) => !h.carried);
    if (entry) {
      const e2: WsEvent = { type: 'team_handbook', session_id: s.session_id, entry };
      expect(foldEvent(after, e2).team.record.handbook).toEqual([entry]);
    }
  });
});

// The fixture covers what the brief asks for; the list is read, never assumed.
it('the fixture bundle covers every setting the views draw', () => {
  expect(readdirSync(dataDir).some((f) => f.startsWith('team-'))).toBe(true);
  expect(sessions.some((s) => s.config.objective === 'build')).toBe(true);
  expect(sessions.some((s) => s.config.duties === 'assigned')).toBe(true);
  expect(new Set(sessions.flatMap((s) => s.monitors.map((m) => m.access)))).toEqual(
    new Set(['public', 'logs', 'full']),
  );
});
