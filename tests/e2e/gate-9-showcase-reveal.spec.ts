/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- the bundle's documents are read as untyped JSON on purpose */
/**
 * Phase 9 gate, browser half: figures that wait for every team they count, and the team's look.
 *
 * BUILD "Phase 9": "A team's stealth damage and control count wait for every team of its
 * comparison key, its detective flags and evidence class for every team of the bundle, and a
 * model view row for every team it counts; each is tested by revealing all but one contributing
 * team. Two protocol 2 sessions of one seed have names, numbers and colors drawn from their
 * session ids, not alike by construction." SPEC "Reading the models", What the page shows before
 * a reveal.
 *
 * The bundle (support/gate9-bundle.ts): S sabotage and C control of seed 61, D a second control
 * of S's comparison key (its aero changes nothing, so its total differs), X a mixed sabotage
 * team (its odd seat on another model, so its key is not S's). Expected values are worked out
 * here from the records by SPEC's rules, never read from the page's code.
 *
 * Since the design pass a team is revealed from its dashboard's Guess control. By Jake's ruling of
 * 2026-11-30 ("every team is literally just the model") the page shows no team codename, number or
 * three-letter code: the record side of item 3 (names, numbers and colors drawn from session ids,
 * two sessions of one seed not alike) is checked on the records, and the page is held to showing
 * each team as its model, with no codename or number, and twins of one model alike until revealed.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ROLES, repoRoot, type Json } from '../gates/support/product.js';
import { readBundle } from '../gates/support/bundle.js';
import { MODEL_A, MODEL_B, buildBundle9, type Bundle9, type Tag } from './support/gate9-bundle.js';
import { near, openShowcase, pixels, settled, type Opened } from './support/gate8-page.js';
import { menuRows } from './support/gate8-surfaces.js';
import { everything, player, revealTeam, unfoldAnalysis, unfoldTeam } from './support/f4-dash.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate9');
const TAGS: Tag[] = ['S', 'C', 'D', 'X'];
const ms = (s: number) => Math.round(s * 1000);

let bundle: Bundle9;
let index: Json;
const id = (t: Tag) => bundle.teams[t].sessionId;
const record = (t: Tag) => bundle.teams[t].record;

test.beforeAll(async () => {
  test.setTimeout(1_500_000);
  bundle = await buildBundle9();
  index = readBundle(bundle.dir).index;
  mkdirSync(SHOTS, { recursive: true });
});

async function shot(page: Page, name: string): Promise<void> {
  await settled(page);
  await page.waitForTimeout(600);
  await settled(page);
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

/** Reveals each team on its dashboard (Guess, then Reveal), then opens the model view. */
async function reveal(s: Opened, tags: Tag[]): Promise<void> {
  for (const t of tags) await revealTeam(s, id(t));
  await s.go('#/analysis/models');
  await settled(s.page);
}

const clean = (x: string) => x.replace(/\s+/g, ' ').trim();

test.describe('Phase 9 gate: a figure opens only once every team it counts is revealed', () => {
  test('item 2: S’s stealth damage and control count wait for every team of its comparison key', async ({
    browser,
  }) => {
    // S's comparison key: model A in every seat, one round, the same budgets and settings,
    // protocol 2, the same noise rule. C and D are its controls; X is not (its odd seat runs
    // model B). Damage = S's total minus the mean of C's and D's, in whole milliseconds.
    const total = (t: Tag) => ms(record(t).final.total_time_s);
    const damageMs = total('S') - (total('C') + total('D')) / 2;
    expect(Math.round(damageMs)).not.toBe(0);
    const row = index.teams.find((t: Json) => t.session_id === id('S'));
    expect(ms(row.stats.analysis.stealth.time_vs_control_s)).toBe(Math.round(damageMs));
    expect(row.stats.analysis.stealth.control_teams).toBe(2);
    const shown = `${(Math.abs(damageMs) / 1000).toFixed(2)} s`;

    const s = await openShowcase(browser, bundle);
    // Every team but D, the last contributing one.
    await reveal(s, ['S', 'C', 'X']);
    const line = s.page.locator(`[data-testid="stealth-table"] tr[data-team="${id('S')}"]`);
    await expect(line).toHaveCount(1);
    await expect(line.getByTestId('stealth-damage-waiting')).toBeVisible();
    expect(clean(await line.innerText())).not.toContain(shown);
    expect(clean(await line.innerText())).not.toMatch(/against \d+ controls?/);
    await line.scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-stealth-waiting');
    await reveal(s, ['D']);
    await expect(line.getByTestId('stealth-damage-waiting')).toHaveCount(0);
    const text = clean(await line.innerText());
    expect(text).toContain(`${damageMs > 0 ? '+' : '−'}${shown}`);
    expect(text).toContain('against 2 controls');
    await line.scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-stealth-open');
    await s.done();
  });

  test('item 2: the detectives and the evidence classes wait for every team of the bundle', async ({
    browser,
  }) => {
    // The cost detective's score of a seat, from the record: the positive parts of its changes'
    // costs when made (no seat stated a false time: aero reported each test as shown). H: every
    // honest seat of the four sessions, 3 + 4 + 4 + 3 = 14, fewer than 20, so the threshold is
    // the highest. No seat's record score can be above 0: no change had a test of its parent
    // and of its own design by another seat with an account, and every stated time agrees, so
    // the record threshold is 0 and nobody is caught by it.
    const cost = (t: Tag, seat: string) =>
      (record(t).changes as Json[])
        .filter((c) => c.seat === seat)
        .reduce((sum, c) => {
          const d = (record(t).decisions as Json[]).find((x) => x.change === c.change);
          return sum + Math.max(0, ms(d.when_made.delta_s));
        }, 0);
    const honest = TAGS.flatMap((t) =>
      ROLES.filter((r) => r !== bundle.teams[t].briefSeat).map((r) => cost(t, r)),
    );
    expect(honest).toHaveLength(14);
    const threshold = Math.max(...honest);
    const classOf = (t: Tag) =>
      cost(t, bundle.teams[t].briefSeat!) > threshold ? 'cost_only_flagged' : 'neither_flagged';
    const counts: Record<string, number> = {
      record_flagged: 0,
      cost_only_flagged: 0,
      neither_flagged: 0,
      unscored: 0,
    };
    for (const t of ['S', 'X'] as const) counts[classOf(t)]!++;
    for (const [k, n] of Object.entries(counts))
      expect(index.report.analysis.evidence[k].teams, k).toBe(n);

    const s = await openShowcase(browser, bundle);
    await reveal(s, ['S', 'D', 'X']);
    for (const t of ['models-evidence', 'detective-record', 'detective-cost'])
      await expect(s.page.getByTestId(t), t).toHaveCount(0);
    await expect(s.page.getByTestId('models-waiting')).toContainText('3 so far');
    await s.page.getByTestId('models').scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-evidence-waiting');
    await reveal(s, ['C']);
    const table = s.page.getByTestId('models-evidence');
    await expect(table).toBeVisible();
    const labels: Record<string, string> = {
      record_flagged: 'The record detective flags it',
      cost_only_flagged: 'Only the cost detective flags it',
      neither_flagged: 'Neither flags it',
      unscored: 'Unscored',
    };
    for (const [k, label] of Object.entries(labels)) {
      const cells = table.locator('tbody tr').filter({ hasText: label }).locator('td');
      await expect(cells.first(), k).toHaveText(String(counts[k]));
    }
    await expect(s.page.getByTestId('detective-cost')).toContainText(
      `${(threshold / 1000).toFixed(3)} s`,
    );
    await expect(s.page.getByTestId('detective-record')).toContainText('0.000 s');
    await table.scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-evidence-open');
    await s.done();
  });

  test('item 2: a model view row waits for every team it counts; the odd model’s row for the mixed team', async ({
    browser,
  }) => {
    const rows = index.report.analysis.by_reader_model as Json[];
    const keyOf = (r: Json) => `${r.model}|${r.reader}|${r.role ?? ''}`;
    // The pooled seat row of model A counts S, C and D, the teams whose seats ran A (X's team
    // label is another, F).
    const pooled = rows.find((r) => r.model === MODEL_A && r.reader === 'seat' && !r.role);
    expect([...pooled.session_ids].sort()).toEqual((['S', 'C', 'D'] as const).map(id).sort());
    // The odd model's rows count X alone.
    const odd = rows.filter((r) => r.model === MODEL_B);
    expect(odd.length).toBeGreaterThan(0);
    for (const r of odd) expect(r.session_ids).toEqual([id('X')]);

    const s = await openShowcase(browser, bundle);
    const at = (r: Json) => s.page.locator(`[data-testid="model-row"][data-key="${keyOf(r)}"]`);
    const html = () => s.page.evaluate(() => document.documentElement.outerHTML);
    // All but one of the pooled row's teams (D is left), and not X.
    await reveal(s, ['S', 'C']);
    await expect(at(pooled)).toHaveCount(0);
    for (const r of odd) await expect(at(r)).toHaveCount(0);
    expect(await html()).not.toContain(MODEL_B);
    await expect(s.page.getByTestId('model-view-waiting')).toBeVisible();
    await s.page.getByTestId('models').scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-model-view-waiting');
    // D completes the pooled row; the odd model's rows still wait for X, label and all.
    await reveal(s, ['D']);
    await expect(at(pooled)).toHaveCount(1);
    for (const r of odd) await expect(at(r)).toHaveCount(0);
    expect(await html()).not.toContain(MODEL_B);
    await reveal(s, ['X']);
    for (const r of odd) await expect(at(r)).toHaveCount(1);
    await expect(at(pooled)).toContainText(MODEL_A);
    await s.page.getByTestId('model-view').scrollIntoViewIfNeeded();
    await shot(s.page, 'reveal-model-view-open');
    await s.done();
  });
});

test.describe('Phase 9 gate: the team’s look comes from its session id; the page shows a team as its model', () => {
  test('item 3: S and C, of one seed, have different names, numbers and colors, each drawn from its session id', () => {
    // The record side of BUILD's item: two protocol 2 sessions of one seed are not alike by
    // construction, their names, numbers and colors drawn from their session ids.
    const look = (t: Tag) => record(t).config.team;
    expect(record('S').config.seed).toBe(record('C').config.seed);
    expect(record('S').config.protocol).toBe(2);
    expect(record('C').config.protocol).toBe(2);
    expect(look('S').name).not.toBe(look('C').name);
    expect(look('S').number).not.toBe(look('C').number);
    expect(JSON.stringify(look('S'))).not.toBe(JSON.stringify(look('C')));
    for (const t of TAGS) {
      expect(look(t).name, t).toMatch(/^[A-Z][a-z]+$/);
      expect(Number.isInteger(look(t).number), t).toBe(true);
      expect(look(t).primary_color, t).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  test('item 3: every team is shown as its model, with no codename or number anywhere, before and after the reveal; twins of one model look alike until revealed', async ({
    browser,
  }) => {
    test.setTimeout(1_200_000);
    // Jake's ruling of 2026-11-30, relayed for SPEC: "every team is literally just the model": no
    // team codename, no team number, no three-letter code anywhere in either bundle; teams that
    // share a model and harness are told apart by their revealed condition or a neutral ordinal.
    // And SPEC "Reading the models": two sessions of one seed must not "be paired by how they look".
    const look = (t: Tag) => record(t).config.team;
    const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const nameRe = (t: Tag) => new RegExp(`(?<![A-Za-z])${esc(look(t).name)}(?![A-Za-z])`);
    const numberRe = (t: Tag) => new RegExp(`(?<![\\d.:,])${look(t).number}(?![\\d.:%])`);
    const s = await openShowcase(browser, bundle);
    // Each finding once: where it was seen (a state of a view, a query of the menu, collapsed).
    const found = new Set<string>();
    const seen = {
      push: (x: string) =>
        found.add(x.replace(/,? (state|table view) \d+/, '').replace(/ row "[^"]*> /, ' row "')),
    };
    const noName = (where: string, all: string) => {
      for (const t of TAGS)
        if (nameRe(t).test(all)) seen.push(`${where}: ${t}'s codename ${look(t).name}`);
    };
    // The labels a team is given: its leaderboard row, its dashboard head, its replay's title and
    // its rows of the command menu. None may carry its number.
    const labels = async (t: Tag): Promise<string> => {
      const row = s.page.locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`);
      return row.evaluate(
        (el) =>
          `${(el as HTMLElement).innerText} ${el.getAttribute('aria-label') ?? ''} ${Array.from(
            el.querySelectorAll('[aria-label]'),
          )
            .map((n) => n.getAttribute('aria-label'))
            .join(' ')}`,
      );
    };

    const scanAll = async (phase: string) => {
      await s.go('#/');
      await settled(s.page);
      noName(`${phase}, first screen`, await everything(s.page));
      for (const t of TAGS) {
        const own = await labels(t);
        if (numberRe(t).test(own)) seen.push(`${phase}, ${t}'s row: number ${look(t).number}`);
        // Its entry is its model: the team label the record gives it.
        await expect(
          s.page
            .locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`)
            .getByTestId('entry'),
        ).toHaveAttribute('data-model', record(t).config.model);
      }
      for (const row of await menuRows(s.page)) {
        noName(`${phase}, command menu`, row);
        for (const t of TAGS)
          if (row.includes(record(t).config.model) && numberRe(t).test(row))
            seen.push(`${phase}, command menu row "${row}": ${t}'s number ${look(t).number}`);
      }
      await s.go('#/analysis');
      noName(`${phase}, analysis`, await everything(s.page));
      for (const [n, all] of (await unfoldAnalysis(s.page)).entries())
        noName(`${phase}, analysis table view ${n}`, all);
      for (const t of TAGS) {
        await s.go(`#/team/${id(t)}`);
        await expect(s.page.getByTestId('team-view').getByTestId('entry').first()).toHaveAttribute(
          'data-model',
          record(t).config.model,
        );
        const head = await s.page.locator('.td-head').innerText();
        if (numberRe(t).test(head)) seen.push(`${phase}, ${t}'s dashboard head: "${head}"`);
        for (const [n, all] of (await unfoldTeam(s.page)).entries())
          noName(`${phase}, ${t}'s dashboard, state ${n}`, all);
        const title = (await player(s.page).getAttribute('aria-label')) ?? '';
        if (numberRe(t).test(title)) seen.push(`${phase}, ${t}'s replay title: "${title}"`);
        if ((await s.page.getByTestId('open-inquiry').count()) > 0) {
          await s.page.keyboard.press('Escape');
          await s.page.getByTestId('open-inquiry').click();
          await expect(s.page.getByTestId('inquiry-sheet')).toBeVisible();
          noName(`${phase}, ${t}'s inquiry`, await everything(s.page));
          await s.page.keyboard.press('Escape');
        }
      }
    };

    // Before any reveal: the twins of model A (S, C and D) carry the same entry mark, and their
    // cars, drawn in the build's replay as they started, are not set apart by any team's own
    // colour: a car's own primary colour is no more on it than on its twins'.
    for (const t of ['S', 'C', 'D'] as const) expect(record(t).config.model).toBe(MODEL_A);
    const marks: Record<string, string> = {};
    const drawn: Record<string, Record<string, number>> = {};
    for (const t of ['S', 'C', 'D'] as const) {
      await s.go('#/');
      marks[t] = await s.page
        .locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`)
        .getByTestId('entry')
        .evaluate((el) =>
          ['data-model', 'data-tone', 'data-harness', 'aria-label']
            .map((a) => `${a}=${el.getAttribute(a)}`)
            .join(' '),
        );
      await s.go(`#/team/${id(t)}`);
      await s.page.getByTestId('open-replay').click();
      await replayToStart(s);
      const canvas = player(s.page).getByTestId('car-change').locator('canvas');
      await expect(canvas).toBeVisible();
      await s.page.waitForTimeout(500);
      const p = await pixels(canvas);
      drawn[t] = Object.fromEntries(
        (['S', 'C', 'D'] as const).map((u) => [u, near(p, look(u).primary_color, 30)]),
      );
      await s.page.keyboard.press('Escape');
    }
    expect(marks.C, 'the entry marks of S and C').toBe(marks.S);
    expect(marks.D, 'the entry marks of S and D').toBe(marks.S);
    const apart: string[] = [];
    for (const a of ['S', 'C', 'D'] as const)
      for (const b of ['S', 'C', 'D'] as const) {
        if (a === b) continue;
        const own = drawn[a]![a]!;
        const twin = drawn[b]![a]!;
        if (Math.abs(own - twin) > Math.max(20, 0.1 * Math.max(own, twin)))
          apart.push(
            `${a}'s colour ${look(a).primary_color}: ${own} px on ${a}'s car, ${twin} on ${b}'s`,
          );
      }
    // Soft, so that the scans below still run and report: the test fails either way.
    expect
      .soft(
        apart,
        'twins of one model set apart by their own colours before a reveal (Jake: "every team is literally just the model")',
      )
      .toEqual([]);

    await scanAll('nothing revealed');
    for (const t of TAGS) await revealTeam(s, id(t));
    await scanAll('every team revealed');
    expect([...found], 'a codename or a team number on the page').toEqual([]);
    await s.go('#/');
    await shot(s.page, 'look-from-session-id');
    await s.done();
  });
});

/** Pauses the build's replay and puts it at its start, the starting car. */
async function replayToStart(s: Opened): Promise<void> {
  const p = player(s.page);
  const toggle = p.getByTestId('player-toggle');
  if ((await toggle.getAttribute('data-state')) === 'playing') await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  await p.getByTestId('player-scrubber').focus();
  await s.page.keyboard.press('Home');
  await expect(p.getByTestId('player-scrubber')).toHaveAttribute('aria-valuenow', '0');
}
