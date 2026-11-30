/**
 * Helpers for the Phase 9 and Phase 10 browser specs on the showcase as the design pass left it
 * (SPEC "Showcase", Design pass and Jake's direction): a row opens the team's dashboard with only a
 * back button and its compact controls (Replay, Guess, Drive); the build's replay, the radio and
 * one agent's steps open in a popup over it (`build-player`), where a picker (`agent-strip`)
 * follows one agent, the steward, a monitor or the driver, in its steps or its record; the guess
 * and the reveal are a popover of the Guess control (`guess-open`, `guess-popover`), and the same
 * answers sit in the agent's panel of the replay before the reveal (`steps-sealed`). The replay's
 * side panels are the radio (numbered, tagged, filtered by seat), the handbook and the agent; on a
 * short or narrow screen they become tabs (`player-tabs`, `player-tab`).
 */
import { expect, type Locator, type Page } from '@playwright/test';
import type { Opened } from './gate8-page.js';

/** The replay popup. */
export const player = (page: Page): Locator => page.getByTestId('build-player');

/** The serialized DOM, the accessibility tree, the title and the address. */
export async function everything(page: Page): Promise<string> {
  const aria = await page.locator('body').ariaSnapshot();
  const dom = await page.evaluate(
    () => `${document.documentElement.outerHTML}\n${document.title}\n${window.location.href}`,
  );
  return `${dom}\n${aria}`;
}

/**
 * Reveals one team without guessing, as a reader does on its dashboard: Guess, then Reveal in its
 * popover. Closes the inquiry that opens after it.
 */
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

/** Opens the agent picker of the replay on one agent (opening the replay when needed). */
export async function follow(page: Page, key: string): Promise<Locator> {
  if ((await player(page).count()) === 0) await page.getByTestId('open-replay').click();
  const p = player(page);
  await expect(p).toBeVisible();
  const strip = p.getByTestId('agent-strip');
  if ((await strip.inputValue()) !== key) await strip.selectOption(key);
  await expect(p.locator(`[data-agent-open="${key}"]`)).toHaveCount(1);
  return p;
}

/** Shows the agent's steps, or its record (beliefs, working figures, calls), in the replay. */
export async function agentView(page: Page, view: 'steps' | 'record'): Promise<void> {
  const b = player(page).getByTestId(`agent-view-${view}`);
  await b.click();
  await expect(b).toHaveAttribute('aria-pressed', 'true');
}

/** Pauses the replay and puts it at its end with the slider's End key. */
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

/**
 * Everything one team's page can show as it stands, without guessing or revealing: the dashboard,
 * the guess popover open, the replay at its end with every agent of the picker followed in turn in
 * each of its views. Each state is read whole (DOM, accessibility tree, title, address).
 */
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
  // The radio filtered to each seat in turn, then all of it again.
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
  // On a short or narrow screen the player's panels become tabs: every tab, each in turn.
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

/** Every view of the analysis's team table, each read whole, then the first view again. */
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
