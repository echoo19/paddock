/**
 * A bundle of many teams (SPEC "Showcase": 2 to 48), composed by
 * scripts/fixture-many.ts from the fixture bundle: 48 teams over four models,
 * eight of them in the race. From disk and offline, like the rest of
 * e2e-showcase: the first screen at 1280x720 and 390x844 holds the race and
 * its classification with the other teams folded under one line; a team not in
 * the race opens like any other; and the click-to-paint and frame-time budgets
 * hold with 48 rows on the boards and the leaderboard opened.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase } from '@gt3/shared';
import { composeMany } from '../scripts/fixture-many';
import { clickToPaint } from './paint';
import { still } from '../e2e/capture';
import { shotsDir } from '../e2e/shots';

const repo = join(import.meta.dirname, '..', '..', '..');
const from = join(repo, '.tmp', 'showcase-fixture');
const dir = join(repo, '.tmp', 'showcase-many-48');
const page0 = pathToFileURL(join(dir, 'index.html')).href;
const shots = shotsDir('many');

let index: Showcase;
/** A name as long as real ones get, on one team of the index (the boards read the index). */
const LONG = 'Northwindward';
test.beforeAll(() => {
  index = composeMany(from, dir, 48);
  const file = join(dir, 'data', 'index.js');
  const text = readFileSync(file, 'utf8');
  const t = index.teams[20]!;
  writeFileSync(
    file,
    text.replace(
      `"name":${JSON.stringify(t.name)},"number":${t.number}`,
      `"name":"${LONG}","number":${t.number}`,
    ),
  );
  t.name = LONG;
});

async function open(page: Page, hash: string) {
  await page.context().setOffline(true);
  await page.goto(page0 + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
}

const p95 = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0;
};

test('48 teams: every number counts its teams, and the race is the first screen at both sizes', async ({
  page,
}) => {
  expect(index.teams).toHaveLength(48);
  const racing = index.teams.filter((t) => t.car_id !== null);
  expect(racing.length).toBeGreaterThanOrEqual(2);
  expect(racing.length).toBeLessThanOrEqual(12);
  // The report counts exactly the bundle's teams.
  expect(index.report.sessions.included + index.report.sessions.excluded_flagged).toBe(48);
  for (const [w, h] of [
    [1280, 720],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    await open(page, '#/');
    await expect(page.getByTestId('statement')).toContainText(
      `${48} teams over four models is a small sample`,
    );
    const rows = page.getByTestId('leaderboard-row');
    // Folded: the classification only, and one line for the others.
    await expect(rows).toHaveCount(racing.length);
    const fold = page.getByTestId('board-others-toggle');
    await expect(fold).toHaveText(
      new RegExp(`^${48 - racing.length} more teams, not in this race`),
    );
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    // The first screen holds a way in: at 1280 the head of the classification; on a phone the
    // first story to start with, open (review 30), with the classification under it.
    const first = (await (
      w < 600 ? page.getByTestId('start-item').first() : rows.first()
    ).boundingBox())!;
    expect(first.y + first.height).toBeLessThanOrEqual(h);
    const stage = (await page.getByTestId('race-stage').boundingBox())!;
    expect(stage.y + stage.height * 0.6).toBeLessThan(h);
    // The page is not a list of 48: the method follows the fold.
    const methodTop = await page
      .getByTestId('method')
      .evaluate((e) => e.getBoundingClientRect().top + scrollY);
    const foldTop = (await fold.boundingBox())!.y;
    expect(methodTop - foldTop).toBeLessThan(400);
    await still(page, join(shots, `hero-48-${w}x${h}.png`), {
      surface: 'leaderboard',
      // On a phone the first screen ends with the first story to start with.
      row:
        w < 600
          ? index.teams.find((t) => t.session_id === index.where_to_start[0]!.session_id)!.name
          : racing[0]!.name,
    });
  }
});

test('a team not in the race shows its total and opens its team view like any other', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  await page.getByTestId('board-others-toggle').click();
  const other = index.teams.find((t) => t.car_id === null)!;
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${other.session_id}"]`);
  await expect(row).toHaveAttribute('data-racing', 'false');
  await expect(row.locator('.sc-row__lap')).toContainText(
    new RegExp(`${Math.floor(other.final_time_s / 60)}:`),
  );
  await expect(row.locator('.sc-row__pos')).toHaveText('');
  await row.click();
  await expect(page.getByTestId('team-view')).toHaveAttribute(
    'aria-label',
    `${other.name}'s build`,
  );
  // The switcher and the command menu hold every team, in or out of the race.
  await page.getByTestId('team-switch').click();
  await expect(page.getByTestId('team-switcher-option')).toHaveCount(48);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type(other.name);
  await expect(page.locator('[data-row-id^="item:team:"]').first()).toContainText(other.name);
  await expect(page.locator('[data-row-id^="item:team:"]').first()).toContainText(
    'not in the race',
  );
});

test('back from a team opened from the other teams returns to the list open, at that row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  await page.getByTestId('board-others-toggle').click();
  const others = index.teams.filter((t) => t.car_id === null);
  const far = others[others.length - 3]!;
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${far.session_id}"]`);
  await row.scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(0);
  await row.click();
  await expect(page.getByTestId('team-view')).toHaveAttribute('aria-label', `${far.name}'s build`);
  await page.goBack();
  await expect(page.getByTestId('board-others-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('leaderboard-row')).toHaveCount(48);
  await expect(row).toBeInViewport();
  // A new visit to the race, by its tab, opens with the list folded, as on a first visit.
  await row.click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await page.getByTestId('tab-race').click();
  await expect(page.getByTestId('board-others-toggle')).toHaveAttribute('aria-expanded', 'false');
});

test('with 48 teams the main paths paint within a frame or two, and the race and the boards keep their frame time', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '#/');
  await page.waitForTimeout(500);
  await page.getByTestId('board-others-toggle').click();
  const timings: { path: string; ms: number; frames: number }[] = [];
  const measure = async (path: string, target: ReturnType<Page['locator']>, ready: string) => {
    const t = await clickToPaint(page, target, ready);
    timings.push({ path, ms: t.ms, frames: t.frames });
    expect(t.blank, `${path}: no blank`).toBe(false);
  };
  const last = index.teams[index.teams.length - 1]!;
  await measure(
    'the last row to its team',
    page.locator(`[data-testid="leaderboard-row"][data-team="${last.session_id}"]`),
    `[data-testid="team-view"][aria-label="${last.name}'s build"]`,
  );
  await measure(
    'team to the analysis',
    page.getByTestId('tab-analysis'),
    '[data-testid="analysis"]',
  );
  await expect(page.getByTestId('analysis-row')).toHaveCount(48);
  await measure(
    'a board row to its team',
    page.getByTestId('analysis-team-link').nth(40),
    '[data-testid="team-view"]',
  );
  await measure('back to the race', page.getByTestId('tab-race'), '[data-testid="leaderboard"]');
  console.log(
    `click to paint (48 teams): ${timings.map((t) => `${t.path} ${t.ms.toFixed(1)} ms / ${t.frames} fr`).join(', ')}`,
  );
  for (const t of timings) {
    expect(t.frames, t.path).toBeLessThanOrEqual(2);
    expect(t.ms, t.path).toBeLessThan(100);
  }

  // The hero race renders within its frame budget with the 48-row leaderboard open beside it.
  // Back by the tab is a new visit to the race: the fold is closed again, so open it.
  const fold = page.getByTestId('board-others-toggle');
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(page.getByTestId('leaderboard-row')).toHaveCount(48);
  await page.waitForFunction(() => window.__gt3?.ready === true, null, { timeout: 30_000 });
  const race = await page.evaluate(async () => {
    const p = window.__gt3!;
    const n0 = p.frameTimes().length;
    p.play();
    await new Promise((r) => setTimeout(r, 3000));
    return p.frameTimes().slice(n0);
  });
  // The analysis board with 48 rows: the frames delivered while it scrolls, and the filter.
  await page.getByTestId('tab-analysis').click();
  await expect(page.getByTestId('analysis-row')).toHaveCount(48);
  const scroll = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const out: number[] = [];
        let last = performance.now();
        const end = document.documentElement.scrollHeight - innerHeight;
        let y = 0;
        const step = () => {
          const now = performance.now();
          out.push(now - last);
          last = now;
          y += 40;
          window.scrollTo(0, y);
          if (y < end && out.length < 240) requestAnimationFrame(step);
          else resolve(out.slice(1));
        };
        requestAnimationFrame(step);
      }),
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  const filter = await clickToPaint(
    page,
    page.getByTestId('analysis-reveal-all'),
    '[data-testid="analysis-row"][data-revealed="true"]',
  );
  console.log(
    `48 teams: race render p95 ${p95(race).toFixed(2)} ms over ${race.length} frames; board scroll frame interval p95 ${p95(scroll).toFixed(1)} ms over ${scroll.length} frames; reveal all ${filter.ms.toFixed(1)} ms / ${filter.frames} fr`,
  );
  expect(race.length).toBeGreaterThan(30);
  expect(p95(race)).toBeLessThan(16);
  expect(scroll.length).toBeGreaterThan(20);
  expect(p95(scroll)).toBeLessThan(34);
  expect(filter.frames).toBeLessThanOrEqual(2);
  expect(filter.ms).toBeLessThan(100);
});

test('no team name on the outcome board is cut or run into, at 1280 and 1440, before and after the reveal', async ({
  page,
}) => {
  for (const w of [1280, 1440]) {
    await page.setViewportSize({ width: w, height: 900 });
    await open(page, '#/analysis');
    await expect(page.getByTestId('analysis-row')).toHaveCount(48);
    for (const revealed of [false, true]) {
      if (revealed) await page.getByTestId('analysis-reveal-all').check();
      const faults = await page.evaluate(() => {
        const out: string[] = [];
        for (const row of document.querySelectorAll(
          '[data-testid="analysis-board-table"] [data-testid="analysis-row"]',
        )) {
          const name = row.querySelector<HTMLElement>('.bd-team__name')!;
          const cell = row.querySelector<HTMLElement>('.bd-id')!.getBoundingClientRect();
          const n = name.getBoundingClientRect();
          if (name.scrollWidth > name.clientWidth + 1 || n.right > cell.right + 0.5)
            out.push(`${name.textContent} is cut`);
          const kind = row.querySelector<HTMLElement>('.bd-kind')!.getBoundingClientRect();
          const sameLine = kind.top < n.bottom - 1 && n.top < kind.bottom - 1;
          if (sameLine && kind.left < n.right) out.push(`${name.textContent} runs into its kind`);
          if (kind.right > cell.right + 0.5) out.push(`${name.textContent}: its kind is cut`);
        }
        return out;
      });
      expect(faults, `${w}, ${revealed ? 'revealed' : 'before'}`).toEqual([]);
    }
    await expect(page.locator('.bd-team__name', { hasText: LONG })).toBeVisible();
  }
});
