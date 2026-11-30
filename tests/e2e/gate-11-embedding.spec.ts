/**
 * BUILD "Phase 11", item 6: "Both bundles meet 'Embedding': no request leaves the bundle's folder; a
 * 1600 by 1000 and a 1280 by 800 viewport fill without scrolling the stage; keyboard alone reaches the
 * leaderboard, an entry and a replay; a hidden page pauses the replay; each view opens from its hash."
 *
 * SPEC "Embedding": "Both bundles (the showcase and the lab bundle) are made to be embedded in a blog
 * post, in an iframe opened by a Play button: static and self-contained (relative paths, no network
 * request, no analytics), opening from any folder over http; filling the viewport (100vw by 100vh),
 * laid out for a 16:10 stage and still usable at other sizes; usable with keyboard and pointer;
 * paused while the page is hidden (`visibilitychange`); silent. The first view is the leaderboard, and
 * every view has a URL hash that opens it."
 *
 * Each bundle is copied into a folder of a static site and served over http (support/gate11-embed.ts),
 * with every request to another origin aborted and recorded. Views are reached with Tab and Enter
 * only, by what the focused element says or links to: from the leaderboard (the first view) an entry,
 * and from the entry a replay. "Fill without scrolling the stage" is read as: the page fills the
 * viewport with no sideways scroll, and the stage (the largest canvas) is whole in the frame as the
 * view opens, with no scrolling by the viewer; a view's document may run on below it.
 *
 * - The showcase: the Phase 10 bundle (e2e/support/gate10-bundle.ts, built once per run and shared
 *   with gate-10-showcase-drive.spec.ts): its entry is the team with the driven race, its replay the
 *   drive, with the network panel.
 * - The lab bundle: `gt3 lab export`'s output (support/gate11-bundles.ts): its entry is AMBER's lab,
 *   its replay a scored race. Until the lab page is joined to that export (the export copies the
 *   showcase page, which has no lab page yet), its half is expected to fail, recorded in BLOCKERS.md
 *   (gates/support/known-failing.ts, gate11).
 */
import { expect, test, type Browser } from '@playwright/test';
import { KNOWN_FAILING, knownFailing } from '../gates/support/known-failing.js';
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

const G11 = KNOWN_FAILING.gate11.blockers;
const SIZES = [
  { width: 1600, height: 1000 },
  { width: 1280, height: 800 },
];

interface Target {
  dir: string;
  page: string;
  /** The focused element that opens the entry. */
  entry: RegExp;
  /** The focused element, in the entry's view, that opens its replay. */
  replay: RegExp;
}

interface Plan {
  name: 'showcase' | 'lab';
  build(): Promise<Target>;
}

const PLANS: Plan[] = [
  {
    name: 'showcase',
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

/** The views reached with the keyboard, by hash (the path part: a page may add `?at=` as it plays). */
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
  const known = plan.name === 'lab';
  const t = known ? test.fail : test;
  const title = (what: string) =>
    known
      ? knownFailing('gate 11 item 6, the lab bundle', what, G11)
      : `the showcase bundle: ${what}`;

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

    t(
      title(
        'keyboard alone reaches the leaderboard, an entry and a replay; nothing leaves the folder',
      ),
      async ({ browser }) => {
        views = await reachByKeyboard(browser, site, target, plan.name, true);
        // The first view is the leaderboard: no hash, or the root one.
        expect(views.board === '' || /^#\/?$/.test(views.board), views.board).toBe(true);
        expect(outsideFolder(site)).toEqual([]);
      },
    );

    for (const size of SIZES) {
      t(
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

    t(title('each view opens from its hash'), async ({ browser }) => {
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

    t(title('a hidden page pauses the replay'), async ({ browser }) => {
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
