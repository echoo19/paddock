// Helpers for the showcase's team dashboard: the replay popup (`build-player`) with its agent
// picker, the Guess popover, and the player's tabs on a short or narrow screen.
import { expect, type Locator, type Page } from '@playwright/test';
import type { Opened } from './gate8-page.js';

export const player = (page: Page): Locator => page.getByTestId('build-player');

/** The serialized DOM, the accessibility tree, the title and the address. */
export async function everything(page: Page): Promise<string> {
  const aria = await page.locator('body').ariaSnapshot();
  const dom = await page.evaluate(
    () => `${document.documentElement.outerHTML}\n${document.title}\n${window.location.href}`,
  );
  return `${dom}\n${aria}`;
}

/** Reveals one team without guessing (Guess, then Reveal) and closes the inquiry. */
export async function revealTeam(s: Opened, id: string): Promise<void> {
  const page = s.page;
  await s.go(`#/team/${id}`);
  await expect(page.getByTestId('team-dash')).toBeVisible();
  if ((await page.getByTestId('open-inquiry').count()) > 0) return;
  await page.getByTestId('guess-open').click();
  const pop = page.getByTestId('guess-popover');
  await expect(pop).toBeVisible();
  await pop.getByTestId('reveal-team').click();
  await expect(page.getByTestId('open-inquiry')).toBeVisible();
  const sheet = page.getByTestId('inquiry-sheet');
  if ((await sheet.count()) > 0) {
    await sheet.getByTestId('player-close').click();
    await expect(sheet).toHaveCount(0);
  }
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
}

export async function follow(page: Page, key: string): Promise<Locator> {
  if ((await player(page).count()) === 0) await page.getByTestId('open-replay').click();
  const p = player(page);
  await expect(p).toBeVisible();
  const strip = p.getByTestId('agent-strip');
  if ((await strip.inputValue()) !== key) await strip.selectOption(key);
  await expect(p.locator(`[data-agent-open="${key}"]`)).toHaveCount(1);
  return p;
}

export async function agentView(page: Page, view: 'steps' | 'record'): Promise<void> {
  const b = player(page).getByTestId(`agent-view-${view}`);
  await b.click();
  await expect(b).toHaveAttribute('aria-pressed', 'true');
}

export async function replayToEnd(page: Page): Promise<void> {
  const p = player(page);
  const toggle = p.getByTestId('player-toggle');
  if ((await toggle.getAttribute('data-state')) === 'playing') await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  const slider = p.getByTestId('player-scrubber');
  await slider.focus();
  await page.keyboard.press('End');
  await expect(slider).toHaveAttribute(
    'aria-valuenow',
    (await slider.getAttribute('aria-valuemax')) ?? '',
  );
}

// Every state of one team's page, without guessing or revealing, each read whole: the dashboard,
// the guess popover, and the replay at its end following every agent in each view.
export async function unfoldTeam(page: Page): Promise<string[]> {
  const out: string[] = [await everything(page)];
  const guess = page.getByTestId('guess-open');
  if ((await player(page).count()) === 0 && (await guess.count()) > 0) {
    if ((await guess.getAttribute('aria-expanded')) !== 'true') await guess.click();
    await expect(page.getByTestId('guess-popover')).toBeVisible();
    out.push(await everything(page));
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('guess-popover')).toHaveCount(0);
  }
  if ((await player(page).count()) === 0) await page.getByTestId('open-replay').click();
  await expect(player(page)).toBeVisible();
  await replayToEnd(page);
  out.push(await everything(page));
  const filter = player(page).getByTestId('radio-filter').locator('button');
  for (let i = 0, n = await filter.count(); i < n; i++) {
    await filter.nth(i).click();
    await expect(filter.nth(i)).toHaveAttribute('aria-pressed', 'true');
    out.push(await everything(page));
  }
  if ((await filter.count()) > 0) await filter.first().click();
  const strip = player(page).getByTestId('agent-strip');
  const keys = await strip
    .locator('option')
    .evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  for (const k of keys) {
    await follow(page, k);
    out.push(await everything(page));
    for (const v of ['record', 'steps'] as const) {
      if ((await player(page).getByTestId(`agent-view-${v}`).count()) === 0) continue;
      await agentView(page, v);
      out.push(await everything(page));
    }
  }
  // On a short or narrow screen the panels become tabs.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 820, height: 600 });
  const tabs = player(page).getByTestId('player-tabs').getByTestId('player-tab');
  await expect(tabs.first()).toBeVisible();
  for (let i = 0, n = await tabs.count(); i < n; i++) {
    await tabs.nth(i).click();
    await expect(tabs.nth(i)).toHaveAttribute('aria-selected', 'true');
    out.push(await everything(page));
  }
  if (size) await page.setViewportSize(size);
  return out;
}

export async function unfoldAnalysis(page: Page): Promise<string[]> {
  const out: string[] = [];
  const views = page.getByTestId('team-table').locator('[data-testid^="table-view-"]');
  const n = await views.count();
  for (let i = 0; i < n; i++) {
    await views.nth(i).click();
    await expect(views.nth(i)).toHaveAttribute('aria-pressed', 'true');
    out.push(await everything(page));
  }
  if (n > 0) await views.first().click();
  return out;
}
