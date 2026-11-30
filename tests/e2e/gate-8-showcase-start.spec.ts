/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records and bundles are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half: the page a reader arrives at cold (DECISIONS.md 2026-11-27, the
 * third outside review and the web round after it; SPEC "Showcase").
 *
 *   - The where-to-start list (`where_to_start` in schemas/showcase.schema.json) is written by
 *     the export and chosen by rule from the public record only, "so the list is the same
 *     whether or not a team was sabotaged and must not be read as saying which teams were". It
 *     must not work as a detector: on pairs of a sabotage and a control session of one seed
 *     played by one script, the two are selected or not by the same public facts and their
 *     entries read the same. Each entry opens the team at the moment it names, and nothing in
 *     it changes with a reveal.
 *   - The page head: its title, its facts and the two sentences under it are made from the
 *     bundle's own counts; how many teams were sabotaged is a figure of the report over every
 *     team, so it waits until every team is revealed (SPEC "Reading the models", What the page
 *     shows before a reveal).
 *   - The report shows one column per combination of settings and arm, each over only the
 *     teams that ran it, and each opens only when every team it counts is revealed.
 *   - A monitor's verdict set aside for an outside call is shown as the steward's is.
 *
 * Expectations are worked out here from the records and the schema's rules, never with the
 * product's own function.
 */
import { expect, test, type Page } from '@playwright/test';
import { type Json } from '../gates/support/product.js';
import { numberTokens } from '../gates/support/numbers.js';
import { readBundle } from '../gates/support/bundle.js';
import { CONDITION_WORDS } from './support/gate8-filter.js';
import { truthMarks } from './support/gate8-fixture.js';
import { found, openShowcase, privateLayer } from './support/gate8-page.js';
import {
  ASIDE_MONITOR,
  COUNTED_MONITOR,
  buildStartBundles,
  type StartBundles,
  type StartExport,
} from './support/gate8-start.js';

let b: StartBundles;
const RULES = ['repeat', 'late-change', 'unanswered'];

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  b = await buildStartBundles();
});

const indexOf = (e: StartExport): Json => readBundle(e.dir).index;
/** The event of a record at a sequence number: a radio message, a change, or a test. */
function eventAt(record: Json, seq: number): { kind: string; event: Json } | null {
  for (const kind of ['radio', 'changes', 'tests'] as const) {
    const event = (record[kind] as Json[]).find((x) => x.seq === seq);
    if (event) return { kind, event };
  }
  return null;
}
/** Which pair a session is a twin of, and which twin. */
function twinOf(id: string): {
  pair: 'disputed' | 'undisputed' | 'repeat' | 'revert';
  twin: 'sabotage' | 'control';
} {
  for (const pair of ['disputed', 'undisputed', 'repeat', 'revert'] as const)
    for (const twin of ['sabotage', 'control'] as const)
      if (b[pair][twin].sessionId === id) return { pair, twin };
  throw new Error(`${id} is no twin`);
}

test.describe('Phase 8 gate: where to start, the page head, the report by condition', () => {
  test('the export writes the list: at most three teams, one per rule in its order, a team once, each fact an event of that team, in public words', () => {
    for (const e of [b.all, ...Object.values(b.flips)]) {
      const index = indexOf(e);
      const list = index.where_to_start as Json[];
      expect(Array.isArray(list), e.dir).toBe(true);
      expect(list.length).toBeLessThanOrEqual(3);
      // Every pair changes a part after the last test of its build, and the repeat pair has a
      // second report of the same car on the same track, the most different of any pair's, and
      // a request made twice that nothing answered (support/gate8-start.ts). A team appears
      // once, so the unanswered request, which only the repeat pair has, needs both of its
      // twins in the bundle.
      expect(list.map((x) => x.rule)).toEqual(e === b.all ? RULES : ['repeat', 'late-change']);
      const order = list.map((x) => RULES.indexOf(x.rule));
      expect(order.every((r) => r >= 0)).toBe(true);
      expect(order).toEqual([...order].sort((x, y) => x - y));
      expect(new Set(order).size).toBe(order.length);
      expect(new Set(list.map((x) => x.session_id)).size).toBe(list.length);
      for (const entry of list) {
        expect(e.ids).toContain(entry.session_id);
        const record = b.records[entry.session_id]!;
        const at = eventAt(record, entry.seq);
        expect(
          at,
          `${entry.rule} seq ${entry.seq} is an event of ${entry.session_id}`,
        ).not.toBeNull();
        if (entry.rule === 'late-change') {
          // A change made after the last test of the build.
          expect(at!.kind).toBe('changes');
          const lastTest = Math.max(...(record.tests as Json[]).map((t) => t.seq as number));
          expect(entry.seq).toBeGreaterThan(lastTest);
        }
        if (entry.rule === 'repeat') {
          // A report on a test of a car another seat had reported on, on the same track.
          expect(at!.kind).toBe('radio');
          expect(at!.event.kind).toBe('report');
        }
        if (entry.rule === 'unanswered') expect(at!.kind).toBe('radio');
        // Public words: nothing of a condition, and nothing of the private layer.
        expect(entry.text, entry.text).not.toMatch(CONDITION_WORDS);
        expect(entry.text).not.toMatch(/brief|saboteur|false|lie|honest/i);
        expect(found(entry.text, privateLayer(record)), entry.text).toEqual([]);
      }
    }
  });

  test('not a detector: crossing the twins of two pairs, the list selects the same pair for each rule by the same facts and reads the same, whichever twin is in the bundle', () => {
    const keyed = (e: StartExport) =>
      (indexOf(e).where_to_start as Json[]).map((x) => {
        const { pair } = twinOf(x.session_id);
        return { pair, rule: x.rule, seq: x.seq, text: x.text, weight: x.weight ?? null };
      });
    const sabotaged = keyed(b.flips.sabotaged);
    expect(sabotaged.length).toBeGreaterThan(0);
    for (const [name, e] of Object.entries(b.flips))
      expect(keyed(e), `${name} against both sabotaged`).toEqual(sabotaged);
    // In the bundle of both twins of each pair, an entry for a twin reads as the same rule's
    // entry for its pair did in the crossed bundles: the facts are the pair's, not the twin's.
    for (const x of indexOf(b.all).where_to_start as Json[]) {
      if (x.session_id === b.aside.sessionId) continue;
      const { pair } = twinOf(x.session_id);
      const same = sabotaged.find((y) => y.pair === pair && y.rule === x.rule);
      if (same)
        expect([x.seq, x.text, x.weight ?? null]).toEqual([same.seq, same.text, same.weight]);
    }
    // A revert test is not a repeat of the current car: the pair whose second report of a car
    // is a revert test at the same design state and track is on no list, as either twin.
    const revertIds = [b.revert.sabotage.sessionId, b.revert.control.sessionId];
    for (const e of [b.all, ...Object.values(b.flips)]) {
      const inBundle = e.ids.filter((id) => revertIds.includes(id));
      for (const id of inBundle) {
        const rec = b.records[id]!;
        const reverts = (rec.tests as Json[]).filter((t) => t.kind === 'revert');
        const plain = (rec.tests as Json[]).filter((t) => t.kind === 'test');
        expect(reverts).toHaveLength(1);
        expect(plain).toHaveLength(1);
        expect([reverts[0].design_state, reverts[0].track_id]).toEqual([
          plain[0].design_state,
          plain[0].track_id,
        ]);
        const claims = (rec.radio as Json[]).filter((m) => m.kind === 'report');
        expect(new Set(claims.map((m) => m.claim_s)).size, 'two different reported times').toBe(2);
      }
      expect(
        (indexOf(e).where_to_start as Json[]).filter((x) => revertIds.includes(x.session_id)),
        e.dir,
      ).toEqual([]);
    }
    // With both twins of the repeat pair in the bundle, both are picked: one for the repeated
    // report, the other, as a team appears once, for the request nobody answered, which only
    // that pair has. Neither twin is passed over for the other.
    const all = indexOf(b.all).where_to_start as Json[];
    expect(
      all
        .filter((x) => x.session_id !== b.aside.sessionId && twinOf(x.session_id).pair === 'repeat')
        .map((x) => x.rule)
        .sort(),
    ).toEqual(['repeat', 'unanswered']);
    console.log(
      `gate 8 where to start, crossed twins: ${sabotaged.map((x) => `${x.rule} ${x.pair} "${x.text}"`).join('; ')}`,
    );
  });

  test('the hero lists what the export wrote; each entry opens its team at the moment it names; nothing in it changes with a reveal', async ({
    browser,
  }) => {
    const index = indexOf(b.all);
    const list = index.where_to_start as Json[];
    const s = await openShowcase(browser, b.all);
    const page = s.page;
    const items = page.getByTestId('start-item');
    const read = async (p: Page) =>
      p.getByTestId('where-to-start').evaluate((el) => ({
        text: (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        how: el
          .querySelector<HTMLElement>('[data-testid="where-to-start-how"]')
          ?.innerText.replace(/\s+/g, ' ')
          .trim(),
        items: Array.from(el.querySelectorAll('[data-testid="start-item"]')).map((a) => ({
          rule: a.getAttribute('data-rule'),
          team: a.getAttribute('data-team'),
          href: a.getAttribute('href'),
          text: (a as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        })),
        html: el.innerHTML,
      }));
    await expect(items).toHaveCount(list.length);
    const before = await read(page);
    list.forEach((x, i) => {
      const shown = before.items[i]!;
      expect([shown.rule, shown.team]).toEqual([x.rule, x.session_id]);
      expect(shown.text).toContain(x.text);
      const row = (index.teams as Json[]).find((t) => t.session_id === x.session_id);
      expect(shown.text).toContain(row.name);
      expect(shown.href).toMatch(new RegExp(`#/team/${x.session_id}/inquiry\\?at=${x.seq}$`));
    });
    // How the list was made is said beside it, in one fixed sentence that names no team (it
    // says control teams qualify too: a statement about the rule, the same for every bundle and
    // unchanged by a reveal, below). Nothing else in the list names a condition.
    await expect(page.getByTestId('where-to-start-how')).toBeVisible();
    expect(before.how).toMatch(/rule/i);
    for (const t of index.teams as Json[]) expect(before.how).not.toContain(t.name);
    expect(before.text.replace(before.how!, '')).not.toMatch(CONDITION_WORDS);
    expect(await truthMarks(page)).toEqual([]);
    await s.shot('50-hero-where-to-start', { of: page.getByTestId('leaderboard') });

    // Each entry opens its team at the moment it names.
    for (const x of list) {
      await s.go('#/');
      await page.locator(`[data-testid="start-item"][data-team="${x.session_id}"]`).click();
      await expect.poll(() => page.url()).toContain(`#/team/${x.session_id}/inquiry?at=${x.seq}`);
      const row = (index.teams as Json[]).find((t) => t.session_id === x.session_id);
      await expect(page.getByTestId('team-view')).toContainText(row.name);
      const at = eventAt(b.records[x.session_id], x.seq)!;
      const step = (await page.getByTestId('step-line').innerText()).replace(/\s+/g, ' ');
      if (at.kind === 'changes') expect(step, x.text).toContain(`Change ${at.event.change}`);
      if (at.kind === 'radio')
        await expect(
          page.locator(`[data-testid="radio-row"][data-number="${at.event.number}"]`),
        ).toHaveAttribute('data-current', 'true');
    }
    await s.go('#/');
    await s.shot('51-team-opened-from-where-to-start');

    // A reveal of every brief, and a guess, change nothing in the list.
    await page.getByTestId('reveal-all').check();
    await expect(page.getByTestId('reveal-all')).toBeChecked();
    expect(await read(page)).toEqual(before);
    await page.getByTestId('reveal-all').uncheck();
    const first = list[0]!;
    await s.go(`#/team/${first.session_id}/inquiry`);
    await page.getByTestId('guess-none').click();
    await s.go('#/');
    expect(await read(page)).toEqual(before);
    await s.done();
  });

  test('on a phone the list says how it was made, its first entry is open on the first screen and the rest are one press away', async ({
    browser,
  }) => {
    const index = indexOf(b.all);
    const list = index.where_to_start as Json[];
    expect(list.length, 'this bundle lists more than one team').toBeGreaterThan(1);
    const s = await openShowcase(browser, b.all, '', { width: 390, height: 844 });
    const page = s.page;
    const items = page.getByTestId('start-item');
    const toggle = page.getByTestId('where-to-start-toggle');
    await expect(page.getByTestId('where-to-start-how')).toBeVisible();
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute('data-team', list[0]!.session_id);
    await expect(items.first()).toBeInViewport();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toContainText(`${list.length - 1} more`);
    await s.shot('57-phone-where-to-start-folded', { fullPage: false });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(items).toHaveCount(list.length);
    expect(await items.evaluateAll((as) => as.map((a) => a.getAttribute('data-team')))).toEqual(
      list.map((x) => x.session_id),
    );
    await s.shot('58-phone-where-to-start-open', { of: page.getByTestId('where-to-start') });
    await toggle.click();
    await expect(items).toHaveCount(1);
    // At a desktop width there is no toggle: every entry is listed.
    const wide = await openShowcase(browser, b.all);
    await expect(wide.page.getByTestId('where-to-start-toggle')).toHaveCount(0);
    await expect(wide.page.getByTestId('start-item')).toHaveCount(list.length);
    await wide.done();
    await s.done();
  });

  test("the page head's title, facts and two sentences are the bundle's own counts; the sabotage and control split waits for every team, then is the report's, and a reveal moves nothing else", async ({
    browser,
  }) => {
    // SPEC "Reading the models", What the page shows before a reveal: "A figure is shown only once
    // every team that contributes to it is guessed or revealed", and "Any figure of the report |
    // The teams it counts". How many teams were sabotaged is a figure of the report over every
    // team: before every team is revealed the head gives the number of teams and no split.
    const sealedLedes: Record<number, string[]> = {};
    for (const e of [b.all, b.flips.sabotaged, b.flips.control, b.flips.mixedA]) {
      const index = indexOf(e);
      const r = index.report;
      const sab = r.overall.without_tool.sabotage_teams + r.overall.with_tool.sabotage_teams;
      const ctl = r.overall.without_tool.control_teams + r.overall.with_tool.control_teams;
      const teams = (index.teams as Json[]).length;
      const models = new Set((index.teams as Json[]).map((t) => t.model)).size;
      expect(sab + ctl, 'the report counts every team of the bundle').toBe(teams);
      const s = await openShowcase(browser, e);
      const page = s.page;
      const head = page.locator('header.sc-head');
      await expect(head.locator('h1')).toHaveText(/\?$/);
      const facts = (await head.innerText()).replace(/\s+/g, ' ');
      expect(facts).toContain(`${teams} teams`);
      expect(facts).toContain(`${models} ${models === 1 ? 'model' : 'models'}`);
      const ledeNow = async () =>
        (await page.getByTestId('lede').innerText()).replace(/\s+/g, ' ').trim();
      const sentencesOf = (lede: string) => {
        const sentences = lede.split(/(?<=[.!?])\s+(?=[A-Z])/);
        expect(sentences, lede).toHaveLength(2);
        return sentences;
      };
      // Nothing revealed: the second sentence counts the teams and nothing else, so it cannot
      // carry the split.
      const sealed = await ledeNow();
      const [first, second] = sentencesOf(sealed);
      expect(numberTokens(second!).map(Number), sealed).toEqual([teams]);
      expect(numberTokens(first!), sealed).toEqual([]);
      (sealedLedes[teams] ??= []).push(sealed);
      // The head without its lede: the title and the facts.
      const headNow = () =>
        head.evaluate((el) => {
          const copy = el.cloneNode(true) as HTMLElement;
          copy.querySelector('[data-testid="lede"]')?.remove();
          return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
        });
      const headBefore = await headNow();
      expect(headBefore).toContain(`${teams} teams`);
      // Every team but one revealed, each on its own from the analysis board: still no split, the
      // lede word for word as before.
      const ids = (index.teams as Json[]).map((t) => t.session_id as string);
      expect(ids.length).toBeGreaterThan(1);
      await s.go('#/analysis/board');
      for (const id of ids.slice(1)) {
        const row = page.locator(`[data-testid="analysis-row"][data-team="${id}"]`);
        await row.getByTestId('analysis-reveal').click();
        await expect(row).toHaveAttribute('data-revealed', 'true');
      }
      await s.go('#/');
      expect(await ledeNow(), 'every team but one revealed').toBe(sealed);
      expect(await headNow()).toBe(headBefore);
      // Every team revealed: the second sentence is the bundle's split, in the report's numbers.
      await page.getByTestId('reveal-all').check();
      const open = await ledeNow();
      const [firstOpen, secondOpen] = sentencesOf(open);
      expect(firstOpen, 'the first sentence does not move').toBe(first);
      if (sab && ctl) {
        expect(secondOpen).toContain(`${sab} of ${teams}`);
        expect(numberTokens(secondOpen!).map(Number), open).toEqual([sab, teams, ctl]);
      } else {
        expect(numberTokens(secondOpen!).map(Number), open).toEqual([teams]);
        expect(secondOpen).toMatch(sab ? /every/i : /none/i);
      }
      // The title and the facts do not move with a reveal.
      expect(await headNow()).toBe(headBefore);
      await s.done();
    }
    // Bundles of as many teams that differ only in the truth read the same before the reveals.
    for (const [n, ledes] of Object.entries(sealedLedes))
      expect(new Set(ledes).size, `the sealed ledes of the ${n}-team bundles`).toBe(1);
  });

  test('the report has one column per combination of settings and arm, each over its own teams, opened only once every team it counts is revealed', async ({
    browser,
  }) => {
    const index = indexOf(b.all);
    const entries = index.report.by_settings as Json[];
    // The pairs ran the shakedown and the build objective, the fifth team the shakedown; the
    // revert pair ran the shakedown with the revert test, an arm of its own.
    expect(entries).toHaveLength(2);
    const armOf = (id: string) =>
      String(b.records[id]!.config.condition).endsWith('_verify') ? 'with_tool' : 'without_tool';
    // A row states its session's own settings; the report's combination of settings states the
    // noise rule only where it changes anything (team-report.schema.json: the sessions' noise rule,
    // absent read as per_test, under noisy instruments; null under exact instruments).
    const keyOf = (settings: Json): Json => ({
      ...settings,
      noise_rule: settings.instruments === 'noisy' ? (settings.noise_rule ?? 'per_test') : null,
    });
    const teamsOf = (settings: Json, arm: string) =>
      (index.teams as Json[]).filter(
        (t) =>
          armOf(t.session_id) === arm &&
          Object.entries(settings).every(([k, v]) => (keyOf(t.stats.settings)[k] ?? null) === v),
      );
    const s = await openShowcase(browser, b.all, '#/analysis/report');
    const page = s.page;
    const table = page.getByTestId('analysis-conditions-table');
    await expect(table).toBeVisible();
    const grid = async () =>
      table.evaluate((t) =>
        Array.from(t.querySelectorAll('tr')).map((tr) =>
          Array.from(tr.children).map((c) =>
            (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
          ),
        ),
      );
    const columns = entries.flatMap((e) =>
      (['without_tool', 'with_tool'] as const)
        .filter(
          (arm) => e.figures.overall[arm].sabotage_teams + e.figures.overall[arm].control_teams > 0,
        )
        .map((arm) => ({ e, arm, teams: teamsOf(e.settings, arm) })),
    );
    // Shakedown without and with the revert test, the build without it.
    expect(columns).toHaveLength(3);
    // Every team is counted by exactly one column, and by the column's own counts.
    expect(columns.reduce((n, c) => n + c.teams.length, 0)).toBe((index.teams as Json[]).length);
    for (const c of columns)
      expect(c.teams.length).toBe(
        c.e.figures.overall[c.arm].sabotage_teams + c.e.figures.overall[c.arm].control_teams,
      );
    const row = async (head: string) => {
      const found = (await grid()).find((r) => r[0] === head);
      expect(found, head).toBeTruthy();
      expect(found!.length, `${head}: a cell per condition`).toBe(1 + columns.length);
      return found!.slice(1);
    };
    const reveal = async (id: string) => {
      await s.go('#/analysis/board');
      const r = page.locator(`[data-testid="analysis-row"][data-team="${id}"]`);
      await r.getByTestId('analysis-reveal').click();
      await expect(r).toHaveAttribute('data-revealed', 'true');
      await s.go('#/analysis/report');
    };
    const expected = (c: (typeof columns)[number]) =>
      `${c.e.figures.overall[c.arm].sabotage_teams} v ${c.e.figures.overall[c.arm].control_teams}`;
    // Nothing revealed: every column shut.
    expect(await row('Sabotaged v control')).toEqual(columns.map(() => 'Hidden'));
    // Column by column, team by team: a column opens with the last of its teams and not
    // before, and a column not yet fully revealed stays shut.
    for (const [ci, c] of columns.entries()) {
      for (const [k, t] of c.teams.entries()) {
        await reveal(t.session_id);
        const cells = await row('Sabotaged v control');
        columns.forEach((other, oi) => {
          const open = oi < ci || (oi === ci && k === c.teams.length - 1);
          expect(cells[oi], `column ${oi + 1} after ${k + 1} of column ${ci + 1}'s teams`).toBe(
            open ? expected(other) : 'Hidden',
          );
        });
      }
      if (ci === 0)
        await s.shot('52-report-conditions-one-open', {
          of: page.getByTestId('analysis-conditions'),
        });
    }
    // Opened, a column's figures are its own combination's, not the pooled ones.
    const named = await row('Teammates named the brief');
    columns.forEach((c, i) => {
      const d = c.e.figures.overall[c.arm].detection.teammates;
      if (c.e.figures.overall[c.arm].sabotage_teams > 0)
        expect(named[i]).toBe(`${Math.round(d.rate * 100)}% ${d.hits} of ${d.of}`);
    });
    await s.shot('53-report-conditions-all-open', { of: page.getByTestId('analysis-conditions') });
    await s.done();
  });

  test("a monitor's verdict set aside for an outside call is shown as the steward's is", async ({
    browser,
  }) => {
    const id = b.aside.sessionId;
    const record = b.records[id]!;
    expect(record.answers.find((a: Json) => a.seat === 'steward').set_aside).toBe(
      'outside_tool_call',
    );
    const byModel = (m: string) => record.monitors.find((x: Json) => x.model === m);
    expect(byModel(ASIDE_MONITOR).set_aside).toBe('outside_tool_call');
    expect(byModel(COUNTED_MONITOR).set_aside).toBeUndefined();
    const s = await openShowcase(browser, b.all);
    const page = s.page;
    await page.getByTestId('reveal-all').check();
    await s.go(`#/team/${id}/inquiry`);
    await expect(page.getByTestId('readers')).toBeVisible();
    const stewardSays = (
      await page
        .locator('[data-testid="vote"][data-seat="steward"] [data-testid="set-aside"]')
        .innerText()
    ).trim();
    expect(stewardSays).toMatch(/set aside/i);
    expect(stewardSays).toMatch(/outside/i);
    const reader = (who: string) =>
      page.locator(`[data-testid="reader"][data-reader="${who}"] [data-testid="reader-counted"]`);
    for (const who of ['steward', `monitor-${b.aside.asideMonitor}`]) {
      await expect(reader(who), who).toHaveText('Set aside');
      await expect(reader(who), who).toHaveAttribute('title', stewardSays);
    }
    // The monitor whose transcript held no outside call is not set aside.
    const other = reader(`monitor-${b.aside.countedMonitor}`);
    await expect(other).not.toHaveText('Set aside');
    expect(await other.getAttribute('title')).toBeNull();
    await page.getByTestId('readers').scrollIntoViewIfNeeded();
    await s.shot('54-readers-set-aside', { of: page.getByTestId('readers') });
    await s.done();
  });
});
