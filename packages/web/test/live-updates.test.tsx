// @vitest-environment jsdom
/**
 * Server-driven pieces of the UI: the connect lines come from the server
 * verbatim, entry_updated changes one card (and an open entry) in place, the
 * integrity banner explains a changed rules file, and a session shows the
 * ruleset hash it is pinned to.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ConnectInfo } from '@paddock/shared';
import type { EntrySummary } from '../src/data/types';
import { DataProvider } from '../src/data/hooks';
import { FIXTURE_RULESET_HASH, FixtureDataSource } from '../src/data/fixture-source';
import type { DataSource, LiveEvent } from '../src/data/types';
import { ConnectBlock } from '../src/components/ConnectBlock';
import { IntegrityBanner } from '../src/components/IntegrityBanner';
import { EntryScreen } from '../src/screens/EntryScreen';
import { GarageScreen } from '../src/screens/GarageScreen';
import { WorkshopScreen } from '../src/screens/WorkshopScreen';
import { fileFetch } from './helpers';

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
      value: (q: string) =>
        ({
          matches: false,
          media: q,
          addEventListener() {},
          removeEventListener() {},
        }) as unknown as MediaQueryList,
    });
  }
  HTMLCanvasElement.prototype.getContext = (() =>
    null) as typeof HTMLCanvasElement.prototype.getContext;
});

afterEach(cleanup);

/** Fixture source with selected methods replaced and a way to push events. */
function source(over: Partial<DataSource> = {}) {
  const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
  const listeners = new Set<(e: LiveEvent) => void>();
  const ds = Object.assign(
    Object.create(Object.getPrototypeOf(base) as object) as DataSource,
    base,
    {
      subscribe: (l: (e: LiveEvent) => void) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    },
    over,
  );
  const push = async (e: LiveEvent) => {
    await act(async () => {
      for (const l of listeners) l(e);
      await new Promise((r) => setTimeout(r, 10));
    });
  };
  return { ds, push };
}

async function show(ui: React.ReactElement, ds: DataSource) {
  await act(async () => {
    render(<DataProvider source={ds}>{ui}</DataProvider>);
    await new Promise((r) => setTimeout(r, 40));
  });
}

// A path with a space and a right-to-left override, to show the line is shown
// escaped but copied exactly as the server sent it.
const RLO = '‮';
const info: ConnectInfo = {
  mcp_url: 'http://127.0.0.1:4711/mcp',
  claude_code: {
    http: 'claude mcp add --transport http paddock http://127.0.0.1:4711/mcp',
    stdio: `claude mcp add paddock -- /usr/bin/node '/Users/a b/pad${RLO}dock/bin.js' mcp --data-dir /d --port 4711`,
  },
  codex: {
    http: 'codex mcp add paddock --url http://127.0.0.1:4711/mcp',
    stdio:
      "codex mcp add paddock -- /usr/bin/node '/Users/a b/paddock/bin.js' mcp --data-dir /d --port 4711",
  },
};

describe('connect panel', () => {
  it('shows the server lines for each harness, with the operator stdio variant', async () => {
    const { ds } = source({ connect: () => Promise.resolve(info) });
    await show(<ConnectBlock />, ds);
    expect(screen.getByTestId('connect-http').getAttribute('data-command')).toBe(
      info.claude_code.http,
    );
    expect(screen.getByTestId('connect-stdio').getAttribute('data-command')).toBe(
      info.claude_code.stdio,
    );
    // Displayed with the invisible override made visible.
    expect(screen.getByTestId('connect-stdio').textContent).not.toContain(RLO);
    act(() => {
      fireEvent.click(screen.getByTestId('connect-tab-codex'));
    });
    expect(screen.getByTestId('connect-http').getAttribute('data-command')).toBe(info.codex.http);
    expect(screen.getByTestId('connect-stdio').getAttribute('data-command')).toBe(info.codex.stdio);
  });

  it('copies exactly the line the server sent', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    const { ds } = source({ connect: () => Promise.resolve(info) });
    await show(<ConnectBlock />, ds);
    act(() => {
      fireEvent.click(within(screen.getByTestId('connect-stdio')).getByRole('button'));
    });
    expect(writeText).toHaveBeenCalledWith(info.claude_code.stdio);
  });

  it('shows only the HTTP line to a visitor the server gives no stdio lines, and in the compact panel', async () => {
    const anon: ConnectInfo = {
      mcp_url: info.mcp_url,
      claude_code: { http: info.claude_code.http },
      codex: { http: info.codex.http },
      stdio_note: 'operator only',
    };
    const { ds } = source({ connect: () => Promise.resolve(anon) });
    await show(<ConnectBlock />, ds);
    expect(screen.getByTestId('connect-http')).toBeTruthy();
    expect(screen.queryByTestId('connect-stdio')).toBeNull();
    cleanup();
    await show(<ConnectBlock compact />, source({ connect: () => Promise.resolve(info) }).ds);
    expect(screen.queryByTestId('connect-stdio')).toBeNull();
  });

  it('says so when the lines cannot be loaded, and retries', async () => {
    let fail = true;
    const { ds } = source({
      connect: () => (fail ? Promise.reject(new Error('offline')) : Promise.resolve(info)),
    });
    await show(<ConnectBlock />, ds);
    expect(screen.getByTestId('connect-error').textContent).toMatch(/offline/);
    fail = false;
    await act(async () => {
      fireEvent.click(within(screen.getByTestId('connect-error')).getByRole('button'));
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(screen.getByTestId('connect-http')).toBeTruthy();
  });

  it('fixture mode has the same shape, stdio lines included', async () => {
    const ds = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const lines = await ds.connect();
    expect(lines.claude_code.http).toBe(`claude mcp add --transport http paddock ${lines.mcp_url}`);
    expect(lines.codex.http).toBe(`codex mcp add paddock --url ${lines.mcp_url}`);
    expect(lines.claude_code.stdio).toMatch(/^claude mcp add paddock -- .* mcp --data-dir /);
    expect(lines.codex.stdio).toMatch(/^codex mcp add paddock -- .* mcp --data-dir /);
  });
});

describe('entry_updated', () => {
  async function garage() {
    const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const list = await base.listEntries();
    const listEntries = vi.fn(() => Promise.resolve(list));
    const { ds, push } = source({ listEntries });
    await show(<GarageScreen />, ds);
    return { list, listEntries, push };
  }

  const rated = (s: EntrySummary, rating: number): EntrySummary => ({
    ...s,
    stats: { ...s.stats, race_rating: rating, rated_races: s.stats.rated_races + 1 },
  });

  it('updates the one garage card in place without reloading the garage', async () => {
    const { list, listEntries, push } = await garage();
    expect(listEntries).toHaveBeenCalledTimes(1);
    const target = list[2]!;
    const card = () =>
      screen.getAllByTestId('garage-card').find((c) => c.dataset.entryId === target.id)!;
    const others = () =>
      screen
        .getAllByTestId('garage-card')
        .filter((c) => c.dataset.entryId !== target.id)
        .map((c) => c.textContent);
    const before = others();
    expect(card().textContent).not.toMatch(/1777/);
    await push({ type: 'standings_changed' });
    await push({ type: 'entry_updated', entry: rated(target, 1777.2) });
    expect(card().textContent).toMatch(/1777/);
    expect(others()).toEqual(before);
    expect(listEntries).toHaveBeenCalledTimes(1);
    // An update for an entry not shown here changes nothing.
    await push({ type: 'entry_updated', entry: { ...rated(target, 1500), id: 'ent_elsewhere' } });
    expect(screen.getAllByTestId('garage-card')).toHaveLength(list.length);
  });

  it('drops a card that became archived while archived cars are hidden', async () => {
    const { list, push } = await garage();
    await push({ type: 'entry_updated', entry: { ...list[0]!, archived: true } });
    expect(screen.getAllByTestId('garage-card')).toHaveLength(list.length - 1);
  });

  it('still reloads when a car arrives or leaves', async () => {
    const { list, listEntries, push } = await garage();
    await push({ type: 'entry_removed', entry_id: list[0]!.id });
    expect(listEntries).toHaveBeenCalledTimes(2);
  });

  it('updates an open entry page', async () => {
    const base = new FixtureDataSource({ dataUrl: '/fixture-data/', fetch: fileFetch });
    const target = (await base.listEntries())[1]!;
    const { ds, push } = source();
    await show(<EntryScreen id={target.id} />, ds);
    const page = () => screen.getByTestId('screen-entry').textContent ?? '';
    expect(page()).not.toMatch(/1888/);
    await push({ type: 'entry_updated', entry: { ...rated(target, 1700), id: 'ent_other' } });
    expect(page()).not.toMatch(/1700/);
    await push({ type: 'entry_updated', entry: rated(target, 1888.4) });
    expect(page()).toMatch(/1888/);
  });
});

describe('ruleset hash and integrity', () => {
  it('a session shows the ruleset hash it is pinned to, shortened', async () => {
    const { ds } = source();
    const sessions = await ds.listSessions();
    const s = sessions[0]!;
    expect(s.ruleset_hash).toBe(FIXTURE_RULESET_HASH);
    await show(<WorkshopScreen session={s.id} />, ds);
    const hash = await screen.findByTestId('session-ruleset-hash', {}, { timeout: 3000 });
    expect(hash.textContent).toBe(FIXTURE_RULESET_HASH.slice(0, 12));
    expect(hash.getAttribute('title')).toContain(FIXTURE_RULESET_HASH);
  });

  it('the banner explains a changed rules file with the server message', async () => {
    const message =
      'rules/paddock-gt-v1.json differs from the ruleset this data directory was created with (was 1a2b3c, now 4d5e6f).';
    const { ds } = source({
      integrity: () =>
        Promise.resolve({
          ok: false,
          problems: [
            {
              kind: 'ruleset',
              id: 'paddock-gt-v1',
              message,
              detected_at: '2026-11-24T08:00:00.000Z',
            },
          ],
        }),
    });
    await show(<IntegrityBanner count={1} />, ds);
    const banner = screen.getByTestId('integrity-banner');
    expect(within(banner).getByTestId('integrity-ruleset').textContent).toContain(message);
    expect(banner.textContent).toMatch(/paddock-gt-v1/);
    expect(banner.textContent).not.toMatch(/quarantined/);
  });

  it('the banner counts quarantined entries next to a ruleset problem', async () => {
    const at = '2026-11-24T08:00:00.000Z';
    const { ds } = source({
      integrity: () =>
        Promise.resolve({
          ok: false,
          problems: [
            { kind: 'ruleset', id: 'paddock-gt-v1', message: 'changed', detected_at: at },
            { kind: 'entry', id: 'ent_a', message: 'hash mismatch', detected_at: at },
            { kind: 'entry', id: 'ent_b', message: 'hash mismatch', detected_at: at },
          ],
        }),
    });
    await show(<IntegrityBanner count={3} />, ds);
    expect(screen.getByTestId('integrity-entries').textContent).toMatch(/2 stored entries failed/);
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    });
    expect(screen.getByTestId('integrity-banner').textContent).toMatch(/ent_b/);
  });
});
