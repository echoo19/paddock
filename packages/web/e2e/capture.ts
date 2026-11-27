/**
 * A still for review (DESIGN.md section 14): taken only when the surface it is
 * of is open and settled, and a named row of it is in view. The caller names
 * the surface by its test id and a row by text it holds; the capture fails if
 * either is missing, so a still can never show a closed trigger, a half-faded
 * panel or an empty list in place of what it is named for.
 */
import { expect, type Page } from '@playwright/test';

export interface Surface {
  /** The test id of what the still is of: a menu, a sheet, a board, the tooltip. */
  surface: string;
  /** Text that one of its rows holds; that row must be in view. */
  row: string | RegExp;
  full?: boolean;
}

export async function still(page: Page, path: string, s: Surface): Promise<void> {
  const box = page.getByTestId(s.surface).first();
  await expect(box, `the still's surface ${s.surface} is open`).toBeVisible();
  const row = box.getByText(s.row).first();
  await expect(row, `the still's row "${String(s.row)}" is in ${s.surface}`).toBeVisible();
  // Every transition and animation on the page has run; the fonts are in.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
  });
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
  // Fully opaque, the surface and everything it sits in (a panel and its scrim, at full strength).
  const faded = await box.evaluate((el) => {
    for (let e: Element | null = el; e; e = e.parentElement) {
      const o = Number(getComputedStyle(e).opacity);
      if (o < 1) return `${e.tagName.toLowerCase()}.${e.className} at ${o}`;
    }
    return null;
  });
  expect(faded, `the still's surface ${s.surface} is settled`).toBeNull();
  if (!s.full) await expect(row, `the row "${String(s.row)}" is in view`).toBeInViewport();
  await page.screenshot({ path, fullPage: s.full ?? false });
}
