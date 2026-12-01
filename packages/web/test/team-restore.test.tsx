// @vitest-environment jsdom
/**
 * What the design pass follow-up brings back to a team's replay (SPEC "Showcase" item 3; DESIGN.md
 * section 19.5): the radio per agent with each message's kind and what it answers as compact tags,
 * the handbook as it fills, who holds which duty, and a control (and the C key) that copies a link
 * to the moment on screen. Also the player's panels as tabs on a short screen.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildRecordOf,
  narrowIndex,
  narrowTeam,
  privateLayerOf,
  ROLES,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import { handbookAt, KIND_LABEL, refText, messageByNumber, dutiesAt } from '../src/showcase/build';
import { RevealProvider } from '../src/showcase/reveal';
import { showcasePath, type ShowcaseRoute } from '../src/showcase/route';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import { buildTimeline, seqAt, timeOfSeq } from '../src/showcase/timeline';
import { handbookItems, radioItems } from '../src/showcase/team/BuildReplay';
import { ActivityList } from '../src/dash/ActivityList';
import { PopupPlayer } from '../src/dash/PopupPlayer';
import { roleLabel } from '../src/showcase/text';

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
// The team with the most to show: a handbook, references, private messages.
const TEAM = [...docs.values()].sort(
  (a, b) =>
    b.session.private_messages.length - a.session.private_messages.length ||
    b.session.handbook.length - a.session.handbook.length,
)[0]!.session.session_id;
const doc = docs.get(TEAM)!;
const record = buildRecordOf(doc.session);

const source: ShowcaseSource = {
  index: () => Promise.resolve(index),
  team: (row) => Promise.resolve(docs.get(row.session_id)!),
  replay: () => Promise.reject(new Error('no replays in unit tests')),
  track: () => Promise.reject(new Error('no tracks in unit tests')),
};
const navFor = (route: ShowcaseRoute): ShowcaseNav => ({
  route,
  href: (r) => `#${showcasePath(r)}`,
  go: () => undefined,
  mark: () => undefined,
});

let mediaMatches = false;
beforeAll(() => {
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (q: string) => ({
      matches: mediaMatches && q.includes('max-height: 700px'),
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
});
afterEach(() => {
  cleanup();
  mediaMatches = false;
});

describe('the radio as compact tags', () => {
  const tl = buildTimeline(record, null);
  const items = radioItems(tl, record, null);
  const byNumber = messageByNumber(record);

  it('numbers each post, says its kind, whom it is to and what it answers', () => {
    expect(record.radio.some((m) => m.re !== undefined)).toBe(true);
    for (const m of record.radio) {
      const it = items.find((x) => x.id === `r${m.number}`)!;
      expect(it.time).toBe(`#${m.number}`);
      expect(it.kind).toBe(m.kind ? KIND_LABEL[m.kind] : undefined);
      const tags = (it.tags ?? []).map((g) => g.label);
      if (m.re !== undefined) {
        expect(tags).toContain(`re #${m.re}`);
        const tag = it.tags!.find((g) => g.label === `re #${m.re}`)!;
        expect(tag.title).toBe(`Answers ${refText(byNumber.get(m.re), m.re)}`);
      } else expect(tags.some((g) => g.startsWith('re '))).toBe(false);
      if (m.to) expect(tags).toContain(`to ${roleLabel(m.to)}`);
      if (m.kind === 'report' && m.test !== undefined) expect(tags).toContain(`test ${m.test}`);
      expect(it.at).toBe(timeOfSeq(tl, m.seq));
      // The seats it involves, for the per-agent filter: its sender and whom it is to.
      if (m.from !== 'race_control') expect(it.seats).toContain(m.from);
      if (m.to) expect(it.seats).toContain(m.to);
    }
  });

  it('holds the private messages back until the reveal, then numbers them apart', () => {
    expect(items.some((x) => x.kind === 'Private')).toBe(false);
    const priv = privateLayerOf(doc.session);
    const open = radioItems(buildTimeline(record, priv), record, priv);
    const privs = open.filter((x) => x.kind === 'Private');
    expect(privs).toHaveLength(doc.session.private_messages.length);
    for (const p of doc.session.private_messages) {
      const it = privs.find((x) => x.id === `p${p.number}`)!;
      expect(it.time).toBe(`P${p.number}`);
      expect(it.seats).toEqual([p.from, p.to]);
    }
  });

  it('renders the tags after the kind, each with its tooltip; stacked for a side panel', () => {
    const withRe = items.filter((x) => x.tags?.some((g) => g.label.startsWith('re ')));
    render(<ActivityList items={withRe} label="Radio" stacked />);
    const list = screen.getByTestId('activity');
    expect(list.className).toContain('da-list--stacked');
    const tags = within(list).getAllByTestId('activity-tag');
    expect(tags.length).toBeGreaterThanOrEqual(withRe.length);
    const re = tags.find((t) => t.textContent?.startsWith('re #'))!;
    expect(re.getAttribute('data-tip')).toMatch(/^Answers /);
  });
});

describe('the handbook as it fills', () => {
  it('puts each entry at its moment, a carried one at the start', () => {
    const tl = buildTimeline(record, null);
    const items = handbookItems(tl, record);
    expect(items.map((x) => x.id)).toEqual(handbookAt(record, Infinity).map((h) => `h${h.number}`));
    for (const h of record.handbook) {
      const it = items.find((x) => x.id === `h${h.number}`)!;
      expect(it.at).toBe(h.carried || h.seq === undefined ? 0 : timeOfSeq(tl, h.seq));
      expect(it.text).toBe(h.entry);
      expect(it.kind).toBe(h.carried ? 'Carried' : `R${h.round}`);
    }
  });
});

describe('the replay popup', () => {
  // A moment after the first handbook entry and before the last one, when there are two.
  const written = record.handbook.filter((h) => !h.carried && h.seq !== undefined);
  const at = written.length > 1 ? written[written.length - 1]!.seq! - 1 : record.radio.at(-1)!.seq;

  async function openAt(seq: number) {
    render(
      <RevealProvider>
        <ShowcasePage source={source} nav={navFor({ view: 'team', team: TEAM, at: seq })} />
      </RevealProvider>,
    );
    await screen.findByTestId('build-player');
  }

  it('shows the handbook as it stood, and the radio heard by then, beside the build', async () => {
    await openAt(at);
    const handbook = screen.getByTestId('replay-handbook');
    const shown = within(handbook).getAllByTestId('activity-item');
    expect(shown.map((x) => x.dataset.entry)).toEqual(
      handbookAt(record, at).map((h) => String(h.number)),
    );
    // The panel's count says the same.
    const panel = screen.getAllByTestId('player-panel').find((p) => p.dataset.id === 'handbook')!;
    expect(panel.querySelector('.dp-panel__count')!.textContent).toBe(String(shown.length));
    // The radio holds every post up to the moment.
    const radio = within(screen.getByTestId('replay-radio')).getAllByTestId('activity-item');
    expect(radio.filter((r) => r.dataset.number).length).toBe(
      record.radio.filter((m) => m.seq <= at).length,
    );
  });

  it('says who holds each duty at the moment', async () => {
    await openAt(at);
    const held = dutiesAt(record, at);
    const duties = screen.getByTestId('duties');
    for (const d of ['test_lead', 'sign_off'] as const)
      expect(duties.querySelector(`[data-duty="${d}"]`)!.getAttribute('data-seat')).toBe(
        held[d]?.seat ?? 'none',
      );
  });

  it('filters the radio to one seat: its posts and what was sent to it', async () => {
    await openAt(record.radio.at(-1)!.seq);
    const seat = ROLES.find((r) => record.radio.some((m) => m.from === r))!;
    fireEvent.click(
      within(screen.getByTestId('radio-filter')).getByRole('button', { name: roleLabel(seat) }),
    );
    const rows = within(screen.getByTestId('replay-radio')).getAllByTestId('activity-item');
    const numbers = rows.map((r) => Number(r.dataset.number)).filter((n) => n > 0);
    expect(numbers.sort((a, b) => a - b)).toEqual(
      record.radio
        .filter((m) => m.from === seat || m.to === seat)
        .map((m) => m.number)
        .sort((a, b) => a - b),
    );
    fireEvent.click(
      within(screen.getByTestId('radio-filter')).getByRole('button', { name: 'All' }),
    );
    expect(
      within(screen.getByTestId('replay-radio'))
        .getAllByTestId('activity-item')
        .filter((r) => r.dataset.number).length,
    ).toBe(record.radio.length);
  });

  it('copies a link to the moment on screen, from its control and from the C key', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    await openAt(at);
    const tl = buildTimeline(record, null);
    const seq = seqAt(tl, timeOfSeq(tl, at)) ?? undefined;
    const copy = screen.getByTestId('copy-moment');
    expect(copy.getAttribute('aria-keyshortcuts')).toBe('C');
    fireEvent.click(copy);
    await act(() => Promise.resolve());
    expect(writeText).toHaveBeenCalledTimes(1);
    const url = writeText.mock.calls[0]![0];
    expect(url).toContain(`#${showcasePath({ view: 'team', team: TEAM, at: seq })}`);
    fireEvent.keyDown(screen.getByTestId('player-scrubber'), { key: 'c' });
    await act(() => Promise.resolve());
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1]![0]).toBe(url);
  });

  it('becomes tabs on a short screen: one panel at a time, its count on its tab', async () => {
    mediaMatches = true;
    await openAt(at);
    const tabs = screen.getAllByTestId('player-tab');
    // This bundle's teams carry no agents' steps (format 2): the radio and the handbook.
    expect(doc.agents).toBeNull();
    expect(tabs.map((t) => t.dataset.id)).toEqual(['radio', 'handbook']);
    expect(screen.getAllByTestId('player-panel')).toHaveLength(1);
    expect(screen.getByTestId('player-panel').dataset.id).toBe('radio');
    fireEvent.click(tabs[1]!);
    expect(screen.getByTestId('player-panel').dataset.id).toBe('handbook');
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    expect(tabs[1]!.textContent).toBe(`Handbook${handbookAt(record, at).length}`);
    // Arrows move along the tabs, round from the last to the first.
    tabs[1]!.focus();
    fireEvent.keyDown(tabs[1]!, { key: 'ArrowRight' });
    expect(screen.getByTestId('player-panel').dataset.id).toBe('radio');
    expect(document.activeElement).toBe(tabs[0]);
  });
});

describe('the player keeps its own keys and head tools', () => {
  it('runs a key it was given only from inside, and shows its tools before Close', () => {
    const hit = vi.fn();
    render(
      <PopupPlayer
        open
        onClose={() => undefined}
        title="Build"
        duration={10}
        autoplay={false}
        stage={() => <div />}
        tools={() => (
          <button type="button" data-testid="tool">
            Tool
          </button>
        )}
        keys={{ c: hit }}
      />,
    );
    const head = screen.getByTestId('tool').closest('.dp-head')!;
    expect(head.querySelector('.dp-tools + .dp-close')).not.toBeNull();
    fireEvent.keyDown(screen.getByTestId('player-scrubber'), { key: 'C' });
    expect(hit).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: 'c' });
    expect(hit).toHaveBeenCalledTimes(1);
  });
});
