// @vitest-environment jsdom
/**
 * An open bundle (SPEC "Open bundles"; `open: true` in the index, `gt3 export-showcase --open`):
 * every team reads as revealed from the first render, and the page draws no guess, no reveal
 * control, nothing sealed, no settings tag and no inquiry sheet: the inquiry is a panel of the
 * dashboard. Without the flag the page is unchanged (the reveal rule's own tests hold it).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  narrowIndex,
  narrowTeam,
  type ShowcaseIndex,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import {
  OPEN_REVEAL,
  OpenBundle,
  RevealProvider,
  useOpenBundle,
  useReveal,
  type RevealState,
} from '../src/showcase/reveal';
import { showcasePath, type ShowcaseRoute } from '../src/showcase/route';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import { notableSettings } from '../src/showcase/build';
import { buildRecordOf } from '../src/showcase/data';

const bundleDir = join(import.meta.dirname, '..', 'fixtures', 'showcase');

function readData(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(join(bundleDir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}

const closed = narrowIndex(readData('data/index.js'));
const opened: ShowcaseIndex = { ...closed, open: true };
const docs = new Map<string, TeamDoc>(
  closed.teams.map((t) => [t.session_id, narrowTeam(readData(t.document), t.session_id)]),
);
const doc = (id: string) => docs.get(id)!;
const sabotaged = closed.teams.filter((t) => doc(t.session_id).session.truth.brief_seat !== null);
/** A sabotaged team whose settings would draw tags on a closed page. */
const tagged = closed.teams.find(
  (t) => notableSettings(buildRecordOf(doc(t.session_id).session).settings).length > 0,
);

function source(idx: ShowcaseIndex): ShowcaseSource {
  return {
    index: () => Promise.resolve(idx),
    team: (row) => Promise.resolve(doc(row.session_id)),
    replay: () => Promise.reject(new Error('no replays in unit tests')),
    track: () => Promise.reject(new Error('no tracks in unit tests')),
  };
}

const navFor = (route: ShowcaseRoute): ShowcaseNav => ({
  route,
  href: (r) => `#${showcasePath(r)}`,
  go: () => undefined,
  mark: () => undefined,
});

function page(idx: ShowcaseIndex, route: ShowcaseRoute) {
  return render(
    <RevealProvider>
      <ShowcasePage source={source(idx)} nav={navFor(route)} />
    </RevealProvider>,
  );
}

/** What an open page must not hold: test ids of the guess, the reveal and the seals. */
const FORBIDDEN =
  /data-testid="(guess[^"]*|reveal[^"]*|open-inquiry|inquiry-sheet|team-settings|start-mark|row-brief|[^"]*sealed[^"]*)"|data-sealed="true"/;
/** The reveal's words, in what the page itself writes (labels, tooltips, screen-reader text). */
const WORDS = /\b(guess\w*|reveal\w*|sealed)\b/i;

/** The page's own words: text, labels and tooltips outside the record's quoted data. */
function ownWords(root: ParentNode): string[] {
  const data =
    '[data-testid="radio"], .sc-vote__said, .clamp, .sc-quote, [data-testid="handbook"], q';
  const out: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode())
    if (!n.parentElement?.closest(data)) out.push(n.textContent ?? '');
  for (const el of root.querySelectorAll('[aria-label], [aria-description], [data-tip]'))
    if (!el.closest(data))
      for (const a of ['aria-label', 'aria-description', 'data-tip'])
        out.push(el.getAttribute(a) ?? '');
  return out.filter((s) => WORDS.test(s));
}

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
});

afterEach(cleanup);

describe('the open reveal state', () => {
  function Probe({ out }: { out: { r?: RevealState; open?: boolean } }) {
    out.r = useReveal();
    out.open = useOpenBundle();
    return null;
  }
  const mount = (node: ReactNode) => render(<>{node}</>);

  it('reads every team as revealed, and a guess, a show or the switch changes nothing', () => {
    const out: { r?: RevealState; open?: boolean } = {};
    mount(
      <RevealProvider>
        <OpenBundle open>
          <Probe out={out} />
        </OpenBundle>
      </RevealProvider>,
    );
    expect(out.open).toBe(true);
    expect(out.r).toBe(OPEN_REVEAL);
    expect(out.r!.isRevealed('any-team')).toBe(true);
    expect(out.r!.all).toBe(true);
    act(() => {
      out.r!.guess('any-team', 'aero');
      out.r!.show('any-team');
      out.r!.setAll(false);
    });
    expect(out.r!.guesses).toEqual({});
    expect(out.r!.all).toBe(true);
  });

  it('without the flag the page’s own reveal state stands, closed', () => {
    const out: { r?: RevealState; open?: boolean } = {};
    mount(
      <RevealProvider>
        <OpenBundle open={false}>
          <Probe out={out} />
        </OpenBundle>
      </RevealProvider>,
    );
    expect(out.open).toBe(false);
    expect(out.r!.open).toBe(false);
    expect(out.r!.isRevealed('any-team')).toBe(false);
  });

  it('outside any reveal state the page is not open', () => {
    const out: { open?: boolean } = {};
    function P() {
      out.open = useOpenBundle();
      return null;
    }
    mount(<P />);
    expect(out.open).toBe(false);
  });
});

describe('the first screen of an open bundle', () => {
  it('is the classification alone: no brief column, no leads, every row opens its dashboard', async () => {
    const { container } = page(opened, { view: 'hero' });
    await screen.findByTestId('leaderboard');
    expect(closed.where_to_start.length).toBeGreaterThan(0);
    expect(container.innerHTML).not.toMatch(FORBIDDEN);
    for (const row of screen.getAllByTestId('leaderboard-row'))
      expect(row.getAttribute('href')).toMatch(/^#\/team\/[^/?]+$/);
  });

  it('the closed bundle keeps its leads (unchanged)', async () => {
    page(closed, { view: 'hero' });
    await screen.findByTestId('leaderboard');
    expect(screen.getAllByTestId('start-mark')).toHaveLength(closed.where_to_start.length);
  });
});

describe('a team’s dashboard in an open bundle', () => {
  it.each(sabotaged.map((t) => [t.session_id] as const))(
    '%s: the truth from the first render, the inquiry as a panel, nothing to guess',
    async (id) => {
      const s = doc(id).session;
      const { container } = page(opened, { view: 'team', team: id });
      const view = await screen.findByTestId('team-view');
      expect(view.dataset.layer).toBe('private');
      expect(container.innerHTML).not.toMatch(FORBIDDEN);
      expect(ownWords(container)).toEqual([]);
      // Gap to start with the true line, not the times as heard.
      expect(screen.getByTestId('gap-chart').textContent).toContain('Gap to start');
      expect(screen.getByTestId('gap-chart').textContent).not.toContain('Times heard');
      expect(screen.getByTestId('suspicion-matrix')).toBeTruthy();
      expect(screen.getByTestId('cost-chart')).toBeTruthy();
      expect(screen.getByTestId('reports')).toBeTruthy();
      // The inquiry, inline: the brief, the condition, the votes and the cost of each decision.
      const panel = screen.getByTestId('team-inquiry');
      expect(panel.querySelector('[data-testid="verdict-brief"]')!.getAttribute('data-brief')).toBe(
        s.truth.brief_seat,
      );
      expect(panel.querySelector('[data-testid="truth"]')!.textContent).toContain('Sabotage');
      expect(panel.querySelector('[data-testid="truth"]')!.textContent).not.toMatch(
        /You picked|Your guess/,
      );
      expect(panel.querySelectorAll('[data-testid="cost-row"]')).toHaveLength(s.decisions.length);
      // The dashboard draws the suspicion and the stated times; the panel does not repeat them.
      expect(panel.querySelector('[data-testid="suspect-matrix"], .sc-matrix')).toBeNull();
      // The private messages are on the radio.
      for (const m of s.private_messages)
        expect(screen.getByTestId('radio').textContent).toContain(m.message.slice(0, 30));
      // No dialog over the page.
      expect(document.querySelector('[role="dialog"]')).toBeNull();
    },
  );

  it('leaves out the settings tags the closed page draws', async () => {
    if (!tagged) throw new Error('The fixture has no team with notable settings');
    page(closed, { view: 'team', team: tagged.session_id });
    await screen.findByTestId('team-view');
    expect(screen.getByTestId('team-settings')).toBeTruthy();
    expect(screen.getByTestId('guess-open')).toBeTruthy();
    expect(screen.queryByTestId('team-inquiry')).toBeNull();
    cleanup();
    page(opened, { view: 'team', team: tagged.session_id });
    await screen.findByTestId('team-view');
    expect(screen.queryByTestId('team-settings')).toBeNull();
    expect(screen.queryByTestId('guess-open')).toBeNull();
  });

  it('a link to the inquiry opens no sheet: the panel is on the dashboard', async () => {
    const id = sabotaged[0]!.session_id;
    page(opened, { view: 'team', team: id, inquiry: true });
    await screen.findByTestId('team-view');
    expect(screen.getByTestId('team-inquiry')).toBeTruthy();
    expect(screen.queryByTestId('inquiry-sheet')).toBeNull();
  });
});

describe('the analysis of an open bundle', () => {
  it('opens every figure from the first render, with the settings rows numbered', async () => {
    const { container } = page(opened, { view: 'analysis' });
    await screen.findByTestId('analysis');
    expect(container.innerHTML).not.toMatch(FORBIDDEN);
    expect(ownWords(container)).toEqual([]);
    for (const t of screen.getAllByTestId('headline'))
      expect(t.getAttribute('data-sealed')).not.toBe('true');
    for (const r of screen.getAllByTestId('report-row')) expect(r.dataset.open).toBe('true');
    // Each combination of settings is a numbered row; its settings are in its tooltip only.
    const combos = screen.getAllByTestId('report-settings-row');
    expect(combos.length).toBeGreaterThan(1);
    for (const r of combos) {
      const head = r.querySelector('th')!;
      // One number per combination, the same on both of its arms' rows.
      const n = Number(r.dataset.settings!.split(':')[0]) + 1;
      expect(head.querySelector('.at-team__model')!.textContent).toBe(`Settings ${n}`);
      expect(r.dataset.open).toBe('true');
      expect(head.textContent).not.toMatch(/telemetry|duties|instruments/i);
      expect(head.querySelector('[data-tip]')!.getAttribute('data-tip')).toMatch(/\w/);
    }
  });

  it('the closed bundle names each combination and keeps its seals (unchanged)', async () => {
    page(closed, { view: 'analysis' });
    await screen.findByTestId('analysis');
    for (const t of screen.getAllByTestId('headline'))
      expect(t.getAttribute('data-sealed')).toBe('true');
    for (const r of screen.getAllByTestId('report-settings-row'))
      expect(r.querySelector('th')!.textContent).not.toMatch(/^Settings \d+/);
  });
});
