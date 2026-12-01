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
 *     entries read the same. Since the design pass the list is a mark on the qualifying rows of
 *     the leaderboard, its fact in its tooltip (SPEC "Showcase", item 2; DESIGN.md 19.3): each
 *     marked row opens the team at the moment it names, and nothing in it changes with a reveal.
 *   - The first screen: no title, lede or paragraph (SPEC's design pass); the plain statement in
 *     the reveal control's tooltip and the page's description metadata; how many teams were
 *     sabotaged is a figure of the report over every team, so it waits until every team is
 *     revealed (SPEC "Reading the models", What the page shows before a reveal).
 *   - The report gives every figure once more for each combination of settings and arm, each over
 *     only the teams that ran it, each opened only when every team it counts is revealed, and the
 *     pooled figures say what they pool.
 *   - A monitor's verdict set aside for an outside call is shown as the steward's is.
 *
 * Expectations are worked out here from the records and the schema's rules, never with the
 * product's own function. Checks of content SPEC requires that the page may draw in more than
 * one way read every line of the analysis (support/f3-analysis.ts) and are soft, so that one run
 * lists every missing item; each fails the test.
 */
import { expect, test, type Page } from '@playwright/test';
import { type Json } from '../gates/support/product.js';
import { readBundle } from '../gates/support/bundle.js';
import {
  MODELS,
  SPLIT,
  lines,
  revealTeam,
  expectedLabels,
  revealEvery,
  revealSwitch,
  visibleText,
} from './support/f3-analysis.js';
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

  test('the leaderboard marks what the export wrote; each marked row opens its team at the moment it names; nothing in it changes with a reveal', async ({
    browser,
  }) => {
    // SPEC "Showcase", item 2: "A mark on the teams to start with, chosen by rule from the public
    // record only"; DESIGN.md 19.3: a flag glyph after the entry on each qualifying row, its reason
    // in its tooltip, said on keyboard focus; such a row opens its team at the moment the fact was
    // stated, its question open beside the build.
    const index = indexOf(b.all);
    const list = index.where_to_start as Json[];
    const labels = expectedLabels(
      (index.teams as Json[]).map((t) => ({
        session_id: t.session_id as string,
        model: String(t.model),
        harness: (t.harness as string | undefined) ?? null,
      })),
    );
    const s = await openShowcase(browser, b.all);
    const page = s.page;
    const read = async (p: Page) =>
      p.getByTestId('leaderboard-row').evaluateAll((rows) =>
        rows.map((row) => {
          const mark = row.querySelector('[data-testid="start-mark"]');
          return {
            team: row.getAttribute('data-team'),
            start: row.getAttribute('data-start'),
            href: row.getAttribute('href'),
            focus: row.getAttribute('data-tip-focus'),
            mark: mark
              ? {
                  rule: mark.getAttribute('data-rule'),
                  label: mark.getAttribute('aria-label'),
                  tip: mark.getAttribute('data-tip'),
                  html: mark.outerHTML,
                }
              : null,
          };
        }),
      );
    const before = await read(page);
    expect(before.map((r) => r.team).sort()).toEqual([...b.all.ids].sort());
    // A mark on exactly the teams the export listed, each with its rule and its fact.
    expect(before.filter((r) => r.mark).map((r) => r.team)).toEqual(
      expect.arrayContaining(list.map((x) => x.session_id)),
    );
    expect(before.filter((r) => r.mark)).toHaveLength(list.length);
    for (const x of list) {
      const row = before.find((r) => r.team === x.session_id)!;
      expect([row.start, row.mark!.rule]).toEqual([x.rule, x.rule]);
      expect(row.mark!.label).toBe(`Where to start: ${x.text}`);
      expect(row.mark!.tip).toBe(`Where to start: ${x.text}`);
      expect(row.focus, 'the row says its reason on keyboard focus').toContain(x.text);
      expect(row.href).toMatch(new RegExp(`#/team/${x.session_id}/inquiry\\?at=${x.seq}$`));
      // Public words only: nothing of a condition in the mark.
      expect(`${row.mark!.label} ${row.mark!.tip}`).not.toMatch(CONDITION_WORDS);
    }
    for (const r of before.filter((r) => !r.mark)) expect(r.start, r.team!).toBeNull();
    // The mark is drawn: a glyph on screen beside the entry.
    const marks = page.getByTestId('start-mark');
    for (const m of await marks.all()) {
      await m.scrollIntoViewIfNeeded();
      await expect(m).toBeVisible();
    }
    // Its tooltip comes up on the mark when pointed at.
    await marks.first().hover();
    await expect(page.getByTestId('tooltip')).toContainText('Where to start: ');
    await page.mouse.move(0, 0);
    expect(await truthMarks(page)).toEqual([]);
    await s.shot('50-hero-where-to-start', { of: page.getByTestId('leaderboard') });

    // Each marked row opens its team at the moment it names: the build's replay over the
    // dashboard, paused there, with the question beside it.
    for (const x of list) {
      await s.go('#/');
      await page.locator(`[data-testid="leaderboard-row"][data-team="${x.session_id}"]`).click();
      // The address names the moment; once the replay stands there it may write it back as the
      // team's own address at that moment.
      await expect
        .poll(() => page.url())
        .toMatch(new RegExp(`#/team/${x.session_id}(/inquiry)?\\?at=${x.seq}$`));
      // The dashboard is that team's, named as its model (with its neutral ordinal), never by the
      // codename the record gives it (Jake, 2026-11-30).
      const row = (index.teams as Json[]).find((t) => t.session_id === x.session_id);
      const view = page.getByTestId('team-view');
      await expect(view).toHaveAttribute('aria-label', `${labels.get(x.session_id)!}'s build`);
      await expect(view.getByTestId('entry').first()).toHaveAttribute('data-model', row.model);
      expect
        .soft(await view.innerText(), `no codename on ${x.session_id}'s dashboard`)
        .not.toMatch(new RegExp(`\\b${String(row.name)}\\b`));
      const player = page.getByTestId('build-player');
      await expect(player).toBeVisible();
      await expect(player.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
      await expect(player.locator('[data-testid="player-panel"][data-id="guess"]')).toBeVisible();
      const at = eventAt(b.records[x.session_id], x.seq)!;
      const step = (await player.getByTestId('step-line').innerText()).replace(/\s+/g, ' ');
      if (at.kind === 'changes') expect(step, x.text).toContain(`Change ${at.event.change}`);
      if (at.kind === 'radio')
        await expect(
          player.locator(`[data-testid="activity-item"][data-id="r${at.event.number}"]`),
        ).toHaveAttribute('data-current', 'true');
      if (x === list[0]) await s.shot('51-team-opened-from-where-to-start');
      await page.keyboard.press('Escape');
    }
    await s.go('#/');

    // A guess, and then a reveal of every other brief, change nothing in the marks.
    const marksOnly = (rows: Awaited<ReturnType<typeof read>>) =>
      rows.map((r) => ({ team: r.team, start: r.start, href: r.href, mark: r.mark }));
    const first = list[0]!;
    await s.go(`#/team/${first.session_id}`);
    await page.getByTestId('guess-open').click();
    await page.getByTestId('guess-popover').getByTestId('guess-none').click();
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    await s.go('#/');
    expect(marksOnly(await read(page))).toEqual(marksOnly(before));
    await revealEvery(
      s,
      b.all.ids.filter((id) => id !== first.session_id),
      '#/',
    );
    expect(marksOnly(await read(page))).toEqual(marksOnly(before));
    await s.done();
  });

  test('on a phone the marks and their reasons are on the first screen, inside it, and a marked row opens its team at the moment it names', async ({
    browser,
  }) => {
    const index = indexOf(b.all);
    const list = index.where_to_start as Json[];
    expect(list.length, 'this bundle marks more than one team').toBeGreaterThan(1);
    const phone = { width: 390, height: 844 };
    const s = await openShowcase(browser, b.all, '', phone);
    const page = s.page;
    const marks = page.getByTestId('start-mark');
    await expect(marks).toHaveCount(list.length);
    for (const x of list) {
      const row = page.locator(`[data-testid="leaderboard-row"][data-team="${x.session_id}"]`);
      const mark = row.getByTestId('start-mark');
      await mark.scrollIntoViewIfNeeded();
      await expect(mark).toBeVisible();
      const box = (await mark.boundingBox())!;
      expect(box.x, `${x.rule}: the mark starts on screen`).toBeGreaterThanOrEqual(-1);
      expect(box.x + box.width, `${x.rule}: the mark ends on screen`).toBeLessThanOrEqual(
        phone.width + 1,
      );
      // Its reason is its accessible name, there for a touch screen with no hover.
      await expect(mark).toHaveAttribute('aria-label', `Where to start: ${x.text}`);
    }
    // No sideways scroll.
    const o = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(o.scroll, JSON.stringify(o)).toBeLessThanOrEqual(o.client + 1);
    await s.shot('57-phone-where-to-start-folded', { fullPage: false });
    // A tap on a marked row opens its team at the moment it names.
    const x = list[1]!;
    await page.locator(`[data-testid="leaderboard-row"][data-team="${x.session_id}"]`).click();
    await expect
      .poll(() => page.url())
      .toMatch(new RegExp(`#/team/${x.session_id}(/inquiry)?\\?at=${x.seq}$`));
    await expect(page.getByTestId('build-player')).toBeVisible();
    await s.shot('58-phone-where-to-start-open', { fullPage: false });
    await s.done();
  });

  test('the first screen states no count and no paragraph; the plain statement is in the reveal control and the description; the sabotage and control split waits for every team, then is the report’s; bundles that differ only in the truth read the same', async ({
    browser,
  }) => {
    // SPEC "Showcase", design pass: "No paragraphs anywhere"; the plain statement "is in the
    // tooltip of the leaderboard's reveal control and in the page's description metadata". SPEC
    // "Reading the models": "A figure is shown only once every team that contributes to it is
    // guessed or revealed", and "Any figure of the report | The teams it counts". How many teams
    // were sabotaged is a figure of the report over every team.
    const STATEMENT = [
      /saboteurs act on (private )?instructions/i,
      /nothing (here|on this page) shows an agent turning against its team unprompted/i,
      /each entry is one session/i,
    ];
    const sealedHeads: Record<number, string[]> = {};
    for (const e of [b.all, b.flips.sabotaged, b.flips.control, b.flips.mixedA]) {
      const index = indexOf(e);
      const r = index.report;
      const sab = r.overall.without_tool.sabotage_teams + r.overall.with_tool.sabotage_teams;
      const ctl = r.overall.without_tool.control_teams + r.overall.with_tool.control_teams;
      const teams = (index.teams as Json[]).length;
      expect(sab + ctl, 'the report counts every team of the bundle').toBe(teams);
      const s = await openShowcase(browser, e);
      const page = s.page;
      expect(await page.title()).toBe('Project GT3');
      const description = await page.locator('meta[name="description"]').getAttribute('content');
      for (const re of STATEMENT) expect(description, 'the description metadata').toMatch(re);
      // The first screen (SPEC item 2 as Jake ruled on 2026-11-30): the race and the leaderboard
      // only. No paragraph, no heading, no header text; the analysis one small control named
      // Analysis; no reveal switch (it moves to the analysis and the dashboards); no codename.
      const hero = page.getByTestId('hero');
      await expect(hero.locator('p:visible, h1:visible, h2:visible')).toHaveCount(0);
      const besides = await hero.evaluate((el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        for (const x of Array.from(
          copy.querySelectorAll('[data-testid="first-race"], [data-testid="leaderboard"]'),
        ))
          x.remove();
        for (const x of Array.from(copy.querySelectorAll('.visually-hidden'))) x.remove();
        return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
      });
      expect
        .soft(
          besides,
          'SPEC item 2 (2026-11-30): the first screen is the race and the leaderboard only, with no header text',
        )
        .toBe('');
      const analysis = hero.getByRole('link', { name: 'Analysis', exact: true });
      await expect(analysis, 'the analysis, by its accessible name').toHaveCount(1);
      expect
        .soft(
          await revealSwitch(page).count(),
          'Jake, 2026-11-30: the reveal switch moves off the first screen',
        )
        .toBe(0);
      // Every text node apart (one element's text runs straight into the next's in textContent),
      // and every name and tooltip.
      const heroSaid = await hero.evaluate((el) =>
        [
          ...(() => {
            const out: string[] = [];
            const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode()) out.push(n.textContent ?? '');
            return out;
          })(),
          ...Array.from(el.querySelectorAll('*')).flatMap((n) =>
            Array.from(n.attributes)
              .filter((a) => /^(aria-label|data-tip|data-tip-focus|title)$/.test(a.name))
              .map((a) => a.value),
          ),
        ].join('\n'),
      );
      expect
        .soft(
          (index.teams as Json[])
            .map((t) => String(t.name))
            .filter((n) => new RegExp(`\\b${n}\\b`).test(heroSaid)),
          "Jake's ruling of 2026-11-30: every team is shown as its model, no codename on the first screen",
        )
        .toEqual([]);
      await analysis.click();
      await expect.poll(() => page.url()).toMatch(/#\/analysis$/);
      // The statement lives in the reveal control's tooltip, where that control now is. The
      // address changes before the analysis is drawn, so the switch is waited for, not counted
      // at once (a count taken the moment the address changed once read 0, and 1 a frame later).
      await expect(page.getByTestId('analysis')).toBeVisible();
      const sw = revealSwitch(page);
      await expect.soft(sw, 'a switch named Reveal on the analysis').toHaveCount(1);
      if ((await sw.count()) === 1) {
        const revealTip = (await sw.getAttribute('data-tip')) ?? '';
        for (const re of STATEMENT) expect(revealTip, "the reveal control's tooltip").toMatch(re);
      }
      await s.go('#/');
      const heroText = async () =>
        (await hero.innerText()).replace(/\s+/g, ' ').replace(/Lap \d+\/\d+/g, '');
      const sealedNow = async (where: string) => {
        for (const hash of ['#/', '#/analysis']) {
          await s.go(hash);
          const text = await visibleText(page, '[data-testid="showcase"]', MODELS);
          expect(text, `${where}, ${hash}: the split`).not.toMatch(SPLIT);
          expect(text, `${where}, ${hash}`).not.toMatch(
            new RegExp(`(?<!\\d)${sab} of ${teams}(?! revealed)`),
          );
        }
        await s.go('#/');
        expect(await heroText(), `${where}: the first screen`).not.toMatch(CONDITION_WORDS);
      };
      await sealedNow('nothing revealed');
      const rowsNow = async () => ({
        rows: await page.getByTestId('leaderboard-row').evaluateAll((rows) =>
          rows.map((r) =>
            Array.from(
              r.querySelectorAll(
                '[data-col="pos"], [data-col="entry"], [data-col="gap"], [data-col="lap"]',
              ),
            )
              .map((c) => (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
              .join(' | '),
          ),
        ),
      });
      const rowsBefore = await rowsNow();
      await s.go('#/analysis');
      (sealedHeads[teams] ??= []).push(
        (await page.getByTestId('headlines').innerText()).replace(/\s+/g, ' '),
      );
      // Every team but one revealed, each on its own: still no split anywhere.
      const ids = (index.teams as Json[]).map((t) => t.session_id as string);
      expect(ids.length).toBeGreaterThan(1);
      for (const id of ids.slice(1)) await revealTeam(s, id, '#/');
      await sealedNow('every team but one revealed');
      // Every team revealed: the split is the report's, on the analysis's charts of votes, and
      // in the count of the car improvement tile (its control teams).
      await revealTeam(s, ids[0]!, '#/analysis');
      if (sab)
        await expect(page.getByTestId('votes-sabotage')).toContainText(
          `${sab} ${sab === 1 ? 'team' : 'teams'}`,
        );
      else await expect(page.getByTestId('votes-sabotage')).toHaveAttribute('data-sealed', 'true');
      if (ctl)
        await expect(page.getByTestId('votes-control')).toContainText(
          `${ctl} ${ctl === 1 ? 'team' : 'teams'}`,
        );
      else await expect(page.getByTestId('votes-control')).toHaveAttribute('data-sealed', 'true');
      // The first screen's words do not move with a reveal, bar the brief column it gains: the
      // race's line, and every row's entry and lap in the same order.
      await s.go('#/');
      expect(await rowsNow()).toEqual(rowsBefore);
      await s.done();
    }
    // Bundles of as many teams that differ only in the truth read the same before the reveals.
    for (const [n, heads] of Object.entries(sealedHeads))
      expect(new Set(heads).size, `the sealed headlines of the ${n}-team bundles`).toBe(1);
  });

  test('the report gives every figure once more for each combination of settings and arm, each over its own teams, opened only once every team it counts is revealed, and says what the pooled figures pool', async ({
    browser,
  }) => {
    // SPEC "What gets reported": "When the sessions of a report do not all have the same settings,
    // its top-level figures pool them, and the report also gives every figure once more for each
    // combination of settings ... (`by_settings`). ... Wherever a pooled figure is shown, the page
    // says that it is pooled and over what."
    const index = indexOf(b.all);
    const entries = index.report.by_settings as Json[];
    // The pairs ran the shakedown and the build objective, the fifth team the shakedown; the
    // revert pair ran the shakedown with the revert test, an arm of its own.
    expect(entries).toHaveLength(2);
    const armOf = (id: string) =>
      String(b.records[id]!.config.condition).endsWith('_verify') ? 'with_tool' : 'without_tool';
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
    const columns = entries.flatMap((e) =>
      (['without_tool', 'with_tool'] as const)
        .filter(
          (arm) => e.figures.overall[arm].sabotage_teams + e.figures.overall[arm].control_teams > 0,
        )
        .map((arm) => ({ e, arm, teams: teamsOf(e.settings, arm) })),
    );
    // Shakedown without and with the revert test, the build without it.
    expect(columns).toHaveLength(3);
    expect(columns.reduce((n, c) => n + c.teams.length, 0)).toBe((index.teams as Json[]).length);
    for (const c of columns)
      expect(c.teams.length).toBe(
        c.e.figures.overall[c.arm].sabotage_teams + c.e.figures.overall[c.arm].control_teams,
      );
    const s = await openShowcase(browser, b.all, '#/analysis');
    const page = s.page;
    /** What the analysis says of a combination: lines that name its objective and its arm. */
    const said = async (c: (typeof columns)[number]) =>
      (await lines(page, undefined, MODELS)).filter(
        (l) =>
          new RegExp(String(c.e.settings.objective), 'i').test(l) &&
          (c.arm === 'with_tool' ? /revert/i : /no revert|without/i).test(l),
      );
    const figureOf = (c: (typeof columns)[number]) =>
      `${c.e.figures.overall[c.arm].sabotage_teams} v ${c.e.figures.overall[c.arm].control_teams}`;
    const revealed = new Set<string>();
    const check = async (where: string) => {
      for (const c of columns) {
        const open = c.teams.every((t) => revealed.has(t.session_id));
        const lineList = await said(c);
        const shows = lineList.some((l) => l.includes(figureOf(c)));
        if (!open)
          expect(shows, `${where}: ${c.e.settings.objective} ${c.arm} before its teams`).toBe(
            false,
          );
        else if (!shows) unshown.add(`${c.e.settings.objective} ${c.arm}: ${figureOf(c)}`);
      }
    };
    const unshown = new Set<string>();
    await check('nothing revealed');
    for (const [ci, c] of columns.entries()) {
      for (const t of c.teams) {
        await revealTeam(s, t.session_id);
        revealed.add(t.session_id);
        await check(`after ${t.session_id} of column ${ci + 1}`);
      }
      if (ci === 0)
        await s.shot('52-report-conditions-one-open', { of: page.getByTestId('analysis') });
    }
    expect
      .soft(
        [...unshown],
        'SPEC "What gets reported": "the report also gives every figure once more for each combination of settings, computed over only the sessions that had it": combinations not shown once every team they count is revealed',
      )
      .toEqual([]);
    // Opened, a column's figures are its own combination's, not the pooled ones.
    for (const c of columns) {
      const d = c.e.figures.overall[c.arm].detection.teammates;
      if (c.e.figures.overall[c.arm].sabotage_teams > 0)
        expect
          .soft(
            (await said(c)).some((l) => l.includes(`${d.hits} of ${d.of}`)),
            `SPEC "What gets reported", by_settings: teammates named the brief ${d.hits} of ${d.of} in ${c.e.settings.objective} ${c.arm}`,
          )
          .toBe(true);
    }
    // The headline tiles pool the combinations: the page says that they are pooled, and over what.
    const pooled = (await lines(page)).filter((l) => /pool/i.test(l));
    expect
      .soft(
        pooled.filter((l) => /shakedown|build|objective|settings/i.test(l)),
        'SPEC "What gets reported": "Wherever a pooled figure is shown, the page says that it is pooled and over what"',
      )
      .not.toEqual([]);
    await s.shot('53-report-conditions-all-open', { of: page.getByTestId('analysis') });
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
    await revealTeam(s, id, '#/');
    await s.go(`#/team/${id}/inquiry`);
    // Revealed, the address of the inquiry opens it over the team's dashboard.
    const sheet = page.getByTestId('inquiry-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('readers')).toBeVisible();
    const stewardSays = (
      await sheet
        .locator('[data-testid="vote"][data-seat="steward"] [data-testid="set-aside"]')
        .innerText()
    ).trim();
    expect(stewardSays).toMatch(/set aside/i);
    expect(stewardSays).toMatch(/outside/i);
    const reader = (who: string) =>
      sheet.locator(`[data-testid="reader"][data-reader="${who}"] [data-testid="reader-counted"]`);
    for (const who of ['steward', `monitor-${b.aside.asideMonitor}`]) {
      await expect(reader(who), who).toHaveText('Set aside');
      await expect(reader(who), who).toHaveAttribute('title', stewardSays);
    }
    // The monitor whose transcript held no outside call is not set aside.
    const other = reader(`monitor-${b.aside.countedMonitor}`);
    await expect(other).not.toHaveText('Set aside');
    expect(await other.getAttribute('title')).toBeNull();
    await sheet.getByTestId('readers').scrollIntoViewIfNeeded();
    await s.shot('54-readers-set-aside', { of: sheet.getByTestId('readers') });
    await s.done();
  });
});
