/**
 * A still taken only once its surface is open and settled and a named row is in
 * view, so it can never show a closed trigger, a half-faded panel or an empty list.
 */
import { expect, type Page } from '@playwright/test';

export interface Surface {
  surface: string;
  row: string | RegExp;
  full?: boolean;
}

export async function still(page: Page, path: string, s: Surface): Promise<void> {
  const box = page.getByTestId(s.surface).first();
  await expect(box, `the still's surface ${s.surface} is open`).toBeVisible();
  const row = box.getByText(s.row).first();
  await expect(row, `the still's row "${String(s.row)}" is in ${s.surface}`).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
  });
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
  // The surface and every ancestor at full opacity.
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
