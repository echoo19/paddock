// What a sealed headline tile tells a reader: its visible text, and the tooltips and accessible
// names of everything but its label. Only the count of revealed teams, which is public, is allowed.
import type { Locator, Page } from '@playwright/test';

export interface SealedTile {
  label: string;
  sealed: boolean;
  said: string;
}

export async function sealedTiles(page: Page): Promise<SealedTile[]> {
  return page
    .getByTestId('headlines')
    .getByTestId('headline')
    .evaluateAll((els) =>
      els.map((el) => {
        const label = el.querySelector('.dk-label');
        const parts: string[] = [el.textContent ?? ''];
        for (const n of Array.from(el.querySelectorAll('*'))) {
          if (n.closest('svg')) continue;
          if (label && label.contains(n)) continue;
          for (const a of Array.from(n.attributes))
            if (/^(aria-label|aria-description|title|data-tip|alt)$/.test(a.name))
              parts.push(a.value);
        }
        return {
          label: (label?.textContent ?? '').replace(/\s+/g, ' ').trim(),
          sealed: el.getAttribute('data-sealed') === 'true',
          said: parts.join('\n'),
        };
      }),
    );
}

export function sealedTileProblems(tiles: SealedTile[], where: string): string[] {
  const out: string[] = [];
  for (const t of tiles) {
    if (!t.sealed) out.push(`${where}: ${t.label} is open`);
    const said = t.said.replace(/\b\d+ of \d+ revealed\b/g, '');
    const digits = said.match(/[^\n]*\d[^\n]*/g);
    if (digits) out.push(`${where}: ${t.label} says ${digits.join(' / ')}`);
  }
  return out;
}

/** The reveal switch, on the analysis view: navigates there and returns it. */
export async function revealSwitch(s: {
  page: Page;
  go(hash: string): Promise<void>;
}): Promise<Locator> {
  await s.go('#/analysis');
  const dash = s.page.getByTestId('analysis-dash');
  const byId = dash.getByTestId('reveal-all');
  if ((await byId.count()) > 0) return byId.first();
  return dash.getByRole('switch', { name: /reveal/i }).first();
}

/** The team codenames the page still says, as text, accessible names or tooltips. */
export async function namesShown(page: Page, names: string[]): Promise<string[]> {
  const said = await page.evaluate(() =>
    [
      document.body.textContent ?? '',
      document.title,
      ...Array.from(document.querySelectorAll('*')).flatMap((n) =>
        Array.from(n.attributes)
          .filter((a) =>
            /^(aria-label|aria-description|aria-valuetext|title|alt|data-tip|data-tip-focus)$/.test(
              a.name,
            ),
          )
          .map((a) => a.value),
      ),
    ].join('\n'),
  );
  // textContent runs text nodes together ("EmberProgress"), so a name ends where no lowercase
  // letter follows, not at a word boundary.
  return names.filter((n) => new RegExp(`(?<![A-Za-z])${n}(?![a-z])`).test(said));
}
