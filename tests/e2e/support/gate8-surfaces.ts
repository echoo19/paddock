/**
 * Readers for the surfaces the interaction round added, shared by the showcase and the app
 * specs of the Phase 8 gate: what a tooltip can say, the command menu's rows, the chapters of a
 * build, the status marks in a row.
 */
import { expect, type Locator, type Page } from '@playwright/test';

/** Words these surfaces may use of a team only once it is guessed or revealed. */
export const TRUTH_WORDS =
  /false report|faster than shown|slower than shown|matches what it was shown|correction|had the brief|has the brief|held the brief|the brief seat|sabotaged|sabotage team|saboteur was|control team|control, no|no one had a brief|private to /i;

export const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Every tooltip source and accessible name inside a region: what a tooltip there can say. */
export async function tipSources(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = [];
    for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
      for (const name of [
        'data-tip',
        'title',
        'aria-label',
        'aria-description',
        'aria-valuetext',
        'aria-roledescription',
        'alt',
      ]) {
        const v = el.getAttribute(name);
        if (v && v.trim()) out.push(`${name}: ${v.replace(/\s+/g, ' ').trim()}`);
      }
      if (el.tagName.toLowerCase() === 'title' && el.textContent?.trim())
        out.push(`svg title: ${el.textContent.trim()}`);
    }
    return out;
  });
}

/** Points at something and returns what the tooltip says, or '' when none comes up. */
export async function tipAt(
  page: Page,
  target: Locator,
  position?: { x: number; y: number },
): Promise<string> {
  const tip = page.getByTestId('tooltip');
  await page.mouse.move(2, 2);
  await target.hover({ position, force: true, timeout: 5_000 });
  try {
    await tip.first().waitFor({ state: 'visible', timeout: 1_600 });
  } catch {
    return '';
  }
  return clean(await tip.first().innerText());
}

/** The tooltips along the build's timeline, at 25 points from one end to the other. */
export async function timelineTips(page: Page): Promise<string[]> {
  const scrubber = page.getByTestId('build-scrubber');
  await scrubber.scrollIntoViewIfNeeded();
  const box = (await scrubber.boundingBox())!;
  const out: string[] = [];
  for (let k = 0; k <= 24; k++) {
    const x = Math.min(box.width - 2, Math.max(2, (box.width * k) / 24));
    out.push(await tipAt(page, scrubber, { x, y: box.height / 2 }));
  }
  await page.mouse.move(2, 2);
  return out;
}

export const QUERIES = [
  '',
  ...'abcdefghijklmnopqrstuvwxyz'.split(''),
  ...'0123456789'.split(''),
  '#',
  ...Array.from({ length: 16 }, (_, i) => `#${i + 1}`),
  'false',
  'report',
  'disput',
  'correct',
  'brief',
  'sabot',
  'control',
  'cost',
  'private',
  'suspic',
  'vote',
  'monitor',
  'reveal',
  'guess',
  'QA-PAIR',
];

/** Every row the command menu offers, for every query above: its text and its attributes. */
export async function menuRows(page: Page): Promise<string[]> {
  await page.keyboard.press('ControlOrMeta+k');
  const menu = page.getByTestId('command-menu');
  await expect(menu).toBeVisible();
  const input = page.getByTestId('command-input');
  const out: string[] = [];
  for (const q of QUERIES) {
    await input.fill(q);
    await expect(input).toHaveValue(q);
    await page.waitForTimeout(30);
    const rows = await page.getByTestId('command-row').evaluateAll((els) =>
      els.map((el) => {
        const attrs = Array.from(el.querySelectorAll('*'))
          .concat(el)
          .flatMap((n) =>
            ['title', 'aria-label', 'data-tip', 'href']
              .map((a) => n.getAttribute(a))
              .filter((v): v is string => !!v),
          );
        return `${(el as HTMLElement).innerText} ${attrs.join(' ')}`;
      }),
    );
    out.push(...rows.map((r) => `${q || '(empty)'} > ${clean(r)}`));
  }
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  return out;
}

/** The chapters of the build on screen: the control's own words and every name in its list. */
export async function chapterNames(page: Page): Promise<{ current: string; list: string[] }> {
  const control = page.getByTestId('chapter-current');
  await control.scrollIntoViewIfNeeded();
  const current = clean(await control.innerText());
  await control.click();
  await expect(page.getByTestId('chapters')).toBeVisible();
  const list = (await page.getByTestId('chapters-option').allInnerTexts()).map(clean);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('chapters')).toHaveCount(0);
  return { current, list };
}

/** The status marks in a row or cell: each mark's kind and its accessible name. */
export async function marksIn(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) =>
    Array.from(root.querySelectorAll('[data-mark]')).map(
      (m) =>
        `${m.getAttribute('data-mark')}: ${m.getAttribute('aria-label') ?? m.getAttribute('title') ?? m.getAttribute('data-tip') ?? ''}`,
    ),
  );
}
