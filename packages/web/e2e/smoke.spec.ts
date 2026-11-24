import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const shots = join(import.meta.dirname, '..', '..', '..', '.tmp', 'web-screens', 'e2e');
mkdirSync(shots, { recursive: true });

declare global {
  interface Window {
    __paddock?: {
      ready: boolean;
      seek(t: number): void;
      play(): void;
      pause(): void;
      setSpeed(n: number): void;
      time(): number;
      frameTimes(): number[];
      state(): {
        order: { car_id: string; gap: string; position: number }[];
        lap: number;
        speed: number;
      } | null;
    };
  }
}

async function waitReady(page: Page) {
  await page.waitForFunction(() => window.__paddock?.ready === true, null, { timeout: 30_000 });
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
  await page.goto('?fixtures=1#/');
  await expect(page.getByTestId('screen-home')).toBeVisible();
  await expect(page.getByTestId('connect-command')).toContainText('claude mcp add');
  await page.getByTestId('connect-tab-codex').click();
  await expect(page.getByTestId('connect-command')).toContainText('codex mcp add');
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
    window.__paddock?.setSpeed(4);
    window.__paddock?.play();
  });
  const a = await canvasPrint(page);
  await page.waitForTimeout(1500);
  const b = await canvasPrint(page);
  expect(a.lit).toBeGreaterThan(200);
  expect(b.lit).toBeGreaterThan(200);
  expect(b.hash).not.toBe(a.hash);
  expect(await page.evaluate(() => window.__paddock?.time() ?? 0)).toBeGreaterThan(1);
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

test('a seek always draws the same frame', async ({ page }) => {
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__paddock?.pause());
  await page.evaluate(() => window.__paddock?.seek(42));
  const first = await canvasPrint(page);
  const tower = await page.evaluate(() =>
    window.__paddock?.state()?.order.map((r) => `${r.car_id} ${r.gap}`),
  );
  await page.evaluate(() => window.__paddock?.seek(90));
  await page.evaluate(() => window.__paddock?.seek(3));
  await page.evaluate(() => window.__paddock?.seek(42));
  expect(await canvasPrint(page)).toEqual(first);
  expect(
    await page.evaluate(() => window.__paddock?.state()?.order.map((r) => `${r.car_id} ${r.gap}`)),
  ).toEqual(tower);
  const rows = page.getByTestId('tower-row');
  await expect(rows.first()).toBeVisible();
});

test('keyboard controls playback', async ({ page }) => {
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  await page.evaluate(() => window.__paddock?.pause());
  await page.keyboard.press('4');
  expect(await page.evaluate(() => window.__paddock?.state()?.speed)).toBe(8);
  await page.keyboard.press(' ');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'playing');
  await page.keyboard.press(' ');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'paused');
  const t = await page.evaluate(() => window.__paddock?.time() ?? 0);
  await page.keyboard.press('ArrowRight');
  expect(await page.evaluate(() => window.__paddock?.time() ?? 0)).toBeCloseTo(t + 5, 5);
});

test('frame render time p95 is under 16 ms with 8 cars', async ({ page }) => {
  await page.goto('?fixtures=1#/race/sample');
  await waitReady(page);
  const p95 = await page.evaluate(async () => {
    const p = window.__paddock!;
    p.seek(0);
    p.setSpeed(2);
    p.play();
    const start = p.frameTimes().length;
    await new Promise((r) => setTimeout(r, 12_000));
    const ft = p
      .frameTimes()
      .slice(start === 0 ? 0 : -Math.max(1, p.frameTimes().length - start))
      .slice(-600);
    const s = [...ft].sort((x, y) => x - y);
    return { p95: s[Math.floor(0.95 * (s.length - 1))] ?? Infinity, n: s.length };
  });
  console.log(`frame times: p95 ${p95.p95.toFixed(2)} ms over ${p95.n} frames`);
  expect(p95.n).toBeGreaterThan(60);
  expect(p95.p95).toBeLessThan(16);
});

test('every screen renders', async ({ page }) => {
  for (const [route, id] of [
    ['#/standings', 'screen-standings'],
    ['#/workshop', 'screen-workshop'],
  ] as const) {
    await page.goto(`?fixtures=1${route}`);
    await expect(page.getByTestId(id)).toBeVisible();
    await page.waitForTimeout(1200);
    await page.screenshot({
      path: join(shots, `${id.replace('screen-', '')}.png`),
      fullPage: true,
    });
  }
  await expect(page.getByTestId('session-view')).toBeVisible();
  await page.goto('?fixtures=1#/standings');
  await expect(page.getByTestId('standings-row')).toHaveCount(8);
  await page.getByTestId('sort-rating').click();
  const first = await page.getByTestId('standings-row').first().getAttribute('data-entry-id');
  expect(first).toBe('ent_soft_sprinter');
});
