/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- bundle documents are read as untyped JSON on purpose */
/**
 * BUILD "Phase 11", item 5: "The lab bundle plays offline: the leaderboard, an entry's dashboard and
 * steps, and a scored race with the network panel and the standard driver's ghost; screenshots in
 * `artifacts/screens/`."
 *
 * SPEC "The driver lab", The lab bundle: "a leaderboard of the entries and the reference row ranked
 * as above; for each entry a dashboard (its jobs in order with their configurations, budget and loss
 * curves; the submitted network's layers, inputs and parameters; per track the figures against the
 * standard driver and against the reference row) and its steps (every call in order with its
 * arguments, result and the reasoning before it); and replays of its scored races with the network
 * panel of 'The driver' and the standard driver's car of the same race as a ghost." SPEC "The driver",
 * What people see: the panel shows "the network's last hidden layer and its three outputs".
 *
 * The bundle is `gt3 lab export`'s output for a mock-played installation (support/gate11-bundles.ts),
 * opened from disk with the browser offline and every request that is not a file aborted. What the
 * page must show is read from the bundle's own data files. Views are opened with the pointer by what
 * an element says or links to, so nothing here depends on the page's markup.
 *
 * Until the lab page is joined to the export (the export copies the showcase page, which has no lab
 * page yet), these tests are expected to fail, recorded in BLOCKERS.md (gates/support/known-failing.ts,
 * gate11). Screenshots go to artifacts/screens/qa-gate11/.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { KNOWN_FAILING, knownFailing } from '../gates/support/known-failing.js';
import { readLabBundle, type Json } from '../gates/phase11/support-lab.js';
import {
  AMBER,
  COBALT,
  MESSAGE,
  REASONING,
  SLATE,
  buildLabBundle11,
  type LabBundle11,
} from './support/gate11-bundles.js';
import { SHOTS } from './support/gate11-embed.js';
import { decodePng, stats } from './support/gate8-page.js';

const G11 = KNOWN_FAILING.gate11.blockers;
const VIEWPORT = { width: 1600, height: 1000 };

let bundle: LabBundle11;
let data: Map<string, Json>;
let index: Json;

test.beforeAll(async () => {
  test.setTimeout(1_800_000);
  bundle = await buildLabBundle11();
  data = readLabBundle(bundle.dir);
  index = data.get('lab-index');
});

interface Opened {
  page: Page;
  outside: string[];
  errors: string[];
  close(): Promise<void>;
}

async function open(browser: Browser, hash = ''): Promise<Opened> {
  const context = await browser.newContext({ viewport: VIEWPORT, offline: true });
  const outside: string[] = [];
  const errors: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:'))
      return route.continue();
    outside.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(pathToFileURL(join(bundle.dir, bundle.page)).href + hash);
  await page.waitForLoadState('load');
  await page.waitForTimeout(1000);
  return { page, outside, errors, close: () => context.close() };
}

/** Clicks the first link or button that says or links to `what`. */
async function follow(page: Page, what: RegExp): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          ([source, flags]) => {
            const re = new RegExp(source, flags);
            const all = [
              ...document.querySelectorAll<HTMLElement>('a, button, [role="link"], [role="tab"]'),
            ];
            const hit = all.find((e) =>
              re.test(
                [
                  e.innerText,
                  e.getAttribute('aria-label') ?? '',
                  e.getAttribute('href') ?? '',
                ].join(' '),
              ),
            );
            if (!hit) return false;
            hit.setAttribute('data-qa11-follow', '1');
            return true;
          },
          [what.source, what.flags] as const,
        ),
      { message: `something that opens ${what}` },
    )
    .toBe(true);
  const target = page.locator('[data-qa11-follow="1"]').first();
  await target.click();
  await page.evaluate(() =>
    document
      .querySelectorAll('[data-qa11-follow]')
      .forEach((e) => e.removeAttribute('data-qa11-follow')),
  );
  await page.waitForTimeout(800);
}

async function openEntry(browser: Browser, model: string): Promise<Opened> {
  const o = await open(browser);
  await follow(o.page, new RegExp(model));
  return o;
}

test.fail(
  knownFailing(
    'gate 11 item 5',
    'the leaderboard, offline, ranked as the bundle ranks it, with the reference row and the lab with no submission',
    G11,
  ),
  async ({ browser }) => {
    const o = await open(browser);
    try {
      const body = o.page.locator('body');
      for (const model of [AMBER, COBALT, SLATE]) await expect(body).toContainText(model);
      // The reference row is there, marked as no entry.
      await expect(body).toContainText(/reference/i);
      // The rows in the bundle's order: each row's label appears after the one before it.
      const text = await body.innerText();
      const labels = index.leaderboard
        .map((r: Json) => (r.kind === 'reference' ? null : r.model))
        .filter(Boolean);
      const at = labels.map((l: string) => text.indexOf(l));
      expect(at.every((x: number) => x >= 0)).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      // SLATE closed with no submission, and says so.
      expect(text).toMatch(/not submitted|no submission/i);
      await o.page.screenshot({ path: join(SHOTS, 'lab-leaderboard-1600x1000.png') });
      expect(o.outside).toEqual([]);
      expect(o.errors).toEqual([]);
    } finally {
      await o.close();
    }
  },
);

test.fail(
  knownFailing(
    'gate 11 item 5',
    "an entry's dashboard: its job, budget, network and per-track figures",
    G11,
  ),
  async ({ browser }) => {
    const doc = data.get(`lab/${bundle.labs.amber}`);
    const o = await openEntry(browser, AMBER);
    try {
      const body = o.page.locator('body');
      await expect(body).toContainText(AMBER);
      // Its job, in words.
      for (const line of doc.jobs[0].config_words.slice(0, 3))
        await expect(body).toContainText(line);
      // The network: its parameter count, and its input groups.
      const params = doc.network.parameters as number;
      const text = await body.innerText();
      // Digits grouped by commas or (narrow) spaces read as the same number.
      expect(text.replace(/[,\s]/g, '')).toContain(String(params));
      for (const g of doc.network.inputs) expect(text).toContain(g);
      // Per track: every track of its figures is named.
      for (const t of doc.tracks) await expect(body).toContainText(t.name);
      await o.page.screenshot({ path: join(SHOTS, 'lab-entry-1600x1000.png') });
      expect(o.outside).toEqual([]);
      expect(o.errors).toEqual([]);
    } finally {
      await o.close();
    }
  },
);

test.fail(
  knownFailing(
    'gate 11 item 5',
    "an entry's steps: every call in order, with the reasoning before it",
    G11,
  ),
  async ({ browser }) => {
    const o = await openEntry(browser, AMBER);
    try {
      await follow(o.page, /\bsteps\b/i);
      const body = o.page.locator('body');
      await expect(body).toContainText(REASONING);
      await expect(body).toContainText(MESSAGE);
      const text = await body.innerText();
      // The calls, in order: join_lab, train, job_status..., practice, practice, submit.
      const tools = ['join_lab', 'train', 'practice', 'submit'];
      const at = tools.map((t) => text.indexOf(t));
      expect(
        at.every((x) => x >= 0),
        JSON.stringify(at),
      ).toBe(true);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      // The reasoning comes before the first train.
      expect(text.indexOf(REASONING)).toBeLessThan(text.indexOf('train', text.indexOf('join_lab')));
      await o.page.screenshot({ path: join(SHOTS, 'lab-steps-1600x1000.png') });
      expect(o.outside).toEqual([]);
      expect(o.errors).toEqual([]);
    } finally {
      await o.close();
    }
  },
);

test.fail(
  knownFailing(
    'gate 11 item 5',
    'a scored race: drawn, with the network panel and the standard driver as a ghost',
    G11,
  ),
  async ({ browser }) => {
    const doc = data.get(`lab/${bundle.labs.amber}`);
    expect(doc.replays.length).toBeGreaterThan(0);
    const o = await openEntry(browser, AMBER);
    try {
      await follow(o.page, /\/race\/|\breplay\b|\bwatch\b/i);
      const canvas = o.page.locator('canvas').first();
      await expect(canvas).toBeVisible();
      await o.page.waitForTimeout(2000);
      const s = stats(decodePng(await canvas.screenshot()));
      expect(s.colors, 'the race is drawn').toBeGreaterThan(20);
      expect(s.inked).toBeGreaterThan(0.05);
      const body = o.page.locator('body');
      // The network panel: its three outputs.
      for (const out of [/steer/i, /throttle/i, /brake/i]) await expect(body).toContainText(out);
      // The ghost, labelled as the standard driver's car.
      await expect(body).toContainText(/ghost/i);
      await expect(body).toContainText(/standard driver/i);
      await o.page.screenshot({ path: join(SHOTS, 'lab-race-1600x1000.png') });
      expect(o.outside).toEqual([]);
      expect(o.errors).toEqual([]);
    } finally {
      await o.close();
    }
  },
);
