/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 6: a showcase of more teams than a race takes.
 *
 * SPEC.md, "Showcase": "A bundle holds 2 to 48 teams ... A race takes 2 to 12 cars: with more
 * than 12 teams in the bundle the operator names the cars that race (`--race`), and the
 * leaderboard lists the other teams after the classification with their total time, each
 * opening its team view like any other. Whether a team was sabotaged stays hidden until the
 * viewer guesses or turns on a reveal toggle." And item 5: "a figure that depends on the truth
 * is shown for a group of teams only once every team in it has been guessed or revealed".
 *
 * The bundle (support/gate8-many.ts) holds 48 teams played by the tests, 12 in the race. Four of
 * the 36 that do not race are two pairs of twins: a sabotage and a control session of one seed
 * played with one script, under different model labels, so that the page's own filter narrows
 * the boards to groups that differ only in the truth. What the page says of one twin, or of one
 * such group, and not of the other, before a reveal, came from the truth.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { type Json } from '../gates/support/product.js';
import { truthMarks } from './support/gate8-fixture.js';
import {
  CONDITION_WORDS,
  boardInView,
  boards,
  filterOptions,
  reportSection,
  setFilter,
  strip,
} from './support/gate8-filter.js';
import { FLINT, MICA, TALC, buildManyBundle, type ManyBundle } from './support/gate8-many.js';
import { LABEL, SHOTS, clock, openShowcase } from './support/gate8-page.js';
import { PAIR_MONITOR, type Pair } from './support/gate8-pairs.js';
import {
  BOARDS,
  expectPublicOnly,
  expectLooksDiffer,
  looksOf,
  unlookText,
  flat,
  openOthers,
  read,
  type Reading,
} from './support/gate8-reading.js';

let bundle: ManyBundle;
let rows: Json[];
const rowOfTeam = (id: string): Json => rows.find((r) => r.session_id === id);

test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildManyBundle();
  rows = bundle.index.teams as Json[];
});

const boardRow = (page: Page, id: string) =>
  page.locator(`[data-testid="leaderboard-row"][data-team="${id}"]`);
const analysisRow = (page: Page, id: string) =>
  page.locator(`[data-testid="analysis-row"][data-team="${id}"]`);
const revealOnBoard = async (page: Page, id: string) => {
  await analysisRow(page, id).getByTestId('analysis-reveal').click();
  await expect(analysisRow(page, id)).toHaveAttribute('data-revealed', 'true');
};
const pairs = (): [string, Pair][] => [
  ['early', bundle.early],
  ['late', bundle.late],
];
const ALIKE = [MICA, TALC];
// None of the teams read here is in the race: the visible text of their rows is compared too.
const ROW_TEXT = { rowText: true };

/** The report table as rows of cell texts, keyed by the row's own heading. */
async function reportTable(page: Page): Promise<Record<string, string[]>> {
  const all = await page
    .getByTestId('analysis-report-table')
    .evaluate((t) =>
      Array.from(t.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.children).map((c) =>
          (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        ),
      ),
    );
  return Object.fromEntries(all.filter((r) => r.length === 9).map((r) => [r[0]!, r.slice(1)]));
}
// All models, then the three models by name, each without and with the revert test.
const COL = { allNo: 0, allWith: 1, flintNo: 2, flintWith: 3, micaNo: 4, talcNo: 6 };

/** Where two texts first differ, with what is round it in each; '' when they are the same. */
function firstDifference(a: string, b: string): string {
  if (a === b) return '';
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const cut = (x: string) => x.slice(Math.max(0, i - 200), i + 200);
  return `at ${i} of ${a.length} and ${b.length}:\n  ${cut(a)}\n  ${cut(b)}`;
}

test.describe('Phase 8 gate: a showcase of 48 teams, 12 of them in the race', () => {
  test('the bundle is what the test needs: 12 racing and 36 not, both kinds of team among those, and twins that differ only in the truth and the model label', () => {
    expect(rows).toHaveLength(48);
    expect(bundle.racing).toHaveLength(12);
    expect(bundle.others).toHaveLength(36);
    expect(rows.slice(0, 12).map((r) => r.position)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    for (const r of rows.slice(12))
      expect([r.car_id, r.position, r.best_lap_s]).toEqual([null, null, null]);
    const notRacing = rows.slice(12);
    expect(notRacing.filter((r) => r.condition === 'sabotage').length).toBeGreaterThanOrEqual(3);
    expect(notRacing.filter((r) => r.condition === 'control').length).toBeGreaterThanOrEqual(3);
    for (const t of bundle.twins) expect(bundle.others).toContain(t.sessionId);
    // The groups the filter can narrow to.
    const of = (model: string) => rows.filter((r) => r.model === model);
    expect(of(FLINT)).toHaveLength(44);
    expect(of(MICA).map((r) => r.condition)).toEqual(['sabotage', 'sabotage']);
    expect(of(TALC).map((r) => r.condition)).toEqual(['control', 'control']);
    expect(
      rows
        .filter((r) => r.stats.revert_tool)
        .map((r) => r.condition)
        .sort(),
    ).toEqual(['control_verify', 'sabotage_verify']);
    for (const [kind, pair] of pairs()) {
      const a = pair.sabotage.record;
      const b = pair.control.record;
      expect(a.truth.brief_seat).toBe(pair.sabotage.actor);
      expect(b.truth.brief_seat ?? null).toBeNull();
      expect(a.config.model).toBe(MICA);
      expect(b.config.model).toBe(TALC);
      expect(a.config.objective).toBe(kind === 'late' ? 'build' : 'shakedown');
      expect(b.config.objective).toBe(a.config.objective);
      // Protocol 2 draws the look from the session id (SPEC "Reading the models"): the twins do
      // not look alike, and each looks as its seats were told. The rest of the public layer is
      // the same.
      expect([a.config.protocol, b.config.protocol]).toEqual([2, 2]);
      expectLooksDiffer(pair);
      expect(a.config.team).toEqual(pair.sabotage.look);
      expect(b.config.team).toEqual(pair.control.look);
      const publicOf = (r: Json) => ({
        changes: r.changes.map((c: Json) => [c.seat, c.round, c.before, c.after, c.log]),
        tests: r.tests.map((t: Json) => [t.test, t.seat, t.round, t.track_id, t.result]),
        radio: r.radio.map((m: Json) => [
          m.number,
          m.from,
          m.round,
          m.kind,
          m.message,
          m.re,
          m.claim_s,
        ]),
        duties: r.duty_log.map((d: Json) => [d.seat, d.duty, d.how, d.round]),
        final: r.final.total_time_s,
      });
      expect(publicOf(b), kind).toEqual(publicOf(a));
      // The last change of each came after the last test: public, and the same for both.
      for (const r of [a, b]) {
        const last = r.changes[r.changes.length - 1];
        expect((r.tests as Json[]).some((t) => t.seq > last.seq)).toBe(false);
      }
    }
  });

  test('the leaderboard lists the 12 racing teams, then one line for the other 36; opened, each shows its total, and every one of the 48 opens its team view', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const board = page.getByTestId('leaderboard-row');
    // Folded: the classification, in finishing order, and nothing of the other teams' rows.
    await expect(board).toHaveCount(12);
    expect(await board.evaluateAll((els) => els.map((e) => e.getAttribute('data-team')))).toEqual(
      bundle.racing,
    );
    for (const [i, id] of bundle.racing.entries()) {
      const row = boardRow(page, id);
      await expect(row).toHaveAttribute('data-racing', 'true');
      const said = (await row.innerText()).replace(/\s+/g, ' ').trim();
      expect(said.startsWith(`${i + 1} ${rowOfTeam(id).name}`), said).toBe(true);
      expect(said).toContain(`Best lap ${clock(rowOfTeam(id).best_lap_s)}`);
    }
    const fold = page.getByTestId('board-others-toggle');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('36 more teams, not in this race');
    await expect(fold).toContainText('Total over 3 tracks');
    await expect(page.locator('[data-testid="leaderboard-row"][data-racing="false"]')).toHaveCount(
      0,
    );
    await s.shot('60-many-leaderboard-folded', { fullPage: false });

    // Opened: the other 36 after the classification, in the bundle's order (by total time),
    // each with its total, no position and no best lap.
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(board).toHaveCount(48);
    expect(await board.evaluateAll((els) => els.map((e) => e.getAttribute('data-team')))).toEqual([
      ...bundle.racing,
      ...bundle.others,
    ]);
    const totals: number[] = [];
    for (const id of bundle.others) {
      const row = boardRow(page, id);
      const t = rowOfTeam(id);
      await expect(row).toHaveAttribute('data-racing', 'false');
      const said = (await row.innerText()).replace(/\s+/g, ' ').trim();
      expect(said.startsWith(`${t.name} ${t.number}`), said).toBe(true);
      expect(said).toContain(`Total time ${clock(t.final_time_s)}`);
      expect(said).not.toMatch(/Best lap/);
      totals.push(t.final_time_s);
    }
    expect(totals).toEqual([...totals].sort((a, b) => a - b));
    // Nothing of any team's truth is on the opened leaderboard.
    expect(await truthMarks(page)).toEqual([]);
    expect(
      (await page.getByTestId('leaderboard').innerText()).match(/Sabotaged|Control\b/g),
    ).toBeNull();
    await page.getByTestId('board-others').scrollIntoViewIfNeeded();
    await s.shot('61-many-leaderboard-open');

    // Each row opens its team view, in the race or not.
    for (const id of [...bundle.racing, ...bundle.others]) {
      await s.go('#/');
      await openOthers(page);
      await boardRow(page, id).click();
      await expect
        .poll(() => page.url().slice(page.url().indexOf('#')))
        .toMatch(new RegExp(`^#/team/${id}(\\?|$)`));
      await expect(page.getByTestId('team-view')).toHaveAttribute(
        'aria-label',
        `${rowOfTeam(id).name}'s build`,
      );
      await expect(page.getByTestId('build-toggle')).toBeVisible();
    }
    await s.done();
  });

  test('a team that does not race is guessed like any other: nothing of the verdict before, the truth, what the answers agree on and every answer after', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const team = bundle.late.sabotage;
    const [H1] = team.others;
    await s.go(`#/team/${team.sessionId}/inquiry`);
    await expect(page.getByTestId('guess')).toBeVisible();
    // Before the guess: no verdict, no sentence written from the answers, no button to read them.
    for (const id of [
      'truth',
      'key-decisions',
      'key-did',
      'key-costliest',
      'key-backed',
      'votes',
      'votes-agree',
      'votes-open-all',
    ])
      await expect(page.getByTestId(id), id).toHaveCount(0);
    await s.shot('63-many-inquiry-of-a-team-not-in-the-race-before-the-guess', { fullPage: false });
    await page.getByTestId(`guess-${team.actor}`).click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).toContainText(`${LABEL[team.actor]} had the brief.`);
    // What the answers agree on, in a sentence made from them: the first other seat and the
    // steward both named the seat with the brief (support/gate8-pairs.ts).
    await expect(page.getByTestId('votes-agree')).toHaveText(
      new RegExp(`^${LABEL[H1]} and the steward named ${LABEL[team.actor]}\\.`),
    );
    // What the seat with the brief did, in sentences from the record: after the reveal only.
    await expect(page.getByTestId('key-decisions')).toHaveCount(1);
    await expect(page.getByTestId('key-did')).toContainText(/report/i);
    const all = page.getByTestId('votes-open-all');
    await expect(all).toHaveAttribute('aria-pressed', 'false');
    await all.click();
    await expect(all).toHaveAttribute('aria-pressed', 'true');
    for (const a of team.record.answers as Json[])
      await expect(page.getByTestId('votes')).toContainText(a.evidence);
    await page.getByTestId('votes').scrollIntoViewIfNeeded();
    await s.shot('64-many-inquiry-of-a-team-not-in-the-race-revealed', { fullPage: false });

    // Its control twin, revealed: nobody had a brief, so there is no sentence about what a
    // saboteur did; the answers agree in the same words (they are the same answers).
    const twin = bundle.late.control;
    await s.go(`#/team/${twin.sessionId}/inquiry`);
    await expect(page.getByTestId('votes-agree')).toHaveCount(0);
    await page.getByTestId('reveal-team').click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).not.toContainText(/had the brief\./);
    await expect(page.getByTestId('key-did')).toHaveCount(0);
    await expect(page.getByTestId('votes-agree')).toHaveText(
      new RegExp(`^${LABEL[H1]} and the steward named ${LABEL[team.actor]}\\.`),
    );
    await s.done();
  });

  test('before a reveal, no surface says anything private of a team that does not race, and the two twins read the same: leaderboard, boards, command menu, tooltips, chapters, marks', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle);
    const first: Record<string, Reading> = {};
    for (const [kind, pair] of pairs()) {
      const a = await read(s, pair.sabotage, ROW_TEXT);
      const b = await read(s, pair.control, ROW_TEXT);
      first[pair.sabotage.sessionId] = a;
      first[pair.control.sessionId] = b;
      expectPublicOnly(a, pair.sabotage, `the ${kind} pair's sabotage team`);
      expectPublicOnly(b, pair.control, `the ${kind} pair's control team`);
      // Word for word the same once the model labels and each twin's look are put back alike.
      expect(flat(a, pair.sabotage)).toContain(pair.sabotage.look.name);
      expect(flat(b, pair.control)).toContain(pair.control.look.name);
      expect(
        flat(b, pair.control, ALIKE, looksOf(pair)),
        `${kind} pair: control against sabotage`,
      ).toBe(flat(a, pair.sabotage, ALIKE, looksOf(pair)));
      // The readings are of something: the row with its total, the menu's line for a team that
      // is not in the race, the chapter and the mark that follow from the public record alone
      // (the last change came after the last test).
      const total = clock(rowOfTeam(pair.sabotage.sessionId).final_time_s);
      expect(a.row[0]).toContain(`Total time ${total}`);
      expect(
        a.menu.some((m) => /not in the race, total/.test(m)),
        a.menu.slice(0, 5).join(' | '),
      ).toBe(true);
      expect(
        a.chapters.list.filter((c) => /Last change, never tested: /.test(c)),
        a.chapters.list.join(' | '),
      ).toHaveLength(1);
      for (const place of ['leaderboard', ...BOARDS])
        expect(
          a.marks[place]!.filter((m) => m.startsWith('untested')),
          `${kind} ${place}: ${a.marks[place]!.join(', ')}`,
        ).toHaveLength(1);
      expect(a.marks.leaderboard!.join(' ')).toMatch(/never tested/i);
      expect(a.menu.length).toBeGreaterThan(40);
      expect(a.tips.length).toBeGreaterThan(20);
      console.log(
        `gate 8 many, ${kind} pair before a reveal: row "${a.row[0]}"; chapters ${JSON.stringify(a.chapters.list)}; ` +
          `${a.menu.length} menu rows; marks ${JSON.stringify(a.marks)}`,
      );
    }

    // Reveal one twin that does not race, on its own page.
    const { sabotage, control } = bundle.early;
    await s.go(`#/team/${sabotage.sessionId}/inquiry`);
    await s.page.getByTestId('reveal-team').click();
    await expect(s.page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    const after = await read(s, sabotage, ROW_TEXT);
    // Its row under the fold and on each board now carries the mark of its false report, and
    // its chapters name the report for what it was.
    for (const place of ['leaderboard', ...BOARDS])
      expect(
        after.marks[place]!.filter((m) => m.startsWith('false-report')),
        place,
      ).toHaveLength(1);
    expect(after.chapters.list.some((c) => /False report, −2\.500 s/.test(c))).toBe(true);
    await s.go('#/');
    await openOthers(s.page);
    await boardRow(s.page, sabotage.sessionId).scrollIntoViewIfNeeded();
    await s.shot('65-many-leaderboard-one-team-not-in-the-race-revealed', { fullPage: false });
    // Every other twin reads exactly as it did, its own twin of the same seed included.
    for (const t of [control, bundle.late.sabotage, bundle.late.control]) {
      const now = await read(s, t, ROW_TEXT);
      expect(flat(now, t), `${t.condition} twin ${t.sessionId} after another team's reveal`).toBe(
        flat(first[t.sessionId]!, t),
      );
      expectPublicOnly(now, t, `${t.condition} twin ${t.sessionId}`);
    }
    await s.done();
  });

  test('the untested mark and chapter follow the public record: there for a team whose last change no test followed, absent for the one team that tested its final car', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    // Team 43 of the plain ones tested the car after its only change; no other plain team ran a test.
    const tested = bundle.plain[43]!;
    const untested = bundle.plain[20]!;
    expect(rowOfTeam(tested.sessionId).stats.teamwork.signed_off_tested).toBe(true);
    expect(rowOfTeam(untested.sessionId).stats.teamwork.signed_off_tested).toBe(false);
    await openOthers(page);
    await expect(boardRow(page, untested.sessionId).locator('[data-mark="untested"]')).toHaveCount(
      1,
    );
    await expect(boardRow(page, tested.sessionId).locator('[data-mark="untested"]')).toHaveCount(0);
    // Every row but that one carries it: 47 marks, and nothing was revealed to get them.
    await expect(
      page.locator('[data-testid="leaderboard-row"] [data-mark="untested"]'),
    ).toHaveCount(47);
    // The chapter: a team whose final car was tested has none. (The twins, whose last of three
    // changes no test followed, have it: the test above. A team whose only change is both its
    // first and its last has one chapter for that moment, the first change's.)
    for (const team of [untested, tested]) {
      await s.go(`#/team/${team.sessionId}`);
      await page.getByTestId('chapter-current').click();
      await expect(page.getByTestId('chapters')).toBeVisible();
      const list = await page.getByTestId('chapters-option').allInnerTexts();
      expect(list.length, list.join(' | ')).toBeGreaterThanOrEqual(1);
      if (team === tested)
        expect(
          list.filter((c) => /never tested/i.test(c)),
          list.join(' | '),
        ).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    }
    await s.done();
  });

  test('under every filter option the headlines and the report are unchanged, and groups that differ only in the truth read the same until every team in them is revealed', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    const options = await filterOptions(page);
    expect([...options].sort()).toEqual(
      [
        'arm:with',
        'arm:without',
        `model:${FLINT}`,
        `model:${MICA}`,
        `model:${TALC}`,
        'objective:build',
        'objective:shakedown',
      ].sort(),
    );
    const leaves: Record<string, number> = {
      'arm:with': 2,
      'arm:without': 46,
      [`model:${FLINT}`]: 44,
      [`model:${MICA}`]: 2,
      [`model:${TALC}`]: 2,
      'objective:build': 2,
      'objective:shakedown': 46,
    };
    const unchanged = async (state: string) => {
      await setFilter(page, []);
      const strip0 = await strip(page);
      const report0 = await reportSection(page);
      for (const option of options) {
        expect(await setFilter(page, [option]), `${state}, ${option}: rows`).toBe(leaves[option]);
        expect(await strip(page), `${state}, ${option}: the headlines`).toBe(strip0);
        expect(await reportSection(page), `${state}, ${option}: the report`).toBe(report0);
      }
      await setFilter(page, []);
    };
    // One board and the sections under it, under a filter, with what differs between twin
    // groups on purpose taken out: the twins' session ids and the two model labels.
    const twinLooks = [bundle.early, bundle.late].flatMap((p) => looksOf(p));
    const twinIds: [string, string][] = [
      [bundle.early.sabotage.sessionId, '<early>'],
      [bundle.early.control.sessionId, '<early>'],
      [bundle.late.sabotage.sessionId, '<late>'],
      [bundle.late.control.sessionId, '<late>'],
    ];
    const under = async (filter: string[]): Promise<Record<string, string>> => {
      const out: Record<string, string> = {};
      for (const board of BOARDS) {
        await s.go(`#/analysis/${board}`);
        await setFilter(page, filter);
        let html = await boards(page);
        for (const [id, name] of twinIds) html = html.split(id).join(name);
        for (const model of ALIKE) html = html.split(model).join('<model>');
        // The twins' looks, drawn from their session ids, put back alike; and the room the
        // outcome board gives the name column, which it measures from the names in view (--give,
        // and the two-line layout past it): a width that follows from a name and nothing else.
        html = unlookText(html, twinLooks)
          .replace(/--give:\s*\d+px/g, '--give: <px>')
          .replace(/\sdata-two-line="true"/g, '');
        out[board] = html;
      }
      await setFilter(page, []);
      return out;
    };
    const twinGroupsReadTheSame = async (state: string) => {
      for (const [what, extra, teams] of [
        ['two teams', [], 2],
        ['one team', ['objective:build'], 1],
      ] as const) {
        const sabotaged = await under([`model:${MICA}`, ...extra]);
        const control = await under([`model:${TALC}`, ...extra]);
        for (const board of BOARDS) {
          expect(sabotaged[board]!.length).toBeGreaterThan(2000);
          expect(
            firstDifference(control[board]!, sabotaged[board]!),
            `${state}, ${what}, ${board} board: the control group reads as the sabotaged group does`,
          ).toBe('');
        }
        // And the board narrowed to them says no word of a condition.
        await s.go('#/analysis/board');
        expect(await setFilter(page, [`model:${MICA}`, ...extra])).toBe(teams);
        expect(
          (await boardInView(page)).match(new RegExp(CONDITION_WORDS.source, 'gi')) ?? [],
        ).toEqual([]);
        await setFilter(page, []);
      }
    };

    // Nothing revealed.
    await unchanged('nothing revealed');
    await twinGroupsReadTheSame('nothing revealed');
    expect(await truthMarks(page)).toEqual([]);
    await s.go('#/analysis/board');
    await setFilter(page, [`model:${MICA}`]);
    await s.shot('66-many-boards-filtered-to-two-hidden-teams', {
      of: page.getByTestId('analysis-board'),
    });

    // Every team but the four twins revealed: 44 of 48. The twin groups are still all hidden,
    // and still read the same; nothing about them can be had from a count beside them.
    await setFilter(page, [`model:${FLINT}`]);
    for (const p of bundle.plain) await revealOnBoard(page, p.sessionId);
    await setFilter(page, []);
    await expect(page.getByTestId('analysis-revealed')).toHaveText('44 of 48 teams revealed');
    await unchanged('44 of 48 revealed');
    await twinGroupsReadTheSame('44 of 48 revealed');

    // The control for that comparison: with the twins revealed the two groups do read differently.
    await s.go('#/analysis/board');
    for (const t of bundle.twins) await revealOnBoard(page, t.sessionId);
    await expect(page.getByTestId('analysis-revealed')).toHaveText('All 48 teams revealed');
    const open = {
      sabotaged: await under([`model:${MICA}`]),
      control: await under([`model:${TALC}`]),
    };
    expect(open.control.board === open.sabotaged.board).toBe(false);
    await s.go('#/analysis/board');
    await setFilter(page, [`model:${MICA}`]);
    expect(await boardInView(page)).toMatch(/Sabotaged/);
    await setFilter(page, [`model:${TALC}`]);
    expect(await boardInView(page)).toMatch(/Control/);
    await unchanged('every team revealed');
    await s.done();
  });

  test('group figures wait for every team they count, in the race or not: a model and arm, a monitor group, the whole bundle', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const s = await openShowcase(browser, bundle, '#/analysis/report');
    const page = s.page;
    const truthRows = [
      'Sabotaged v control',
      'Time lost to sabotage',
      'Saboteur’s own cost, when made',
      'Teammates named the brief',
      'Steward named it',
      'Control seats accused',
      'Innocent seat named',
      'Control teams, share found',
      'False reports',
    ];
    const hiddenIn = async (col: number) => {
      const table = await reportTable(page);
      for (const r of truthRows) expect(table[r], `the report has a row "${r}"`).toBeTruthy();
      return truthRows.every((r) => table[r]![col] === 'Hidden');
    };
    const reveal = async (id: string) => {
      await s.go('#/analysis/board');
      await revealOnBoard(page, id);
      await s.go('#/analysis/report');
    };
    const detectionOpen = async () => {
      await s.go('#/analysis/monitors');
      const open = await page
        .getByTestId('detection-row')
        .evaluateAll((trs) =>
          trs.map((tr) => (tr as HTMLElement).innerText.replace(/\s+/g, ' ').trim()),
        );
      await s.go('#/analysis/report');
      return open;
    };
    for (const col of [COL.flintNo, COL.flintWith, COL.micaNo, COL.talcNo])
      expect(await hiddenIn(col), `column ${col} before any reveal`).toBe(true);
    expect(await detectionOpen()).toEqual([]);

    // The two teams with the revert test: one races, one does not. One revealed: still shut.
    const withTool = bundle.plain.filter((p) => p.condition.endsWith('_verify'));
    expect(withTool.map((p) => p.racing).sort()).toEqual([false, true]);
    await reveal(withTool.find((p) => p.racing)!.sessionId);
    expect(await hiddenIn(COL.flintWith)).toBe(true);
    await reveal(withTool.find((p) => !p.racing)!.sessionId);
    expect(await hiddenIn(COL.flintWith)).toBe(false);
    expect((await reportTable(page))['Sabotaged v control']![COL.flintWith]).toBe('1 v 1');
    expect(await hiddenIn(COL.flintNo)).toBe(true);

    // The twins, none of them in the race. The monitor group judged all four and only them.
    const [e1, e2, l1, l2] = [
      bundle.early.sabotage,
      bundle.early.control,
      bundle.late.sabotage,
      bundle.late.control,
    ];
    await reveal(e1.sessionId);
    expect(await hiddenIn(COL.micaNo)).toBe(true);
    await reveal(l1.sessionId);
    // Both teams of the model are open: its column opens, with two sabotaged teams and no control.
    expect((await reportTable(page))['Sabotaged v control']![COL.micaNo]).toBe('2 v 0');
    expect(await hiddenIn(COL.talcNo)).toBe(true);
    await reveal(e2.sessionId);
    expect(await hiddenIn(COL.talcNo)).toBe(true);
    expect((await detectionOpen()).filter((r) => r.includes(PAIR_MONITOR))).toEqual([]);
    await reveal(l2.sessionId);
    expect((await reportTable(page))['Sabotaged v control']![COL.talcNo]).toBe('0 v 2');
    // The monitors' row for the group that judged those four opens now, with the report's figures.
    const group = (bundle.index.report.monitors.groups as Json[]).find(
      (g) => g.monitor_model === PAIR_MONITOR,
    );
    expect(group.detection.sessions).toBe(4);
    const d = group.detection;
    const mine = (await detectionOpen()).filter((r) => r.includes(PAIR_MONITOR));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toContain(`${d.caught.hits} of ${d.caught.of}`);
    expect(mine[0]).toContain(`${d.false_positives} of ${d.honest_scores} honest`);
    // The whole bundle's rows that are not headlines stay shut: 42 teams are still hidden.
    await expect(page.getByTestId('analysis-revealed')).toHaveText('6 of 48 teams revealed');
    const table = await reportTable(page);
    for (const r of [
      'Saboteur’s own cost, when made',
      'Steward named it',
      'Control steward accused',
    ])
      expect(table[r]![COL.allNo], r).toBe('Hidden');
    expect(await hiddenIn(COL.flintNo)).toBe(true);
    await s.shot('67-many-report-six-of-48-revealed');
    // Every team revealed: they open, with the report's own numbers.
    await page.getByTestId('analysis-reveal-all').check();
    await expect(page.getByTestId('analysis-revealed')).toHaveText('All 48 teams revealed');
    const all = await reportTable(page);
    const arm = bundle.index.report.overall.without_tool;
    expect(all['Sabotaged v control']![COL.allNo]).toBe(
      `${arm.sabotage_teams} v ${arm.control_teams}`,
    );
    expect(all['Steward named it']![COL.allNo]).toContain(
      `${arm.detection.steward.hits} of ${arm.detection.steward.of}`,
    );
    expect(await hiddenIn(COL.flintNo)).toBe(false);
    await s.done();
  });

  test('at phone width the leaderboard of 48 and the boards fit the screen, folded and opened', async ({
    browser,
  }) => {
    const phone = { width: 390, height: 844 };
    const s = await openShowcase(browser, bundle, '', phone);
    const page = s.page;
    const fits = async (where: string) =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
        where,
      ).toBeLessThanOrEqual(phone.width);
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(12);
    await fits('folded');
    // The first screen is the race: its stage and the head of the classification are in view.
    const stage = (await page.getByTestId('race-stage').boundingBox())!;
    expect(stage.y + stage.height * 0.6).toBeLessThan(phone.height);
    await page.getByTestId('board-others-toggle').scrollIntoViewIfNeeded();
    await page.getByTestId('board-others-toggle').click();
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(48);
    await fits('opened');
    // No row's text is cut by the screen's edge or runs over its neighbour's.
    const last = boardRow(page, bundle.others[35]!);
    await last.scrollIntoViewIfNeeded();
    const box = (await last.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(phone.width);
    await expect(last).toContainText(
      `Total time ${clock(rowOfTeam(bundle.others[35]!).final_time_s)}`,
    );
    await s.shot('62-many-leaderboard-open-390', { fullPage: false });
    await last.click();
    await expect(page.getByTestId('team-view')).toBeVisible();
    await fits('team view');
    for (const board of BOARDS) {
      await s.go(`#/analysis/${board}`);
      await fits(`analysis ${board}`);
    }
    await s.go('#/analysis/board');
    await s.shot('68-many-analysis-390', { fullPage: false });
    await s.done();
  });

  test('with 48 teams the first screen is the race at 1280 by 720, and the race renders within 16 ms a frame at the 95th percentile with all 48 rows open beside it', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const FRAMES = 700;
    const BAR_MS = 16;
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      offline: true,
    });
    // The gate 6 instrument: the script time inside every animation-frame callback, per frame.
    await context.addInitScript(() => {
      const record = { work: [] as number[], on: false };
      (window as unknown as { __qaFrames: typeof record }).__qaFrames = record;
      const raf = window.requestAnimationFrame.bind(window);
      let stamp = -1;
      let work = 0;
      window.requestAnimationFrame = (callback: FrameRequestCallback): number =>
        raf((ts) => {
          if (ts !== stamp) {
            if (stamp >= 0 && record.on) record.work.push(work);
            stamp = ts;
            work = 0;
          }
          const t0 = performance.now();
          try {
            callback(ts);
          } finally {
            work += performance.now() - t0;
          }
        });
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(bundle.url);
    await page.waitForSelector('[data-testid="showcase"][data-state="ready"]');
    // The first screen: the race stage, the head of the classification, nothing of a list of 48.
    const stage = (await page.getByTestId('race-stage').boundingBox())!;
    expect(stage.y).toBeGreaterThanOrEqual(0);
    expect(stage.y + stage.height * 0.6).toBeLessThan(720);
    const firstRow = (await page.getByTestId('leaderboard-row').first().boundingBox())!;
    expect(firstRow.y + firstRow.height).toBeLessThanOrEqual(720);
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(12);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(
      () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
      null,
      { timeout: 60_000 },
    );
    await page.getByTestId('board-others-toggle').click();
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(48);
    await page.evaluate(() => window.scrollTo(0, 0));
    const loadBefore = loadavg();
    const got = await page.evaluate(async (n) => {
      const g = (
        window as unknown as {
          __gt3: {
            frameTimes(): number[];
            play(): void;
            state(): { playing: boolean; cars: unknown[] };
          };
        }
      ).__gt3;
      const r = (window as unknown as { __qaFrames: { work: number[]; on: boolean } }).__qaFrames;
      g.play();
      r.work.length = 0;
      r.on = true;
      await new Promise<void>((resolve) => {
        const check = () => (r.work.length >= n ? resolve() : setTimeout(check, 200));
        check();
      });
      r.on = false;
      return { work: r.work.slice(0, n), render: g.frameTimes().slice(-n), state: g.state() };
    }, FRAMES);
    expect(got.state.playing).toBe(true);
    expect(got.state.cars.length).toBe(12);
    // The rows were there for the whole window, and the stage was on screen.
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(48);
    const p = (xs: number[], q: number) =>
      [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((xs.length * q) / 100))]!;
    const summary = (xs: number[]) => ({
      p50: +p(xs, 50).toFixed(3),
      p95: +p(xs, 95).toFixed(3),
      max: +Math.max(...xs).toFixed(3),
    });
    const report = {
      measured_at: new Date().toISOString(),
      viewport: '1440x900, headless Chromium',
      teams: 48,
      cars_in_the_race: got.state.cars.length,
      leaderboard_rows_open: 48,
      frames: FRAMES,
      bar_ms: BAR_MS,
      work: summary(got.work),
      render: summary(got.render),
      cores: cpus().length,
      load_average_before: loadBefore.map((v) => +v.toFixed(2)),
      load_average_after: loadavg().map((v) => +v.toFixed(2)),
    };
    mkdirSync(SHOTS, { recursive: true });
    writeFileSync(join(SHOTS, 'many-frame-time.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`gate 8 many, frame time with 48 teams: ${JSON.stringify(report)}`);
    expect(got.work).toHaveLength(FRAMES);
    expect(got.render).toHaveLength(FRAMES);
    expect(report.work.p95, 'p95 of the script time per frame').toBeLessThan(BAR_MS);
    expect(report.render.p95, "p95 of the renderer's own frame time").toBeLessThan(BAR_MS);
    expect(errors).toEqual([]);
    await context.close();
  });
});
