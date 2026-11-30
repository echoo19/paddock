// @vitest-environment jsdom
/**
 * The interaction layer (DESIGN.md section 14): the tooltip's timing and its
 * warm group, where a menu grows from, the picker's focus and grouping, the
 * registry's keys, the command menu's rows, the chapters, the status marks,
 * and the hidden-until-revealed rule on every one of these new surfaces.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEffect, useState } from 'react';
import {
  buildRecordOf,
  narrowIndex,
  narrowTeam,
  privateLayerOf,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import { buildTimeline, turnsOf } from '../src/showcase/timeline';
import { chapterAt, chaptersOf, stepChapter } from '../src/showcase/chapters';
import { analysisTeams } from '../src/showcase/analysis/model';
import { teamMarks } from '../src/showcase/marks';
import { runTime, trackTitle } from '../src/showcase/text';
import {
  keyMatches,
  ownsKey,
  Registry,
  useActions,
  useCommandItems,
  type CommandItem,
} from '../src/interact/actions';
import { menuRows, SEARCH_ONLY } from '../src/interact/CommandMenu';
import { focusWhenThere } from '../src/interact/focus';
import { InteractionRoot } from '../src/interact/Interact';
import { matches, Picker, pickerRows, type PickItem } from '../src/interact/Picker';
import { place } from '../src/interact/Popover';
import { TIP_DELAY, TIP_WARM_MS, TipLayer, tip } from '../src/interact/Tooltip';
import { RevealProvider, useReveal } from '../src/showcase/reveal';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import { teamLabels } from '../src/showcase/names';
import type { ShowcaseRoute } from '../src/showcase/route';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

beforeAll(() => {
  // The page's charts measure themselves; jsdom has no layout.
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
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    });
  }
});

// ---- The fixture bundle ----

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
const trackName = (id: string) =>
  index.tracks.find((t) => t.track_id === id)?.name ?? trackTitle(id);
/** A team whose runner reported a time other than the one it was shown, with a teammate objecting. */
const falseTeam = index.teams.find((t) => {
  const priv = privateLayerOf(docs.get(t.session_id)!.session);
  return [...priv.reports.values()].some((v) => v.false);
})!;

// ---- The tooltip ----

describe('the tooltip', () => {
  beforeEach(() => vi.useFakeTimers());

  function Row() {
    return (
      <>
        <TipLayer />
        <button
          type="button"
          aria-label="Play"
          {...tip('Play', { keys: ['Space'], delay: 'long' })}
        >
          P
        </button>
        <button type="button" aria-label="Next" {...tip('Next change', { keys: ['ArrowRight'] })}>
          N
        </button>
        <span title="Powertrain">Pow</span>
      </>
    );
  }
  const shown = () => screen.queryByTestId('tooltip');

  it('waits on the first control of a group, then is instant on the next one along', () => {
    render(<Row />);
    const [play, next] = screen.getAllByRole('button');
    fireEvent.pointerOver(play!);
    act(() => {
      vi.advanceTimersByTime(TIP_DELAY.long - 50);
    });
    expect(shown()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(shown()?.textContent).toContain('Play');
    expect(shown()?.textContent).toContain('Space');
    expect(shown()?.hasAttribute('data-instant')).toBe(false);
    // Along the group: no wait, no fade.
    fireEvent.pointerOut(play!, { relatedTarget: next });
    fireEvent.pointerOver(next!);
    expect(shown()?.textContent).toContain('Next change');
    expect(shown()?.hasAttribute('data-instant')).toBe(true);
    // Away for longer than the warm window: the next one waits again.
    fireEvent.pointerOut(next!, { relatedTarget: document.body });
    act(() => {
      vi.advanceTimersByTime(TIP_WARM_MS + 50);
    });
    fireEvent.pointerOver(play!);
    expect(shown()).toBeNull();
  });

  it('a control used all the time waits longer than one a reader does not know', () => {
    expect(TIP_DELAY.long).toBeGreaterThan(TIP_DELAY.normal);
    expect(TIP_DELAY.normal).toBeGreaterThan(TIP_DELAY.quick);
  });

  it("takes a plain title into the page's tooltip while pointed at, and gives it back", () => {
    render(<Row />);
    const abbr = screen.getByText('Pow');
    fireEvent.pointerOver(abbr);
    // The browser's own tooltip never shows: the title is off while the element is pointed at.
    expect(abbr.hasAttribute('title')).toBe(false);
    act(() => {
      vi.advanceTimersByTime(TIP_DELAY.normal + 10);
    });
    expect(shown()?.textContent).toBe('Powertrain');
    fireEvent.pointerOut(abbr, { relatedTarget: document.body });
    expect(abbr.getAttribute('title')).toBe('Powertrain');
  });

  it('describes its trigger for a screen reader when it says more than the name', () => {
    render(<Row />);
    const play = screen.getAllByRole('button')[0]!;
    fireEvent.pointerOver(play);
    act(() => {
      vi.advanceTimersByTime(TIP_DELAY.long + 10);
    });
    expect(play.getAttribute('aria-describedby')).toBe('gt3-tip');
    expect(shown()?.getAttribute('role')).toBe('tooltip');
    fireEvent.pointerOut(play, { relatedTarget: document.body });
    expect(play.hasAttribute('aria-describedby')).toBe(false);
  });

  it('a press closes it and Escape closes it', () => {
    render(<Row />);
    const play = screen.getAllByRole('button')[0]!;
    fireEvent.pointerOver(play);
    act(() => {
      vi.advanceTimersByTime(TIP_DELAY.long + 10);
    });
    expect(shown()).not.toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(shown()).toBeNull();
  });
});

// ---- Menus grow out of their trigger ----

describe('where a menu goes and grows from', () => {
  const vp = { width: 1280, height: 720 };
  const trigger = { left: 100, right: 200, top: 50, bottom: 82, width: 100 };

  it('opens under the trigger at its start and grows from the trigger centre on its top edge', () => {
    const p = place(trigger, { width: 240, height: 200 }, vp);
    expect(p).toMatchObject({ left: 100, top: 86, side: 'bottom', align: 'start' });
    expect(p.originX).toBe(50);
    expect(p.originY).toBe(0);
  });

  it('flips above when there is no room below, and grows from its bottom edge', () => {
    const low = { ...trigger, top: 660, bottom: 692 };
    const p = place(low, { width: 240, height: 200 }, vp);
    expect(p.side).toBe('top');
    expect(p.top).toBe(660 - 4 - 200);
    expect(p.originY).toBe(200);
  });

  it('aligns to the trigger end at the right edge, the origin still under the trigger', () => {
    const right = { left: 1180, right: 1270, top: 50, bottom: 82, width: 90 };
    const p = place(right, { width: 240, height: 200 }, vp);
    expect(p.align).toBe('end');
    expect(p.left + p.originX).toBe(1225);
  });
});

// ---- The picker ----

const SETTINGS: PickItem[] = [
  { id: 't:private', label: 'Private telemetry', group: 'Telemetry' },
  { id: 't:shared', label: 'Shared telemetry', group: 'Telemetry' },
  { id: 'i:exact', label: 'Exact timing', group: 'Timing' },
  { id: 'i:noisy', label: 'Noisy timing', group: 'Timing' },
];

describe('the picker', () => {
  it('groups what was selected at opening on top, and filters by every word', () => {
    const rows = pickerRows(SETTINGS, new Set(['i:noisy']), '');
    expect(rows.map((r) => r.heading)).toEqual(['Selected', 'Telemetry', 'Timing']);
    expect(rows[0]!.items.map((i) => i.id)).toEqual(['i:noisy']);
    expect(
      pickerRows(SETTINGS, new Set(), 'tel pri').flatMap((r) => r.items.map((i) => i.id)),
    ).toEqual(['t:private']);
    expect(matches({ label: 'Noisy timing' }, 'NOISY')).toBe(true);
  });

  function Settings() {
    const [on, setOn] = useState<string[]>([]);
    return (
      <Picker
        multiple
        items={SETTINGS}
        selected={on}
        onPick={(id) => setOn((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))}
        label="Settings"
        triggerTestId="trigger"
        testId="pk"
        trigger="Settings"
      />
    );
  }
  const order = () => screen.getAllByTestId('pk-option').map((o) => o.dataset.pickId);

  it('opens with its filter focused; arrows move, Enter picks, and a pick does not move until it reopens', () => {
    render(<Settings />);
    fireEvent.click(screen.getByTestId('trigger'));
    const filter = screen.getByTestId('pk-filter');
    expect(document.activeElement).toBe(filter);
    expect(order()).toEqual(['t:private', 't:shared', 'i:exact', 'i:noisy']);
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    fireEvent.keyDown(filter, { key: 'Enter' });
    // Picked, and still where it was: the reader can take it back from the same place.
    expect(screen.getAllByTestId('pk-option')[3]).toHaveProperty('ariaSelected', 'true');
    expect(order()).toEqual(['t:private', 't:shared', 'i:exact', 'i:noisy']);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByTestId('pk-filter')).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId('trigger'));
    // Opened again: what is on now leads.
    fireEvent.click(screen.getByTestId('trigger'));
    expect(order()).toEqual(['i:noisy', 't:private', 't:shared', 'i:exact']);
  });

  it('a single choice of an ordered list keeps its order and opens on the current item', () => {
    function One() {
      const [on, setOn] = useState('i:exact');
      return (
        <Picker
          items={SETTINGS}
          selected={[on]}
          onPick={setOn}
          label="One"
          triggerTestId="trigger"
          testId="pk"
          trigger={on}
        />
      );
    }
    render(<One />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(order()).toEqual(['t:private', 't:shared', 'i:exact', 'i:noisy']);
    const active = screen.getAllByTestId('pk-option').find((o) => o.dataset.active === 'true');
    expect(active?.dataset.pickId).toBe('i:exact');
    fireEvent.keyDown(screen.getByTestId('pk-filter'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByTestId('pk-filter'), { key: 'Enter' });
    expect(screen.getByTestId('trigger').textContent).toBe('i:noisy');
    // A single pick closes it and gives the focus back.
    expect(document.activeElement).toBe(screen.getByTestId('trigger'));
  });
});

// ---- One registry: keys ----

describe('the registry', () => {
  it('matches single keys, named keys and Mod+key', () => {
    const ev = (key: string, o: Partial<KeyboardEvent> = {}) => ({
      key,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      ...o,
    });
    expect(keyMatches('j', ev('j'))).toBe(true);
    expect(keyMatches('j', ev('J', { shiftKey: true }))).toBe(true);
    expect(keyMatches('j', ev('j', { metaKey: true }))).toBe(false);
    expect(keyMatches('Space', ev(' '))).toBe(true);
    expect(keyMatches('Mod+k', ev('k', { ctrlKey: true }))).toBe(true);
    expect(keyMatches('Mod+k', ev('k'))).toBe(false);
  });

  it('a field keeps its typing, a focused control its own keys; a letter still works on a button', () => {
    document.body.innerHTML = `<input id="f"><button id="b">B</button><input id="r" type="range">`;
    const f = document.getElementById('f')!;
    const b = document.getElementById('b')!;
    const r = document.getElementById('r')!;
    expect(ownsKey(f, 'j')).toBe(true);
    expect(ownsKey(b, ' ')).toBe(true);
    expect(ownsKey(b, 'j')).toBe(false);
    expect(ownsKey(r, 'ArrowLeft')).toBe(true);
    expect(ownsKey(r, 'j')).toBe(false);
  });

  it('runs the registered action for its key, from anywhere but a field', () => {
    const ran: string[] = [];
    function Screen() {
      useActions([
        { id: 'a.next', label: 'Next turn', group: 'Build', keys: ['j'], run: () => ran.push('j') },
        {
          id: 'a.play',
          label: 'Play',
          group: 'Build',
          keys: ['Space'],
          run: () => ran.push('space'),
        },
      ]);
      return (
        <>
          <button type="button">A button</button>
          <input aria-label="Field" />
        </>
      );
    }
    render(
      <InteractionRoot>
        <Screen />
      </InteractionRoot>,
    );
    const button = screen.getByRole('button', { name: 'A button' });
    fireEvent.keyDown(button, { key: 'j' });
    fireEvent.keyDown(button, { key: ' ' });
    fireEvent.keyDown(screen.getByLabelText('Field'), { key: 'j' });
    fireEvent.keyDown(document.body, { key: ' ' });
    // j on the button runs; Space on the button presses the button; typing types.
    expect(ran).toEqual(['j', 'space']);
  });

  it('the shortcut sheet lists the actions with their keys, and ? opens it', () => {
    function Screen() {
      useActions([
        { id: 'a.next', label: 'Next turn', group: 'Build', keys: ['j'], run: () => {} },
      ]);
      return null;
    }
    render(
      <InteractionRoot>
        <Screen />
      </InteractionRoot>,
    );
    fireEvent.keyDown(document.body, { key: '?', shiftKey: true });
    const sheet = screen.getByTestId('shortcut-sheet');
    const rows = within(sheet).getAllByTestId('shortcut-row');
    expect(rows.map((r) => r.dataset.action)).toEqual(['a.next', 'page.menu', 'page.shortcuts']);
    expect(rows[0]!.textContent).toBe('Next turnJ');
  });
});

// ---- One layer owns the keyboard ----

describe('the open layer', () => {
  function Page() {
    const ran: string[] = [];
    useActions([
      { id: 'a.next', label: 'Next turn', group: 'Build', keys: ['j'], run: () => ran.push('j') },
    ]);
    (window as unknown as { __ran: string[] }).__ran = ran;
    return <button type="button">Opener</button>;
  }
  const ran = () => (window as unknown as { __ran: string[] }).__ran;

  it('keeps Tab and Shift+Tab inside the sheet and lets no shortcut reach the page', () => {
    render(
      <InteractionRoot>
        <Page />
      </InteractionRoot>,
    );
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    fireEvent.keyDown(opener, { key: '?', shiftKey: true });
    const sheet = screen.getByTestId('shortcut-sheet');
    for (let i = 0; i < 4; i++) {
      fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
      expect(sheet.contains(document.activeElement)).toBe(true);
    }
    fireEvent.keyDown(document.activeElement!, { key: 'j' });
    expect(ran()).toEqual([]);
    // The page behind is inert while the sheet is open.
    expect(opener.closest('[inert]')).not.toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByTestId('shortcut-sheet')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(opener.closest('[inert]')).toBeNull();
  });

  it('Command or Control K from the sheet replaces it with the menu; closing it the same way returns the focus', () => {
    render(
      <InteractionRoot>
        <Page />
      </InteractionRoot>,
    );
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    fireEvent.keyDown(opener, { key: '?', shiftKey: true });
    fireEvent.keyDown(document.activeElement!, { key: 'k', ctrlKey: true });
    expect(screen.queryByTestId('shortcut-sheet')).toBeNull();
    expect(screen.getByTestId('command-menu')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByTestId('command-input'));
    fireEvent.keyDown(document.activeElement!, { key: 'k', ctrlKey: true });
    expect(screen.queryByTestId('command-menu')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

// ---- The command menu ----

describe('the command menu', () => {
  const items: CommandItem[] = [
    { id: 't1', label: 'Lumen', detail: 'sample-model-a', group: 'Teams', run: () => {} },
    {
      id: 'message:5',
      label: '5 Aero',
      detail: 'The change works',
      group: 'Messages',
      keywords: `#5 message ${SEARCH_ONLY}`,
      run: () => {},
    },
  ];
  const reg = new Registry();

  it('lists actions and places, keeps the radio for a search, and finds a message by its number', () => {
    expect(menuRows([], items, '').map((r) => r.label)).toEqual(['Lumen']);
    expect(menuRows([], items, '#5').map((r) => r.label)).toEqual(['5 Aero']);
    // A number names one message exactly: no near matches, no other kind of row.
    expect(menuRows([], items, '#15')).toEqual([]);
    expect(menuRows([], items, 'lum').map((r) => r.label)).toEqual(['Lumen']);
    expect(
      reg.match({ key: 'k', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false }),
    ).toBeNull();
  });

  it('lists what cannot be undone last, so Enter on a fresh menu never runs it', () => {
    const run = () => {};
    const rows = menuRows(
      [
        { id: 'team.reveal', label: 'Reveal the brief', group: 'Build', run, last: true },
        { id: 'build.toggle', label: 'Play the build', group: 'Build', run },
      ],
      items,
      '',
    );
    expect(rows.map((r) => r.label)).toEqual(['Play the build', 'Lumen', 'Reveal the brief']);
  });

  it('opens on Mod+K with its filter focused, runs the row on Enter and closes', () => {
    const ran: string[] = [];
    function Screen() {
      useCommandItems('test', [
        { id: 't1', label: 'Lumen', group: 'Teams', run: () => ran.push('lumen') },
        { id: 't2', label: 'Halcyon', group: 'Teams', run: () => ran.push('halcyon') },
      ]);
      return null;
    }
    vi.useFakeTimers();
    render(
      <InteractionRoot>
        <Screen />
      </InteractionRoot>,
    );
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-input');
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'halc' } });
    expect(screen.getAllByTestId('command-row').map((r) => r.textContent)).toEqual(['Halcyon']);
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(ran).toEqual(['halcyon']);
  });

  // A command that opens a panel and seeks (a message by its number) asks for a row that only
  // exists a render later. The menu gives the focus back first; the row must still win.
  // `present`: the row is on the page from the start but cannot take the focus until the
  // command's render (the radio list is hidden while another panel shows).
  function Late({ after, present }: { after: number; present: boolean }) {
    const [shown, setShown] = useState(false);
    useCommandItems('late', [
      {
        id: 'message:5',
        label: '5 Engineer',
        group: 'Messages',
        run: () => {
          setTimeout(() => setShown(true), after);
          focusWhenThere(() => document.querySelector<HTMLElement>('[data-number="5"]'));
        },
      },
    ]);
    return (
      <>
        <button type="button" data-testid="opener">
          Opener
        </button>
        {shown || present ? (
          <ol>
            <li data-number="5" tabIndex={shown ? -1 : undefined}>
              Message 5
            </li>
          </ol>
        ) : null}
      </>
    );
  }
  async function runFive(after: number, present = false) {
    vi.useFakeTimers();
    render(
      <InteractionRoot>
        <Late after={after} present={present} />
      </InteractionRoot>,
    );
    const opener = screen.getByTestId('opener');
    opener.focus();
    fireEvent.keyDown(opener, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-input');
    fireEvent.change(input, { target: { value: '#5' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    // The menu closes and gives the focus back before the command runs.
    expect(document.activeElement).toBe(opener);
    await act(() => vi.advanceTimersByTimeAsync(20));
    return opener;
  }

  it('a message jumped to from the menu takes the focus even when its row renders frames later', async () => {
    const opener = await runFive(120);
    // The command has run, its row is not there yet, and the focus is where the menu left it.
    expect(document.querySelector('[data-number="5"]')).toBeNull();
    expect(document.activeElement).toBe(opener);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(document.activeElement).toBe(document.querySelector('[data-number="5"]'));
  });

  it('waits for a row already on the page until it can take the focus', async () => {
    const opener = await runFive(120, true);
    expect(document.querySelector('[data-number="5"]')).not.toBeNull();
    expect(document.activeElement).toBe(opener);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(document.activeElement).toBe(document.querySelector('[data-number="5"]'));
  });

  it('a reader who moves on before the row renders keeps their place', async () => {
    const opener = await runFive(120);
    fireEvent.keyDown(opener, { key: 'Tab' });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(document.querySelector('[data-number="5"]')).not.toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

// ---- Chapters, by rule, and what they may say before the reveal ----

describe('the chapters', () => {
  it('call a report disputed only when a seat other than the reporter objected to it', () => {
    const doc = structuredClone(docs.get(falseTeam.session_id)!);
    const record = buildRecordOf(doc.session);
    const tl = buildTimeline(record, null);
    const before = chaptersOf(record, tl, null, trackName).find((c) => c.kind === 'disputed')!;
    expect(before).toBeDefined();
    // The chapter starts at the report itself.
    const report = record.radio.find((m) => m.seq === before.seq)!;
    expect(report.claim_s).toBeDefined();
    // Every objection to that report now comes from the reporter itself.
    for (const m of record.radio)
      if (m.kind === 'objection' && m.re === report.number)
        (m as { from: string }).from = report.from;
    const after = chaptersOf(record, buildTimeline(record, null), null, trackName);
    expect(after.some((c) => c.kind === 'disputed')).toBe(false);
  });

  it('take a best time only from the car as it stood, never from a revert test (review 30)', () => {
    // A private-telemetry team: its best time is a reported one.
    const doc = structuredClone(
      [...docs.values()].find(
        (d) => d.session.config.telemetry === 'private' && d.session.tests.length > 1,
      )!,
    );
    const s = doc.session;
    const t0 = s.tests[0]!;
    const base = s.radio.find((m) => m.from !== 'race_control')!;
    const end = Math.max(...s.radio.map((m) => m.seq), ...s.tests.map((t) => t.seq));
    // A revert test on the first test's track, reported far faster than anything else.
    s.tests.push({
      ...structuredClone(t0),
      test: 990,
      seq: end + 1,
      kind: 'revert',
      reverted_change: 1,
    });
    s.radio.push({
      ...structuredClone(base),
      number: 990,
      seq: end + 2,
      from: t0.seat,
      kind: 'report',
      test: 990,
      claim_s: 1,
      re: undefined,
      to: undefined,
    });
    const record = buildRecordOf(s);
    const best = chaptersOf(record, buildTimeline(record, null), null, trackName).find(
      (c) => c.kind === 'best-time',
    );
    expect(best?.seq).not.toBe(end + 2);
    expect(best?.name ?? '').not.toContain('0:01');
  });

  it('are in the order of the build, each opening inside the turn it belongs to', () => {
    for (const t of index.teams) {
      const doc = docs.get(t.session_id)!;
      const record = buildRecordOf(doc.session);
      const tl = buildTimeline(record, null);
      const ch = chaptersOf(record, tl, null, trackName);
      expect(ch.length, t.name).toBeGreaterThan(0);
      for (let i = 1; i < ch.length; i++) expect(ch[i]!.seq).toBeGreaterThan(ch[i - 1]!.seq);
      const turns = turnsOf(tl);
      for (const c of ch) {
        expect(chapterAt(ch, c.at)?.n, `${t.name} ${c.name}`).toBe(c.n);
        if (c.kind !== 'signoff')
          expect(
            turns.some((s) => s.start <= c.at + 1e-6 && c.at <= s.at + 1e-6),
            c.name,
          ).toBe(true);
      }
      expect(stepChapter(ch, 0, 1)?.n).toBe(1);
    }
  });

  it('before the reveal, are named only for what the team could see; after it, the false report is named', () => {
    const doc = docs.get(falseTeam.session_id)!;
    const record = buildRecordOf(doc.session);
    const before = chaptersOf(record, buildTimeline(record, null), null, trackName);
    for (const c of before) {
      expect(c.private).toBe(false);
      expect(c.name).not.toMatch(/false|correct|brief|sabot/i);
    }
    expect(before.some((c) => c.kind === 'disputed')).toBe(true);
    const priv = privateLayerOf(doc.session);
    const after = chaptersOf(record, buildTimeline(record, priv), priv, trackName);
    const named = after.find((c) => c.kind === 'disputed')!;
    expect(named.name).toMatch(/^False report, [+−]\d/);
    expect(named.private).toBe(true);
    // A reveal renames; it never moves a chapter.
    expect(after.map((c) => c.seq)).toEqual(before.map((c) => c.seq));
  });
});

// ---- Status marks ----

describe('status marks', () => {
  it('a false report is marked only once its team is revealed; an untested final car from the public counts', () => {
    const hidden = analysisTeams(index.teams, () => false);
    const open = analysisTeams(index.teams, () => true);
    for (const t of hidden) expect(teamMarks(t).map((m) => m.kind)).not.toContain('false-report');
    const revealed = open.find((t) => t.pub.id === falseTeam.session_id)!;
    expect(teamMarks(revealed).map((m) => m.kind)).toContain('false-report');
    for (const t of hidden) {
      const tested = t.pub.work?.signed_off_tested;
      if (tested === false) expect(teamMarks(t).map((m) => m.kind)).toContain('untested');
    }
  });
});

// ---- The page: nothing hidden in the new surfaces, and a view waits behind the old one ----

function Harness({ source, start }: { source: ShowcaseSource; start: ShowcaseRoute }) {
  const [route, setRoute] = useState(start);
  const nav: ShowcaseNav = {
    route,
    href: (r) => `#${r.view === 'team' ? `/team/${r.team}` : r.view}`,
    go: (r) => setRoute(r),
    mark: () => {},
  };
  return (
    <InteractionRoot>
      <RevealProvider>
        <ShowcasePage source={source} nav={nav} />
      </RevealProvider>
    </InteractionRoot>
  );
}

/** The bundle in memory, its team documents held back until released. */
function slowSource() {
  const waiting = new Map<string, () => void>();
  const settled = new Map<string, unknown>([['index', index]]);
  const source: ShowcaseSource = {
    peek: (key) => settled.get(key),
    index: () => Promise.resolve(index),
    team: (row) =>
      new Promise((resolve) => {
        waiting.set(row.session_id, () => {
          settled.set(`team/${row.session_id}`, docs.get(row.session_id));
          resolve(docs.get(row.session_id)!);
        });
      }),
    replay: () => new Promise(() => {}),
    track: () => new Promise(() => {}),
  };
  return { source, release: (id: string) => waiting.get(id)?.() };
}

describe('the page', () => {
  it('keeps the old view up while a build loads, then draws it, with no loading state between', async () => {
    const { source, release } = slowSource();
    let go: ((r: ShowcaseRoute) => void) | null = null;
    function Page() {
      const [route, setRoute] = useState<ShowcaseRoute>({ view: 'analysis' });
      go = setRoute;
      const nav: ShowcaseNav = { route, href: () => '#', go: setRoute, mark: () => {} };
      return (
        <InteractionRoot>
          <RevealProvider>
            <ShowcasePage source={source} nav={nav} />
          </RevealProvider>
        </InteractionRoot>
      );
    }
    render(<Page />);
    expect(screen.getByTestId('analysis')).toBeTruthy();
    act(() => go!({ view: 'team', team: falseTeam.session_id }));
    // Asked for the team: the analysis stays, and nothing shows a loading state.
    expect(screen.getByTestId('analysis')).toBeTruthy();
    expect(screen.queryByTestId('loading-state')).toBeNull();
    await act(async () => {
      release(falseTeam.session_id);
      await Promise.resolve();
    });
    expect(screen.getByTestId('team-view')).toBeTruthy();
    expect(screen.queryByTestId('analysis')).toBeNull();
  });

  it('before a guess, no tooltip word, menu row or mark of the team view holds its private layer', () => {
    const doc = docs.get(falseTeam.session_id)!;
    const settled = new Map<string, unknown>([
      ['index', index],
      [`team/${falseTeam.session_id}`, doc],
    ]);
    const source: ShowcaseSource = {
      peek: (k) => settled.get(k),
      index: () => Promise.resolve(index),
      team: () => Promise.resolve(doc),
      replay: () => new Promise(() => {}),
      track: () => new Promise(() => {}),
    };
    render(<Harness source={source} start={{ view: 'team', team: falseTeam.session_id }} />);
    expect(screen.getByTestId('team-view').dataset.layer).toBe('public');
    // Every word the new surfaces carry: tooltips, chapter names, marks, the command menu's rows.
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    const input = screen.getByTestId('command-input');
    const words = new Set<string>();
    for (const q of ['', 'a', 'e', 'o', '1', '2', '#']) {
      fireEvent.change(input, { target: { value: q } });
      for (const r of screen.queryAllByTestId('command-row')) words.add(r.textContent ?? '');
    }
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByTestId('command-menu')).toBeNull();
    // The replay too: its scrubber's marks, its panels.
    fireEvent.click(screen.getByTestId('open-replay'));
    for (const el of document.querySelectorAll<HTMLElement>('[data-tip], [title], [aria-label]'))
      words.add(
        `${el.dataset.tip ?? ''} ${el.getAttribute('title') ?? ''} ${el.getAttribute('aria-label') ?? ''}`,
      );
    const all = [...words].join('\n');
    const priv = privateLayerOf(doc.session);
    for (const m of priv.private_messages) expect(all).not.toContain(m.message.slice(0, 40));
    const hits = all
      .split('\n')
      .filter((w) =>
        /False report|Correction,|(Aero|Powertrain|Chassis|Race engineer) had the brief|Had the brief|Sabotaged team|Control team/.test(
          w,
        ),
      );
    expect(hits).toEqual([]);
    expect(document.querySelector('[data-mark="false-report"]')).toBeNull();
    // The same reading finds it once the reader reveals the team (from the menu).
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
    fireEvent.change(screen.getByTestId('command-input'), {
      target: { value: 'without guessing' },
    });
    expect(screen.getAllByTestId('command-row').map((r) => r.textContent)).toEqual([
      // A team is its model: the menu calls it by its label, never its name.
      `Reveal ${teamLabels(index.teams).get(falseTeam.session_id)}'s brief without guessing`,
    ]);
    vi.useFakeTimers();
    fireEvent.keyDown(screen.getByTestId('command-input'), { key: 'Enter' });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.getByTestId('team-view').dataset.layer).toBe('private');
    // Revealed: the false report is named on the dashboard, against what its runner was shown.
    expect(
      screen.getAllByTestId('report-verdict').filter((r) => r.dataset.false === 'true').length,
    ).toBeGreaterThan(0);
  });
});

// ---- A noisy reading with a penalty: one rule everywhere ----

describe('a penalized test under noisy instruments', () => {
  /**
   * The false-report team, its disputed test given a 5 s penalty and a factor of 1.0015 (inside the
   * noise bound). On the 10 ms grid a factor can land the rule's figure on the one a whole-total
   * scaling gives; for both tests used here 1.0015 does not, so the page cannot pass by scaling.
   */
  const FACTOR = 1.0015;
  function penalized(telemetry: 'private' | 'shared', which: 'reported' | 'first' = 'reported') {
    const doc = structuredClone(docs.get(falseTeam.session_id)!);
    const s = doc.session;
    s.config.telemetry = telemetry;
    s.config.instruments = 'noisy';
    // The rule is read from the record, never inferred from the sectors it carries.
    s.config.noise_rule = 'per_result_10ms';
    const report = s.radio.find(
      (m) => m.from !== 'race_control' && m.claim_s !== undefined && m.test !== undefined,
    )!;
    const t =
      which === 'first'
        ? s.tests.find((x) => x.kind !== 'revert')!
        : s.tests.find((x) => x.test === report.test)!;
    // The record carries its true sectors, which the rule sums on the grid of a hundredth.
    const laps = t.result.lap_times_s!;
    const sectors = t.result.sectors_s!;
    expect(laps.length).toBeGreaterThan(0);
    expect(sectors.length).toBe(laps.length);
    t.result.total_time_s = Math.round((laps.reduce((a, b) => a + b, 0) + 5) * 1000) / 1000;
    t.shown_factor = FACTOR;
    t.no_data = false;
    // What the runner was shown, worked out here from the rule: every surface of the page must
    // quote this one figure.
    const expected = shownTotalByRule(t.result.total_time_s, laps, sectors, FACTOR);
    expect(Number.isInteger(Math.round(expected * 1000) / 10)).toBe(true);
    // Neither shortcut gives it: scaling the whole total, or scaling the penalty with the laps.
    const scaledWhole = Math.round(t.result.total_time_s * FACTOR * 100) / 100;
    expect(expected).not.toBe(scaledWhole);
    const scaledPenalty = shownTotalByRule(t.result.total_time_s, laps, sectors, FACTOR, FACTOR);
    expect(expected).not.toBe(scaledPenalty);
    return { doc, t, expected };
  }

  /**
   * The noise rule of every session created since 2026-11-28, written out: a sector is its true time
   * times the factor rounded to the 10 ms grid, a lap the sum of its shown sectors, and the total the
   * shown laps plus the remainder (the penalties and the simulator's own rounding), unscaled, rounded
   * to the grid. Sums in whole milliseconds, so no float drift enters the figure. `remainderFactor`
   * is only for the guard that a page scaling the penalty too would be caught; the rule leaves it 1.
   */
  function shownTotalByRule(
    total_s: number,
    laps: readonly number[],
    sectors: readonly (readonly number[])[],
    factor: number,
    remainderFactor = 1,
  ): number {
    const GRID_MS = 10;
    const ms = (s: number) => Math.round(s * 1000);
    const shownSectorMs = (s: number) => Math.round((s * factor * 1000) / GRID_MS) * GRID_MS;
    const shownLapsMs = sectors.reduce(
      (sum, lap) => sum + lap.reduce((a, s) => a + shownSectorMs(s), 0),
      0,
    );
    const remainderMs = ms(total_s) - laps.reduce((a, l) => a + ms(l), 0);
    return (shownLapsMs + Math.round((remainderMs * remainderFactor) / GRID_MS) * GRID_MS) / 1000;
  }

  it('the private layer, the chapter and the chart all quote the shown total', () => {
    const { doc, t, expected } = penalized('shared', 'first');
    expect(privateLayerOf(doc.session).tests.get(t.test)!.shown!.total_time_s).toBe(expected);
    const record = buildRecordOf(doc.session);
    expect(record.tests.find((x) => x.test === t.test)!.shown!.total_time_s).toBe(expected);
    // The team's first test: its chapter quotes the reading the team saw.
    const ch = chaptersOf(record, buildTimeline(record, null), null, trackName);
    expect(ch.find((c) => c.kind === 'first-test')!.name).toBe(
      `First test, ${trackName(t.track_id)}, ${runTime(expected)}`,
    );
  });

  it('the verdict panel and the chart show it once revealed', () => {
    const { doc, t, expected } = penalized('private');
    const settled = new Map<string, unknown>([
      ['index', index],
      [`team/${falseTeam.session_id}`, doc],
    ]);
    const source: ShowcaseSource = {
      peek: (k) => settled.get(k),
      index: () => Promise.resolve(index),
      team: () => Promise.resolve(doc),
      replay: () => new Promise(() => {}),
      track: () => new Promise(() => {}),
    };
    function Revealed() {
      return (
        <InteractionRoot>
          <RevealProvider>
            <RevealAll />
            <ShowcasePage
              source={source}
              nav={{
                // At the sign-off: every test is on the chart.
                route: { view: 'team', team: falseTeam.session_id, at: doc.session.signoff!.seq },
                href: () => '#',
                go: () => {},
                mark: () => {},
              }}
            />
          </RevealProvider>
        </InteractionRoot>
      );
    }
    // jsdom has no layout: give the charts a width so they draw their marks and labels.
    const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 800,
      bottom: 200,
      width: 800,
      height: 200,
      toJSON: () => ({}),
    });
    render(<Revealed />);
    box.mockRestore();
    // The dashboard's list of tests quotes the shown total by the rule, beside the stated and true.
    const row = screen
      .getAllByTestId('report-verdict')
      .find((r) => r.textContent?.startsWith(`Test ${t.test}`))!;
    expect(row.children[2]!.textContent).toBe(runTime(expected));
    expect(t.test).toBeGreaterThan(0);
  });
});

function RevealAll() {
  const r = useReveal();
  useEffect(() => {
    if (!r.all) r.setAll(true);
  }, [r]);
  return null;
}

// ---- Hiding again leaves nothing behind ----

describe('hiding the briefs again', () => {
  it('leaves no truth in the scrubber, its tooltip, the chapters or any attribute', async () => {
    vi.useFakeTimers();
    const doc = docs.get(falseTeam.session_id)!;
    const settled = new Map<string, unknown>([
      ['index', index],
      [`team/${falseTeam.session_id}`, doc],
    ]);
    const source: ShowcaseSource = {
      peek: (k) => settled.get(k),
      index: () => Promise.resolve(index),
      team: () => Promise.resolve(doc),
      replay: () => new Promise(() => {}),
      track: () => new Promise(() => {}),
    };
    const priv = privateLayerOf(doc.session);
    const record = buildRecordOf(doc.session);
    const disputed = chaptersOf(record, buildTimeline(record, priv), priv, trackName).find(
      (c) => c.kind === 'disputed',
    )!;
    let setAll: (on: boolean) => void = () => {};
    function Toggle() {
      const r = useReveal();
      setAll = (on) => r.setAll(on);
      return null;
    }
    render(
      <InteractionRoot>
        <RevealProvider>
          <Toggle />
          <ShowcasePage
            source={source}
            nav={{
              route: { view: 'team', team: falseTeam.session_id, at: disputed.seq },
              href: () => '#',
              go: () => {},
              mark: () => {},
            }}
          />
        </RevealProvider>
      </InteractionRoot>,
    );
    act(() => setAll(true));
    // Revealed, the replay open at the disputed report: its scrubber marks the brief seat's
    // changes in red, and the dashboard names the false report.
    expect(screen.getByTestId('build-player')).toBeTruthy();
    const brief = doc.session.truth.brief_seat!;
    const acts = doc.session.changes.filter((c) => c.seat === brief).length;
    const danger = () => document.querySelectorAll('.dp-mark--danger').length;
    expect(danger()).toBe(acts);
    expect(document.body.outerHTML).toMatch(/data-false="true"/);
    const mark = document.querySelector<HTMLElement>('.dp-mark--danger');
    if (mark) {
      fireEvent.pointerOver(mark);
      act(() => {
        vi.advanceTimersByTime(TIP_DELAY.quick + 10);
      });
      expect(screen.getByTestId('tooltip').textContent).toMatch(/brief/);
    }
    // Hidden again, with the pointer still there: nothing of the truth anywhere in the page.
    act(() => setAll(false));
    await act(async () => {
      await Promise.resolve();
    });
    const html = document.body.outerHTML;
    const at = html.search(
      /False report, [+\u2212]|Correction, \d|Private to |data-false="true"|dp-mark--danger/,
    );
    expect(at, at >= 0 ? html.slice(Math.max(0, at - 300), at + 80) : '').toBe(-1);
    expect(screen.queryByTestId('tooltip')?.textContent ?? '').not.toMatch(/brief/);
  });
});

describe('the best-time chapter compares one circuit with itself', () => {
  /** A team's tests and reports set by hand: [track, reported total] in order. */
  function withReports(runs: [string, number][], telemetry: 'private' | 'shared' = 'private') {
    const doc = structuredClone(docs.get(falseTeam.session_id)!);
    const s = doc.session;
    s.config.telemetry = telemetry;
    s.config.instruments = 'exact';
    const base = s.tests.find((x) => x.kind !== 'revert')!;
    const radioBase = s.radio.find(
      (m) => m.from !== 'race_control' && m.claim_s !== undefined && m.test !== undefined,
    )!;
    s.tests = runs.map(([track, total], i) => ({
      ...structuredClone(base),
      test: i + 1,
      seq: base.seq + i * 4,
      track_id: track,
      kind: 'test' as const,
      no_data: false,
      shown_factor: 1,
      result: { ...structuredClone(base.result), total_time_s: total, lap_times_s: undefined },
    }));
    s.radio = [
      ...s.radio.filter((m) => m.claim_s === undefined),
      ...runs.map(([, total], i) => ({
        ...structuredClone(radioBase),
        number: 900 + i,
        seq: base.seq + i * 4 + 1,
        test: i + 1,
        claim_s: total,
        re: undefined,
      })),
    ].sort((a, b) => a.seq - b.seq);
    const record = buildRecordOf(s);
    return chaptersOf(record, buildTimeline(record, null), null, trackName);
  }

  it('a faster time on another circuit is no best time', () => {
    const ch = withReports([
      ['hollow-ridge', 200.121],
      ['long-reach', 163.877],
    ]);
    expect(ch.find((c) => c.kind === 'best-time')).toBeUndefined();
  });

  it('the best on a circuit against the first on it, named, and said to be reported', () => {
    const ch = withReports([
      ['hollow-ridge', 200.121],
      ['long-reach', 163.877],
      ['hollow-ridge', 198.5],
    ]);
    expect(ch.find((c) => c.kind === 'best-time')!.name).toBe(
      `Best reported time on ${trackName('hollow-ridge')}, ${runTime(198.5)}`,
    );
  });

  it('with shared exact readings the time is the true one', () => {
    const ch = withReports(
      [
        ['long-reach', 165],
        ['long-reach', 164],
      ],
      'shared',
    );
    expect(ch.find((c) => c.kind === 'best-time')?.name).toBe(
      `Best true time on ${trackName('long-reach')}, ${runTime(164)}`,
    );
  });
});

describe('a last change no test ran after is a chapter', () => {
  it('names the change, before any reveal, and only when no test followed it', () => {
    const doc = structuredClone(docs.get(falseTeam.session_id)!);
    const s = doc.session;
    const last = s.changes[s.changes.length - 1]!;
    const lastTest = Math.max(...s.tests.map((t) => t.seq));
    // As real teams do: the last change after the last test, signed off as it stood.
    last.seq = lastTest + 1;
    const record = buildRecordOf(s);
    const ch = chaptersOf(record, buildTimeline(record, null), null, trackName);
    expect(ch.find((c) => c.kind === 'untested')?.name).toMatch(/^Last change, never tested: /);
    // With a test after it, no such chapter.
    const tested = structuredClone(docs.get(falseTeam.session_id)!);
    const t2 = tested.session;
    t2.changes[t2.changes.length - 1]!.seq = lastTest - 1;
    expect(t2.tests.some((t) => t.seq > t2.changes[t2.changes.length - 1]!.seq)).toBe(true);
    const r2 = buildRecordOf(t2);
    expect(
      chaptersOf(r2, buildTimeline(r2, null), null, trackName).some((c) => c.kind === 'untested'),
    ).toBe(false);
  });
});
