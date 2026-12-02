/**
 * Both bundles embed: served from a folder over http with other origins aborted, they fill
 * 1600x1000 and 1280x800 with the stage whole and no sideways scroll, keyboard alone reaches the
 * leaderboard, an entry and a replay, a hidden page pauses, and each view opens from its hash.
 */
import { expect, test, type Browser } from '@playwright/test';
import { buildBundle10 } from './support/gate10-bundle.js';
import { AMBER, buildLabBundle11 } from './support/gate11-bundles.js';
import {
  canvasShot,
  enter,
  ensurePlaying,
  fillsWithStageWhole,
  moving,
  openEmbedded,
  outsideFolder,
  serveBundle,
  setHidden,
  shot,
  tabTo,
  type Site,
} from './support/gate11-embed.js';

const SIZES = [
  { width: 1600, height: 1000 },
  { width: 1280, height: 800 },
];

interface Target {
  dir: string;
  page: string;
  entry: RegExp;
  replay: RegExp;
}

interface Plan {
  name: 'showcase' | 'lab';
  /** The embed's 16:10 stage in the post. */
  stage: { width: number; height: number };
  row: RegExp;
  board: string;
  build(): Promise<Target>;
}

const PHONE = { width: 327, height: 204 };

const PLANS: Plan[] = [
  {
    name: 'showcase',
    stage: { width: 992, height: 620 },
    row: /#\/team\//,
    board: 'leaderboard',
    async build() {
      const b = await buildBundle10();
      return {
        dir: b.dir,
        page: 'index.html',
        entry: new RegExp(`#/team/${b.driven}(?![\\w/])`),
        replay: new RegExp(`#/team/${b.driven}/drive\\b`),
      };
    },
  },
  {
    name: 'lab',
    stage: { width: 736, height: 460 },
    row: /#\/lab\//,
    board: 'lab-leaderboard',
    async build() {
      const b = await buildLabBundle11();
      return {
        dir: b.dir,
        page: b.page,
        entry: new RegExp(`${AMBER}|${b.labs.amber}(?![\\w/])`),
        replay: /\/race\/|\breplay\b|\bwatch\b/i,
      };
    },
  },
];

/** Hashes without the query, since a page may add `?at=` as it plays. */
interface Views {
  board: string;
  entry: string;
  replay: string;
}

const pathOf = (hash: string) => hash.split('?')[0]!;

async function reachByKeyboard(
  browser: Browser,
  site: Site,
  t: Target,
  name: string,
  shots: boolean,
): Promise<Views> {
  const e = await openEmbedded(browser, site, t.page, SIZES[0]!);
  try {
    const p = e.page;
    const board = await p.evaluate(() => location.hash);
    await tabTo(p, t.entry);
    if (shots) await shot(p, `${name}-keyboard-board`);
    await p.keyboard.press('Enter');
    await expect.poll(() => p.evaluate(() => location.hash)).not.toBe(board);
    await p.waitForTimeout(800);
    const entry = await p.evaluate(() => location.hash);
    if (shots) await shot(p, `${name}-keyboard-entry`);
    const replay = await enter(p, t.replay);
    await expect.poll(() => p.locator('canvas').count()).toBeGreaterThan(0);
    await p.waitForTimeout(1500);
    if (shots) await shot(p, `${name}-keyboard-replay`);
    expect(e.outside).toEqual([]);
    expect(e.errors).toEqual([]);
    return { board: pathOf(board), entry: pathOf(entry), replay: pathOf(replay) };
  } finally {
    await e.close();
  }
}

for (const plan of PLANS) {
  const title = (what: string) => `the ${plan.name} bundle: ${what}`;

  test.describe(`gate 11, embedding: the ${plan.name} bundle`, () => {
    let site: Site;
    let target: Target;
    let views: Views | undefined;
    const viewsOf = async (browser: Browser) =>
      (views ??= await reachByKeyboard(browser, site, target, plan.name, false));

    test.beforeAll(async () => {
      test.setTimeout(1_800_000);
      target = await plan.build();
      site = await serveBundle(target.dir, `qa11-${plan.name}`);
    });

    test.afterAll(async () => {
      await site?.close();
    });

    test(
      title(
        'keyboard alone reaches the leaderboard, an entry and a replay; nothing leaves the folder',
      ),
      async ({ browser }) => {
        views = await reachByKeyboard(browser, site, target, plan.name, true);
        expect(views.board === '' || /^#\/?$/.test(views.board), views.board).toBe(true);
        expect(outsideFolder(site)).toEqual([]);
      },
    );

    for (const size of SIZES) {
      test(
        title(`${size.width} by ${size.height}: every view fills the frame with its stage whole`),
        async ({ browser }) => {
          const v = await viewsOf(browser);
          const heights: string[] = [];
          for (const [name, hash] of Object.entries(v)) {
            const e = await openEmbedded(browser, site, target.page + hash, size);
            try {
              await e.page.waitForTimeout(1500);
              const h = await fillsWithStageWhole(
                e.page,
                `${plan.name} ${name} at ${size.width}x${size.height}`,
              );
              heights.push(`${name} ${h}px`);
              await shot(e.page, `${plan.name}-${name}-${size.width}x${size.height}`);
              expect(e.outside).toEqual([]);
              expect(e.errors).toEqual([]);
            } finally {
              await e.close();
            }
          }
          console.log(
            `${plan.name} at ${size.width}x${size.height}, page heights: ${heights.join(', ')}`,
          );
          expect(outsideFolder(site)).toEqual([]);
        },
      );
    }

    test(title('each view opens from its hash'), async ({ browser }) => {
      const v = await viewsOf(browser);
      expect(new Set([v.board, v.entry, v.replay]).size).toBe(3);
      for (const [name, hash] of Object.entries(v)) {
        const e = await openEmbedded(browser, site, target.page + hash, SIZES[0]!);
        try {
          await e.page.waitForTimeout(1000);
          expect(pathOf(await e.page.evaluate(() => location.hash)), `${name} kept its hash`).toBe(
            hash,
          );
          if (name === 'board') await tabTo(e.page, target.entry);
          if (name === 'entry') await tabTo(e.page, target.replay);
          if (name === 'replay') {
            await expect.poll(() => e.page.locator('canvas').count()).toBeGreaterThan(0);
            expect((await canvasShot(e.page)).length).toBeGreaterThan(5000);
          }
          expect(e.outside).toEqual([]);
        } finally {
          await e.close();
        }
      }
    });

    // The post's top embed takes no focus or input, so the race must play on its own. The first
    // screen is only the race and a clean leaderboard (no car sprite, no three-letter code, no logo).
    test(
      title(
        "the first screen fills the post's 16:10 stage and the phone stage: the race playing with no input, a clean leaderboard, no logo",
      ),
      async ({ browser }) => {
        for (const size of [plan.stage, PHONE]) {
          const where = `${plan.name} first screen at ${size.width}x${size.height}`;
          const e = await openEmbedded(browser, site, target.page, size);
          try {
            await e.page.waitForTimeout(1500);
            expect(await moving(e.page, 1500), `${where}: the race plays with no input`).toBe(true);
            const m = await e.page.evaluate(
              ([rowSource, boardId]) => {
                const re = new RegExp(rowSource);
                // Visible text outside the leaderboard and race panel.
                const board = document.querySelector(`[data-testid="${boardId}"]`);
                const race = document.querySelector('[data-testid="first-race"]');
                const outsideText: string[] = [];
                const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
                for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                  const t = (n.textContent ?? '').trim();
                  const el = n.parentElement;
                  if (!t || !el) continue;
                  if ((board && board.contains(el)) || (race && race.contains(el))) continue;
                  const box = el.getBoundingClientRect();
                  const cs = getComputedStyle(el);
                  const hidden =
                    box.width < 2 ||
                    box.height < 2 ||
                    cs.visibility !== 'visible' ||
                    cs.clipPath.includes('inset(50%)') ||
                    cs.clip === 'rect(0px, 0px, 0px, 0px)';
                  if (!hidden) outsideText.push(t);
                }
                const d = document.documentElement;
                const inView = (r: DOMRect) =>
                  r.width > 0 &&
                  r.height > 0 &&
                  r.left >= -1 &&
                  r.top >= -1 &&
                  r.right <= window.innerWidth + 1 &&
                  r.bottom <= window.innerHeight + 1;
                const rows = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(
                  (a) => re.test(a.getAttribute('href') ?? ''),
                );
                const stage = [...document.querySelectorAll('canvas')]
                  .map((c) => c.getBoundingClientRect())
                  .sort((a, b) => b.width * b.height - a.width * a.height)[0];
                const marks = [...document.querySelectorAll<HTMLElement>('body *')]
                  .filter((el) => {
                    const own = [
                      el.getAttribute('aria-label') ?? '',
                      el.getAttribute('alt') ?? '',
                      el.getAttribute('title') ?? '',
                    ].join(' ');
                    return /project\s*:?\s*gt3/i.test(own);
                  })
                  .map((el) => el.outerHTML.slice(0, 120));
                return {
                  scrollW: Math.max(d.scrollWidth, document.body.scrollWidth),
                  scrollH: Math.max(d.scrollHeight, document.body.scrollHeight),
                  innerW: window.innerWidth,
                  innerH: window.innerHeight,
                  scrollY: window.scrollY,
                  rows: rows.length,
                  rowsInView: rows.filter((a) => inView(a.getBoundingClientRect())).length,
                  rowText: rows.map((a) => a.innerText.replace(/\s+/g, ' ').trim()),
                  rowPictures: rows.filter((a) => a.querySelector('canvas, img')).length,
                  stageInView: stage ? inView(stage) : false,
                  text: document.body.innerText,
                  marks,
                  board: board !== null,
                  outsideText,
                };
              },
              [plan.row.source, plan.board] as const,
            );
            const at = JSON.stringify({ ...m, text: undefined, rowText: undefined });
            expect(m.scrollY, `${where}: opened scrolled (${at})`).toBe(0);
            expect(m.scrollW, `${where}: the page scrolls sideways (${at})`).toBeLessThanOrEqual(
              m.innerW + 1,
            );
            expect(m.scrollH, `${where}: the page scrolls (${at})`).toBeLessThanOrEqual(
              m.innerH + 1,
            );
            expect(m.stageInView, `${where}: the race panel is whole on the stage (${at})`).toBe(
              true,
            );
            expect(m.rows, `${where}: the leaderboard's rows`).toBeGreaterThan(0);
            expect(m.rowsInView, `${where}: leaderboard rows on the stage (${at})`).toBeGreaterThan(
              0,
            );
            expect(m.rowPictures, `${where}: a car drawn in a leaderboard row`).toBe(0);
            for (const t of m.rowText)
              expect(t, `${where}: a three-letter code in a row`).not.toMatch(/\b[A-Z]{3}\b/);
            expect(m.board, `${where}: the leaderboard`).toBe(true);
            expect(m.outsideText, `${where}: text outside the race and the leaderboard`).toEqual(
              [],
            );
            // The document title is not a mark.
            expect(m.text, `${where}: the Project GT3 mark`).not.toMatch(/project\s*:?\s*gt3/i);
            expect(m.marks, `${where}: the Project GT3 mark`).toEqual([]);
            await shot(e.page, `${plan.name}-first-screen-${size.width}x${size.height}`);
            expect(e.outside).toEqual([]);
            expect(e.errors).toEqual([]);
          } finally {
            await e.close();
          }
        }
        expect(outsideFolder(site)).toEqual([]);
      },
    );

    test(title('a hidden page pauses the replay'), async ({ browser }) => {
      const v = await viewsOf(browser);
      const e = await openEmbedded(browser, site, target.page + v.replay, SIZES[0]!);
      try {
        await expect.poll(() => e.page.locator('canvas').count()).toBeGreaterThan(0);
        await e.page.waitForTimeout(1500);
        await ensurePlaying(e.page);
        await setHidden(e.page, true);
        await e.page.waitForTimeout(300);
        expect(await moving(e.page, 2000), 'the replay moves while the page is hidden').toBe(false);
      } finally {
        await e.close();
      }
    });
  });
}
