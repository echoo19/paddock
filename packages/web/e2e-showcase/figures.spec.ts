/**
 * A figure is never cut (DESIGN.md section 19.2, `Kpi`; 2026-11-30): at every size the post embeds
 * the bundles at, and on the dashboards' own widths, no element that holds a number is narrower
 * than its text, none carries an ellipsis, and a KPI tile's figure stays inside its tile. Names may
 * ellipsize; numbers never do.
 *
 * Walks every view with KPI tiles or a leaderboard in both bundles: the showcase's leaderboard, a
 * team's dashboard, its drive and the analysis (with every team revealed, so its tiles hold
 * figures); the lab's board, an entry, the reference row, an unsubmitted lab and a scored race. The
 * lab is walked twice: as the fixture has it, and as a copy with each lab's budget fully spent and
 * each network at the parameter cap, the widest figures those tiles can hold (the real export showed
 * "3,616 of 4,000" cut to "3,...").
 *
 * Reads the bundles `pnpm showcase:fixture` assembles in <repo>/.tmp/.
 */
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseLab, ShowcaseLabEntry, ShowcaseTeam } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
const LAB = join(repo, '.tmp', 'lab-fixture');
const LAB_WIDE = join(repo, '.tmp', 'lab-fixture-widest');
const SHOWCASE = join(repo, '.tmp', 'showcase-fixture-five');
const SHOWCASE_3 = join(repo, '.tmp', 'showcase-fixture-3');

/** The post's embed sizes (docs/briefs/design-pass.md), then full screen and a phone's own page. */
const SIZES: [number, number][] = [
  [990, 618],
  [911, 569],
  [674, 421],
  [734, 458],
  [380, 237],
  [340, 212],
  [270, 169],
  [1440, 900],
  [1920, 1080],
  [390, 660],
];
/** The parameter cap a lab's network is held to (SPEC "The driver lab"). */
const PARAMETER_CAP = 10_000;

function readData<T>(root: string, file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(root, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

/**
 * The lab bundle with its widest figures: every budget spent to its last lap and every network at
 * the parameter cap. Only the numbers change; the files keep their shape.
 */
function widestLab() {
  rmSync(LAB_WIDE, { recursive: true, force: true });
  cpSync(LAB, LAB_WIDE, { recursive: true });
  const dir = join(LAB_WIDE, 'data');
  for (const f of readdirSync(dir).filter((f) => f.startsWith('lab-'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    const out = src
      .replace(
        /"budget":\{"laps":(\d+),"used":\d+,"left":\d+\}/g,
        '"budget":{"laps":$1,"used":$1,"left":0}',
      )
      .replace(/"parameters":\d+/g, `"parameters":${PARAMETER_CAP}`);
    writeFileSync(join(dir, f), out);
  }
}

test.beforeAll(() => {
  for (const b of [LAB, SHOWCASE, SHOWCASE_3])
    if (!existsSync(join(b, 'index.html')))
      throw new Error(`No bundle at ${b}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
  widestLab();
});

/** A finished drive's team: its dashboard, and its drive, carry the most tiles. */
function drivenTeam(root: string): string {
  for (const row of readData<Showcase>(root, 'data/index.js').teams) {
    const doc = readData<ShowcaseTeam>(root, row.document);
    if (doc.driving?.state === 'finished') return row.session_id;
  }
  return readData<Showcase>(root, 'data/index.js').teams[0]!.session_id;
}

/**
 * Every element in the page that holds a figure and is cut, with why: a KPI tile's figure, unit
 * and count, and every leaderboard cell but the name's. Cut is narrower than its own text, an
 * ellipsis on it or inside it, or a tile's figure reaching past the tile.
 */
function cuts(page: Page): Promise<{ checked: number; cut: string[] }> {
  return page.evaluate(
    () =>
      new Promise<{ checked: number; cut: string[] }>((done) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const cut: string[] = [];
            let checked = 0;
            const shown = (el: Element) => {
              const cs = getComputedStyle(el);
              return (
                cs.display !== 'none' &&
                cs.visibility === 'visible' &&
                el.getClientRects().length > 0 &&
                !el.closest('.visually-hidden')
              );
            };
            const say = (el: Element) => {
              const where = el.closest('[data-testid]')?.getAttribute('data-testid') ?? '';
              return `${el.className} "${(el.textContent ?? '').trim()}" in ${where}`;
            };
            const figures = document.querySelectorAll(
              '.dk-value, .dk-unit, .dk-sub, .db-row .db-cell:not([data-name])',
            );
            for (const el of figures) {
              if (!shown(el) || !(el.textContent ?? '').trim()) continue;
              checked++;
              if (el.scrollWidth > el.clientWidth)
                cut.push(`${say(el)}: ${el.scrollWidth}px of text in ${el.clientWidth}px`);
              for (const n of [el, ...el.querySelectorAll('*')])
                if (getComputedStyle(n).textOverflow === 'ellipsis' && shown(n))
                  cut.push(`${say(el)}: an ellipsis on ${n === el ? 'it' : n.className}`);
              const tile = el.closest('.dk-tile');
              if (tile) {
                const t = tile.getBoundingClientRect();
                const cs = getComputedStyle(tile);
                const right = t.right - parseFloat(cs.borderRightWidth);
                const left = t.left + parseFloat(cs.borderLeftWidth);
                const r = el.getBoundingClientRect();
                if (r.right > right + 0.5 || r.left < left - 0.5)
                  cut.push(`${say(el)}: reaches past its tile`);
              }
            }
            done({ checked, cut });
          }),
        ),
      ),
  );
}

/** Opens a bundle offline at the first size and waits for it to be ready. */
async function open(page: Page, root: string, ready: string, hash: string) {
  const [w, h] = SIZES[0]!;
  await page.setViewportSize({ width: w, height: h });
  await page.context().setOffline(true);
  await page.goto(pathToFileURL(join(root, 'index.html')).href + hash);
  await expect(page.getByTestId(ready)).toHaveAttribute('data-state', 'ready');
}

/**
 * Resizes through every size and returns each cut figure, failing when the view has none to check
 * (`want` is what must be there: a tile's figure or a board's cells).
 */
async function walk(page: Page, name: string, want: string): Promise<string[]> {
  await expect(page.locator(want).first(), name).toBeVisible({ timeout: 30_000 });
  const out: string[] = [];
  for (const [w, h] of SIZES) {
    await page.setViewportSize({ width: w, height: h });
    // A chart or a board settles from a ResizeObserver; give it a moment before measuring.
    await page.waitForTimeout(150);
    const { checked, cut } = await cuts(page);
    if (checked === 0) out.push(`${name} at ${w}x${h}: no figure to check`);
    for (const c of cut) out.push(`${name} at ${w}x${h}: ${c}`);
  }
  return out;
}

const go = (page: Page, hash: string) =>
  page.evaluate((h) => {
    window.location.hash = h;
  }, hash);

const TILE = '.dk-tile[data-sealed="false"] .dk-value';
const CELL = '.db-row .db-cell';

for (const [name, root] of [
  ['the showcase', SHOWCASE],
  ['the format 3 showcase', SHOWCASE_3],
] as const)
  test(`${name}: no figure is cut, on its board and every dashboard, at every size`, async ({
    page,
  }) => {
    const team = drivenTeam(root);
    await open(page, root, 'showcase', '#/');
    const out = await walk(page, 'the leaderboard', CELL);
    // Every team revealed from the analysis's own switch: the tiles hold their figures.
    await go(page, '#/analysis');
    await page.getByTestId('reveal-all').click();
    out.push(...(await walk(page, 'the analysis', TILE)));
    await go(page, `#/team/${team}`);
    out.push(...(await walk(page, 'a team', `[data-testid="team-view"] ${TILE}`)));
    const hasDrive =
      readData<ShowcaseTeam>(
        root,
        readData<Showcase>(root, 'data/index.js').teams.find((t) => t.session_id === team)!
          .document,
      ).driving?.state === 'finished';
    if (hasDrive) {
      await go(page, `#/team/${team}/drive`);
      out.push(...(await walk(page, 'its drive', `[data-testid="drive-kpis"] ${TILE}`)));
    }
    expect(out).toEqual([]);
  });

for (const [name, root] of [
  ['the lab', LAB],
  ['the lab with its widest figures', LAB_WIDE],
] as const)
  test(`${name}: no figure is cut, on its board and every dashboard, at every size`, async ({
    page,
  }) => {
    const index = readData<ShowcaseLab>(root, 'data/lab-index.js');
    const top = index.leaderboard.find((r) => r.rank === 1)!;
    const unsub = index.leaderboard.find((r) => !r.submitted)!;
    const race = readData<ShowcaseLabEntry>(root, top.document).replays[0]!;
    await open(page, root, 'lab-page', '#/');
    const out = await walk(page, 'the board', CELL);
    for (const [view, hash] of [
      ['an entry', `#/lab/${top.lab_id}`],
      ['the reference row', '#/lab/reference'],
      ['an unsubmitted lab', `#/lab/${unsub.lab_id}`],
    ] as const) {
      await go(page, hash);
      out.push(...(await walk(page, view, `[data-testid="lab-kpis"] ${TILE}`)));
    }
    // The scored race: its board of the field, where it has one, holds figures too.
    await go(page, `#/lab/${top.lab_id}/race/${race.run_id}`);
    await expect(page.getByTestId('lab-race')).toBeVisible();
    for (const [w, h] of SIZES) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      for (const c of (await cuts(page)).cut) out.push(`a race at ${w}x${h}: ${c}`);
    }
    expect(out).toEqual([]);
  });
