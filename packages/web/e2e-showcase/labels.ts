/**
 * What the browser suites need of the last design pass (DESIGN.md sections 19.11 and 19.13): a
 * team's label as every view calls it (its model, with an ordinal where two teams share one), and
 * Reveal all, which is the analysis's and a dashboard's switch, never the first screen's.
 */
import { expect, type Page } from '@playwright/test';
import type { Showcase } from '@gt3/shared';
import { teamLabels } from '../src/showcase/names';

/** Each team's label by session id, as the page calls it. */
export const labelsOf = (index: Pick<Showcase, 'teams'>): Map<string, string> =>
  teamLabels(index.teams);

/** A team's label, as the page calls it. */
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
