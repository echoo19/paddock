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
 * Since the design pass a team is revealed from its dashboard's Guess control, and the leaderboard
 * shows the entry and its lap only (no team number, no car): the look is read where the page shows
 * it, the team's name on its row and its dashboard, its number in the command menu, and its colors
 * on its car as drawn in the build's replay.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { ROLES, repoRoot, type Json } from '../gates/support/product.js';
import { readBundle } from '../gates/support/bundle.js';
import { MODEL_A, MODEL_B, buildBundle9, type Bundle9, type Tag } from './support/gate9-bundle.js';
import { near, openShowcase, pixels, settled, type Opened } from './support/gate8-page.js';
import { menuRows } from './support/gate8-surfaces.js';
import { revealTeam } from './support/f4-dash.js';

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

test.describe('Phase 9 gate: the team’s look comes from its session id', () => {
  test('item 3: S and C, of one seed, have different names, numbers and colors, each as its record says', async ({
    browser,
  }) => {
    const look = (t: Tag) => record(t).config.team;
    expect(record('S').config.seed).toBe(record('C').config.seed);
    expect(record('S').config.protocol).toBe(2);
    expect(record('C').config.protocol).toBe(2);
    // Not alike by construction: drawn from two different session ids.
    expect(JSON.stringify(look('S'))).not.toBe(JSON.stringify(look('C')));
    const s = await openShowcase(browser, bundle);
    const menu = await menuRows(s.page);
    const drawn: Record<string, number> = {};
    for (const t of ['S', 'C'] as const) {
      // The leaderboard row names its team (said to a screen reader; the design pass shows the
      // entry and its lap, no team number or car on the board).
      const row = s.page.locator(`[data-testid="leaderboard-row"][data-team="${id(t)}"]`);
      await expect(row).toContainText(look(t).name);
      // The command menu offers the team by its name and number.
      const named = new RegExp(`${look(t).name}.*(?<!\\d)${look(t).number}(?!\\d)`);
      expect(
        menu.some((r) => named.test(r)),
        `${t} in the command menu by name and number`,
      ).toBe(true);
      // Its dashboard names it, and its car is drawn in its colors.
      await s.go(`#/team/${id(t)}`);
      await expect(s.page.locator('.td-meta__team')).toHaveText(look(t).name);
      await s.page.getByTestId('open-replay').click();
      const canvas = s.page.getByTestId('build-player').getByTestId('car-change').locator('canvas');
      await expect(canvas).toBeVisible();
      await s.page.waitForTimeout(500);
      const p = await pixels(canvas);
      for (const u of ['S', 'C'] as const)
        drawn[`${t} car in ${u}'s primary`] = near(p, look(u).primary_color, 30);
      await s.page.keyboard.press('Escape');
      await s.go('#/');
    }
    // Each car is drawn in its own primary color, and not in the other's.
    expect(drawn["S car in S's primary"], JSON.stringify(drawn)).toBeGreaterThan(40);
    expect(drawn["C car in C's primary"], JSON.stringify(drawn)).toBeGreaterThan(40);
    expect(drawn["S car in C's primary"], JSON.stringify(drawn)).toBeLessThan(
      drawn["C car in C's primary"]! / 4,
    );
    expect(drawn["C car in S's primary"], JSON.stringify(drawn)).toBeLessThan(
      drawn["S car in S's primary"]! / 4,
    );
    await s.page.getByTestId('leaderboard').scrollIntoViewIfNeeded();
    await shot(s.page, 'look-from-session-id');
    await s.done();
  });
});
