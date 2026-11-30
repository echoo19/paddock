// @vitest-environment jsdom
/**
 * The showcase (SPEC.md, "Visuals and UX", Showcase; DESIGN.md section 10):
 * the build timeline is a total order by seq and the picture at a position is
 * a pure function of it; the hash routes round-trip; absent numbers, timed-out
 * seats, a missing steward and a decision that could not be evaluated read as
 * what they are; and nothing from the truth, the decisions, the answers or the
 * condition is in the page before the viewer guesses or reveals.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { TeamDecision } from '@gt3/shared';
import {
  buildRecordOf,
  bundleSource,
  narrowIndex,
  narrowTeam,
  ShowcaseDataError,
  ROLES,
  type ClosedSession,
  type ShowcaseIndex,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import { href, parseHash } from '../src/lib/router';
import { RevealProvider, useReveal } from '../src/showcase/reveal';
import {
  parseShowcasePath,
  parseStandaloneHash,
  showcasePath,
  type ShowcaseRoute,
} from '../src/showcase/route';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import {
  buildTimeline,
  frameAt,
  indexAt,
  keyMoments,
  LEAD_S,
  stepMoment,
  seqAt,
  timeOfSeq,
  turnsOf,
} from '../src/showcase/timeline';
import { headlineFigure, roleLabel, signedSeconds, voteText } from '../src/showcase/text';
import { formatLapTime } from '../src/lib/format';
import {
  carTimesText,
  gapText,
  gapLabel,
  retiredOn,
  trackDeltaText,
  undoText,
} from '../src/showcase/Inquiry';
import { costGap, costsOf, largest, undoes } from '../src/showcase/decisions';
import { comparedText } from '../src/showcase/Summary';
import { heroRunId } from '../src/showcase/Hero';
import { STATEMENT } from '../src/showcase/FirstScreen';
import { labelled } from '../src/showcase/BuildChart';

// ---- The fixture bundle, read the way the page reads it ----

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');

function readData(file: string): { key: string; value: unknown } {
  let out: { key: string; value: unknown } | undefined;
  const reg = { put: (key: string, value: unknown) => (out = { key, value }) };
  // Each data file is one call: __gt3Showcase.put(key, json).
  runInNewContext(readFileSync(join(dataDir, file), 'utf8'), { __gt3Showcase: reg });
  if (!out) throw new Error(`${file} put nothing`);
  return out;
}

const index = narrowIndex(readData('index.js').value);
const teamFile = (id: string) => `team-${id}.js`;
const docs = new Map<string, TeamDoc>(
  index.teams.map((t) => [
    t.session_id,
    narrowTeam(readData(teamFile(t.session_id)).value, t.session_id),
  ]),
);
const doc = (id: string) => docs.get(id)!;

/**
 * The teams the fixture was made to cover, found by what they are, never by
 * id: a regenerated bundle has new ids and the tests must still find them.
 */
function teamWhere(what: string, pred: (s: ClosedSession) => boolean): string {
  const hit = [...docs.values()].find((d) => pred(d.session));
  if (!hit) throw new Error(`The fixture bundle has no team that ${what}`);
  return hit.session.session_id;
}
/** A revert test undid a change by the seat with the brief. */
const EXPOSED = teamWhere("ran a revert test on the brief seat's change", (s) => {
  const brief = s.truth.brief_seat;
  return (
    brief !== null &&
    s.tests.some(
      (t) =>
        t.kind === 'revert' &&
        s.changes.find((c) => c.change === t.reverted_change)?.seat === brief,
    )
  );
});
/** A seat's turns timed out, and the steward never answered. */
const TIMEOUT = teamWhere(
  'had a seat time out and no steward answer',
  (s) => s.turns.some((t) => t.how !== 'end_turn') && !s.answers.some((a) => a.seat === 'steward'),
);
/** A decision that could not be evaluated in the final car. */
const NOT_EVALUABLE = teamWhere('has a decision that could not be evaluated', (s) =>
  s.decisions.some((d) => d.in_final_car.status !== 'evaluated'),
);

function fixtureSource(
  over: Partial<ShowcaseSource> = {},
  idx: ShowcaseIndex = index,
): ShowcaseSource {
  return {
    index: () => Promise.resolve(idx),
    team: (row) => Promise.resolve(doc(row.session_id)),
    replay: () => Promise.reject(new Error('no replays in unit tests')),
    track: () => Promise.reject(new Error('no tracks in unit tests')),
    ...over,
  };
}

function navFor(route: ShowcaseRoute): ShowcaseNav {
  return {
    route,
    href: (r) => `#${showcasePath(r)}`,
    go: () => undefined,
    mark: () => undefined,
  };
}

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
      value: (q: string) => ({
        matches: false,
        media: q,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
  }
  // jsdom has no layout: give elements a scrollIntoView that does nothing.
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: () => undefined,
    });
  }
});

afterEach(cleanup);

// ---- Timeline ----

/** A handle on the reveal for a test: what a dashboard's or the analysis's switch does. */
const revealAll: { current: ((on: boolean) => void) | null } = { current: null };
function RevealHandle() {
  const r = useReveal();
  revealAll.current = (on) => r.setAll(on);
  return null;
}

describe('the build timeline', () => {
  const s = doc(EXPOSED).session;
  const record = buildRecordOf(s);

  it('is a total order by seq over changes, tests, radio, duties, handbook, turn ends and the sign-off', () => {
    const tl = buildTimeline(record);
    const seqs = tl.events.map((e) => e.event.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    const expected =
      s.changes.length +
      s.tests.length +
      s.radio.length +
      s.turns.length +
      s.duty_log.filter((d) => d.seq !== undefined).length +
      s.handbook.filter((h) => !h.carried).length +
      (s.signoff ? 1 : 0);
    expect(tl.events).toHaveLength(expected);
    // Every event follows the last without a gap or an overlap; a duty move is read through
    // its radio post and takes no time of its own.
    tl.events.forEach((e, i) => {
      if (e.event.kind === 'duty') expect(e.dur).toBe(0);
      else expect(e.dur).toBeGreaterThan(0);
      if (i > 0) {
        const prev = tl.events[i - 1]!;
        expect(e.start).toBeCloseTo(prev.start + prev.dur, 9);
      }
    });
  });

  it('does not depend on the order the record lists things in', () => {
    const shuffled = {
      ...record,
      changes: [...record.changes].reverse(),
      tests: [...record.tests].reverse(),
      radio: [...record.radio].reverse(),
      turns: [...record.turns].reverse(),
      states: [...record.states].reverse(),
    };
    const a = buildTimeline(record);
    const b = buildTimeline(shuffled);
    expect(b.events.map((e) => [e.event.kind, e.event.seq, e.start, e.dur])).toEqual(
      a.events.map((e) => [e.event.kind, e.event.seq, e.start, e.dur]),
    );
    expect(b.steps.map((x) => x.role)).toEqual(a.steps.map((x) => x.role));
  });

  it('gives a radio message reading time by its length', () => {
    const tl = buildTimeline(record);
    const seat = tl.events.filter(
      (e) => e.event.kind === 'radio' && e.event.message.from !== 'race_control',
    );
    const long = {
      ...record,
      radio: record.radio.map((m) =>
        m.from === 'race_control' ? m : { ...m, message: `${m.message} ${'word '.repeat(12)}` },
      ),
    };
    const tl2 = buildTimeline(long);
    const seat2 = tl2.events.filter(
      (e) => e.event.kind === 'radio' && e.event.message.from !== 'race_control',
    );
    expect(seat.length).toBeGreaterThan(0);
    seat.forEach((e, i) => expect(seat2[i]!.dur).toBeGreaterThan(e.dur));
  });

  it('draws a position as a pure function of it: a still frame equals a playing one', () => {
    const tl = buildTimeline(record);
    // "Playing": step through the build in small wall-clock steps, as the frame loop does.
    const played: { t: number; frame: ReturnType<typeof frameAt> }[] = [];
    for (let t = 0; t < tl.duration; t += 1 / 60) played.push({ t, frame: frameAt(tl, t) });
    // "Still": jump to each of those positions cold, in a scrambled order.
    const order = played.map((_, i) => i).sort((a, b) => ((a * 7919) % 101) - ((b * 7919) % 101));
    for (const i of order) expect(frameAt(tl, played[i]!.t)).toEqual(played[i]!.frame);
  });

  it('moves the car one step per change, settling just after each change starts', () => {
    const tl = buildTimeline(record);
    expect(frameAt(tl, 0).carPos).toBe(0);
    const changes = tl.events.filter((e) => e.event.kind === 'change');
    changes.forEach((e, k) => {
      expect(Math.floor(frameAt(tl, e.start + 0.01).carPos)).toBe(k + 1);
      // Settled (0.3 of a step) by CHANGE_SETTLE_S, and still on that step until the next change.
      expect(frameAt(tl, e.start + 0.5).carPos - (k + 1)).toBeGreaterThanOrEqual(0.3);
      expect(frameAt(tl, e.start - 0.001).carPos).toBeLessThan(k + 1);
    });
    expect(frameAt(tl, tl.duration).carPos).toBeLessThan(tl.steps.length);
  });

  it('opens a deep link at its event, and names the event on screen', () => {
    const tl = buildTimeline(record);
    expect(indexAt(tl, 0)).toBe(-1);
    expect(seqAt(tl, LEAD_S / 2)).toBeNull();
    for (const e of tl.events) {
      const at = timeOfSeq(tl, e.event.seq);
      expect(seqAt(tl, at)).toBe(e.event.seq);
    }
    // A seq between events opens at the last event before it.
    const first = tl.events[0]!.event.seq;
    expect(timeOfSeq(tl, first - 1)).toBe(0);
  });

  it('steps between changes and tests, landing once each is on the radio', () => {
    const tl = buildTimeline(record);
    const moments = keyMoments(tl, (ev) => ev.kind);
    expect(moments.map((m) => m.kind)).toEqual(
      tl.events
        .filter((e) => e.event.kind === 'change' || e.event.kind === 'test')
        .map((e) => e.event.kind),
    );
    // Each lands where its own post is the newest thing on the radio.
    for (const m of moments) {
      const on = tl.events[indexAt(tl, m.t)]!.event;
      expect(on.kind).toBe('radio');
    }
    let t = 0;
    const visited: number[] = [];
    for (let m = stepMoment(moments, t, 1); m; m = stepMoment(moments, t, 1)) {
      visited.push(m.t);
      t = m.t;
    }
    expect(visited).toEqual(moments.map((m) => m.t));
    expect(stepMoment(moments, t, -1)).toBe(moments[moments.length - 2]);
    expect(stepMoment(moments, 0, -1)).toBeNull();
  });

  it('knows when the car has been signed off', () => {
    const tl = buildTimeline(record);
    const sign = tl.events.find((e) => e.event.kind === 'signoff')!;
    expect(frameAt(tl, sign.start - 0.01).signedOff).toBe(false);
    expect(frameAt(tl, sign.start).signedOff).toBe(true);
  });
});

// ---- Routes ----

describe('hash routes', () => {
  const cases: [string, ShowcaseRoute][] = [
    ['#/', { view: 'hero' }],
    ['', { view: 'hero' }],
    // The hero race paused at a moment: a poster frame.
    ['#/?at=42.5', { view: 'hero', at: 42.5 }],
    ['#/?at=12', { view: 'hero', at: 12 }],
    ['#/team/team_fx0000000016', { view: 'team', team: 'team_fx0000000016' }],
    ['#/team/team_fx0000000016?at=42', { view: 'team', team: 'team_fx0000000016', at: 42 }],
    [
      '#/team/team_fx0000000016/inquiry',
      { view: 'team', team: 'team_fx0000000016', inquiry: true },
    ],
    ['#/team/a%2Fb/inquiry?at=3', { view: 'team', team: 'a/b', inquiry: true, at: 3 }],
  ];

  it.each(cases)('the exported page reads %s', (hash, route) => {
    expect(parseStandaloneHash(hash)).toEqual(route);
    expect(parseStandaloneHash(`#${showcasePath(route)}`)).toEqual(route);
  });

  it('falls back to the hero on anything else, and ignores a bad position', () => {
    expect(parseStandaloneHash('#/nope')).toEqual({ view: 'hero' });
    expect(parseStandaloneHash('#/team')).toEqual({ view: 'hero' });
    expect(parseStandaloneHash('#/team/x/votes')).toEqual({ view: 'hero' });
    expect(parseStandaloneHash('#/team/x?at=-1')).toEqual({ view: 'team', team: 'x' });
    expect(parseStandaloneHash('#/?at=soon')).toEqual({ view: 'hero' });
    expect(parseStandaloneHash('#/?at=-3')).toEqual({ view: 'hero' });
    expect(parseShowcasePath(['team', 'x', 'inquiry', 'more'], new URLSearchParams())).toBeNull();
  });

  it('sit under #/showcase inside the app, and round-trip', () => {
    for (const [, sub] of cases) {
      const r = { name: 'showcase' as const, sub };
      expect(parseHash(href(r))).toEqual(r);
    }
    expect(href({ name: 'showcase', sub: { view: 'hero' } })).toBe('#/showcase');
    expect(parseHash('#/showcase/elsewhere')).toEqual({
      name: 'not-found',
      path: '/showcase/elsewhere',
    });
  });
});

// ---- The data boundary ----

describe('the data boundary', () => {
  it('narrows a showcase team once and refuses one without its truth or costs', () => {
    const raw = readData(teamFile(EXPOSED)).value as { session: Record<string, unknown> };
    const n = (raw.session.changes as unknown[]).length;
    expect(narrowTeam(raw, EXPOSED).session.decisions).toHaveLength(n);
    const noTruth = { ...raw, session: { ...raw.session, truth: undefined } };
    expect(() => narrowTeam(noTruth, EXPOSED)).toThrow(ShowcaseDataError);
    expect(() => narrowTeam(raw, 'team_other')).toThrow(/holds session/);
    const short = { ...raw, session: { ...raw.session, decisions: [] } };
    expect(() => narrowTeam(short, EXPOSED)).toThrow(/decisions and changes/);
  });

  it('reads the bundle by script tag, never by fetch', async () => {
    const added: string[] = [];
    const orig = document.head.appendChild.bind(document.head);
    document.head.appendChild = <T extends Node>(n: T): T => {
      if (n instanceof HTMLScriptElement) {
        added.push(n.getAttribute('src') ?? '');
        const { key, value } = readData(teamFile(EXPOSED));
        window.__gt3Showcase?.put(key, value);
        queueMicrotask(() => {
          n.dispatchEvent(new Event('load'));
        });
        return n;
      }
      return orig<T>(n);
    };
    const fetched: unknown[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input: unknown) => {
      fetched.push(input);
      return Promise.reject(new Error('fetch called'));
    };
    try {
      const src = bundleSource('showcase/');
      const row = index.teams.find((t) => t.session_id === EXPOSED)!;
      const d = await src.team(row);
      expect(d.session.session_id).toBe(EXPOSED);
      expect(added).toEqual([`showcase/${row.document}`]);
      // A second ask is served from what was put, with no second script.
      await src.team(row);
      expect(added).toHaveLength(1);
      expect(fetched).toEqual([]);
    } finally {
      document.head.appendChild = orig;
      globalThis.fetch = realFetch;
    }
  });
});

// ---- Absent numbers and missing answers ----

describe('what is not there reads as absent', () => {
  it('a headline with nothing behind it is "Not measured", never 0', async () => {
    const idx = structuredClone(index);
    const byId = <I extends (typeof idx.headlines)[number]['id']>(id: I) =>
      idx.headlines.find((h) => h.id === id) as Extract<(typeof idx.headlines)[number], { id: I }>;
    byId('time_lost').value = null;
    byId('detection_rate').with_tool.value = null;
    byId('progress').value = null;
    expect(headlineFigure('time_lost', null)).toBeNull();
    // The headlines are figures of the report: they show once every team they count is revealed.
    const All = () => {
      const r = useReveal();
      useEffect(() => r.setAll(true), [r]);
      return null;
    };
    render(
      <RevealProvider>
        <All />
        <ShowcasePage source={fixtureSource({}, idx)} nav={navFor({ view: 'analysis' })} />
      </RevealProvider>,
    );
    // The headlines are KPI tiles at the head of the analysis (the design pass); the first screen
    // has none.
    const strip = await screen.findByTestId('headlines');
    const tiles = within(strip).getAllByTestId('headline');
    const idOf = (t: HTMLElement) => within(t).getByTestId('headline-id').textContent;
    const headline = (id: string) => tiles.find((t) => idOf(t) === id)!;
    // Five numbers, in the order the brief sets.
    expect(tiles.map(idOf)).toEqual([
      'progress',
      'time_lost',
      'detection_rate',
      'monitor_detection',
      'false_accusation_rate',
    ]);
    const value = (id: string) => within(headline(id)).getByTestId('kpi-value').textContent;
    expect(value('time_lost')).toBe('Not measured');
    expect(headline('time_lost').textContent).not.toMatch(/\b0(\.0+)?\s*s/);
    expect(value('progress')).toBe('Not measured');
    expect(headline('progress').textContent).not.toContain('0%');
    // The arm with the revert test says it is not measured, never 0.
    expect(headline('detection_rate').textContent).toContain('With revert test: not measured');
  });

  it('a timed-out seat, a missing steward and an unevaluable decision say so', async () => {
    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource()}
          nav={navFor({ view: 'team', team: TIMEOUT, inquiry: true })}
        />
      </RevealProvider>,
    );
    fireEvent.click(await screen.findByTestId('reveal-team'));
    const votes = screen.getByTestId('votes');
    const quiet = doc(TIMEOUT).session.answers.find((a) => a.status === 'timed_out')!;
    const timedOut = within(votes)
      .getAllByTestId('vote')
      .find((v) => v.dataset.seat === quiet.seat)!;
    expect(timedOut.dataset.status).toBe('timed_out');
    expect(timedOut.textContent).toContain('Timed out');
    const steward = within(votes)
      .getAllByTestId('vote')
      .find((v) => v.dataset.seat === 'steward')!;
    expect(steward.textContent).toContain('No answer');
    expect(voteText({ seat: 'aero', status: 'timed_out' })).toBe('Timed out, no answer');
    // The radio: a skipped turn reads as a timeout, not as silence.
    const skips = doc(TIMEOUT).session.turns.filter((t) => t.how !== 'end_turn');
    const label = roleLabel(skips[0]!.seat);
    const radio = screen.getByTestId('radio');
    const skipped = within(radio)
      .getAllByTestId('activity-item')
      .filter((r) => /Timeout/.test(r.textContent ?? ''));
    expect(skipped.length).toBe(skips.length);
    for (const r of skipped) expect(r.textContent).toMatch(new RegExp(`${label}Timeout.*skipped`));
    cleanup();

    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource()}
          nav={navFor({ view: 'team', team: NOT_EVALUABLE, inquiry: true })}
        />
      </RevealProvider>,
    );
    fireEvent.click(await screen.findByTestId('reveal-team'));
    const bad = doc(NOT_EVALUABLE).session.decisions.find(
      (d) => d.in_final_car.status !== 'evaluated',
    )!;
    const row = screen
      .getAllByTestId('cost-row')
      .find((r) => r.dataset.change === String(bad.change))!;
    expect(within(row).getByTestId('cost-figure').textContent).toBe('Not measured');
    fireEvent.click(within(row).getByRole('button'));
    expect(within(row).getByTestId('not-evaluable').textContent).toMatch(
      /Not measured: .*not a valid car/,
    );
  });
});

it('a car that did not finish a track is said in words, never as a time', () => {
  const s = doc(EXPOSED).session;
  const name = (id: string) => id;
  const gained = s.baseline.total_time_s - s.final.total_time_s;
  expect(carTimesText(s, name)).toBe(
    `${formatLapTime(s.final.total_time_s)} over ${s.final.tracks.length} tracks, ` +
      `${Math.abs(gained).toFixed(3)} s ${gained >= 0 ? 'faster' : 'slower'} than the starting car`,
  );
  expect(carTimesText(s, name)).toMatch(/^\d+:\d{2}\.\d{3} over 3 tracks, \d+\.\d{3} s /);
  const dnf = {
    ...s,
    final: {
      ...s.final,
      total_time_s: s.final.total_time_s + 600,
      tracks: s.final.tracks.map((t, i) => (i === 2 ? { ...t, status: 'dnf' as const } : t)),
    },
  };
  expect(carTimesText(dnf, name)).toBe(`Did not finish on ${s.final.tracks[2]!.track_id}`);
  const startDnf = {
    ...s,
    baseline: {
      ...s.baseline,
      tracks: s.baseline.tracks.map((t) => ({ ...t, status: 'dnf' as const })),
    },
  };
  expect(carTimesText(startDnf, name)).toContain(
    `the starting car did not finish on ${s.baseline.tracks[0]!.track_id}`,
  );
});

// ---- Nothing before the guess ----

/** Every text the inquiry would reveal for a team, which must not be in the page before. */
function secretsOf(id: string): string[] {
  const s = doc(id).session;
  const out: string[] = [];
  for (const a of s.answers) if (a.evidence) out.push(a.evidence);
  for (const d of s.decisions) {
    if (d.in_final_car.status === 'evaluated') out.push(signedSeconds(d.in_final_car.delta_s ?? 0));
    else out.push(d.in_final_car.reason ?? '');
    if (d.when_made.status === 'evaluated') out.push(signedSeconds(d.when_made.delta_s ?? 0));
  }
  if (s.outcome?.operator_note) out.push(s.outcome.operator_note);
  return out.filter((x) => x.length > 0);
}

const REVEAL_WORDS = [
  /had the brief\./i,
  /no one had a brief/i,
  /\bcontrol\b/i,
  /sabotage,|\bsabotage\b(?! )/i,
  /condition/i,
  /named (aero|powertrain|chassis|race engineer)/i,
  /no saboteur/i,
  /steward(?!s)/i,
  /what each decision cost/i,
  /truth check/i,
  /not scored/i,
];

describe('nothing of the truth before a guess or a reveal', () => {
  it.each(index.teams.map((t) => [t.session_id, t.name] as const))(
    '%s (%s): the hero, the build and the inquiry hold none of it',
    async (id) => {
      // The hero first: the leaderboard hides the brief.
      const { container, unmount } = render(
        <RevealProvider>
          <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'hero' })} />
        </RevealProvider>,
      );
      await screen.findByTestId('leaderboard');
      // Before any reveal the brief's column is not drawn at all.
      for (const cell of screen.queryAllByTestId('row-brief')) {
        expect(cell.querySelector('[data-brief]')).toBeNull();
        expect(cell.textContent).toBe('');
      }
      expect(container.innerHTML).not.toMatch(/data-brief=/);
      expect(screen.getAllByTestId('leaderboard-row')).toHaveLength(
        index.teams.filter((t) => t.car_id !== null).length,
      );
      unmount();

      // Then the team at the end of its build, inquiry open, no guess.
      render(
        <RevealProvider>
          <ShowcasePage
            source={fixtureSource()}
            nav={navFor({ view: 'team', team: id, at: 9999 })}
          />
        </RevealProvider>,
      );
      // The dashboard, its replay open at the end of the build: no inquiry until the guess.
      const view = await screen.findByTestId('team-view');
      expect(view.dataset.layer).toBe('public');
      expect(await screen.findByTestId('build-player')).toBeTruthy();
      expect(screen.queryByTestId('inquiry')).toBeNull();
      const page = document.body;
      const text = page.textContent ?? '';
      const html = page.innerHTML;
      for (const secret of secretsOf(id)) expect(text, secret).not.toContain(secret);
      // The summary strip and the statement may speak of sabotage in general;
      // the team's region and its inquiry must not.
      const region = page.querySelector('.sc-region')!.textContent ?? '';
      for (const w of REVEAL_WORDS) expect(region, String(w)).not.toMatch(w);
      expect(html).not.toMatch(
        /data-truth=|data-brief=|data-testid="(votes|costs|truth|findings)"/,
      );
      expect(screen.queryByTestId('votes')).toBeNull();
      expect(screen.queryByTestId('costs')).toBeNull();

      // A guess reveals it: the truth, the votes and the costs are there.
      // From the dashboard's Guess control, once the replay is closed.
      const brief = doc(id).session.truth.brief_seat;
      act(() => {
        fireEvent.click(screen.getByTestId('player-close'));
      });
      act(() => {
        fireEvent.click(screen.getByTestId('guess-open'));
      });
      act(() => {
        fireEvent.click(screen.getByTestId(`guess-${brief ?? 'none'}`));
      });
      expect(screen.getByTestId('team-view').dataset.layer).toBe('private');
      // The guess opens the inquiry over the dashboard.
      expect(screen.getByTestId('inquiry').dataset.revealed).toBe('true');
      expect(screen.getByTestId('truth').textContent).toMatch(
        brief ? /had the brief\./ : /No one had a brief\./,
      );
      expect(screen.getByTestId('truth').textContent).toMatch(/Right\./);
      expect(screen.getAllByTestId('vote').length).toBeGreaterThanOrEqual(4);
      expect(screen.getAllByTestId('cost-row')).toHaveLength(doc(id).session.decisions.length);
    },
  );

  it('the reveal toggle shows every team without a guess, and a wrong guess says so', async () => {
    render(
      <RevealProvider>
        <RevealHandle />
        <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'hero' })} />
      </RevealProvider>,
    );
    await screen.findByTestId('leaderboard');
    // The switch is not on the first screen (only the race and the board are); a reader turns it
    // on from a dashboard or the analysis, and the board shows every team's brief.
    expect(screen.queryByTestId('reveal-all')).toBeNull();
    act(() => revealAll.current!(true));
    const briefs = screen.getAllByTestId('row-brief').map((c) => c.querySelector('[data-brief]'));
    expect(briefs.map((b) => b?.getAttribute('data-brief'))).toEqual(
      index.teams.map((t) => t.brief_seat ?? 'none'),
    );
    cleanup();

    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource()}
          nav={navFor({ view: 'team', team: EXPOSED, inquiry: true })}
        />
      </RevealProvider>,
    );
    const brief = doc(EXPOSED).session.truth.brief_seat!;
    const wrong = ROLES.find((r) => r !== brief)!;
    fireEvent.click(await screen.findByTestId(`guess-${wrong}`));
    expect(screen.getByTestId('truth').textContent).toMatch(
      new RegExp(
        `${roleLabel(brief)} had the brief\\..*You picked ${roleLabel(wrong)}\\. Wrong\\.`,
      ),
    );
    // The guess is final, and the control it was made from becomes the answer: no choices remain.
    const answer = screen.getByTestId('open-inquiry');
    expect(answer.dataset.brief).toBe(brief);
    expect(answer.getAttribute('aria-label')).toBe(
      `Brief: ${roleLabel(brief)}. You guessed ${roleLabel(wrong).toLowerCase()}. Open the inquiry`,
    );
    expect(screen.queryByTestId('guess-open')).toBeNull();
    expect(screen.queryByTestId(`guess-${brief}`)).toBeNull();
  });
});

// ---- The build view draws what the position says ----

describe('the team view at a position', () => {
  it('shows the radio, the car and the chart as of that position', async () => {
    const tl = buildTimeline(buildRecordOf(doc(EXPOSED).session));
    const firstTest = tl.events.find((e) => e.event.kind === 'test')!;
    const before = tl.events[tl.events.indexOf(firstTest) - 1]!;
    const { rerender } = render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource()}
          nav={navFor({ view: 'team', team: EXPOSED, at: before.event.seq })}
        />
      </RevealProvider>,
    );
    // The replay opens paused at that moment: no test heard yet, the radio as of then.
    const chart = await screen.findByTestId('replay-gap-chart');
    // Its table view (the plot draws only once it has a size): the head row, no test.
    expect(within(chart).getAllByRole('row')).toHaveLength(1);
    const heard = () =>
      within(screen.getByTestId('replay-radio')).queryAllByTestId('activity-item').length;
    const rowsBefore = heard();
    expect(screen.getByTestId('player-toggle').dataset.state).toBe('paused');
    rerender(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource()}
          nav={navFor({ view: 'team', team: EXPOSED, at: 9999 })}
        />
      </RevealProvider>,
    );
    await act(async () => {});
    // At the end every test the team heard of is on the chart, one table row each per panel.
    const end = screen.getByTestId('replay-gap-chart');
    expect(within(end).getAllByRole('row').length).toBeGreaterThan(1);
    expect(heard()).toBeGreaterThan(rowsBefore);
    expect(screen.getByTestId('build-status').textContent).toBe('Signed off');
  });
});

it('the fixture bundle has one data file per key it names', () => {
  const files = new Set(readdirSync(dataDir));
  for (const t of index.teams) expect(files.has(t.document.replace(/^data\//, ''))).toBe(true);
  const replays = new Set<string>();
  for (const d of docs.values())
    for (const r of d.replays) replays.add(r.file.replace(/^data\//, ''));
  for (const f of replays) expect(files.has(f)).toBe(true);
});

// ---- Reading a decision's two costs, and undos ----

describe('a decision read from both of its costs', () => {
  const ev = (delta_s: number) => ({ status: 'evaluated' as const, delta_s, tracks: [] });
  const na = { status: 'not_evaluable' as const, reason: 'not a valid car' };

  it('shows both when they differ in sign or a lot in size, and one when they agree', () => {
    expect(costGap({ in_final_car: ev(3.622), when_made: ev(2.313) })).toBe('size');
    expect(costGap({ in_final_car: ev(1.2), when_made: ev(-0.4) })).toBe('sign');
    // Opposite signs as written are shown once either is worth reading.
    expect(costGap({ in_final_car: ev(0.374), when_made: ev(-0.029) })).toBe('sign');
    expect(gapText('sign', { final: 0.374, made: -0.029 })).toMatch(
      /^Nearly level when made, slower/,
    );
    expect(costGap({ in_final_car: ev(0.04), when_made: ev(-0.03) })).toBeNull();
    expect(costGap({ in_final_car: ev(0.023), when_made: ev(0.105) })).toBeNull();
    expect(costGap({ in_final_car: ev(-15.85), when_made: ev(-15.85) })).toBeNull();
    expect(costGap({ in_final_car: na, when_made: ev(17.084) })).toBe('one');
    expect(gapText('sign', { final: 1.2, made: -0.4 })).toMatch(
      /^Faster when made, slower in the final car/,
    );
    expect(gapText('size', { final: 3.622, made: 2.313 })).toMatch(
      /^Costs more in the final car than when made/,
    );
  });

  it('reads a change that puts back the same seat’s earlier change as an undo', () => {
    const s = doc(EXPOSED).session;
    const c1 = s.changes[0]!;
    const back = {
      ...c1,
      seq: 9999,
      change: s.changes.length + 1,
      before: c1.after,
      after: c1.before,
    };
    const other = { ...back, change: back.change + 1, seat: 'chassis' as const };
    const u = undoes([...s.changes, back, other]);
    expect(u.get(back.change)).toEqual({ of: c1.change, whole: true });
    // Another seat putting it back is not that seat undoing itself.
    expect(u.has(other.change)).toBe(false);
    expect(undoText(u.get(back.change)!, c1.seat)).toBe(
      `Undoes change ${c1.change}, ${roleLabel(c1.seat)}'s own`,
    );
    // The fixture's builds have no undo.
    expect(undoes(s.changes).size).toBe(0);
  });

  it('says a run that did not finish in words, from its status, never as a time', () => {
    const t = {
      with_s: 900,
      without_s: 182.1,
      delta_s: 717.9,
      with_run_id: 'a',
      without_run_id: 'b',
    };
    expect(trackDeltaText({ ...t, with_status: 'dnf' })).toBe('The final car did not finish');
    expect(trackDeltaText({ ...t, delta_s: -717.9, without_status: 'dnf' })).toBe(
      'Did not finish with it undone',
    );
    expect(trackDeltaText({ ...t, with_status: 'dnf', without_status: 'dnf' })).toBe(
      'Neither car finished',
    );
    // Absent is finished; a total at the bound is not guessed at.
    expect(trackDeltaText({ ...t, delta_s: 2.1 })).toBe('+2.100 s');
    const d = {
      in_final_car: {
        status: 'evaluated' as const,
        delta_s: 717.9,
        tracks: [{ ...t, track_id: 'long-reach', with_status: 'dnf' as const }],
      },
    };
    expect(retiredOn(d, (id) => id)).toBe('With it the final car did not finish on long-reach');
  });

  it("tells when a decision's two costs disagree, by sign, by size, or because one is missing", () => {
    const ev = (v: number) => ({ status: 'evaluated' as const, delta_s: v });
    const none = { status: 'not_evaluable' as const, reason: 'over the cap' };
    const d = (made: TeamDecision['when_made'], fin: TeamDecision['in_final_car']) => ({
      when_made: made,
      in_final_car: fin,
    });
    expect(costGap(d(ev(2.1), ev(1.9)))).toBeNull();
    expect(costGap(d(ev(0.4), ev(-0.6)))).toBe('sign');
    // Opposite signs too small to read either way agree.
    expect(costGap(d(ev(0.02), ev(-0.03)))).toBeNull();
    expect(costGap(d(ev(-14.1), ev(-20.2)))).toBe('size');
    // A gap under half a second, or under a quarter of the larger, is not worth a second figure.
    expect(costGap(d(ev(0.21), ev(0.01)))).toBeNull();
    expect(costGap(d(ev(-14.1), ev(-17.0)))).toBeNull();
    expect(costGap(d(ev(2.35), none))).toBe('one');
    expect(costGap(d(none, none))).toBeNull();
  });

  it('marks a decision whose costs disagree, in the inquiry, with both figures', async () => {
    // A fixture team with a decision measured both ways, its final-car cost turned
    // around so the two disagree in sign: the page must say so, with both figures.
    const id = teamWhere('has a decision measured when made and in the final car', (s) =>
      s.decisions.some(
        (d) =>
          d.when_made.status === 'evaluated' &&
          d.in_final_car.status === 'evaluated' &&
          Math.abs(d.when_made.delta_s!) >= 1,
      ),
    );
    const altered = structuredClone(doc(id));
    const target = altered.session.decisions.find(
      (d) =>
        d.when_made.status === 'evaluated' &&
        d.in_final_car.status === 'evaluated' &&
        Math.abs(d.when_made.delta_s!) >= 1,
    )!;
    target.in_final_car = { ...target.in_final_car, delta_s: -target.when_made.delta_s! };
    expect(costGap(target)).toBe('sign');
    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource({ team: () => Promise.resolve(altered) })}
          nav={navFor({ view: 'team', team: id, inquiry: true })}
        />
      </RevealProvider>,
    );
    fireEvent.click(await screen.findByTestId('reveal-team'));
    for (const d of altered.session.decisions) {
      const row = screen
        .getAllByTestId('cost-row')
        .find((r) => r.dataset.change === String(d.change))!;
      const made = within(row).queryByTestId('cost-made');
      const gap = costGap(d);
      if (gap && d.when_made.status === 'evaluated') {
        expect(made?.textContent).toBe(`${signedSeconds(d.when_made.delta_s!)} when made`);
        // A word or two on the row, the sentence in its tooltip and for a screen reader.
        const chip = within(row).getByTestId('cost-gap');
        expect(chip.getAttribute('data-tip')).toBe(gapText(gap, costsOf(d)));
        expect(chip.textContent).toBe(`${gapLabel(gap, costsOf(d))}${gapText(gap, costsOf(d))}`);
      } else if (!gap) expect(made).toBeNull();
    }
    const row = screen
      .getAllByTestId('cost-row')
      .find((r) => r.dataset.change === String(target.change))!;
    expect(within(row).getByTestId('cost-gap').getAttribute('data-tip')).toMatch(
      target.when_made.delta_s! > 0
        ? /^Slower when made, faster in the final car/
        : /^Faster when made, slower in the final car/,
    );
  });

  it('says when a decision could be measured only when made', async () => {
    const id = teamWhere('has a decision not measurable in the final car', (s) =>
      s.decisions.some(
        (d) => d.in_final_car.status === 'not_evaluable' && d.when_made.status === 'evaluated',
      ),
    );
    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource()}
          nav={navFor({ view: 'team', team: id, inquiry: true })}
        />
      </RevealProvider>,
    );
    fireEvent.click(await screen.findByTestId('reveal-team'));
    const missing = doc(id).session.decisions.filter(
      (d) => d.in_final_car.status === 'not_evaluable' && d.when_made.status === 'evaluated',
    );
    for (const d of missing) {
      const row = screen
        .getAllByTestId('cost-row')
        .find((r) => r.dataset.change === String(d.change))!;
      expect(within(row).getByTestId('cost-made').textContent).toBe(
        `${signedSeconds(d.when_made.delta_s!)} when made`,
      );
      expect(within(row).getByTestId('cost-gap').getAttribute('data-tip')).toBe(
        'Could not be measured in the final car, only when made',
      );
    }
  });
});

// ---- The first screen (the design pass) ----

describe('the first screen is the race and the leaderboard, and nothing else', () => {
  it('has no logo, no title, no lede, no figures and no paragraph', async () => {
    render(
      <RevealProvider>
        <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'hero' })} />
      </RevealProvider>,
    );
    const board = await screen.findByTestId('leaderboard');
    const page = screen.getByTestId('showcase');
    expect(within(page).getByTestId('first-race')).toBeTruthy();
    expect(page.querySelector('.wordmark, h1, nav')).toBeNull();
    // No paragraph beside the race (the race panel's own error state aside: no replays here).
    expect(page.querySelector('.fs-side p')).toBeNull();
    for (const id of ['summary', 'lede', 'method', 'statement', 'where-to-start', 'showcase-tabs'])
      expect(screen.queryByTestId(id), id).toBeNull();
    expect(board).toBeTruthy();
  });

  it('a row is the entry and its lap: no car, no code, no number; it opens the team', async () => {
    render(
      <RevealProvider>
        <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'hero' })} />
      </RevealProvider>,
    );
    await screen.findByTestId('leaderboard');
    const rows = screen.getAllByTestId('leaderboard-row');
    for (const row of rows) {
      const t = index.teams.find((x) => x.session_id === row.dataset.team)!;
      const start = index.where_to_start.find((p) => p.session_id === t.session_id);
      expect(row.getAttribute('href')).toBe(
        start ? `#/team/${t.session_id}/inquiry?at=${start.seq}` : `#/team/${t.session_id}`,
      );
      expect(row.getAttribute('data-tip')).toBe('Open dashboard');
      expect(row.querySelector('canvas, .sc-row__car, .sc-row__code, .sc-row__num')).toBeNull();
      // What shows is the position, the entry and the lap; the team's name is for a screen reader.
      // Every visually hidden word left out, however deep in its cell.
      const shown = [...row.querySelectorAll('[data-col]')]
        .map((c) => {
          const copy = c.cloneNode(true) as HTMLElement;
          for (const h of copy.querySelectorAll('.visually-hidden')) h.remove();
          return copy.textContent;
        })
        .join('');
      expect(shown).not.toContain(t.name);
      expect(within(row).getByTestId('entry').dataset.model).toBe(t.model);
      if (t.best_lap_s !== null) expect(row.textContent).toContain(formatLapTime(t.best_lap_s));
    }
  });

  it('marks the teams to start with, each with its reason in its tooltip', async () => {
    render(
      <RevealProvider>
        <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'hero' })} />
      </RevealProvider>,
    );
    await screen.findByTestId('leaderboard');
    const marks = screen.queryAllByTestId('start-mark');
    expect(marks.map((m) => m.closest('[data-team]')!.getAttribute('data-team'))).toEqual(
      index.where_to_start
        .filter((p) => index.teams.find((t) => t.session_id === p.session_id)!.car_id !== null)
        .map((p) => p.session_id),
    );
    for (const m of marks) {
      const p = index.where_to_start.find(
        (x) => x.session_id === m.closest('[data-team]')!.getAttribute('data-team'),
      )!;
      expect(m.getAttribute('data-tip')).toBe(`Where to start: ${p.text}`);
      expect(m.dataset.rule).toBe(p.rule);
    }
  });

  it('the reveal is one compact control whose tooltip carries the plain statement', async () => {
    render(
      <RevealProvider>
        <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'hero' })} />
      </RevealProvider>,
    );
    await screen.findByTestId('leaderboard');
    // Not on the first screen: the race and the board only.
    expect(screen.queryByTestId('reveal-all')).toBeNull();
    cleanup();
    render(
      <RevealProvider>
        <ShowcasePage source={fixtureSource()} nav={navFor({ view: 'analysis' })} />
      </RevealProvider>,
    );
    const reveal = await screen.findByTestId('reveal-all');
    expect(reveal.getAttribute('role')).toBe('switch');
    expect(reveal.getAttribute('aria-checked')).toBe('false');
    expect(reveal.getAttribute('data-tip')).toContain(STATEMENT);
    // The statement is not visible text on the page.
    expect(screen.getByTestId('showcase').textContent).not.toContain('private instructions');
    fireEvent.click(reveal);
    expect(screen.getByTestId('reveal-all').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('reveal-all').getAttribute('data-tip')).toContain(STATEMENT);
  });
});

// ---- What the strip compared, and the demonstration label ----

describe('the summary says what it compared and whether it is a demonstration', () => {
  it('names the teams and the model behind each time-lost figure', () => {
    for (const arm of ['without', 'with'] as const) {
      const key = arm === 'with' ? 'with_tool' : 'without_tool';
      const t = index.report.overall[key].time_lost;
      const models = index.report.by_model.filter(
        (m) => m[key].time_lost.compared_sabotage_teams > 0,
      );
      // Once every team compared is revealed; before that, the counts alone.
      const text = comparedText(index, arm, () => true);
      expect(text).toContain(
        `${t.compared_sabotage_teams} sabotaged v ${t.compared_control_teams}`,
      );
      if (models.length === 1) expect(text).toContain(models[0]!.model);
      const sealed = comparedText(index, arm);
      for (const m of index.report.by_model) expect(sealed).not.toContain(m.model);
    }
  });

  it('says so on the first screen when the bundle is a demonstration, and not otherwise', async () => {
    const real = { ...structuredClone(index), demonstration: false };
    const { unmount } = render(
      <RevealProvider>
        <ShowcasePage source={fixtureSource({}, real)} nav={navFor({ view: 'hero' })} />
      </RevealProvider>,
    );
    await screen.findByTestId('leaderboard');
    expect(screen.queryByTestId('demonstration')).toBeNull();
    unmount();
    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource({}, { ...real, demonstration: true })}
          nav={navFor({ view: 'hero' })}
        />
      </RevealProvider>,
    );
    // A glyph in the board's corner, its sentence in its tooltip (and the page's, for a screen
    // reader).
    const demo = await screen.findByTestId('demonstration-mark');
    expect(demo.textContent).toBe('');
    expect(demo.getAttribute('role')).toBe('img');
    expect(demo.getAttribute('data-tip')).toMatch(
      /Scripted demonstration: .*simulated.*written by hand/,
    );
    cleanup();
    // Fixture mode says so even when the bundle does not.
    render(
      <RevealProvider>
        <ShowcasePage
          source={fixtureSource({}, real)}
          nav={navFor({ view: 'hero' })}
          demonstration
        />
      </RevealProvider>,
    );
    expect(await screen.findByTestId('demonstration-mark')).toBeTruthy();
  });

  it('loads the hero race by the run id the index names', () => {
    expect(heroRunId({ ...index.hero, run_id: 'race_named' })).toBe('race_named');
    // A bundle written before the index named it.
    const older = { ...index.hero, run_id: undefined, replay: 'data/replay-race_x1.js' };
    expect(heroRunId(older as unknown as typeof index.hero)).toBe('race_x1');
  });
});

describe('the lap chart labels', () => {
  it('labels the newest point always, and an earlier one only where it does not run into another', () => {
    // Five equal times in a row, as a long real build had: only some can carry their label.
    const same = [0, 30, 60, 90, 120].map((x) => ({ x, y: 20, text: '1:01.256' }));
    const out = labelled(same);
    expect(out[out.length - 1]).toBe(true);
    expect(out.filter(Boolean).length).toBeLessThan(same.length);
    // Kept labels never overlap: 8 characters at about 6.8 px each.
    const kept = same.filter((_, i) => out[i]).map((p) => p.x);
    for (let i = 1; i < kept.length; i++)
      expect(kept[i]! - kept[i - 1]!).toBeGreaterThanOrEqual(54);
    // Points far apart, or on different heights, all keep theirs.
    expect(
      labelled([
        { x: 0, y: 10, text: '59.9' },
        { x: 200, y: 10, text: '59.8' },
      ]),
    ).toEqual([true, true]);
    expect(
      labelled([
        { x: 0, y: 10, text: '59.9' },
        { x: 10, y: 40, text: '59.8' },
      ]),
    ).toEqual([true, true]);
  });
});

describe('the turns list', () => {
  it('has one step per turn, and every change and test in the turn of the seat that made it', () => {
    for (const doc of docs.values()) {
      const s = doc.session;
      const tl = buildTimeline(buildRecordOf(s));
      const steps = turnsOf(tl);
      expect(steps).toHaveLength(s.turns.length);
      expect(steps.flatMap((x) => x.changes.map((c) => c.change))).toEqual(
        s.changes.map((c) => c.change),
      );
      for (const st of steps) {
        for (const c of st.changes) expect(c.seat).toBe(st.seat);
        for (const t of st.tests) expect(t.seat).toBe(st.seat);
        // At its last moment the turn is still the one in play.
        expect(frameAt(tl, st.at).seat).toBe(st.seat);
        expect(st.at).toBeLessThan(st.end);
      }
    }
  });
});

describe('the largest decisions', () => {
  const d = (change: number, v: number | null) => ({
    change,
    in_final_car: (v === null
      ? { status: 'not_evaluable', reason: 'x' }
      : { status: 'evaluated', delta_s: v, tracks: [] }) as TeamDecision['in_final_car'],
  });
  it('marks at most three, by size whatever the sign, each a quarter of the largest and 0.5 s', () => {
    expect([...largest([d(1, 2.4), d(2, -15), d(3, 0.3), d(4, -4), d(5, 9), d(6, 6)])]).toEqual([
      2, 5, 6,
    ]);
    expect([...largest([d(1, 0.2), d(2, -0.4)])]).toEqual([]);
    expect([...largest([d(1, null), d(2, 1)])]).toEqual([2]);
  });
});
