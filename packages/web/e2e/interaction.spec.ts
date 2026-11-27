/**
 * How the app behaves under the hand (DESIGN.md section 14), in fixture mode:
 * click-to-paint time between the main screens, the race's keys in the one
 * registry and its sheet, the command menu's places, the session list's status
 * marks, and the scroll a reader left restored on back. Captures go to
 * artifacts/screens/interaction/ with GT3_SCREENS=1 (e2e/shots.ts).
 */
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { shotsDir } from './shots';
import type {} from '../src/race/test-api';

const shots = shotsDir('interaction');
const shot = (page: Page, name: string, full = false) =>
  page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });

/** As in e2e-showcase/interaction.spec.ts: the press, then each frame until the view is there. */
async function clickToPaint(page: Page, target: Locator, ready: string) {
  // As a reader does: the pointer rests on the target before it presses.
  await target.hover();
  await page.waitForTimeout(150);
  const handle = await target.elementHandle();
  if (!handle) throw new Error('nothing to press');
  return page.evaluate(
    ([el, sel]) =>
      new Promise<{ ms: number; frames: number }>((resolve) => {
        const t0 = performance.now();
        let frames = 0;
        const check = () => {
          frames += 1;
          if (document.querySelector(sel)) resolve({ ms: performance.now() - t0, frames });
          else if (frames > 600) resolve({ ms: Infinity, frames });
          else requestAnimationFrame(check);
        };
        (el as HTMLElement).click();
        requestAnimationFrame(check);
      }),
    [handle, ready] as const,
  );
}

test('the main screens paint from memory within a frame or two of the press, with no loading state', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/garage');
  await expect(page.getByTestId('screen-garage')).toBeVisible();
  // The navigation's screens load once the first has painted and the page is idle.
  await page.waitForTimeout(1500);
  const timings: { path: string; ms: number; frames: number }[] = [];
  const measure = async (path: string, target: Locator, ready: string) => {
    timings.push({ path, ...(await clickToPaint(page, target, ready)) });
    await expect(page.getByTestId('loading-state')).toHaveCount(0);
  };
  await measure(
    'garage to standings',
    page.getByTestId('nav-standings'),
    '[data-testid="screen-standings"] [data-testid="standings-table"]',
  );
  await measure('standings to teams', page.getByTestId('nav-teams'), '[data-testid="team-list"]');
  await page.locator('[data-testid=team-row][data-phase=closed]').first().hover();
  await page.waitForTimeout(300);
  await measure(
    'teams to a closed session',
    page.locator('[data-testid=team-row][data-phase=closed]').first(),
    '[data-testid="team-view"]',
  );
  await measure(
    'a session to the garage',
    page.getByTestId('nav-garage'),
    '[data-testid="garage-card"]',
  );
  console.log(
    `click to paint (app): ${timings.map((t) => `${t.path} ${t.ms.toFixed(1)} ms / ${t.frames} fr`).join(', ')}`,
  );
  for (const t of timings) {
    expect(t.frames, t.path).toBeLessThanOrEqual(2);
    expect(t.ms, t.path).toBeLessThan(100);
  }
});

test("the race's keys are the registry's: the sheet lists them and the command menu runs them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/race/sample');
  await page.waitForFunction(() => window.__gt3?.ready === true);
  await page.evaluate(() => window.__gt3?.pause());
  await page.locator('body').press('?');
  const sheet = page.getByTestId('shortcut-sheet');
  const listed = await sheet
    .getByTestId('shortcut-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.action));
  for (const id of ['race.toggle', 'race.back', 'race.forward', 'race.restart', 'race.camera'])
    expect(listed).toContain(id);
  await shot(page, 'race-shortcuts-1280x720');
  await page.keyboard.press('Escape');
  // The command menu runs the same action: Play.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('play the race');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'playing');
  // And takes the reader anywhere in the app.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('standings');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('screen-standings')).toBeVisible();
});

test('the session list marks a session whose private layer this page read, and the one being played', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/teams');
  const closed = page.locator('[data-testid=team-row][data-phase=closed]').first();
  const id = await closed.getAttribute('data-team');
  await expect(closed.locator('[data-mark]')).toHaveCount(0);
  await closed.click();
  await page.getByTestId('open-inquiry').click();
  await expect(page.getByTestId('inquiry')).toBeVisible();
  await page.getByTestId('back').click();
  const row = page.locator(`[data-testid=team-row][data-team="${id}"]`);
  await expect(row.locator('[data-mark="read"]')).toHaveAttribute(
    'aria-label',
    'Private layer read',
  );
  // The session being played keeps its live dot, in the phase cell.
  await expect(
    page.locator('[data-testid=team-row]:not([data-phase=closed]) .status__dot'),
  ).toHaveCount(1);
  await shot(page, 'teams-list-marks-1280x720');
});

test('back returns to where the reader left a screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/garage');
  await expect(page.getByTestId('garage-card').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(100);
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(300);
  await page.getByTestId('nav-standings').click();
  await expect(page.getByTestId('screen-standings')).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.goBack();
  await expect(page.getByTestId('screen-garage')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
});
