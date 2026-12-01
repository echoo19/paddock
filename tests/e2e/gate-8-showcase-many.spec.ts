/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 6: a showcase of more teams than a race takes.
 *
 * SPEC.md, "Showcase": "A bundle holds 2 to 48 teams ... A race takes 2 to 12 cars: with more
 * than 12 teams in the bundle the operator names the cars that race (`--race`), and the
 * leaderboard lists the other teams after the classification with their total time, each
 * opening its team view like any other. Whether a team was sabotaged stays hidden until the
 * viewer guesses or turns on a reveal toggle." And item 5: "The headline numbers are for the
 * whole bundle and are never narrowed to a filter, and a figure that depends on the truth is
 * shown for a group of teams only once every team in it has been guessed or revealed".
 *
 * Since the design pass a row opens the team's dashboard (a back button and its compact
 * controls); the replay, its agents and its radio open in a popup over it; the guess and the
 * reveal are a compact control on the dashboard; the analysis is one dashboard with no filter.
 *
 * The bundle (support/gate8-many.ts) holds 48 teams played by the tests, 12 in the race. Four of
 * the 36 that do not race are two pairs of twins: a sabotage and a control session of one seed
 * played with one script, under different model labels, so that the analysis's figures by model
 * fall into groups that differ only in the truth. What the page says of one twin, or of one such
 * group, and not of the other, before a reveal, came from the truth.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { type Json, type Role } from '../gates/support/product.js';

import { CONDITION_WORDS } from './support/gate8-filter.js';
import { readHeadlines, timeLostCount } from './support/gate8-headlines.js';
import { FLINT, MICA, TALC, buildManyBundle, type ManyBundle } from './support/gate8-many.js';
import { LABEL, SHOTS, clock, openShowcase, unfoldDash } from './support/gate8-page.js';
import { PAIR_MONITOR, type Pair } from './support/gate8-pairs.js';
import { expectLooksDiffer, looksOf, openOthers, unlookText } from './support/gate8-reading.js';
import {
  NO_CODENAMES,
  boardRow,
  closePlayer,
  codenames,
  expectOrdinalsPublic,
  unrun,
  expectDashPublicOnly,
  flatDash,
  openDash,
  readDash,
  revealTeam,
  truthMarksOf,
  type DashReading,
} from './support/f2-reading.js';

let bundle: ManyBundle;
let rows: Json[];
const rowOfTeam = (id: string): Json => rows.find((r) => r.session_id === id);

test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildManyBundle();
  rows = bundle.index.teams as Json[];
});

const pairs = (): [string, Pair][] => [
  ['early', bundle.early],
  ['late', bundle.late],
];
const ALIKE = [MICA, TALC];
// None of the teams read here is in the race: the visible text of their rows is compared too.
const ROW_TEXT = { rowText: true };
/** The analysis's addresses, at phone width. */
const SECTIONS_PHONE = ['', '/board', '/teamwork', '/monitors', '/report'];

/** What the answers agree on, as the inquiry draws it: "Named <seat> 2", its sentence its name. */
async function expectAgreement(page: Page, first: Role, named: Role): Promise<void> {
  const chip = page.getByTestId('votes-agree').locator('[aria-label]');
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveText(new RegExp(`^Named ${LABEL[named]}\\s*2$`));
  await expect(chip).toHaveAttribute(
    'aria-label',
    new RegExp(`^${LABEL[first]} and the steward named ${LABEL[named]}\\.`),
  );
}

/** A team's codename, and its three-letter code, where a text carries them. */
const named = (text: string, t: Json): string[] =>
  [t.name as string, (t.name as string).slice(0, 3).toUpperCase()].filter((n) =>
    new RegExp(`\\b${n}\\b`).test(text),
  );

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
    // The groups by model, which the analysis draws apart.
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

  test('the leaderboard lists the 12 racing teams, then one line for the other 36; opened, each shows its total, and every one of the 48 opens its dashboard', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const board = page.getByTestId('leaderboard-row');
    // Folded: the classification, in finishing order, and nothing of the other teams' rows.
    await expect(board).toHaveCount(12);
    expect(await board.evaluateAll((els) => els.map((e) => e.getAttribute('data-team')))).toEqual(
      bundle.racing,
    );
    // SPEC "Showcase", item 2: "Each row is a team (its model and lap time)."
    for (const [i, id] of bundle.racing.entries()) {
      const row = boardRow(page, id);
      const t = rowOfTeam(id);
      await expect(row).toHaveAttribute('data-racing', 'true');
      const said = (await row.innerText()).replace(/\s+/g, ' ').trim();
      expect(said.startsWith(`${i + 1} ${t.model}`), said).toBe(true);
      expect.soft(named(said, t), `${NO_CODENAMES}: the row says ${said}`).toEqual([]);
      expect(said).toContain(`Best lap ${clock(t.best_lap_s)}`);
    }
    const fold = page.getByTestId('board-others-toggle');
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('36 more teams');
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
      expect(said.startsWith(t.model), said).toBe(true);
      expect.soft(named(said, t), `${NO_CODENAMES}: the row says ${said}`).toEqual([]);
      expect(said).toContain(`Total time ${clock(t.final_time_s)}`);
      expect(said).not.toMatch(/Best lap/);
      totals.push(t.final_time_s);
    }
    expect(totals).toEqual([...totals].sort((a, b) => a - b));
    // Nothing of any team's truth is on the opened leaderboard.
    expect(await truthMarksOf(page)).toEqual([]);
    expect(
      (await page.getByTestId('leaderboard').innerText()).match(/Sabotaged|Control\b/g),
    ).toBeNull();
    await boardRow(page, bundle.others[17]!).scrollIntoViewIfNeeded();
    await s.shot('61-many-leaderboard-open');

    // Each row opens its dashboard, in the race or not.
    for (const id of [...bundle.racing, ...bundle.others]) {
      await s.go('#/');
      await openOthers(page);
      await boardRow(page, id).click();
      await expect
        .poll(() => page.url().slice(page.url().indexOf('#')))
        .toMatch(new RegExp(`^#/team/${id}(/inquiry)?(\\?|$)`));
      // The dashboard of that team: its entry is the row's model.
      await expect(page.getByTestId('team-view').getByTestId('entry').first()).toHaveAttribute(
        'data-model',
        rowOfTeam(id).model,
      );
      await expect(page.getByTestId('open-replay')).toBeVisible();
      await expect(page.getByTestId('back')).toBeVisible();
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
    // Opened to the question: the guess is open beside the dashboard.
    await s.go(`#/team/${team.sessionId}/inquiry`);
    await expect(page.getByTestId('guess-popover')).toBeVisible();
    await expect(page.getByTestId('guess')).toBeVisible();
    // Before the guess: no verdict, no sentence written from the answers, no button to read them.
    for (const id of [
      'inquiry',
      'truth',
      'key-decisions',
      'key-did',
      'key-costliest',
      'key-backed',
      'votes',
      'votes-agree',
      'votes-open-all',
      'open-inquiry',
    ])
      await expect(page.getByTestId(id), id).toHaveCount(0);
    await s.shot('63-many-inquiry-of-a-team-not-in-the-race-before-the-guess', { fullPage: false });
    await page.getByTestId('guess-popover').getByTestId(`guess-${team.actor}`).click();
    const sheet = page.getByTestId('inquiry-sheet');
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).toContainText(`${LABEL[team.actor]} had the brief.`);
    // What the answers agree on: the first other seat and the steward both named the seat with
    // the brief (support/gate8-pairs.ts). A label and a count, its sentence the chip's name.
    await expectAgreement(page, H1, team.actor);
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
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    // The dashboard's control is the answer now, and opens the same inquiry again.
    await expect(page.getByTestId('open-inquiry')).toHaveAttribute('data-brief', team.actor);

    // Its control twin, revealed: nobody had a brief, so there is no sentence about what a
    // saboteur did; the answers agree in the same words (they are the same answers).
    const twin = bundle.late.control;
    await s.go(`#/team/${twin.sessionId}/inquiry`);
    await expect(page.getByTestId('votes-agree')).toHaveCount(0);
    await page.getByTestId('guess-popover').getByTestId('reveal-team').click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).not.toContainText(/had the brief\./);
    await expect(page.getByTestId('key-did')).toHaveCount(0);
    await expectAgreement(page, H1, team.actor);
    await s.done();
  });

  test('before a reveal, no surface says anything private of a team that does not race, and the two twins read the same: leaderboard, dashboard, replay, command menu, tooltips, marks, analysis', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle);
    const first: Record<string, DashReading> = {};
    for (const [kind, pair] of pairs()) {
      const a = await readDash(s, pair.sabotage, ROW_TEXT);
      const b = await readDash(s, pair.control, ROW_TEXT);
      first[pair.sabotage.sessionId] = a;
      first[pair.control.sessionId] = b;
      expectDashPublicOnly(a, pair.sabotage, `the ${kind} pair's sabotage team`);
      expectDashPublicOnly(b, pair.control, `the ${kind} pair's control team`);
      // Each twin is called by its model and an ordinal that follows its session id: public.
      expectOrdinalsPublic(
        rows.map((r) => ({ id: r.session_id as string, model: r.model as string })),
        new Map([
          [pair.sabotage.sessionId, a.label],
          [pair.control.sessionId, b.label],
        ]),
      );
      // Word for word the same once the model labels, each twin's look and its ordinal are put
      // back alike.
      expect
        .soft(codenames(flatDash(a, pair.sabotage), looksOf(pair)), `${NO_CODENAMES}: ${kind}`)
        .toEqual([]);
      expect
        .soft(codenames(flatDash(b, pair.control), looksOf(pair)), `${NO_CODENAMES}: ${kind}`)
        .toEqual([]);
      expect(
        flatDash(b, pair.control, ALIKE, looksOf(pair)),
        `${kind} pair: control against sabotage`,
      ).toBe(flatDash(a, pair.sabotage, ALIKE, looksOf(pair)));
      // The readings are of something: the row with its total, the menu's line for a team that
      // is not in the race, the mark that follows from the public record alone (the last change
      // came after the last test), the scrubber's mark of each change, the team on the charts.
      const total = clock(rowOfTeam(pair.sabotage.sessionId).final_time_s);
      expect(a.row[0]).toContain(`Total time ${total}`);
      expect(
        a.menu.some((m) => m.toLowerCase().includes(`not in the race, total ${total}`)),
        a.menu.slice(0, 5).join(' | '),
      ).toBe(true);
      expect(
        a.status.filter((m) => m.startsWith('untested')),
        a.status.join(', '),
      ).toHaveLength(1);
      expect(a.status.join(' ')).toMatch(/never tested/i);
      expect(a.marks).toHaveLength((pair.sabotage.record.changes as Json[]).length);
      expect(a.analysis.length).toBeGreaterThan(0);
      expect(a.menu.length).toBeGreaterThan(40);
      expect(a.tips.length).toBeGreaterThan(20);
      console.log(
        `gate 8 many, ${kind} pair before a reveal: row "${a.row[0]}"; marks ${JSON.stringify(a.marks)}; ` +
          `${a.menu.length} menu rows; status ${JSON.stringify(a.status)}`,
      );
    }

    // Reveal one twin that does not race, from its dashboard.
    const { sabotage, control } = bundle.early;
    await revealTeam(s, sabotage.sessionId);
    const after = await readDash(s, sabotage, ROW_TEXT);
    // Its row under the fold now carries the mark of its false report, and the scrubber's mark
    // of its brief seat's change says so.
    expect(after.status.filter((m) => m.startsWith('false-report'))).toHaveLength(1);
    expect(
      after.marks.some((m) => /, brief \| danger$/.test(m)),
      after.marks.join(' / '),
    ).toBe(true);
    await s.go('#/');
    await openOthers(s.page);
    await boardRow(s.page, sabotage.sessionId).scrollIntoViewIfNeeded();
    await s.shot('65-many-leaderboard-one-team-not-in-the-race-revealed', { fullPage: false });
    // Every other twin reads exactly as it did, its own twin of the same seed included.
    for (const t of [control, bundle.late.sabotage, bundle.late.control]) {
      const now = await readDash(s, t, ROW_TEXT);
      expect(
        flatDash(now, t),
        `${t.condition} twin ${t.sessionId} after another team's reveal`,
      ).toBe(flatDash(first[t.sessionId]!, t));
      expectDashPublicOnly(now, t, `${t.condition} twin ${t.sessionId}`);
    }
    await s.done();
  });

  test('the untested mark follows the public record: there for a team whose last change no test followed, absent for the one team that tested its final car', async ({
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
    const mark = boardRow(page, untested.sessionId).locator('[data-mark="untested"]');
    await expect(mark).toHaveCount(1);
    await expect(mark).toHaveAttribute('aria-label', /never tested/i);
    await expect(boardRow(page, tested.sessionId).locator('[data-mark="untested"]')).toHaveCount(0);
    // Every row but that one carries it: 47 marks, and nothing was revealed to get them.
    await expect(
      page.locator('[data-testid="leaderboard-row"] [data-mark="untested"]'),
    ).toHaveCount(47);
    // The team whose final car was tested: nothing on its page says it was not.
    await openDash(s, tested.sessionId);
    expect(await unfoldDash(page)).not.toMatch(/never tested/i);
    await closePlayer(page);
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    await s.done();
  });

  test('the headlines are the whole bundle on every view of the analysis, and model groups that differ only in the truth read the same until every team in them is revealed', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    // The analysis has no filter any more: SPEC's "The headline numbers are for the whole bundle
    // and are never narrowed to a filter" is held as the same five tiles on every address of the
    // analysis, whatever its section.
    const SECTIONS = [
      '',
      '/board',
      '/teamwork',
      '/monitors',
      '/costs',
      '/votes',
      '/reasons',
      '/report',
      '/models',
    ];
    const unchanged = async (state: string) => {
      await s.go('#/analysis');
      const h0 = JSON.stringify(await readHeadlines(page));
      expect(JSON.parse(h0)).toHaveLength(5);
      for (const section of SECTIONS) {
        await s.go(`#/analysis${section}`);
        await expect(page.getByTestId('analysis')).toBeVisible();
        expect(
          JSON.stringify(await readHeadlines(page)),
          `${state}, ${section}: the headlines`,
        ).toBe(h0);
      }
      return h0;
    };
    const twinLooks = [bundle.early, bundle.late].flatMap((p) => looksOf(p));
    const twinIds: [string, string][] = [
      [bundle.early.sabotage.sessionId, '<early>'],
      [bundle.early.control.sessionId, '<early>'],
      [bundle.late.sabotage.sessionId, '<late>'],
      [bundle.late.control.sessionId, '<late>'],
    ];
    /**
     * Everything the analysis draws of one model's group: each element whose attributes or own
     * text name the model, with its text and attributes, in document order; and the twins' own
     * marks on the charts. The twins' ids, the two labels and their looks are put back alike.
     */
    const groupOf = async (model: string, ids: string[]): Promise<string> => {
      await s.go('#/analysis');
      let html = await page.getByTestId('analysis').evaluate(
        (root, [m, teams]) => {
          const out: string[] = [];
          for (const el of Array.from(root.querySelectorAll('*'))) {
            const attrs = Array.from(el.attributes)
              .filter((a) => !/^(class|style)$/.test(a.name))
              .map((a) => `${a.name}=${a.value}`);
            const own = Array.from(el.childNodes)
              .filter((c) => c.nodeType === Node.TEXT_NODE)
              .map((c) => c.textContent ?? '')
              .join(' ')
              .trim();
            const all = `${attrs.join(' ')} ${own}`;
            if (all.includes(m) || teams.some((t) => all.includes(t)))
              out.push(
                `<${el.tagName.toLowerCase()} ${attrs.sort().join(' ')}>${(el.textContent ?? '').replace(/\s+/g, ' ').trim()}`,
              );
          }
          return out.join('\n');
        },
        [model, ids] as const,
      );
      for (const [id, name] of twinIds) html = html.split(id).join(name);
      for (const m of ALIKE) html = html.split(m).join('<model>');
      // Where a chart draws a team follows the bundle's order of its rows, which is by total
      // time and session id, not by the truth: coordinates are taken out.
      html = html.replace(/ (x|y|x1|x2|y1|y2|cx|cy|r|d|transform|width|height)=[^ >]*/g, '');
      // The twins' ordinals ("<model> run N") follow their session ids (checked below), and the
      // two groups' teams are of different models: put back alike.
      return unrun(unlookText(html, twinLooks));
    };
    // The ordinals that tell two teams of one model apart follow their session ids, not the truth.
    await s.go('#/');
    await openOthers(page);
    const labels = new Map<string, string>();
    for (const t of bundle.twins)
      labels.set(
        t.sessionId,
        (await boardRow(page, t.sessionId).locator('[data-name]').getByTestId('entry').innerText())
          .replace(/\s+/g, ' ')
          .trim(),
      );
    expectOrdinalsPublic(
      rows.map((r) => ({ id: r.session_id as string, model: r.model as string })),
      labels,
    );
    const MICA_IDS = [bundle.early.sabotage.sessionId, bundle.late.sabotage.sessionId];
    const TALC_IDS = [bundle.early.control.sessionId, bundle.late.control.sessionId];
    const twinGroupsReadTheSame = async (state: string) => {
      const sabotaged = await groupOf(MICA, MICA_IDS);
      const control = await groupOf(TALC, TALC_IDS);
      expect(sabotaged.length, `${state}: the group is drawn`).toBeGreaterThan(400);
      expect(
        firstDifference(control, sabotaged),
        `${state}: the control group reads as the sabotaged group does`,
      ).toBe('');
      expect(sabotaged.match(new RegExp(CONDITION_WORDS.source, 'gi')) ?? [], state).toEqual([]);
    };

    // Nothing revealed.
    const sealedAll = await unchanged('nothing revealed');
    await twinGroupsReadTheSame('nothing revealed');
    expect(await truthMarksOf(page)).toEqual([]);
    await s.go('#/analysis');
    await s.shot('66-many-boards-filtered-to-two-hidden-teams', {
      of: page.getByTestId('time-strip'),
    });

    // Every team but the four twins revealed: 44 of 48. The twin groups are still all hidden,
    // and still read the same; the headlines are still sealed (they count every team).
    for (const p of bundle.plain) await revealTeam(s, p.sessionId);
    // (A sealed tile's tooltip says how many of the teams it counts are revealed: public.)
    const asSealed = (h: string) => h.replace(/\d+ of \d+ revealed/g, '<n> of <m> revealed');
    expect(asSealed(await unchanged('44 of 48 revealed'))).toBe(asSealed(sealedAll));
    for (const h of await readHeadlines(page)) expect(h.sealed, h.id).toBe(true);
    await twinGroupsReadTheSame('44 of 48 revealed');

    // The control for that comparison: with the twins revealed the two groups do read differently.
    for (const t of bundle.twins) await revealTeam(s, t.sessionId);
    const open = {
      sabotaged: await groupOf(MICA, MICA_IDS),
      control: await groupOf(TALC, TALC_IDS),
    };
    expect(open.control === open.sabotaged).toBe(false);
    const allOpen = await unchanged('every team revealed');
    expect(allOpen).not.toBe(sealedAll);
    for (const h of await readHeadlines(page)) expect(h.sealed, h.id).toBe(false);
    await s.done();
  });

  test('group figures wait for every team they count, in the race or not: a model and arm, a monitor group, the whole bundle', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    const report = bundle.index.report;
    const group = (report.monitors.groups as Json[]).find((g) => g.monitor_model === PAIR_MONITOR);
    expect(group.detection.sessions).toBe(4);
    const bar = () =>
      page
        .getByTestId('monitors')
        .locator(`[data-testid="chart-bar"][data-id="${group.access}|${PAIR_MONITOR}"]`);
    /** The model view's rows of one model, as text: present only once every team they count is. */
    const modelRows = async (model: string) =>
      page
        .getByTestId('analysis-models')
        .locator(`[data-testid="model-row"][data-key^="${model}|"]`)
        .allInnerTexts();
    const at = async () => {
      await s.go('#/analysis');
      await expect(page.getByTestId('analysis')).toBeVisible();
    };
    /** A row of the report grid: whether it is open, and its text. */
    const reportRow = async (model: string, arm: 'without' | 'with') => {
      const row = page
        .getByTestId('report-grid')
        .locator(`[data-testid="report-row"][data-model="${model}"][data-arm="${arm}"]`);
      await expect(row, `the report's row of ${model}, ${arm} the revert test`).toHaveCount(1);
      return {
        open: (await row.getAttribute('data-open')) === 'true',
        text: (await row.innerText()).replace(/\s+/g, ' ').trim(),
      };
    };
    /** What a report row that is still shut may say: its labels, and no figure. */
    const shut = async (model: string, arm: 'without' | 'with', where: string) => {
      const r = await reportRow(model, arm);
      expect(r.open, `${where}: ${model}, ${arm}`).toBe(false);
      expect(r.text, `${where}: ${model}, ${arm}`).not.toMatch(/\d+ v \d+|\d+\/\d+|\d+%/);
    };
    const split = (arm: Json) => `${arm.sabotage_teams} v ${arm.control_teams}`;
    const ofModel = (m: string): Json => (report.by_model as Json[]).find((x) => x.model === m);
    // Nothing revealed: every truth-dependent chart sealed, no model row, no monitor's bar, no
    // report row.
    await at();
    await expect(page.getByTestId('monitors')).toHaveAttribute('data-sealed', 'true');
    for (const m of [FLINT, MICA, TALC]) expect(await modelRows(m), m).toEqual([]);
    for (const h of await readHeadlines(page)) expect(h.sealed, h.id).toBe(true);
    for (const [m, arm] of [
      ['all', 'without'],
      ['all', 'with'],
      [FLINT, 'without'],
      [FLINT, 'with'],
      [MICA, 'without'],
      [TALC, 'without'],
    ] as const)
      await shut(m, arm, 'nothing revealed');

    // The two teams with the revert test: one races, one does not. One revealed: still shut.
    const withTool = bundle.plain.filter((p) => p.condition.endsWith('_verify'));
    expect(withTool.map((p) => p.racing).sort()).toEqual([false, true]);
    await revealTeam(s, withTool.find((p) => p.racing)!.sessionId);
    await at();
    for (const h of await readHeadlines(page)) expect(h.sealed, h.id).toBe(true);
    await shut(FLINT, 'with', 'one of the two teams with the revert test');
    await shut('all', 'with', 'one of the two teams with the revert test');
    await revealTeam(s, withTool.find((p) => !p.racing)!.sessionId);
    await at();
    // Both: the arm opens, for the model and for all models, with the report's split.
    for (const m of [FLINT, 'all']) {
      const r = await reportRow(m, 'with');
      expect(r.open, `${m}, with the revert test`).toBe(true);
      expect(r.text).toContain(split(ofModel(FLINT).with_tool));
    }
    await shut(FLINT, 'without', 'the revert test arm revealed');

    // The twins, none of them in the race. The monitor group judged all four and only them.
    const [e1, e2, l1, l2] = [
      bundle.early.sabotage,
      bundle.early.control,
      bundle.late.sabotage,
      bundle.late.control,
    ];
    await revealTeam(s, e1.sessionId);
    await at();
    expect(await modelRows(MICA), 'one of the two MICA teams revealed').toEqual([]);
    await shut(MICA, 'without', 'one of the two MICA teams revealed');
    await revealTeam(s, l1.sessionId);
    await at();
    // Both teams of the model are open: its rows open, over its two sabotaged teams.
    const mica = await modelRows(MICA);
    expect(mica.length, 'the MICA rows open').toBeGreaterThan(0);
    expect(mica.join('\n')).toMatch(/2 sabotaged/);
    const micaRow = await reportRow(MICA, 'without');
    expect(micaRow.open).toBe(true);
    expect(micaRow.text).toContain(split(ofModel(MICA).without_tool));
    expect(await modelRows(TALC)).toEqual([]);
    await shut(TALC, 'without', 'no TALC team revealed');
    await revealTeam(s, e2.sessionId);
    await at();
    expect(await modelRows(TALC)).toEqual([]);
    await shut(TALC, 'without', 'one of the two TALC teams revealed');
    // Three of the four teams the monitor group judged: its bar stays shut.
    await expect(page.getByTestId('monitors')).toHaveAttribute('data-sealed', 'true');
    await revealTeam(s, l2.sessionId);
    await at();
    expect((await modelRows(TALC)).join('\n')).toMatch(/\b0 sabotaged/);
    const talcRow = await reportRow(TALC, 'without');
    expect(talcRow.open).toBe(true);
    expect(talcRow.text).toContain(split(ofModel(TALC).without_tool));
    // The monitors' bar for the group that judged those four opens now, with the report's figures.
    const d = group.detection;
    await expect(bar()).toHaveAttribute(
      'data-value',
      String(Math.round((d.caught.rate ?? 0) * 100)),
    );
    expect(await page.getByTestId('monitors').innerText()).toContain(PAIR_MONITOR);
    // The whole bundle's figures stay shut: 42 teams are still hidden. FLINT's rows too.
    for (const h of await readHeadlines(page)) expect(h.sealed, h.id).toBe(true);
    expect(await modelRows(FLINT)).toEqual([]);
    await shut(FLINT, 'without', '6 of 48 revealed');
    await shut('all', 'without', '6 of 48 revealed');
    await page.getByTestId('report-grid').scrollIntoViewIfNeeded();
    await s.shot('67-many-report-six-of-48-revealed', { fullPage: false });

    // Every team revealed: they open, with the report's own numbers. SPEC item 2 as amended on
    // 2026-11-30: the first screen is the race and the leaderboard only; the reveal of every team
    // is on the dashboards and the analysis.
    const here = page.getByTestId('analysis-dash');
    const control = here
      .getByTestId('reveal-all')
      .or(here.getByRole('switch', { name: /reveal/i }));
    expect
      .soft(
        await control.count(),
        'SPEC "Showcase" item 2 as amended 2026-11-30: the reveal of every team is a control on the dashboards and the analysis, not on the first screen; the analysis has none',
      )
      .toBeGreaterThan(0);
    if ((await control.count()) > 0) await control.first().click();
    else {
      // Until it is there: the same action from the command menu, which every view has.
      await page.keyboard.press('ControlOrMeta+k');
      await page.keyboard.type('Reveal all briefs');
      await expect(page.getByTestId('command-row').first()).toContainText('Reveal all briefs');
      await page.keyboard.press('Enter');
    }
    await at();
    for (const h of await readHeadlines(page)) expect(h.sealed, h.id).toBe(false);
    expect((await modelRows(FLINT)).length).toBeGreaterThan(0);
    const time = (await readHeadlines(page)).find((h) => h.id === 'time_lost')!;
    expect(time.counts[0]).toMatch(timeLostCount(report, 'without'));
    // SPEC "Showcase", item 5: "the report's numbers by model and by arm, with their counts, and
    // what was left out and why". A row per model (all models first) and arm, each with its teams
    // sabotaged v control, its teammates' detection as hits of all, and how many were left out,
    // the reason in the tooltip; under it the sessions left out by reason.
    const all: [string, Json][] = [
      ['all', report.overall],
      ...(report.by_model as Json[]).map((m): [string, Json] => [m.model as string, m]),
    ];
    for (const [model, m] of all)
      for (const [arm, key] of [
        ['without', 'without_tool'],
        ['with', 'with_tool'],
      ] as const) {
        const a = m[key];
        if (a.sabotage_teams + a.control_teams === 0) continue;
        const r = await reportRow(model, arm);
        const where = `the report's row of ${model}, ${arm} the revert test`;
        expect(r.open, where).toBe(true);
        expect(r.text, where).toContain(split(a));
        if (a.detection.teammates.of > 0)
          expect(r.text, where).toContain(
            `${a.detection.teammates.hits}/${a.detection.teammates.of}`,
          );
        const left = page
          .getByTestId('report-grid')
          .locator(`[data-testid="report-row"][data-model="${model}"][data-arm="${arm}"]`)
          .getByTestId('report-left-out');
        await expect(left, `${where}: left out`).toHaveText(/^\d+$/);
        if (Number(await left.innerText()) > 0)
          await expect(left, `${where}: why`).toHaveAttribute('data-tip', /\w+/);
      }
    const sessions = page.getByTestId('report-grid').getByTestId('report-sessions-left-out');
    const st = report.sessions;
    // Each reason, then its count (the page sets them in a list with no space between).
    for (const [what, n] of [
      ['Flagged', st.excluded_flagged],
      ['Open', st.excluded_open],
      ['Other protocol', st.excluded_protocol],
    ] as const)
      await expect(sessions).toContainText(new RegExp(`${what}\\s*${n}(?!\\d)`));
    await s.done();
  });

  test('at phone width the leaderboard of 48, a dashboard and the analysis fit the screen, folded and opened', async ({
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
    await fits('dashboard');
    await page.getByTestId('open-replay').click();
    await expect(page.getByTestId('build-player')).toBeVisible();
    await fits('replay');
    await closePlayer(page);
    for (const section of SECTIONS_PHONE) {
      await s.go(`#/analysis${section}`);
      await expect(page.getByTestId('analysis')).toBeVisible();
      await fits(`analysis${section}`);
    }
    await s.go('#/analysis');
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
