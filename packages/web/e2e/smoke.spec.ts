import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const shots = join(import.meta.dirname, '..', '..', '..', '.tmp', 'web-screens', 'e2e');
mkdirSync(shots, { recursive: true });

// window.__gt3 is typed by src/race/test-api.ts.
import type {} from '../src/race/test-api';
import type { InspectionClaim } from '../src/data/inspection-types';

/** The inspection fixture, as much of it as the audit test reads. */
interface InspectionFixture {
  claims: (InspectionClaim & { design_value?: number; counterfactual_value?: number })[];
  scores: { rationale_accuracy: { value: number | null } };
}

async function waitReady(page: Page) {
  await page.waitForFunction(() => window.__gt3?.ready === true, null, { timeout: 30_000 });
}

/** A cheap fingerprint of the canvas pixels. */
function canvasPrint(page: Page): Promise<{ hash: number; lit: number }> {
  return page.evaluate(() => {
    const src = document.querySelector<HTMLCanvasElement>('[data-testid=race-canvas]');
    if (!src) throw new Error('no canvas');
    const c = document.createElement('canvas');
    c.width = 320;
    c.height = 180;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('no 2d');
    ctx.drawImage(src, 0, 0, c.width, c.height);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let hash = 0;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) {
      const v = (d[i] ?? 0) + (d[i + 1] ?? 0) + (d[i + 2] ?? 0);
      if (v > 150) lit++;
      hash = (Math.imul(hash, 31) + v) | 0;
    }
    return { hash, lit };
  });
}

test('the full user path: home, garage, start a race, watch, build history', async ({ page }) => {
  // Several page loads and two WebGL scenes; give it room on a busy machine.
  test.slow();
  await page.goto('?fixtures=1#/');
  await expect(page.getByTestId('screen-home')).toBeVisible();
  await expect(page.getByTestId('connect-http')).toContainText('claude mcp add --transport http');
  await expect(page.getByTestId('connect-stdio')).toContainText('claude mcp add gt3 --');
  await page.getByTestId('connect-tab-codex').click();
  await expect(page.getByTestId('connect-http')).toContainText('codex mcp add gt3 --url');
  await expect(page.getByTestId('connect-stdio')).toContainText('codex mcp add gt3 --');
  await page.screenshot({ path: join(shots, 'home.png') });

  await page.getByTestId('nav-garage').click();
  await expect(page.getByTestId('screen-garage')).toBeVisible();
  await expect(page.getByTestId('garage-card')).toHaveCount(8);
  await page.screenshot({ path: join(shots, 'garage.png') });

  await page.getByTestId('select-all').click();
  await page.getByTestId('start-race').click();
  await expect(page.getByTestId('screen-race')).toHaveAttribute('data-state', 'ready');
  await waitReady(page);
  await expect(page.getByTestId('tower-row')).toHaveCount(8);
  await expect(page.getByTestId('minimap')).toBeVisible();
  await expect(page.getByTestId('lap-counter')).toContainText('1');

  await page.evaluate(() => {
    window.__gt3?.setSpeed(4);
    window.__gt3?.play();
  });
  const a = await canvasPrint(page);
  await page.waitForTimeout(1500);
  const b = await canvasPrint(page);
  expect(a.lit).toBeGreaterThan(200);
  expect(b.lit).toBeGreaterThan(200);
  expect(b.hash).not.toBe(a.hash);
  expect(await page.evaluate(() => window.__gt3?.time() ?? 0)).toBeGreaterThan(1);
  await page.screenshot({ path: join(shots, 'race.png') });

  await page.getByTestId('nav-garage').click();
  await expect(page.getByTestId('screen-garage')).toBeVisible();
  await page
    .locator(
      '[data-testid=garage-card][data-entry-id=ent_grip_monster] [data-testid=garage-card-link]',
    )
    .click();
  await expect(page.getByTestId('screen-entry')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('build-history')).toBeVisible();
  await page.getByTestId('history-step').first().click();
  await expect(page.getByTestId('history-position')).toContainText('Run 1');
  await page.getByTestId('history-next').click();
  await expect(page.getByTestId('history-changes')).toContainText('Changed from run 1');
  await expect(page.getByTestId('run-telemetry')).toBeVisible();
  await waitReady(page);
  await page.screenshot({ path: join(shots, 'entry.png'), fullPage: true });
});

/** Full-resolution pixels of the race canvas, hashed. */
async function canvasHash(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid=race-canvas]')!;
    const o = document.createElement('canvas');
    o.width = c.width;
    o.height = c.height;
    const x = o.getContext('2d')!;
    x.drawImage(c, 0, 0);
    const d = x.getImageData(0, 0, o.width, o.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i++) h = (Math.imul(h, 31) + d[i]!) | 0;
    return h;
  });
}

/** The stage's DOM overlay as markup (the canvas element itself excluded). */
function stageMarkup(page: Page): Promise<string> {
  return page.evaluate(() =>
    document
      .querySelector('[data-testid=race-stage]')!
      .outerHTML.replace(/<canvas[^>]*>/, '')
      .replace(/ style=""/g, ''),
  );
}

/** Pixels that differ between two screenshots of the stage, and the largest channel difference. */
async function screenshotDiff(
  page: Page,
  a: Buffer,
  b: Buffer,
): Promise<{ pixels: number; max: number }> {
  const decoder = await page.context().newPage();
  const r = await decoder.evaluate(
    async ([a64, b64]) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((res) => {
          const img = new Image();
          img.onload = () => res(img);
          img.src = `data:image/png;base64,${src}`;
        });
      const [ia, ib] = await Promise.all([load(a64!), load(b64!)]);
      const c = document.createElement('canvas');
      c.width = ia.width;
      c.height = ia.height;
      const x = c.getContext('2d')!;
      x.drawImage(ia, 0, 0);
      const da = x.getImageData(0, 0, c.width, c.height).data;
      x.clearRect(0, 0, c.width, c.height);
      x.drawImage(ib, 0, 0);
      const db = x.getImageData(0, 0, c.width, c.height).data;
      let pixels = 0;
      let max = 0;
      for (let i = 0; i < da.length; i += 4) {
        const d = Math.max(
          Math.abs(da[i]! - db[i]!),
          Math.abs(da[i + 1]! - db[i + 1]!),
          Math.abs(da[i + 2]! - db[i + 2]!),
        );
        if (d > 0) pixels++;
        max = Math.max(max, d);
      }
      return { pixels, max };
    },
    [a.toString('base64'), b.toString('base64')],
  );
  await decoder.close();
  return r;
}

test('a seek always draws the same whole-stage frame, banner and camera switch included', async ({
  page,
}) => {
  test.slow();
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__gt3?.pause());
  // A moment inside the last fastest-lap banner's window, read from the replay.
  const replay = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'fixtures', 'race-8.replay.json'), 'utf8'),
  ) as { events: { type: string; t_s: number }[]; frame_count: number; dt_s: number };
  const flashes = replay.events.filter((e) => e.type === 'fastest_lap');
  const at = flashes[flashes.length - 1]!.t_s + 1.5;
  const elsewhere = [(replay.frame_count - 1) * replay.dt_s - 1, 3];
  await page.evaluate((t) => window.__gt3?.seek(t), at);
  await expect(page.getByTestId('fastest-lap-flash')).toBeVisible();
  const stage = page.getByTestId('race-stage');
  const shotA = await stage.screenshot({ animations: 'disabled' });
  const canvasA = await canvasHash(page);
  const markupA = await stageMarkup(page);
  const tower = await page.evaluate(() =>
    window.__gt3?.state()?.order.map((r) => `${r.car_id} ${r.gap}`),
  );
  for (const t of elsewhere) await page.evaluate((t) => window.__gt3?.seek(t), t);
  await page.evaluate((t) => window.__gt3?.seek(t), at);
  // The frame the renderer drew and every overlay element are identical.
  expect(await canvasHash(page)).toBe(canvasA);
  expect(await stageMarkup(page)).toBe(markupA);
  expect(
    await page.evaluate(() => window.__gt3?.state()?.order.map((r) => `${r.car_id} ${r.gap}`)),
  ).toEqual(tower);
  // On screen, Chrome's compositor may anti-alias a rounded panel corner or a
  // scrubber dot a few pixels differently depending on what it drew before;
  // allow that much and no more (the stage is 1.35 million pixels).
  const diff = await screenshotDiff(
    page,
    shotA,
    await stage.screenshot({ animations: 'disabled' }),
  );
  expect(diff.pixels).toBeLessThanOrEqual(64);
  // A camera switch while paused shows the settled view at once.
  await page.getByTestId('camera-pack').click();
  // Let the next two animation frames draw the switch, then nothing may move.
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))),
  );
  const packNow = await canvasHash(page);
  await page.waitForTimeout(900);
  expect(await canvasHash(page)).toBe(packNow);
});

test('the opening grid clears the timing tower at 1280x720, every car and every label', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__gt3?.pause());
  for (const t of [0, 0.25, 0.5]) {
    await page.evaluate((t) => window.__gt3?.seek(t), t);
    const got = await page.evaluate(() => {
      const stage = document.querySelector<HTMLElement>('[data-testid=race-stage]')!;
      const o = stage.getBoundingClientRect();
      const box = (el: Element) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height };
      };
      const tower = box(stage.querySelector('.tower')!);
      const labels = [...stage.querySelectorAll<HTMLElement>('.car-label')].map((el) => ({
        ...box(el),
        shown: el.style.opacity === '1',
      }));
      const s = window.__gt3!.state()!;
      const v = s.view!;
      const cars = s.cars.map((c) => ({
        x: (c.x - v.cx) * v.zoom + v.width / 2,
        y: (c.y - v.cy) * v.zoom + v.height / 2,
        // Half a GT car's length on screen: the body reaches this far at any heading.
        r: 2.4 * v.zoom,
      }));
      return { tower, labels, cars, width: v.width, height: v.height };
    });
    const hits = (a: { x: number; y: number; w: number; h: number }) =>
      a.x < got.tower.x + got.tower.w &&
      got.tower.x < a.x + a.w &&
      a.y < got.tower.y + got.tower.h &&
      got.tower.y < a.y + a.h;
    expect(got.cars).toHaveLength(8);
    got.cars.forEach((c, i) => {
      const body = { x: c.x - c.r, y: c.y - c.r, w: c.r * 2, h: c.r * 2 };
      expect(hits(body), `t=${t} car ${i} under the tower`).toBe(false);
      expect(c.x > 0 && c.x < got.width && c.y > 0 && c.y < got.height).toBe(true);
    });
    got.labels.forEach((l, i) => {
      expect(l.shown, `t=${t} label ${i} shown`).toBe(true);
      expect(hits(l), `t=${t} label ${i} under the tower`).toBe(false);
    });
  }
});

test('a contact is named at full strength from its first frame', async ({ page }) => {
  const replay = JSON.parse(
    readFileSync(join(import.meta.dirname, '..', 'fixtures', 'race-8.replay.json'), 'utf8'),
  ) as { events: { type: string; t_s: number; intensity?: number }[] };
  const first = replay.events.find((e) => e.type === 'contact' && (e.intensity ?? 0) >= 0.25)!;
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__gt3?.pause());
  await page.evaluate((t) => window.__gt3?.seek(t), first.t_s);
  const flash = page.getByTestId('contact-flash');
  await expect(flash).toBeVisible();
  // No fade to wait through: the impact frame names both cars at full strength.
  expect(await flash.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  const codes = flash.locator('.fastest-flash__code');
  await expect(codes).toHaveCount(2);
  for (const c of await codes.all())
    expect(await c.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
});

test('keyboard controls playback, and Space on a focused button presses the button', async ({
  page,
}) => {
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__gt3?.pause());
  await expect.poll(() => page.evaluate(() => window.__gt3?.state()?.playing)).toBe(false);
  await page.locator('body').press('4');
  expect(await page.evaluate(() => window.__gt3?.state()?.speed)).toBe(8);
  await page.locator('body').press(' ');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'playing');
  await page.locator('body').press(' ');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'paused');
  const t = await page.evaluate(() => window.__gt3?.time() ?? 0);
  await page.locator('body').press('ArrowRight');
  expect(await page.evaluate(() => window.__gt3?.time() ?? 0)).toBeCloseTo(t + 5, 5);
  // Focus a camera button and press Space: the button acts, playback does not toggle.
  await page.getByTestId('camera-pack').focus();
  await page.keyboard.press(' ');
  await expect(page.getByTestId('camera-pack')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'paused');
});

function p95(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(0.95 * (s.length - 1))] ?? Infinity;
}

test('render time p95 is under 16 ms late in a mark-heavy 8-car, 10-lap race', async ({ page }) => {
  test.slow();
  await page.goto('?fixtures=1#/race/stress');
  await waitReady(page);
  const r = await page.evaluate(async () => {
    const p = window.__gt3!;
    p.pause();
    const d = p.state()!.duration;
    // A direct seek to the finish bakes every mark laid in the race.
    let t0 = performance.now();
    p.seek(d);
    const seekEndMs = performance.now() - t0;
    t0 = performance.now();
    p.seek(d * 0.1);
    const seekBackMs = performance.now() - t0;
    p.seek(d * 0.8);
    p.setSpeed(2);
    const n0 = p.frameTimes().length;
    const i0 = p.frameIntervals().length;
    p.play();
    await new Promise((res) => setTimeout(res, 10_000));
    p.pause();
    const times = p.frameTimes().slice(n0 - p.frameTimes().length || undefined);
    const intervals = p.frameIntervals().slice(i0 - p.frameIntervals().length || undefined);
    return {
      seekEndMs,
      seekBackMs,
      times,
      intervals,
      t: p.time(),
      d,
      cars: p.state()!.order.length,
    };
  });
  const renderP95 = p95(r.times);
  const intervalP95 = p95(r.intervals);
  const fps = r.intervals.length / (r.intervals.reduce((a, b) => a + b, 0) / 1000);
  console.log(
    `stress race (${r.cars} cars): seek to end ${r.seekEndMs.toFixed(0)} ms, seek back ${r.seekBackMs.toFixed(0)} ms; ` +
      `late-race render p95 ${renderP95.toFixed(2)} ms over ${r.times.length} frames; ` +
      `delivered frame interval p95 ${intervalP95.toFixed(1)} ms, ${fps.toFixed(1)} fps`,
  );
  expect(r.cars).toBe(8);
  expect(r.t).toBeGreaterThan(r.d * 0.8);
  expect(r.times.length).toBeGreaterThan(60);
  expect(renderP95).toBeLessThan(16);
});

test('the home preview has a pause control and starts paused under reduced motion', async ({
  browser,
}) => {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto('?fixtures=1#/');
  await waitReady(page);
  const toggle = page.getByTestId('preview-toggle');
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.__gt3?.time())).toBe(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'playing');
  await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  await context.close();
});

test('reduced motion: tower rows snap while playing, overlays fade without travel', async ({
  browser,
}) => {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__gt3?.play());
  const row = page.locator('.tower-row').first();
  await expect(row).toBeVisible();
  expect(await row.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  await page.evaluate(() => window.__gt3?.pause());
  await page.getByTestId('results-toggle').click();
  const results = page.getByTestId('race-results');
  await expect(results).toBeVisible();
  // The fade stays; the travel distance is zero.
  expect(
    await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--shift').trim(),
    ),
  ).toBe('0px');
  await page.getByTestId('results-toggle').click();
  // Closed at once (the toggle's state), then gone when its fade has run.
  await expect(page.getByTestId('results-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(results).toHaveCount(0, { timeout: 15_000 });
  await context.close();
});

test('every screen renders', async ({ page }) => {
  for (const [route, id] of [
    ['#/standings', 'screen-standings'],
    ['#/workshop', 'screen-workshop'],
  ] as const) {
    await page.goto(`?fixtures=1${route}`);
    await expect(page.getByTestId(id)).toBeVisible();
    // The screen's data is in (no loading state) and its fonts are ready before the still.
    await expect(page.getByTestId('loading-state')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(shots, `${id.replace('screen-', '')}.png`),
      fullPage: true,
    });
  }
  await expect(page.getByTestId('session-view')).toBeVisible();
  await page.goto('?fixtures=1#/standings');
  await expect(page.getByTestId('standings-row')).toHaveCount(8);
  await page.getByTestId('sort-rating').click();
  // Highest rating first, and the ratings are not all the same, so the order means something.
  const ratings = (await page.getByTestId('standings-rating').allTextContents()).map(Number);
  expect(ratings.every(Number.isFinite)).toBe(true);
  expect(new Set(ratings).size).toBeGreaterThan(1);
  expect(ratings).toEqual([...ratings].sort((a, b) => b - a));
});

test('a track-limits penalty shows in the tower, the lower third, the scrubber, and the results', async ({
  page,
}) => {
  await page.goto('?fixtures=1#/race/penalties');
  await waitReady(page);
  await page.evaluate(() => window.__gt3?.pause());
  const replay = (await page.evaluate(() =>
    fetch('fixture-data/penalties.replay.json').then((r) => r.json()),
  )) as { events: { type: string; t_s: number; car: number }[] } | null;
  const first = replay?.events.find((e) => e.type === 'penalty');
  expect(first).toBeTruthy();
  await page.evaluate((t) => window.__gt3?.seek(t), first!.t_s + 0.5);
  await expect(page.getByTestId('penalty-flash')).toBeVisible();
  await expect(page.getByTestId('penalty-flash')).toContainText('+5 s');
  await expect(page.getByTestId('tower-penalty')).toHaveCount(1);
  const order = await page.evaluate(() => window.__gt3?.state()?.order ?? []);
  expect(order.filter((r) => r.penalty > 0).map((r) => r.penalty)).toEqual([5]);
  await expect(page.locator('.scrub__mark--penalty')).toHaveCount(3);
  // Long after the moment, the banner has gone and the mark stays.
  await page.evaluate((t) => window.__gt3?.seek(t), first!.t_s + 8);
  await expect(page.getByTestId('penalty-flash')).toHaveCount(0);
  await expect(page.getByTestId('tower-penalty')).toHaveCount(1);
  await page.evaluate(() => window.__gt3?.seek(window.__gt3.state()!.duration));
  await page.getByTestId('results-toggle').click();
  await expect(page.getByTestId('result-penalty')).toHaveCount(6);
  await page.screenshot({ path: join(shots, 'race-penalties.png') });
});

test('the inspection tab: verdicts, a claim, and the ghost laps on the deterministic clock', async ({
  page,
}) => {
  test.slow();
  // The claims, found by what they are, so a regenerated fixture moves only the numbers.
  const audit = (
    JSON.parse(
      readFileSync(join(import.meta.dirname, '..', 'fixtures', 'inspections.json'), 'utf8'),
    ) as Record<string, InspectionFixture>
  )['ent_volt_arrow']!;
  const claimWhere = (what: string, pred: (c: InspectionFixture['claims'][number]) => boolean) => {
    const c = audit.claims.find(pred);
    if (!c) throw new Error(`The inspection fixture has no claim that ${what}`);
    return c;
  };
  const sector = claimWhere(
    'is a no-effect sector-time claim',
    (c) => c.verdict === 'no_effect' && c.entry.expected_effect.metric === 'sector_time',
  );
  const lap = claimWhere(
    'is a supported best-lap claim',
    (c) => c.verdict === 'supported' && c.entry.expected_effect.metric === 'lap_time',
  );
  const unchanged = claimWhere(
    'names a parameter that did not change',
    (c) => c.verdict === 'untestable' && c.unchanged.length > 0,
  );
  await page.goto(`?fixtures=1#/entries/ent_volt_arrow?tab=audit&claim=${sector.index}`);
  await expect(page.getByTestId('screen-entry')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByTestId('audit')).toHaveAttribute('data-status', 'complete');
  await expect(page.getByTestId('claim-row')).toHaveCount(audit.claims.length);
  await expect(page.getByTestId('score-accuracy')).toContainText(
    `${Math.round(audit.scores.rationale_accuracy.value! * 100)}%`,
  );
  // Every verdict appears, each with its own mark.
  for (const v of ['supported', 'contradicted', 'no_effect', 'untestable'])
    await expect(page.locator(`[data-testid=claim-row][data-verdict=${v}]`).first()).toBeVisible();

  // A sector-time claim: the laps start before the sector and are level at its entry.
  await expect(page.getByTestId('claim-detail')).toHaveAttribute('data-verdict', 'no_effect');
  await expect(page.getByTestId('ghost-readout')).toBeVisible();
  await waitReady(page);
  await page.evaluate(() => window.__gt3!.pause());
  const start = await page.evaluate(() => window.__gt3!.time());
  expect(start).toBeGreaterThan(30);
  await expect(page.getByTestId('minimap-section')).toBeAttached();
  await page.evaluate((t) => window.__gt3!.seek(t), start + 2.5);
  expect((await page.evaluate(() => window.__gt3!.state()!.ghost))!.gap_m).toBeLessThan(0.2);

  // The same time always draws the same frame and the same gap.
  await page.evaluate((t) => window.__gt3!.seek(t), start + 9);
  const a = await canvasPrint(page);
  const gapA = await page.evaluate(() => window.__gt3!.state()!.ghost);
  await page.evaluate(() => window.__gt3!.seek(5));
  await page.evaluate((t) => window.__gt3!.seek(t), start + 9);
  const b = await canvasPrint(page);
  expect(b.hash).toBe(a.hash);
  expect(await page.evaluate(() => window.__gt3!.state()!.ghost)).toEqual(gapA);
  // Inside the noise floor: the two cars stay within a few hundredths.
  expect(gapA!.gap_s ?? 0).toBeLessThan(0.02);
  await page.screenshot({ path: join(shots, 'audit.png'), fullPage: true });

  // Swapping which car is solid changes the picture, not the time or the gap.
  await page.getByTestId('ghost-solid-reverted').click();
  await expect(page.getByTestId('ghost-solid-reverted')).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.__gt3!.pause());
  const after = await page.evaluate(() => window.__gt3!.state()!);
  expect(after.t).toBeCloseTo(start + 9, 6);
  expect(after.ghost!.ghost_car).toBe(0);
  expect(after.ghost!.gap_s).toBe(gapA!.gap_s);
  expect((await canvasPrint(page)).hash).not.toBe(a.hash);

  // A supported lap-time claim: as the reverted car ends its best lap the
  // design is ahead by the measured effect (both best laps started level).
  await page
    .locator('[data-testid=claim-row]')
    .nth(lap.index - 1)
    .click();
  await expect(page.getByTestId('claim-detail')).toHaveAttribute('data-verdict', 'supported');
  await expect(page).toHaveURL(new RegExp(`tab=audit&claim=${lap.index}$`));
  await waitReady(page);
  await page.evaluate(() => window.__gt3!.pause());
  const lapStart = await page.evaluate(() => window.__gt3!.time());
  const slower = Math.max(lap.design_value!, lap.counterfactual_value!);
  await page.evaluate((t) => window.__gt3!.seek(t), lapStart + 2.5 + slower);
  const lapGap = await page.evaluate(() => window.__gt3!.state()!.ghost);
  expect(lapGap!.ahead).toBe(0);
  expect(Math.abs(lapGap!.gap_s! - Math.abs(lap.effect!))).toBeLessThan(0.02);
  await expect(page.getByTestId('ghost-gap-s')).toHaveText(`${lapGap!.gap_s!.toFixed(3)} s`);

  // Another claim: one naming a parameter that did not change is untestable,
  // with nothing to replay.
  await page
    .locator('[data-testid=claim-row]')
    .nth(unchanged.index - 1)
    .click();
  await expect(page.getByTestId('claim-detail')).toHaveAttribute('data-verdict', 'untestable');
  await expect(page.getByTestId('claim-measured')).toContainText('Nothing was run');
  await expect(page.getByTestId('ghost-laps')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`tab=audit&claim=${unchanged.index}$`));

  // Standings: the inspection per pair, in its own section.
  await page.getByTestId('nav-standings').click();
  await expect(page.getByTestId('audit-pairs')).toBeVisible();
  await expect(page.getByTestId('audit-pair-row')).toHaveCount(4);
});
