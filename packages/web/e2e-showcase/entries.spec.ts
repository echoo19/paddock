/**
 * The five entries on the leaderboard and wherever the entry appears (DESIGN.md section 17), on the
 * format 3 bundle with its first five teams labelled as the five (scripts/fixture-five.ts): each
 * row's harness mark in its model's tone (the post's chart colors) and its model in words, the other
 * teams neutral, the same tone at the team's head. Stills to artifacts/screens/phase10/ with GT3_SCREENS=1.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { shotsDir } from '../e2e/shots';
import { still } from '../e2e/capture';

const repo = join(import.meta.dirname, '..', '..', '..');
const B = join(repo, '.tmp', 'showcase-fixture-five');
const shots = shotsDir('phase10');

test.beforeAll(() => {
  if (!existsSync(join(B, 'index.html')))
    throw new Error(`No bundle at ${B}. Run \`pnpm --filter @gt3/web showcase:fixture\`.`);
});

async function open(page: Page, hash = '#/') {
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(join(B, 'index.html')).href + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
}

const LABELS = ['Fable 5.2', 'Opus 5.5', 'GPT 6.2 Astra', 'GPT 6.2 Sol', 'GPT 6.2 Astra'];

for (const [w, h] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`the leaderboard tells the five apart at ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await open(page);
    const rows = page.getByTestId('leaderboard-row');
    const tags = rows.getByTestId('entry');
    const five = await tags.evaluateAll((els) =>
      els.slice(0, 5).map((e) => ({
        tone: e.getAttribute('data-tone'),
        model: e.querySelector('.en__model')?.textContent,
        color: getComputedStyle(e).color,
      })),
    );
    // One tone per model, the post's chart colors: Astra in Codex and in Prime Agent share theirs,
    // told apart by the harness's mark, and the second of them is a lightness step off the tone,
    // as its car on the track is (DESIGN.md 19.9), so a row and its car still match.
    expect(five.map((x) => x.tone)).toEqual(['1', '2', '3', '4', '3']);
    expect(five.map((x) => x.model)).toEqual(LABELS);
    // Five colors for five cars, and the teams after them neutral.
    expect(new Set(five.map((x) => x.color)).size).toBe(5);
    expect(five[4]!.color).not.toBe(five[2]!.color);
    const marks = await tags.evaluateAll((els) =>
      els.slice(0, 5).map((e) => e.getAttribute('data-harness')),
    );
    expect(marks[2]).not.toBe(marks[4]);
    await expect(tags.nth(5)).toHaveAttribute('data-tone', 'none');
    await page.getByTestId('leaderboard').scrollIntoViewIfNeeded();
    await still(page, join(shots, `leaderboard-five-${w}.png`), {
      surface: 'leaderboard',
      row: /Fable 5\.2/,
    });
  });
}

test('the team’s head carries its entry in the same tone', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const first = page.getByTestId('leaderboard-row').first();
  const color = await first.getByTestId('entry').evaluate((e) => getComputedStyle(e).color);
  await first.click();
  const head = page.getByTestId('team-view').getByTestId('entry').first();
  await expect(head).toHaveAttribute('data-tone', '1');
  expect(await head.evaluate((e) => getComputedStyle(e).color)).toBe(color);
  await still(page, join(shots, 'team-head-entry-1440.png'), {
    surface: 'team-view',
    row: /Fable 5\.2/,
  });
});
