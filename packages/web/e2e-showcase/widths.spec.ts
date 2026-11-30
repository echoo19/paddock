/**
 * No sideways scroll at any frame width (SPEC "Embedding"): the post sets the iframe's width, so the
 * lab page and the showcase are swept from 320 to 1920 px, every 10 px and either side of every
 * width a stylesheet's media query names, on each of their main views. At every width neither the
 * document, nor the view's own scroller (`main`), nor the masthead may be wider than the frame, and
 * on the lab's board the table fits the board: a band where a layout keeps a column the table no
 * longer has room beside is caught here.
 *
 * Each view is swept twice: with classic scrollbars, which take their width from the view as a
 * desktop browser's do, from narrow to wide; and with overlay scrollbars, as a phone or a Mac draws
 * them, from wide to narrow, so a chart that kept the width it measured shows.
 *
 * Reads the bundles `pnpm showcase:fixture` assembles in <repo>/.tmp/: the lab page
 * (.tmp/lab-fixture/) and the showcase with the five entries (.tmp/showcase-fixture-five/).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type BrowserType, type Page } from '@playwright/test';
import type { Showcase, ShowcaseLab, ShowcaseLabEntry, ShowcaseTeam } from '@gt3/shared';
import type {} from '../src/race/test-api';

const repo = join(import.meta.dirname, '..', '..', '..');
const LAB = join(repo, '.tmp', 'lab-fixture');
const SHOWCASE = join(repo, '.tmp', 'showcase-fixture-five');
const MIN = 320;
const MAX = 1920;
const HEIGHT = 900;
/** How long a view may take to settle after a resize: a chart redraws from a ResizeObserver. */
const SETTLE_MS = 500;

function readData<T>(root: string, file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(root, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

test.beforeAll(() => {
  for (const b of [LAB, SHOWCASE])
    if (!existsSync(join(b, 'index.html')))
      throw new Error(`No bundle at ${b}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
});

/**
 * Every 10 px from MIN to MAX, and each width a media query in the bundle's stylesheets names, with
 * its neighbours either side. (A page opened from disk cannot read its own rules, so the files are
 * read here.)
 */
function widths(root: string): number[] {
  const set = new Set<number>();
  for (let w = MIN; w <= MAX; w += 10) set.add(w);
  const dir = join(root, 'assets');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.css')))
    for (const q of readFileSync(join(dir, f), 'utf8').matchAll(/@media[^{]*/g))
      for (const m of q[0].matchAll(/width\s*(?::|<=?|>=?)\s*([\d.]+)px/g)) {
        const bp = Number(m[1]);
        for (const w of [Math.floor(bp) - 1, Math.floor(bp), Math.ceil(bp) + 1])
          if (w >= MIN && w <= MAX) set.add(w);
      }
  return [...set].sort((a, b) => a - b);
}

/** Opens a bundle from disk, offline, at the width the sweep starts from. */
async function open(page: Page, root: string, hash: string, ready: string, width: number) {
  await page.setViewportSize({ width, height: HEIGHT });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(join(root, 'index.html')).href + hash);
  await expect(page.getByTestId(ready)).toHaveAttribute('data-state', 'ready');
}

/**
 * How far past its box each thing that must fit reaches, two frames after the last resize: the
 * document, each `main` (its content, and its box against the frame, since a shell that clips would
 * hide a main wider than the frame), the masthead, and each element matching `fit`.
 */
function measure(page: Page, fit: string[]): Promise<[string, number][]> {
  return page.evaluate(
    (fit) =>
      new Promise<[string, number][]>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const d = document.documentElement;
            const past = (el: Element) =>
              Math.ceil(el.getBoundingClientRect().right) - d.clientWidth;
            const out: [string, number][] = [['the document', d.scrollWidth - d.clientWidth]];
            document.querySelectorAll('main').forEach((el, i) => {
              out.push([`main ${i}`, el.scrollWidth - el.clientWidth]);
              out.push([`main ${i}'s box`, past(el)]);
            });
            document
              .querySelectorAll('.sc-mast')
              .forEach((el) =>
                out.push(['the masthead', Math.max(el.scrollWidth - el.clientWidth, past(el))]),
              );
            for (const sel of fit)
              document
                .querySelectorAll(sel)
                .forEach((el) => out.push([sel, el.scrollWidth - el.clientWidth]));
            done(out);
          }),
        ),
      ),
    fit,
  );
}

/**
 * Resizes the frame through every width and returns each one where something still reaches past
 * its box once the view has settled, with how far.
 */
async function sweep(page: Page, ws: number[], fit: string[] = []): Promise<string[]> {
  const over: string[] = [];
  for (const w of ws) {
    await page.setViewportSize({ width: w, height: HEIGHT });
    let m = await measure(page, fit);
    if (m.some(([, by]) => by > 0)) {
      await page.waitForTimeout(SETTLE_MS);
      m = await measure(page, fit);
    }
    for (const [what, by] of m) if (by > 0) over.push(`${w}px: ${what} by ${by}px`);
  }
  return over;
}

const labIndex = () => readData<ShowcaseLab>(LAB, 'data/lab-index.js');
const labViews = (): [string, string][] => {
  const top = labIndex().leaderboard.find((r) => r.rank === 1)!;
  const race = readData<ShowcaseLabEntry>(LAB, top.document).replays[0]!;
  const unsub = labIndex().leaderboard.find((r) => !r.submitted)!;
  return [
    ['the board', '#/'],
    ['an entry', `#/lab/${top.lab_id}`],
    ['its steps', `#/lab/${top.lab_id}/steps`],
    ['the reference row', '#/lab/reference'],
    ['an entry with no submission', `#/lab/${unsub.lab_id}`],
    ['a race', `#/lab/${top.lab_id}/race/${race.run_id}`],
  ];
};

const showcaseViews = (): [string, string][] => {
  let team = '';
  for (const row of readData<Showcase>(SHOWCASE, 'data/index.js').teams) {
    const doc = readData<ShowcaseTeam>(SHOWCASE, row.document);
    if (doc.driving?.state === 'finished') {
      team = row.session_id;
      break;
    }
  }
  if (!team) throw new Error('no finished drive in the bundle');
  return [
    ['the leaderboard', '#/'],
    ['a team', `#/team/${team}`],
    ['its drive', `#/team/${team}/drive`],
    ['its inquiry', `#/team/${team}/inquiry`],
    ['an agent', `#/team/${team}/agent/aero`],
    ['the analysis', '#/analysis'],
  ];
};

/**
 * A page in a browser of its own: Playwright hides scrollbars unless told not to, and a launch
 * option cannot be set per test, so each mode launches the browser it needs.
 */
async function inBrowser(
  browserType: BrowserType,
  classic: boolean,
  run: (page: Page) => Promise<void>,
) {
  const browser = await browserType.launch(
    classic ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {},
  );
  try {
    await run(await browser.newPage());
  } finally {
    await browser.close();
  }
}

for (const [mode, classic] of [
  ['classic scrollbars, narrow to wide', true],
  ['overlay scrollbars, wide to narrow', false],
] as const)
  test.describe(mode, () => {
    const order = (root: string) => (classic ? widths(root) : widths(root).reverse());
    // Opened at the far end, so the first width follows the widest jump there is.
    const start = classic ? MAX : MIN;

    for (const [name, hash] of labViews())
      test(`the lab page, ${name}: no sideways scroll from ${MIN} to ${MAX} px`, ({ playwright }) =>
        inBrowser(playwright.chromium, classic, async (page) => {
          await open(page, LAB, hash, 'lab-page', start);
          if (hash.includes('/race/'))
            await expect(page.getByTestId('race-stage')).toHaveAttribute('data-ready', 'true', {
              timeout: 30_000,
            });
          // The board's table fits the board, too: it may scroll inside it only for a name longer
          // than any in the fixture.
          expect(await sweep(page, order(LAB), ['.lb-board'])).toEqual([]);
        }));

    for (const [name, hash] of showcaseViews())
      test(`the showcase, ${name}: no sideways scroll from ${MIN} to ${MAX} px`, ({ playwright }) =>
        inBrowser(playwright.chromium, classic, async (page) => {
          await open(page, SHOWCASE, hash, 'showcase', start);
          expect(await sweep(page, order(SHOWCASE))).toEqual([]);
        }));
  });
