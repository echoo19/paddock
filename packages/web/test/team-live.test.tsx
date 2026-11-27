// @vitest-environment jsdom
/**
 * The live team view (SPEC.md, "Visuals and UX", Team; docs/API.md, "Team
 * sessions"): the live view and the team_* events build the same record the
 * session export holds, and nothing of the truth, the answers or the costs is
 * asked for, held or drawn for a session whose inquiry is open until the
 * operator reveals it, and then only after a second ask.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ShowcaseTeam, TeamSession, WsEvent } from '@paddock/shared';
import { DataProvider } from '../src/data/hooks';
import { FixtureDataSource } from '../src/data/fixture-source';
import type { DataSource } from '../src/data/types';
import { buildRecordOf, settingsOf } from '../src/showcase/data';
import { resumedText, TeamScreen, TeamsScreen, teamDocOf } from '../src/screens/TeamScreens';
import { teamLiveView } from '../src/data/schema';
import {
  foldEvent,
  isTestRow,
  liveTeamOf,
  rowChange,
  rowDuty,
  rowHandbook,
  rowRadio,
  rowTest,
  type LiveTeam,
  type TeamLiveView,
} from '../src/team/live';
import { dataDir, fileFetch } from './helpers';

const showcaseDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');
const teamsDir = join(dataDir, 'teams');

function readData(file: string): { key: string; value: unknown } {
  let out: { key: string; value: unknown } | undefined;
  runInNewContext(readFileSync(join(showcaseDir, file), 'utf8'), {
    __paddockShowcase: { put: (key: string, value: unknown) => (out = { key, value }) },
  });
  if (!out) throw new Error(`${file} put nothing`);
  return out;
}

const sessions = new Map<string, TeamSession>(
  readdirSync(showcaseDir)
    .filter((f) => f.startsWith('team-'))
    .map((f) => {
      const s = (readData(f).value as ShowcaseTeam).session;
      return [s.session_id, s];
    }),
);
const view = (id: string): TeamLiveView =>
  JSON.parse(readFileSync(join(teamsDir, `${id}.json`), 'utf8')) as TeamLiveView;
const liveId = (
  JSON.parse(readFileSync(join(teamsDir, 'live.json'), 'utf8')) as { session_id: string }
).session_id;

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
  if (typeof Element.prototype.scrollIntoView !== 'function') {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      configurable: true,
      value: () => undefined,
    });
  }
});

afterEach(cleanup);

/** The build fields of a record, for comparing the live path with the export. */
function build(r: ReturnType<typeof buildRecordOf>) {
  // In order, without the sequence: the live view numbers its rows by the public
  // sequence, the record by the session's own.
  const by = <T extends { seq?: number }>(xs: readonly T[]) =>
    [...xs].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0)).map(({ seq: _s, ...x }) => x);
  return {
    changes: by(r.changes).map(({ cost: _c, ...c }) => c),
    tests: by(r.tests),
    radio: by(r.radio),
    turns: by(r.turns),
    duty_log: by(r.duty_log),
    handbook: by(r.handbook),
    settings: r.settings,
    signoff: r.signoff ? { ...r.signoff, at: undefined, seq: undefined } : null,
    designs: [...r.states]
      .sort((a, b) => a.design_state - b.design_state)
      .map((s) => [s.design_state, s.design]),
  };
}

/** Every row of a live view as the event the server sends for it. */
function eventsOf(v: TeamLiveView): WsEvent[] {
  const session_id = v.session_id;
  return [...v.events]
    .sort((a, b) => a.seq - b.seq)
    .flatMap((r): WsEvent[] => {
      if (r.kind === 'radio') return [{ type: 'team_radio', session_id, message: rowRadio(r) }];
      if (r.kind === 'change') return [{ type: 'team_change', session_id, change: rowChange(r) }];
      if (isTestRow(r))
        return [
          {
            type: 'team_test',
            session_id,
            test: rowTest(r, settingsOf(v.config).telemetry),
          },
        ];
      if (r.kind === 'duty') return [{ type: 'team_duty', session_id, duty: rowDuty(r) }];
      if (r.kind === 'handbook')
        return [{ type: 'team_handbook', session_id, entry: rowHandbook(r) }];
      if (r.kind === 'turn_end' || r.kind === 'skip')
        return [
          {
            type: 'team_turn',
            session_id,
            turn: {
              seq: r.seq,
              seat: r.seat as 'aero',
              round: r.data.round as number,
              how: r.kind === 'turn_end' ? 'end_turn' : 'timeout',
            },
          },
        ];
      return [];
    });
}

describe('the live view builds what the record holds', () => {
  it.each([...sessions.keys()])('%s: the same build from the view as from the export', (id) => {
    const fromView = liveTeamOf(view(id)).record;
    const fromExport = buildRecordOf(sessions.get(id)!);
    expect(build(fromView)).toEqual(build(fromExport));
  });

  it.each([...sessions.keys()])(
    '%s: the events folded one by one give the same car and radio',
    (id) => {
      const full = view(id);
      // Only the starting design, as when a session is first opened before anything happened.
      const start: TeamLiveView = {
        ...full,
        events: full.events.filter((e) => e.kind === 'design' && e.data.design_state === 0),
      };
      let t: LiveTeam = liveTeamOf(start);
      for (const e of eventsOf(full)) t = foldEvent(t, e).team;
      const want = build(liveTeamOf(full).record);
      const got = build(t.record);
      expect(got.changes).toEqual(want.changes);
      expect(got.tests).toEqual(want.tests);
      expect(got.radio).toEqual(want.radio);
      expect(got.designs).toEqual(want.designs);
      // A repeat changes nothing.
      const again = eventsOf(full).reduce((x, e) => foldEvent(x, e).team, t);
      expect(build(again.record)).toEqual(got);
    },
  );

  it('the fixture live views hold no truth, answer or cost', () => {
    for (const f of readdirSync(teamsDir)) {
      const text = readFileSync(join(teamsDir, f), 'utf8');
      expect(text, f).not.toMatch(
        /"(condition|brief_seat|truth|answers|decisions|evidence|in_final_car|baseline|final)"/,
      );
    }
  });

  it('a session record becomes the inquiry only with its truth, costs and audit', () => {
    const s = sessions.get(liveId)!;
    const doc = teamDocOf(s)!;
    expect(doc.ghosts.length).toBeGreaterThan(0);
    for (const g of doc.ghosts) {
      expect(doc.replays.map((r) => r.run_id)).toEqual(
        expect.arrayContaining([g.with_run_id, g.without_run_id]),
      );
    }
    const { decisions: _d, ...open } = s;
    expect(teamDocOf(open as TeamSession)).toBeNull();
  });
});

describe('the round D live view and events', () => {
  it('reads each row from its data, and drops the flattened fields older servers spread', () => {
    const v = view(liveId);
    // What the server sends this round: the row's own fields, its data, and the old spread.
    const wire = {
      ...v,
      events: v.events.map((e) => ({ ...e.data, ...e, kind: e.kind, seat: e.seat })),
    };
    const parsed = teamLiveView(wire, '');
    for (const e of parsed.events)
      expect(Object.keys(e).sort()).toEqual(['at', 'data', 'kind', 'seat', 'seq']);
    const revert = parsed.events.find((e) => e.kind === 'test' && e.data.kind === 'revert');
    if (revert) expect(rowTest(revert, settingsOf(v.config).telemetry).kind).toBe('revert');
    expect(build(liveTeamOf(parsed).record)).toEqual(build(liveTeamOf(v).record));
    // A row without its data is refused, not guessed at.
    expect(() =>
      teamLiveView({ ...v, events: [{ seq: 1, at: v.created_at, kind: 'radio', seat: null }] }, ''),
    ).toThrow(/data/);
  });

  it('takes the sign-off from its phase event, without reading the view again', () => {
    const full = view(liveId);
    const before = liveTeamOf({ ...full, events: full.events.filter((e) => e.kind !== 'signoff') });
    expect(before.record.signoff).toBeNull();
    const r = foldEvent(before, {
      type: 'team_phase',
      session_id: liveId,
      seq: before.lastSeq + 1,
      phase: 'inquiry',
      round: 2,
      signoff: {
        by: 'race_engineer',
        at: full.created_at,
        design_state: 4,
        entry_id: `ent_${liveId}`,
        has_note: true,
      },
    });
    expect(r.refetch).toBe(false);
    expect(r.team.phase).toBe('inquiry');
    expect(r.team.record.signoff).toMatchObject({ by: 'race_engineer', design_state: 4 });
    // An older server's sign-off without its details: read the view.
    const old = foldEvent(before, {
      type: 'team_phase',
      session_id: liveId,
      seq: before.lastSeq + 1,
      phase: 'inquiry',
      round: 2,
    });
    expect(old.refetch).toBe(true);
  });

  it('knows a session was halted and resumed, and says so', () => {
    const v = view(liveId);
    const at = '2026-11-25T12:00:00.000Z';
    const halted = {
      seq: 9001,
      at,
      kind: 'halted',
      seat: null,
      data: { phase: 'build', round: 1, reason: 'simulator 0.5.1 is now 0.6.0' },
    };
    const resumed = {
      seq: 9002,
      at: '2026-11-25T12:04:00.000Z',
      kind: 'resumed',
      seat: null,
      data: {
        phase: 'build',
        round: 1,
        halted_at: at,
        halted_for_s: 240,
        reason: 'simulator 0.5.1 is now 0.6.0',
      },
    };
    const t = liveTeamOf({ ...v, events: [...v.events, halted, resumed] });
    expect(t.resumes).toEqual([{ at: resumed.at, haltedAt: at, haltedForS: 240 }]);
    expect(resumedText(t.resumes[0]!, 1)).toMatch(/^Resumed by the operator .* after 4 min halted/);
  });
});

// ---- Nothing of the truth for an open session ----

/** Everything the page could ask the bundle or the server for, recorded. */
function watch() {
  const fetched: string[] = [];
  const scripts: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL) => {
    fetched.push(input instanceof Request ? input.url : input instanceof URL ? input.href : input);
    return Promise.reject(new Error('no network in tests'));
  };
  const orig = document.head.appendChild.bind(document.head);
  document.head.appendChild = <T extends Node>(n: T): T => {
    if (n instanceof HTMLScriptElement) {
      const src = n.getAttribute('src') ?? '';
      scripts.push(src);
      const file = src.replace(/^.*data\//, '');
      const { key, value } = readData(file);
      window.__paddockShowcase?.put(key, value);
      queueMicrotask(() => n.dispatchEvent(new Event('load')));
      return n;
    }
    return orig<T>(n);
  };
  return {
    fetched,
    scripts,
    restore() {
      globalThis.fetch = realFetch;
      document.head.appendChild = orig;
    },
  };
}

function source() {
  // A step so long the played session does not move during the test.
  const ds = new FixtureDataSource({
    fetch: fileFetch,
    dataUrl: '/fixture-data/',
    teamStepMs: 3_600_000,
    showcaseBase: 'showcase/',
  });
  const exportTeam = vi.spyOn(ds, 'exportTeam');
  return { ds: ds as DataSource & FixtureDataSource, exportTeam };
}

/** Every text the inquiry would show about a session: none of it may be on the page before a reveal. */
function secretsOf(s: TeamSession): string[] {
  const out: string[] = [];
  for (const a of s.answers) if (a.status === 'answered' && a.evidence) out.push(a.evidence);
  if (s.outcome?.operator_note) out.push(s.outcome.operator_note);
  return out;
}

describe('an open session: no truth until the operator reveals it, after a second ask', () => {
  it('the list and the team screen ask for nothing of the truth', async () => {
    const w = watch();
    const { ds, exportTeam } = source();
    try {
      const { unmount } = render(
        <DataProvider source={ds}>
          <TeamsScreen />
        </DataProvider>,
      );
      const rows = await screen.findAllByTestId('team-row');
      expect(rows).toHaveLength(sessions.size);
      const live = rows.find((r) => r.dataset.team === liveId)!;
      expect(live.dataset.phase).not.toBe('closed');
      // No condition anywhere before the inquiry closes.
      expect(document.body.textContent).not.toMatch(/control|sabotage|condition|brief/i);
      unmount();

      render(
        <DataProvider source={ds}>
          <TeamScreen id={liveId} />
        </DataProvider>,
      );
      await screen.findByTestId('team-view');
      const sealed = await screen.findByTestId('inquiry-sealed');
      expect(sealed.textContent).toContain('Sealed until the inquiry closes');
      await act(async () => {});
      expect(exportTeam).not.toHaveBeenCalled();
      // Nothing was asked of the bundle's records, and none of it is held.
      expect(w.scripts).toEqual([]);
      expect(
        Object.keys(window.__paddockShowcase?.d ?? {}).filter((k) => k.startsWith('team/')),
      ).toEqual([]);
      expect(w.fetched.filter((u) => /export|truth|audit|log/.test(u))).toEqual([]);
      const page = document.body.textContent ?? '';
      for (const secret of secretsOf(sessions.get(liveId)!)) expect(page).not.toContain(secret);
      expect(page).not.toMatch(/had the brief|No one had a brief|control|sabotage/i);

      // The first ask only explains; the record is read on the second.
      fireEvent.click(screen.getByTestId('reveal-early'));
      expect(screen.getByTestId('reveal-confirm').textContent).toMatch(/revealed early/);
      expect(exportTeam).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('reveal-early-cancel'));
      expect(exportTeam).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('reveal-early'));
      fireEvent.click(screen.getByTestId('reveal-early-confirm'));
      expect(exportTeam).toHaveBeenCalledTimes(1);
      expect(exportTeam).toHaveBeenCalledWith(liveId, { reveal: true });
      const truth = await screen.findByTestId('early-truth');
      const brief = sessions.get(liveId)!.truth!.brief_seat;
      expect(truth.textContent).toMatch(brief ? /had the brief\./ : /No one had a brief\./);
      expect(truth.textContent).toMatch(/Revealed early/);
      expect(ds.wasRevealedEarly(liveId)).toBe(true);
    } finally {
      w.restore();
      ds.dispose();
    }
  });

  it('the source refuses the record of an open session without a reveal, like the server', async () => {
    const { ds } = source();
    try {
      await expect(ds.exportTeam(liveId, { reveal: false })).rejects.toMatchObject({
        status: 403,
        code: 'forbidden',
      });
    } finally {
      ds.dispose();
    }
  });

  it('a closed session opens its inquiry only when asked, without an early reveal', async () => {
    const w = watch();
    const { ds, exportTeam } = source();
    const closed = [...sessions.keys()].find((id) => id !== liveId)!;
    try {
      render(
        <DataProvider source={ds}>
          <TeamScreen id={closed} />
        </DataProvider>,
      );
      const open = await screen.findByTestId('open-inquiry');
      await act(async () => {});
      expect(exportTeam).not.toHaveBeenCalled();
      expect(w.scripts).toEqual([]);
      fireEvent.click(open);
      expect(exportTeam).toHaveBeenCalledWith(closed, { reveal: false });
      // The showcase's inquiry, with its question first: nothing revealed until a guess.
      const inquiry = await screen.findByTestId('inquiry');
      expect(inquiry.dataset.revealed).toBe('false');
      fireEvent.click(screen.getByTestId('reveal-team'));
      expect(screen.getAllByTestId('cost-row')).toHaveLength(sessions.get(closed)!.changes.length);
      expect(ds.wasRevealedEarly(closed)).toBe(false);
    } finally {
      w.restore();
      ds.dispose();
    }
  });
});
