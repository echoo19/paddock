/**
 * The drive in the exported page (SPEC "The driver", BUILD Phase 10), from disk with the network
 * off: the driven race with the network's panel and the radio calls at the moment they took effect,
 * the one table of the three runs, the driver in the agent view before any reveal, and the model
 * view's drives. The drive's replay loads only when the drive is opened.
 *
 * Stills go to artifacts/screens/phase10/ with GT3_SCREENS=1, otherwise to .tmp/web-screens/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import type {} from '../src/race/test-api';
import { shotsDir } from '../e2e/shots';
import { still } from '../e2e/capture';

const repo = join(import.meta.dirname, '..', '..', '..');
const B3 = join(repo, '.tmp', 'showcase-fixture-3');
const shots = shotsDir('phase10');

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(B3, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

const index = () => readData<Showcase>('data/index.js');
function drive() {
  for (const row of index().teams) {
    const doc = readData<ShowcaseTeam>(row.document);
    if (doc.driving?.state === 'finished' && (doc.driving.radio?.calls.length ?? 0) > 1)
      return { row, doc, d: doc.driving };
  }
  throw new Error('no finished drive with two calls in the bundle');
}

test.beforeAll(() => {
  if (!existsSync(join(B3, 'index.html')))
    throw new Error(`No bundle at ${B3}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
});

async function open(page: Page, hash: string): Promise<string[]> {
  const root = pathToFileURL(B3).href + '/';
  await page.context().setOffline(true);
  const requested: string[] = [];
  page.on('request', (r) => requested.push(r.url().slice(root.length)));
  page.on('pageerror', (e) => requested.push(`pageerror: ${e.message}`));
  await page.goto(pathToFileURL(join(B3, 'index.html')).href + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return requested;
}

test('the team links its drive and loads no drive replay until it is opened', async ({ page }) => {
  const { row, d } = drive();
  const requested = await open(page, `#/team/${row.session_id}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('drive-link')).toBeVisible();
  expect(requested.some((u) => u.includes(d.replay!.run_id))).toBe(false);
  await page.getByTestId('drive-link').click();
  await expect(page.getByTestId('drive-panel')).toBeVisible();
  expect(requested.filter((u) => u.includes(d.replay!.run_id))).toHaveLength(1);
  expect(requested.filter((u) => u.startsWith('pageerror'))).toEqual([]);
});

test('the panel follows the race: the command in force and each call at its moment', async ({
  page,
}) => {
  const { row, d } = drive();
  const calls = d.radio.calls;
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `#/team/${row.session_id}/drive`);
  await expect(page.getByTestId('drive-panel')).toBeVisible();
  await page.waitForFunction(() => window.__gt3?.ready === true);
  const seek = async (t: number) => {
    await page.evaluate((x) => {
      window.__gt3!.pause();
      window.__gt3!.seek(x);
    }, t);
    await page.waitForTimeout(150);
  };
  // Just before the first call: nothing has arrived and balanced is in force.
  await seek(calls[0]!.effect_t_s! - 0.5);
  await expect(page.getByTestId('drive-call')).toHaveCount(0);
  await expect(page.getByTestId('drive-command')).toContainText('Balanced');
  // At it, and between the calls: one call.
  await seek(calls[0]!.effect_t_s! + 0.2);
  await expect(page.getByTestId('drive-call')).toHaveCount(1);
  // Mid-race, past the last call: every call, the latest first.
  const mid = Math.min(calls.at(-1)!.effect_t_s! + 8, (d.runs!.driven.total_time_s ?? 300) - 5);
  await seek(mid);
  await expect(page.getByTestId('drive-call')).toHaveCount(calls.length);
  await expect(page.getByTestId('drive-call').first()).toHaveAttribute('data-latest', 'true');
  await still(page, join(shots, 'drive-panel-mid-race-1440.png'), {
    surface: 'drive-panel',
    row: /The instinct/,
  });
  await page.getByTestId('drive-view').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'drive-view-1440.png'), {
    surface: 'drive-view',
    row: /The drive/,
  });
  await page.getByTestId('drive-figures').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'drive-figures-1440.png'), {
    surface: 'drive-figures',
    row: /One car on one seed/,
  });
});

test('the drive at a phone’s width', async ({ page }) => {
  const { row } = drive();
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `#/team/${row.session_id}/drive`);
  await expect(page.getByTestId('drive-panel')).toBeVisible();
  await page.waitForFunction(() => window.__gt3?.ready === true);
  await page.evaluate(() => {
    window.__gt3!.pause();
    window.__gt3!.seek(150);
  });
  await page.waitForTimeout(150);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId('drive-view').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'drive-view-390.png'), { surface: 'drive-view', row: /The drive/ });
  await page.getByTestId('drive-panel').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'drive-panel-390.png'), {
    surface: 'drive-panel',
    row: /The reasoning/,
  });
});

test('the driver’s agent view opens before any reveal', async ({ page }) => {
  const { row, doc } = drive();
  const driver = doc.agents.find((a) => a.agent === 'driver')!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `#/team/${row.session_id}/agent/driver`);
  await expect(page.getByTestId('agent-step')).toHaveCount(driver.steps.length);
  await expect(page.getByTestId('agent-sealed')).toHaveCount(0);
  // The team's own agents stay sealed.
  await page.getByTestId('agent-link-aero').click();
  await expect(page.getByTestId('agent-sealed')).toBeVisible();
  await page.getByTestId('agent-link-driver').click();
  await expect(page.getByTestId('agent-step')).toHaveCount(driver.steps.length);
  await page.getByTestId('agent-strip').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'driver-agent-view-1440.png'), {
    surface: 'agent-steps',
    row: /Driver/,
  });
});

test('the model view gives each model’s drives, before any reveal', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, '#/analysis/models');
  const by = index().report.driving!.by_model;
  await expect(page.getByTestId('driving-table').locator('tbody tr')).toHaveCount(by.length);
  await page.getByTestId('models-driving').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'model-view-driving-1440.png'), {
    surface: 'models-driving',
    row: /The drives/,
  });
});
