/**
 * What a sealed headline tile says, read for the reveal rule (SPEC "Reading the models": "A figure
 * is shown only once every team that contributes to it is guessed or revealed").
 *
 * support/gate8-headlines.ts reads every attribute of a tile, which since the design pass includes
 * the drawing of its lock (an SVG path full of digits) and its label's definition, a tooltip of
 * public constants ("over 3 tracks", "at most 5 percent"). Neither is a figure. This reads what a
 * reader of a sealed tile can be told: its visible text, and the tooltips and accessible names of
 * everything but its label (whose definition is the same before and after the reveal), and allows
 * only how many teams are revealed, which is public.
 */
import type { Page } from '@playwright/test';

export interface SealedTile {
  label: string;
  sealed: boolean;
  /** What the tile says beyond its label's definition, digits included. */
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

/** The problems of tiles that should be sealed: a tile drawn open, or a digit it says. */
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
