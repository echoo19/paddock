/** Team labels as the page writes them, and the Reveal all switch (not on the first screen). */
import { expect, type Page } from '@playwright/test';
import type { Showcase } from '@gt3/shared';
import { teamLabels } from '../src/showcase/names';

export const labelsOf = (index: Pick<Showcase, 'teams'>): Map<string, string> =>
  teamLabels(index.teams);

export const labelOf = (index: Pick<Showcase, 'teams'>, sessionId: string): string =>
  labelsOf(index).get(sessionId)!;

/**
 * Turns Reveal all on (or off) from the first screen, through the analysis, and comes back to the
 * first screen.
 */
export async function revealAllFromBoard(page: Page, on = true): Promise<void> {
  await page.getByTestId('open-analysis').click();
  await expect(page.getByTestId('analysis')).toBeVisible();
  const sw = page.getByTestId('reveal-all');
  if (on) await sw.check();
  else await sw.uncheck();
  await page.getByTestId('back-to-board').click();
  await expect(page.getByTestId('leaderboard')).toBeVisible();
}
