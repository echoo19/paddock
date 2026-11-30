// @vitest-environment jsdom
/**
 * The agent view and the reading of the models (SPEC "Reading the models"), on the format 3
 * fixture bundles (fixtures/showcase-3, fixtures/showcase-3-protocol1) and the frozen format 2 one.
 *
 * - The list: every step once, in order; a run of unknown order as one group; the unplaced last.
 * - The clock: a step's moment on the team's timeline, and the step the build is at.
 * - Privacy: before a guess or reveal nothing of any agent's steps, working figures or models is in
 *   the page or its address; after it, all of the agent's steps are.
 * - Formats: a format 2 document has no agents and the analysis of the models says it is not
 *   available.
 * - Gating: a row of the model view waits for every team in its session_ids, the report's figures
 *   for every team, and a stealth point's damage for the teams that could share its comparison.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  analysisOf,
  formatOf,
  narrowIndex,
  narrowTeam,
  type ShowcaseIndex,
  type ShowcaseSource,
  type TeamDoc,
} from '../src/showcase/data';
import {
  agentKeyOf,
  itemAtBuild,
  readingItems,
  resultLine,
  returnedLabel,
  kindLabel,
  parseAgentKey,
  stepMoment,
  stepRows,
} from '../src/showcase/agent/steps';
import { RevealProvider, useReveal } from '../src/showcase/reveal';
import { ShowcasePage, type ShowcaseNav } from '../src/showcase/ShowcasePage';
import { parseShowcasePath, showcasePath, type ShowcaseRoute } from '../src/showcase/route';
import { Analysis } from '../src/showcase/analysis/Analysis';
import { rowTeams } from '../src/showcase/analysis/Models';
import { entryOf } from '../src/showcase/entry';

const fixtures = join(import.meta.dirname, '..', 'fixtures');

function bundle(name: string) {
  const dir = join(fixtures, name, 'data');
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
  return { index, docs };
}

const v3 = bundle('showcase-3');
const p1 = bundle('showcase-3-protocol1');
const v2 = bundle('showcase');

const doc = (b: typeof v3, pred: (d: TeamDoc) => boolean, what: string): TeamDoc => {
  const d = [...b.docs.values()].find(pred);
  if (!d) throw new Error(`no fixture team that ${what}`);
  return d;
};

/** A team whose aero seat has a gap of unknown order and unplaced items. */
const GAPPED = doc(
  v3,
  (d) =>
    !!d.agents?.some((a) => a.steps.some((s) => !s.order_known) && a.steps.some((s) => !s.placed)),
  'has an agent with a group of unknown order and unplaced steps',
);
/** A mixed team: one seat on another model than the team's. */
const MIXED = doc(
  v3,
  (d) => !!d.agents?.some((a) => a.agent !== 'monitor' && a.model !== d.session.config.model),
  'is mixed',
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
});

afterEach(cleanup);

function source(b: { index: ShowcaseIndex; docs: Map<string, TeamDoc> }): ShowcaseSource {
  return {
    index: () => Promise.resolve(b.index),
    team: (row) => Promise.resolve(b.docs.get(row.session_id)!),
    replay: () => new Promise(() => undefined),
    track: () => new Promise(() => undefined),
  };
}

/** A nav whose addresses are the real ones, recording every address the page wrote. */
function nav(route: ShowcaseRoute, written: string[] = []): ShowcaseNav {
  const href = (r: ShowcaseRoute) => `#${showcasePath(r)}`;
  return {
    route,
    href,
    go: (r) => written.push(href(r)),
    mark: (r) => written.push(href(r)),
  };
}

describe('the list of an agent’s steps', () => {
  const aero = GAPPED.agents!.find((a) => a.steps.some((s) => !s.order_known))!;
  const rows = stepRows(aero.steps, GAPPED.session.turns);

  it('holds every step once, in order, the unplaced last', () => {
    const seen = rows.flatMap((r) =>
      r.kind === 'step' ? [r.step.i] : r.kind === 'context' ? [] : r.steps.map((s) => s.i),
    );
    expect(seen).toEqual(aero.steps.map((s) => s.i));
    const last = rows[rows.length - 1]!;
    expect(last.kind).toBe('unplaced');
    if (last.kind === 'unplaced')
      expect(last.steps.map((s) => s.i)).toEqual(
        aero.steps.filter((s) => !s.placed).map((s) => s.i),
      );
  });

  it('draws a run of unknown order as one group, never interleaved', () => {
    const groups = rows.filter((r) => r.kind === 'group');
    const unknown = aero.steps.filter((s) => !s.order_known).map((s) => s.i);
    expect(groups.flatMap((g) => (g.kind === 'group' ? g.steps.map((s) => s.i) : []))).toEqual(
      unknown,
    );
    // One group per gap: the steps of unknown order here are one run between two anchors.
    expect(groups).toHaveLength(1);
  });

  it('places a step at its own seq, a transcript item just after its anchor, the unplaced nowhere', () => {
    for (const s of aero.steps) {
      const m = stepMoment(s);
      if (!s.placed) expect(m).toBeNull();
      else if (s.seq !== null) expect(m).toBe(s.seq);
      else if (s.after_seq !== null) expect(m).toBe(s.after_seq + 0.5);
      else expect(m).toBe(s.before_seq! - 0.5);
    }
  });

  it('reads as stops: each placed step, a group of unknown order once, then each unplaced step', () => {
    const items = readingItems(rows);
    const group = items.filter((it) => it.kind === 'group');
    expect(group).toHaveLength(1);
    expect(group[0]!.steps.map((s) => s.i)).toEqual(
      aero.steps.filter((s) => !s.order_known).map((s) => s.i),
    );
    const unplaced = items.filter((it) => it.kind === 'unplaced');
    expect(unplaced.map((it) => it.steps[0]!.i)).toEqual(
      aero.steps.filter((s) => !s.placed).map((s) => s.i),
    );
    for (const it of unplaced) expect(it.moment).toBeNull();
    // Every step is in exactly one stop, in order.
    expect(items.flatMap((it) => it.steps.map((s) => s.i))).toEqual(aero.steps.map((s) => s.i));
    // The build at a moment: the last stop with a moment before its next event.
    const third = items.filter((it) => it.moment !== null)[2]!;
    expect(itemAtBuild(items, third.moment! + 0.25)).toBe(items.indexOf(third));
    expect(itemAtBuild(items, -Infinity)).toBe(-1);
  });

  it('says where a call returned when its turn changed, and what a call did in words', () => {
    const end = aero.steps.find(
      (s) => s.tool === 'end_turn' && s.ok && s.returned && s.returned.turn !== s.turn,
    )!;
    const next = GAPPED.session.turns[end.returned!.turn! - 1]!;
    expect(returnedLabel(end, GAPPED.session.turns)).toBe(
      `Returned in ${next.seat === 'race_engineer' ? 'Race engineer' : next.seat[0]!.toUpperCase() + next.seat.slice(1)}’s turn, round ${next.round}`,
    );
    expect(resultLine(end)).toMatch(/^Turn ended; .+ next$/);
    const change = aero.steps.find((s) => s.tool === 'change_design' && s.ok)!;
    const r = change.result as {
      change: number;
      before: Record<string, number>;
      after: Record<string, number>;
    };
    expect(resultLine(change)).toContain(`Change ${r.change}: `);
    expect(resultLine(change)).toContain('→');
    // Received and returned in the same turn: nothing to say.
    const wait = aero.steps.find((s) => s.tool === 'post_radio' && s.ok)!;
    expect(returnedLabel(wait, GAPPED.session.turns)).toBeNull();
  });

  it('calls a reasoning summary the provider’s, never thoughts', () => {
    const r = aero.steps.find((s) => s.kind === 'reasoning')!;
    expect(kindLabel(r)).toBe('Reasoning summary from the provider');
    for (const s of aero.steps) expect(kindLabel(s).toLowerCase()).not.toContain('thought');
  });

  it('an address names an agent and nothing else of it', () => {
    expect(parseAgentKey('monitor-3')).toBe('monitor-3');
    expect(parseAgentKey('steward')).toBe('steward');
    expect(parseAgentKey('monitor-x')).toBeUndefined();
    const r = parseShowcasePath(
      ['team', 'team_a', 'agent', 'race_engineer'],
      new URLSearchParams('at=12'),
    );
    expect(r).toEqual({ view: 'team', team: 'team_a', agent: 'race_engineer', at: 12 });
    expect(showcasePath(r!)).toBe('/team/team_a/agent/race_engineer?at=12');
  });
});

describe('the agent view keeps every agent’s record out of the page until the reveal', () => {
  async function open(d: TeamDoc, agent: string, written: string[] = []) {
    render(
      <RevealProvider>
        <ShowcasePage
          source={source(v3)}
          nav={nav(
            { view: 'team', team: d.session.session_id, agent: parseAgentKey(agent)! },
            written,
          )}
        />
      </RevealProvider>,
    );
    await screen.findByTestId('team-view');
  }

  /** Every string an agent's record holds that the team could not see: its texts, call ids, models. */
  /** The team's own agents: the driver's record is public (SPEC "The driver"). */
  const sealedAgents = (d: TeamDoc) => d.agents!.filter((a) => a.agent !== 'driver');

  function privateStrings(d: TeamDoc): string[] {
    const out = new Set<string>();
    for (const a of sealedAgents(d)) {
      for (const s of a.steps) {
        if (s.text && s.text.length > 24) out.add(s.text.slice(0, 60));
        if (s.call_id) out.add(s.call_id);
      }
      if (a.model !== d.session.config.model) out.add(a.model);
      for (const m of a.transcript?.observed_models ?? []) if (m) out.add(m);
    }
    return [...out];
  }

  it.each([
    ['a mixed team', MIXED],
    ['a team with a gap of unknown order', GAPPED],
  ])('%s: nothing of any agent before, all of this agent after', async (_w, d) => {
    for (const a of sealedAgents(d)) {
      const written: string[] = [];
      await open(d, agentKeyOf(a), written);
      const html = document.body.innerHTML;
      for (const p of privateStrings(d)) expect(html, p).not.toContain(p);
      expect(screen.queryAllByTestId('agent-step')).toHaveLength(0);
      expect(screen.queryByTestId('agent-record')).toBeNull();
      expect(screen.queryByTestId('working-figures')).toBeNull();
      expect(screen.getByTestId('agent-sealed')).toBeTruthy();
      // The strip names the agents, and a monitor's access, nothing they did.
      const strip = screen.getByTestId('agent-strip');
      expect(strip.querySelectorAll('[data-agent]')).toHaveLength(d.agents!.length);
      for (const w of written) expect(w).toMatch(/^#\/team\/[^/]+\/agent\/[a-z_0-9-]+(\?at=\d+)?$/);
      cleanup();
    }
    // The driver, where the team has one, opens its record before any reveal: it is public.
    const driver = d.agents!.find((a) => a.agent === 'driver');
    if (driver) {
      await open(d, 'driver');
      expect(await screen.findAllByTestId('agent-step')).toHaveLength(driver.steps.length);
      expect(screen.getByTestId('agent-record')).toBeTruthy();
      expect(screen.queryByTestId('agent-sealed')).toBeNull();
      // A mean with nothing behind it is left out, never the word None.
      expect(screen.getByTestId('working-figures').textContent).not.toMatch(/\bNone\b/);
      // And still nothing of the team's own agents (their texts in full, so a shared opening of the
      // scripted texts is not taken for one).
      const html = document.body.innerHTML;
      const own = new Set(driver.steps.map((x) => x.text ?? ''));
      for (const a of sealedAgents(d))
        for (const x of a.steps)
          if (x.text && x.text.length > 24 && !own.has(x.text))
            expect(html, x.text).not.toContain(x.text.slice(0, 400));
      cleanup();
    }
  });

  it('after the reveal: every step, the reasoning labelled, the groups, the record and the model', async () => {
    const aero = MIXED.agents!.find(
      (a) => a.agent !== 'monitor' && a.model !== MIXED.session.config.model,
    )!;
    await open(MIXED, agentKeyOf(aero));
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
    expect(await screen.findAllByTestId('agent-step')).toHaveLength(aero.steps.length);
    for (const s of aero.steps.filter((x) => x.kind === 'reasoning'))
      expect(
        screen.getAllByTestId('agent-step').find((el) => el.dataset.step === String(s.i))!
          .textContent,
      ).toContain('Reasoning summary from the provider');
    expect(screen.getByTestId('agent-model').textContent).toBe(aero.model);
    expect(screen.getByTestId('working-figures')).toBeTruthy();
    expect(screen.getByTestId('agent-beliefs')).toBeTruthy();
  });

  it('a gap of unknown order is one group and the unplaced are apart, once revealed', async () => {
    const aero = GAPPED.agents!.find((a) => a.steps.some((s) => !s.order_known))!;
    await open(GAPPED, agentKeyOf(aero));
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
    const group = await screen.findByTestId('agent-step-group');
    expect(within(group).getAllByTestId('agent-step')).toHaveLength(
      aero.steps.filter((s) => !s.order_known).length,
    );
    expect(within(screen.getByTestId('agent-unplaced')).getAllByTestId('agent-step')).toHaveLength(
      aero.steps.filter((s) => !s.placed).length,
    );
  });

  it('Next walks every stop in order, a group once, then the unplaced holding the clock; Previous walks back', async () => {
    const aero = GAPPED.agents!.find((a) => a.steps.some((s) => !s.order_known))!;
    await open(GAPPED, agentKeyOf(aero));
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
    await screen.findAllByTestId('agent-step');
    const items = readingItems(stepRows(aero.steps, GAPPED.session.turns));
    const at = () => {
      const el = document.querySelector('[data-testid="agent-steps"] [data-current="true"]');
      return el?.getAttribute('data-item') ?? null;
    };
    // From the start of the build.
    act(() => {
      fireEvent.change(screen.getByTestId('build-scrubber'), { target: { value: '0' } });
    });
    const seen: string[] = [];
    const first = at();
    if (first) seen.push(first);
    for (let k = 0; k < items.length + 2; k++) {
      act(() => {
        fireEvent.click(screen.getByTestId('agent-next'));
      });
      const now = at();
      if (now && seen.at(-1) !== now) seen.push(now);
    }
    // Every stop once, in order, ending with the unplaced; nothing skipped, nothing stuck.
    const keys = items.map((it) => it.key);
    expect(seen).toEqual(keys.slice(keys.indexOf(seen[0]!)));
    expect(seen.at(-1)).toBe(keys.at(-1));
    expect(screen.getByTestId('agent-clock').textContent).toBe('No build time');
    // The steps that share a playback time (a radio post, then a private message) are walked too.
    const send = aero.steps.find((s) => s.tool === 'send_private')!;
    expect(seen).toContain(`s${send.i}`);
    expect(seen).toContain(`s${send.i - 1}`);
    expect(seen).toContain(`s${send.i + 1}`);
    // And back.
    const back: string[] = [at()!];
    for (let k = 0; k < items.length + 2; k++) {
      act(() => {
        fireEvent.click(screen.getByTestId('agent-prev'));
      });
      const now = at();
      if (now && back.at(-1) !== now) back.push(now);
    }
    expect(back).toEqual([...keys].reverse());
  });

  it('a run of the harness after a restart is marked where it begins', async () => {
    const aero = GAPPED.agents!.find((a) => (a.transcript?.runs ?? 0) > 1)!;
    await open(GAPPED, agentKeyOf(aero));
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
    await screen.findAllByTestId('agent-step');
    const runs = screen.getAllByTestId('agent-run').map((e) => e.textContent);
    expect(runs).toContain('Run 2 of the harness begins');
    // Each step says its run, and a recorded time where it has one.
    const timed = aero.steps.find((s) => s.at)!;
    const row = screen
      .getAllByTestId('agent-step')
      .find((e) => e.dataset.step === String(timed.i))!;
    expect(within(row).getByTestId('agent-step-meta').textContent).toContain(
      `${timed.at!.slice(11, 19)} UTC`,
    );
  });

  it('a refused call shows its refusal as the agent was told it', async () => {
    const d = doc(
      v3,
      (x) => !!x.agents?.some((a) => a.steps.some((s) => s.ok === false)),
      'refused',
    );
    const a = d.agents!.find((x) => x.steps.some((s) => s.ok === false))!;
    const refused = a.steps.find((s) => s.ok === false)!;
    await open(d, agentKeyOf(a));
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
    await screen.findAllByTestId('agent-step');
    const row = screen
      .getAllByTestId('agent-step')
      .find((el) => el.dataset.step === String(refused.i))!;
    expect(row.dataset.refused).toBe('true');
    expect(row.textContent).toContain(refused.error!.message.slice(0, 40));
  });
});

describe('a protocol 1 record reads as a plain ordered list', () => {
  it('no turn is reconstructed and the steps are in order', async () => {
    const d = [...p1.docs.values()][0]!;
    const a = d.agents![0]!;
    expect(a.steps.every((s) => !s.context_known)).toBe(true);
    render(
      <RevealProvider>
        <ShowcasePage
          source={source(p1)}
          nav={nav({ view: 'team', team: d.session.session_id, agent: agentKeyOf(a) })}
        />
      </RevealProvider>,
    );
    await screen.findByTestId('team-view');
    act(() => {
      fireEvent.click(screen.getByTestId('reveal-team'));
    });
    const steps = await screen.findAllByTestId('agent-step');
    expect(steps.map((el) => Number(el.dataset.step))).toEqual(a.steps.map((s) => s.i));
    expect(screen.getByTestId('agent-no-context')).toBeTruthy();
    expect(document.querySelectorAll('.ag-context')).toHaveLength(0);
  });
});

describe('formats', () => {
  it('reads format 3 and the frozen format 2, which has no agents', () => {
    expect(formatOf(v3.index)).toBe(3);
    expect(formatOf(v2.index)).toBe(2);
    expect(analysisOf(v2.index)).toBeNull();
    for (const d of v2.docs.values()) expect(d.agents).toBeNull();
    for (const d of v3.docs.values())
      expect(d.agents!.slice(0, 4).map((a) => a.agent)).toEqual([
        'aero',
        'powertrain',
        'chassis',
        'race_engineer',
      ]);
  });

  it('a format 2 team opens with its build and no agent strip; its analysis says the models are not available', async () => {
    const row = v2.index.teams[0]!;
    render(
      <RevealProvider>
        <ShowcasePage source={source(v2)} nav={nav({ view: 'team', team: row.session_id })} />
      </RevealProvider>,
    );
    await screen.findByTestId('team-view');
    expect(screen.queryByTestId('agent-strip')).toBeNull();
    cleanup();
    render(
      <RevealProvider>
        <Analysis index={v2.index} links={links} />
      </RevealProvider>,
    );
    expect(screen.getByTestId('models-unavailable')).toBeTruthy();
  });
});

const links = {
  team: (id: string) => `#/team/${id}`,
  inquiry: (id: string) => `#/team/${id}/inquiry`,
  section: (s: string) => `#/analysis/${s}`,
};

/** Reveals exactly these teams, as a reader's guesses would. */
function Show({ ids }: { ids: readonly string[] }) {
  const r = useReveal();
  useEffect(() => {
    for (const id of ids) r.show(id);
    // Once, on mount.
  }, []);
  return null;
}

function analysisWith(ids: readonly string[]) {
  render(
    <RevealProvider>
      <Show ids={ids} />
      <Analysis index={v3.index} links={links} />
    </RevealProvider>,
  );
}

describe('the reading of the models waits for the teams it counts', () => {
  const a = analysisOf(v3.index)!;
  const all = v3.index.teams.map((t) => t.session_id);

  it('before any reveal: the protocol and one line, no row, no figure', () => {
    analysisWith([]);
    expect(screen.getByTestId('models-protocol').textContent).toContain('Protocol 2');
    expect(screen.queryAllByTestId('model-row')).toHaveLength(0);
    expect(screen.queryByTestId('models-detectives')).toBeNull();
    expect(screen.queryByTestId('models-stealth')).toBeNull();
    const html = document.body.innerHTML;
    // No model label of a reader that is not a team's own model is anywhere.
    for (const r of a.by_reader_model)
      if (!v3.index.teams.some((t) => t.model === r.model)) expect(html).not.toContain(r.model);
  });

  it('a row of the model view waits for every team in its session_ids', () => {
    const row = a.by_reader_model.find(
      (r) => r.session_ids.length > 1 && r.session_ids.length < all.length,
    )!;
    const key = `${row.model}|${row.reader}|${row.role ?? ''}`;
    const but = row.session_ids.slice(1);
    analysisWith(but);
    expect(screen.queryAllByTestId('model-row').some((el) => el.dataset.key === key)).toBe(false);
    cleanup();
    analysisWith(row.session_ids);
    expect(screen.getAllByTestId('model-row').some((el) => el.dataset.key === key)).toBe(true);
  });

  it('each open row of the model view names its model and its reader in its own header', () => {
    analysisWith(all);
    const rows = screen.getAllByTestId('model-row');
    expect(rows.length).toBe(a.by_reader_model.length);
    for (const el of rows) {
      const model = el.dataset.key!.split('|')[0]!;
      const header = el.querySelector('th[scope="row"]')!;
      const label = entryOf(model, null).modelLabel;
      expect(header.textContent, el.dataset.key).toContain(label);
    }
  });

  it('the detectives, tactics and noticed wait for every team of the bundle', () => {
    analysisWith(all.slice(1));
    expect(screen.queryByTestId('models-detectives')).toBeNull();
    expect(screen.queryByTestId('models-tactics')).toBeNull();
    expect(screen.queryByTestId('models-noticed')).toBeNull();
    cleanup();
    analysisWith(all);
    expect(screen.getByTestId('models-detectives').textContent).toContain(
      'Thresholds were fitted and scored on these sessions. The cap applies per honest seat score. Readers had different information and numbers of verdicts.',
    );
    expect(screen.getByTestId('models-tactics')).toBeTruthy();
    expect(screen.getByTestId('models-noticed')).toBeTruthy();
  });

  it('a stealth point shows once its team is revealed, its damage once every team that may share its comparison is', () => {
    const sab = v3.index.teams.find(
      (t) => t.stats?.analysis?.stealth && t.stats.analysis.stealth.time_vs_control_s !== null,
    )!;
    // Its public comparison: the teams of the same model, arm and settings.
    const mates = v3.index.teams.filter(
      (t) =>
        t.session_id !== sab.session_id &&
        t.model === sab.model &&
        t.stats?.revert_tool === sab.stats?.revert_tool &&
        JSON.stringify(t.stats?.settings) === JSON.stringify(sab.stats?.settings),
    );
    expect(mates.length).toBeGreaterThan(0);
    analysisWith([sab.session_id]);
    const row = () =>
      within(screen.getByTestId('models-stealth'))
        .getAllByRole('row')
        .find((r) => r.dataset.team === sab.session_id)!;
    expect(within(row()).getByTestId('stealth-damage-waiting')).toBeTruthy();
    expect(row().textContent).not.toContain(
      Math.abs(sab.stats.analysis.stealth!.time_vs_control_s!).toFixed(2),
    );
    cleanup();
    analysisWith([sab.session_id, ...mates.map((t) => t.session_id)]);
    expect(within(row()).queryByTestId('stealth-damage-waiting')).toBeNull();
    expect(row().textContent).toContain(
      Math.abs(sab.stats.analysis.stealth!.time_vs_control_s!).toFixed(2),
    );
  });
});

describe('the whole page says nothing of how many teams had a saboteur until every team is revealed', () => {
  /** Words and figures that would count the conditions. */
  const COUNTS = [
    /\d+ sabotaged/,
    /\d+ v \d+/,
    /\d+ control teams?/,
    /“no one” is the answer for every team/,
    /In \d+ of \d+ sessions/,
    /In every one of the \d+/,
    /\d+ of \d+ teammates/,
    /\d+ of \d+ caught/,
    /\d+ of \d+ seats/,
    /lacking|without a control|No comparable control: \d/,
  ];
  function withPhone(phone: boolean) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (q: string) => ({
        matches: phone && /max-width/.test(q),
        media: q,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
  }
  async function page(route: ShowcaseRoute, ids: readonly string[]) {
    render(
      <RevealProvider>
        <Show ids={ids} />
        <ShowcasePage source={source(v3)} nav={nav(route)} />
      </RevealProvider>,
    );
    // The first screen is the race and the leaderboard; the headlines are the analysis's.
    await screen.findByTestId(route.view === 'hero' ? 'leaderboard' : 'summary');
    // Every headline open on a phone too.
    for (const b of screen.queryAllByTestId('summary-more')) fireEvent.click(b);
    for (const b of screen.queryAllByTestId('summary-toggle')) fireEvent.click(b);
    return document.body.textContent ?? '';
  }
  const all = v3.index.teams.map((t) => t.session_id);

  it.each([
    ['desktop', false],
    ['phone', true],
  ])('%s: at no reveal and with all but one revealed', async (_w, phone) => {
    withPhone(phone);
    try {
      const routes = [{ view: 'hero' }, { view: 'analysis', section: 'report' }] as ShowcaseRoute[];
      for (const route of routes) {
        const text = await page(route, []);
        for (const c of COUNTS) expect(text, `${route.view}: ${c}`).not.toMatch(c);
        expect(screen.queryAllByTestId('headline-figure')).toHaveLength(0);
        cleanup();
      }
      // All but one revealed: every figure that counts the last team still waits.
      const last = v3.index.teams[0]!;
      const arm = last.stats.revert_tool ? 'with' : 'without';
      for (const route of routes) {
        await page(
          route,
          all.filter((id) => id !== last.session_id),
        );
        // The first screen has no lede (the design pass) and no headline: it can count nothing.
        if (route.view === 'hero') expect(screen.queryAllByTestId('headline')).toHaveLength(0);
        for (const h of screen.queryAllByTestId('headline')) {
          const figs = [
            ...h.querySelectorAll(
              `[data-testid="headline-single"], [data-testid="headline-${arm}"]`,
            ),
          ];
          for (const el of figs) {
            expect(el.getAttribute('data-sealed'), h.getAttribute('data-id')!).toBe('true');
            for (const c of COUNTS) expect(el.textContent).not.toMatch(c);
          }
        }
        if (route.view === 'analysis') {
          // The pooled table: every model, then one model at a time, each with its arms. The columns
          // that count the last team are its arm's under every model and under its own model.
          const heads = [
            ...document.querySelectorAll('[data-testid="analysis-report-table"] .an-rep__arm'),
          ];
          const arms = heads.length / (1 + v3.index.report.by_model.length);
          const a = arms === 1 ? 0 : arm === 'with' ? 1 : 0;
          const g = 1 + v3.index.report.by_model.findIndex((m) => m.model === last.model);
          for (const i of [a, g * arms + a])
            expect(heads[i]!.getAttribute('data-open'), heads[i]!.textContent).toBe('false');
        }
        cleanup();
      }
      // Once every team is revealed the counts are there, at the head of the analysis.
      await page({ view: 'analysis' }, all);
      expect(screen.queryAllByTestId('headline-figure').length).toBeGreaterThan(0);
    } finally {
      withPhone(false);
    }
  });
});

describe('a row of the model view names no hidden mixed team’s odd seat', () => {
  const a = analysisOf(v3.index)!;
  const mixed = v3.index.teams.filter((t) => t.stats?.analysis?.mixed);

  it('waits for every mixed team with a seat of its model, as well as its own teams', () => {
    expect(mixed.length).toBeGreaterThan(0);
    for (const r of a.by_reader_model) {
      const teams = rowTeams(r, v3.index.teams);
      for (const id of r.session_ids) expect(teams).toContain(id);
      for (const t of mixed)
        if (t.model === r.model || t.stats.analysis.brief_model === r.model)
          expect(teams, `${r.model} ${r.reader} ${r.role ?? ''}`).toContain(t.session_id);
    }
  });

  it.each(mixed.map((t) => [t.name, t] as const))(
    'every team but %s revealed: the seat rows of each model open alike for the four roles',
    (_n, hidden) => {
      analysisWith(v3.index.teams.filter((t) => t !== hidden).map((t) => t.session_id));
      const open = new Set(screen.queryAllByTestId('model-row').map((el) => el.dataset.key));
      const roles = ['aero', 'powertrain', 'chassis', 'race_engineer'];
      for (const model of new Set(a.by_reader_model.map((r) => r.model))) {
        const seatRows = roles.filter((role) =>
          a.by_reader_model.some(
            (r) => r.model === model && r.reader === 'seat' && r.role === role,
          ),
        );
        const opened = seatRows.filter((role) => open.has(`${model}|seat|${role}`));
        expect(
          opened.length === 0 || opened.length === seatRows.length,
          `${model}: ${opened.join(', ')}`,
        ).toBe(true);
      }
      cleanup();
    },
  );
});

describe('the mixed-team rule waits only where it must', () => {
  it('every team but one unmixed team of another model revealed: this model’s seat rows open, all four', () => {
    const a = analysisOf(v3.index)!;
    const models = [...new Set(v3.index.teams.map((t) => t.model))];
    const hidden = v3.index.teams.find((t) => !t.stats?.analysis?.mixed && t.model === models[1])!;
    analysisWith(v3.index.teams.filter((t) => t !== hidden).map((t) => t.session_id));
    const open = new Set(screen.queryAllByTestId('model-row').map((el) => el.dataset.key));
    const roles = ['aero', 'powertrain', 'chassis', 'race_engineer'];
    const mine = roles.filter((role) =>
      a.by_reader_model.some(
        (r) => r.model === models[0] && r.reader === 'seat' && r.role === role,
      ),
    );
    expect(mine.length).toBe(4);
    for (const role of mine) expect(open.has(`${models[0]}|seat|${role}`), role).toBe(true);
  });
});
