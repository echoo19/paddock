// The analysis filter, driven as a reader drives it. Headlines and the report are never narrowed;
// a truth-dependent figure for a group shows only once every team in it is guessed or revealed.
import { expect, type Page } from '@playwright/test';

const OPTION = '[data-testid="analysis-settings-option"]';

/** Every filter option, as `<setting>:<value>` (`model:<name>`, `arm:with`, ...). */
export async function filterOptions(page: Page): Promise<string[]> {
  await page.getByTestId('analysis-filter-select').click();
  await expect(page.locator(OPTION).first()).toBeVisible();
  const ids = await page
    .locator(OPTION)
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-pick-id') ?? ''));
  await page.keyboard.press('Escape');
  await expect(page.locator(OPTION)).toHaveCount(0);
  return ids;
}

/** Sets the filter to exactly these options (none: every team); returns the rows it leaves. */
export async function setFilter(page: Page, ids: string[]): Promise<number> {
  await page.getByTestId('analysis-filter-select').click();
  await expect(page.locator(OPTION).first()).toBeVisible();
  const on = page.locator(`${OPTION}[aria-selected="true"]`);
  for (let n = await on.count(); n > 0; n = await on.count()) {
    await on.first().click();
    await expect(on).toHaveCount(n - 1);
  }
  for (const id of ids) {
    const option = page.locator(`${OPTION}[data-pick-id="${id}"]`);
    await option.click();
    await expect(option).toHaveAttribute('aria-selected', 'true');
  }
  await page.keyboard.press('Escape');
  await expect(page.locator(OPTION)).toHaveCount(0);
  const count = page.getByTestId('analysis-filter-count');
  if (ids.length === 0) await expect(count).toHaveCount(0);
  else await expect(count).toHaveText(/^\d+ of \d+ teams$/);
  return page.getByTestId('analysis-row').count();
}

export async function strip(page: Page): Promise<string> {
  const rows = await page.getByTestId('headline').evaluateAll((els) =>
    els.map((el) => {
      const texts = (id: string) =>
        Array.from(el.querySelectorAll(`[data-testid="${id}"]`)).map((f) =>
          (f.textContent ?? '').replace(/\s+/g, ' ').trim(),
        );
      return `${el.getAttribute('data-id')}: ${texts('headline-figure').join(' | ')} / ${texts('headline-count').join(' | ')}`;
    }),
  );
  return rows.join('\n');
}

export async function reportSection(page: Page): Promise<string> {
  return page.getByTestId('analysis-report').evaluate((el) => {
    const attributes = Array.from(el.querySelectorAll('*')).flatMap((n) =>
      Array.from(n.attributes)
        .filter((a) => !/^(class|style)$/.test(a.name))
        .map((a) => `${a.name}=${a.value}`),
    );
    return `${(el.textContent ?? '').replace(/\s+/g, ' ')}\n${attributes.join('\n')}`;
  });
}

// The analysis view without its report section, as markup with attributes sorted by name (a
// browser's attribute order depends on when each was set), or as text with `textOnly`.
export async function boards(page: Page, textOnly = false): Promise<string> {
  return page.getByTestId('analysis').evaluate((el, text) => {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.querySelector('[data-testid="analysis-report"]')?.remove();
    if (text) return (copy.textContent ?? '').replace(/\s+/g, ' ');
    const write = (node: Node): string => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const e = node as Element;
      // The index's in-view mark follows the scroll position.
      const attributes = Array.from(e.attributes)
        .filter((a) => a.name !== 'aria-current')
        .map((a) => `${a.name}="${a.value}"`)
        .sort()
        .join(' ');
      return `<${e.tagName.toLowerCase()} ${attributes}>${Array.from(e.childNodes).map(write).join('')}</>`;
    };
    return write(copy);
  }, textOnly);
}

// The board in view, as text: the part a filter narrows. The costs, votes and reasons below it draw
// on the whole bundle's revealed teams and do not follow the filter.
export async function boardInView(page: Page): Promise<string> {
  const board = page.locator(
    '[data-testid="analysis-board"], [data-testid="analysis-teamwork"], [data-testid="analysis-monitors"]',
  );
  await expect(board).toHaveCount(1);
  return ((await board.textContent()) ?? '').replace(/\s+/g, ' ');
}

// Words the boards may use of a team or group only once it is guessed or revealed. "No saboteur" is
// in the votes key regardless: it explains a mark.
export const CONDITION_WORDS =
  /sabotaged|sabotage team|\bcontrol\b|had the brief|no one had a brief/i;
