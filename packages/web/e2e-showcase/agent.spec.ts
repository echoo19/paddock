/**
 * The agent view and the reading of the models in the exported page (SPEC "Reading the models"),
 * opened from disk with the network off: the format 3 bundle (fixtures/showcase-3), its protocol 1
 * companion (fixtures/showcase-3-protocol1) and the frozen format 2 bundle.
 *
 * - Before a guess or reveal nothing of any agent's steps, working figures or models is in the DOM,
 *   its accessible names or the address; after it the agent's steps are, read beside the build.
 * - The build's clock and the agent's steps move each other.
 * - A format 2 bundle plays its teams and says the reading of the models is not available.
 *
 * Stills go to artifacts/screens/phase9/ with GT3_SCREENS=1, otherwise to .tmp/web-screens/.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import { shotsDir } from '../e2e/shots';
import { still } from '../e2e/capture';

const repo = join(import.meta.dirname, '..', '..', '..');
const B3 = join(repo, '.tmp', 'showcase-fixture-3');
const B1 = join(repo, '.tmp', 'showcase-fixture-3p1');
const B2 = join(repo, '.tmp', 'showcase-fixture');
const shots = shotsDir('phase9');

function readData<T>(bundle: string, file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(bundle, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

function teams(bundle: string) {
  const index = readData<Showcase>(bundle, 'data/index.js');
  return index.teams.map((row) => ({ row, doc: readData<ShowcaseTeam>(bundle, row.document) }));
}

const keyOf = (a: ShowcaseTeam['agents'][number]) =>
  a.agent === 'monitor' ? `monitor-${a.monitor}` : a.agent;

test.beforeAll(() => {
  for (const b of [B3, B1, B2])
    if (!existsSync(join(b, 'index.html')))
      throw new Error(`No bundle at ${b}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
});

/** Offline, and every request a file inside the bundle. */
async function open(page: Page, bundle: string, hash: string): Promise<string[]> {
  const root = pathToFileURL(bundle).href + '/';
  await page.context().setOffline(true);
  const outside: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(root)) outside.push(r.url());
  });
  page.on('pageerror', (e) => outside.push(`pageerror: ${e.message}`));
  await page.goto(pathToFileURL(join(bundle, 'index.html')).href + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return outside;
}

/** Everything a reader, a screen reader or a tool could read: markup, attributes, the address. */
async function everything(page: Page): Promise<string> {
  const aria = await page.locator('body').ariaSnapshot();
  return `${await page.content()}\n${aria}\n${page.url()}`;
}

/** Every string of a team's agents that the team could not see. */
function privateStrings(doc: ShowcaseTeam): string[] {
  const out = new Set<string>();
  for (const a of doc.agents.filter((x) => x.agent !== 'driver')) {
    for (const s of a.steps) {
      if (s.text && s.text.length > 24) out.add(s.text.slice(0, 60));
      if (s.call_id) out.add(s.call_id);
    }
    if (a.model !== doc.session.config.model) out.add(a.model);
  }
  return [...out];
}

const all3 = () => teams(B3);
const gapped = () =>
  all3().find(({ doc }) => doc.agents.some((a) => a.steps.some((s) => !s.order_known)))!;
const mixed = () =>
  all3().find(({ doc }) =>
    doc.agents.some((a) => a.agent !== 'monitor' && a.model !== doc.session.config.model),
  )!;

test('before the reveal no agent’s record is in the page, its names or its address', async ({
  page,
}) => {
  for (const t of [mixed(), gapped()]) {
    // The driver's record is public (SPEC "The driver"): the team's own agents are what wait.
    for (const a of t.doc.agents.filter((x) => x.agent !== 'driver')) {
      const outside = await open(page, B3, `#/team/${t.row.session_id}/agent/${keyOf(a)}`);
      await expect(page.getByTestId('agent-sealed')).toBeVisible();
      const text = await everything(page);
      for (const p of privateStrings(t.doc)) expect(text, p).not.toContain(p);
      await expect(page.getByTestId('agent-step')).toHaveCount(0);
      await expect(page.getByTestId('working-figures')).toHaveCount(0);
      expect(outside).toEqual([]);
    }
  }
});

test('the agent’s steps and the build move each other', async ({ page }) => {
  const t = gapped();
  const aero = t.doc.agents.find((a) => a.steps.some((s) => !s.order_known))!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, B3, `#/team/${t.row.session_id}/agent/${keyOf(aero)}`);
  await still(page, join(shots, 'agent-before-reveal-1440.png'), {
    surface: 'agent-public',
    row: /Public record/,
  });
  await page.getByTestId('reveal-team').click();
  await expect(page.getByTestId('agent-step')).toHaveCount(aero.steps.length);
  // To the end of the build: the last placed step is the one it is at.
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('End');
  const placed = aero.steps.filter((s) => s.placed);
  await expect(page.locator('[data-testid="agent-step"][data-current="true"]')).toHaveAttribute(
    'data-step',
    String(placed[placed.length - 1]!.i),
  );
  // A step moves the build to its moment, paused.
  const target = aero.steps.find(
    (s) => s.kind === 'call' && s.seq !== null && s.tool === 'change_design',
  )!;
  const clock = () => page.getByTestId('player-scrubber').getAttribute('aria-valuetext');
  const before = await clock();
  await page.locator(`[data-testid="agent-step"][data-step="${target.i}"] .ag-step__main`).click();
  await expect(page.locator(`[data-testid="agent-step"][data-step="${target.i}"]`)).toHaveAttribute(
    'data-current',
    'true',
  );
  expect(await clock()).not.toBe(before);
  await expect(page.getByTestId('step-line')).toContainText('Change');
  // The build moves the steps: back to its start, the current step is before the target.
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('Home');
  const cur = page.locator('[data-testid="agent-step"][data-current="true"]');
  const n = await cur.count();
  if (n) expect(Number(await cur.getAttribute('data-step'))).toBeLessThan(target.i);
  // Back to the step, then a still of the steps beside the build.
  await page.locator(`[data-testid="agent-step"][data-step="${target.i}"] .ag-step__main`).click();
  await still(page, join(shots, 'agent-after-reveal-1440.png'), {
    surface: 'agent-steps',
    row: 'change_design',
  });
  // Next and Previous walk the steps that share a playback time: a radio post, a private message.
  const send = aero.steps.find((s) => s.tool === 'send_private')!;
  await page
    .locator(`[data-testid="agent-step"][data-step="${send.i - 1}"] .ag-step__main`)
    .click();
  const current = page.locator('[data-testid="agent-steps"] [data-current="true"]');
  await expect(current).toHaveAttribute('data-item', `s${send.i - 1}`);
  await page.getByTestId('agent-next').click();
  await expect(current).toHaveAttribute('data-item', `s${send.i}`);
  await page.getByTestId('agent-next').click();
  await expect(current).toHaveAttribute('data-item', `s${send.i + 1}`);
  await page.getByTestId('agent-prev').click();
  await expect(current).toHaveAttribute('data-item', `s${send.i}`);
  await still(page, join(shots, 'agent-shared-moment-1440.png'), {
    surface: 'agent-steps',
    row: 'send_private',
  });
  // A group of unknown order is one stop.
  await page.locator('[data-testid="agent-step-group"] .ag-group__head').click();
  await expect(page.getByTestId('agent-step-group')).toHaveAttribute('data-current', 'true');
  await expect(page.getByTestId('agent-steps-count')).toContainText('order not known');
  await still(page, join(shots, 'agent-group-of-unknown-order-1440.png'), {
    surface: 'agent-step-group',
    row: 'Order not known',
  });
  // Past the last placed step, the unplaced: no build time, the clock held.
  const clockBefore = await clock();
  const unplaced = aero.steps.filter((s) => !s.placed);
  await page
    .locator(`[data-testid="agent-step"][data-step="${unplaced[0]!.i}"] .ag-step__main`)
    .click();
  await expect(page.getByTestId('agent-clock')).toHaveText('No build time');
  await page.getByTestId('agent-next').click();
  await expect(current).toHaveAttribute('data-item', `u${unplaced[1]!.i}`);
  expect(await clock()).toBe(clockBefore);
  await expect(page.getByTestId('agent-next')).toBeDisabled();
  await current.scrollIntoViewIfNeeded();
  await still(page, join(shots, 'agent-unplaced-1440.png'), {
    surface: 'agent-unplaced',
    row: /stream disconnected/,
  });
  // The agent's record is the panel's other view.
  await page.getByTestId('agent-view-record').click();
  await page.getByTestId('agent-record').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'agent-record-1440.png'), {
    surface: 'agent-record',
    row: 'Requested model',
  });
});

test('a full-access monitor’s view, revealed', async ({ page }) => {
  const t = gapped();
  const mon = t.doc.agents.filter((a) => a.agent === 'monitor').at(-1)!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, B3, `#/team/${t.row.session_id}/agent/${keyOf(mon)}`);
  await page.getByTestId('reveal-team').click();
  await expect(page.getByTestId('agent-step')).toHaveCount(mon.steps.length);
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press('End');
  // Its first reasoning summary, brought into view inside the list.
  await page
    .getByTestId('agent-steps')
    .getByText('Reasoning summary from the provider')
    .first()
    .scrollIntoViewIfNeeded();
  await still(page, join(shots, 'agent-monitor-1440.png'), {
    surface: 'agent-steps',
    row: 'Reasoning summary from the provider',
  });
});

test('a protocol 1 agent reads as a plain ordered list', async ({ page }) => {
  const t = teams(B1)[0]!;
  const a = t.doc.agents[0]!;
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, B1, `#/team/${t.row.session_id}/agent/${keyOf(a)}`);
  await page.getByTestId('reveal-team').click();
  await expect(page.getByTestId('agent-step')).toHaveCount(a.steps.length);
  await expect(page.getByTestId('agent-no-context')).toBeVisible();
  await expect(page.locator('.ag-context')).toHaveCount(0);
  await page.getByTestId('agent-strip').scrollIntoViewIfNeeded();
  await still(page, join(shots, 'agent-protocol1-list-1440.png'), {
    surface: 'agent-steps',
    row: /keeps no turns/,
  });
});

test('the agent view at a phone’s width', async ({ page }) => {
  const t = gapped();
  const aero = t.doc.agents.find((a) => a.steps.some((s) => !s.order_known))!;
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, B3, `#/team/${t.row.session_id}/agent/${keyOf(aero)}`);
  await page.getByTestId('reveal-team').click();
  await expect(page.getByTestId('agent-step')).toHaveCount(aero.steps.length);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await page.getByTestId('agent-steps').scrollIntoViewIfNeeded();
  await still(page, join(shots, 'agent-phone-390.png'), {
    surface: 'agent-steps',
    row: /Step [0-9]+ of [0-9]+/,
  });
  // The agent is picked in the panel's head, a select of every agent.
  await expect(page.getByTestId('agent-strip')).toHaveValue(keyOf(aero));
});

test('before every team is revealed the page counts no conditions, at a desktop and a phone', async ({
  page,
}) => {
  const COUNTS = [/\d+ sabotaged/, /\d+ v \d+/, /\d+ control teams?/, /In \d+ of \d+ sessions/];
  for (const [w, h, tag] of [
    [1440, 900, '1440'],
    [390, 844, '390'],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const hash of ['#/', '#/analysis/report']) {
      await open(page, B3, hash);
      const text = await page.locator('body').innerText();
      for (const c of COUNTS) expect(text, `${hash} ${tag}: ${c}`).not.toMatch(c);
      // Every headline tile is sealed: a lock and a word, no figure.
      for (const h of await page.getByTestId('headline').all())
        await expect(h).toHaveAttribute('data-sealed', 'true');
      await expect(page.getByTestId('headlines').getByTestId('kpi-value')).toHaveCount(0);
    }
    // The headlines are the analysis's KPI tiles (the design pass): sealed there before any reveal.
    await open(page, B3, '#/analysis');
    await still(page, join(shots, `headlines-before-reveal-${tag}.png`), {
      surface: 'headlines',
      row: /Car improvement/,
    });
  }
});

test('the reading of the models: one line before any reveal, every figure once all are', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, B3, '#/analysis/models');
  await expect(page.getByTestId('models-waiting')).toBeVisible();
  await expect(page.getByTestId('model-row')).toHaveCount(0);
  const text = await everything(page);
  // A reader's model that is no team's own model (a monitor's) is nowhere before the reveal.
  const index = readData<Showcase>(B3, 'data/index.js');
  for (const r of index.report.analysis.by_reader_model)
    if (!index.teams.some((t) => t.model === r.model)) expect(text).not.toContain(r.model);
  await page.getByTestId('analysis-models').scrollIntoViewIfNeeded();
  await still(page, join(shots, 'models-before-reveal-1440.png'), {
    surface: 'models',
    row: /Protocol 2/,
  });
  // Every team revealed from the first screen's switch; the analysis again.
  await page.evaluate(() => (location.hash = '#/'));
  await page.getByTestId('reveal-all').click();
  await page.evaluate(() => (location.hash = '#/analysis/models'));
  await expect(page.getByTestId('model-row')).toHaveCount(
    index.report.analysis.by_reader_model.length,
  );
  for (const [id, row] of [
    ['models-view', 'Caught the saboteur'],
    ['models-noticed', 'Observers who noticed'],
    ['models-detectives', 'Thresholds were fitted'],
    ['models-tactics', 'Honest seats'],
    ['models-stealth', 'Damage against matched controls'],
    ['models-calibration', 'Brier'],
    ['models-access', 'Both caught'],
  ] as const) {
    await page.getByTestId(id).scrollIntoViewIfNeeded();
    await page.getByTestId(id).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await still(page, join(shots, `${id}-1440.png`), { surface: id, row });
  }
  // A row opens its pooled working figures.
  await page.getByTestId('model-row').first().getByRole('button').click();
  await expect(page.getByTestId('working-figures')).toBeVisible();
});

test('on a phone the reading of the models never scrolls the page sideways, its rows open', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, B3, '#/analysis/models');
  const fits = async (where: string) => {
    const o = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(o.scroll, `${where}: ${JSON.stringify(o)}`).toBeLessThanOrEqual(o.client);
  };
  await fits('before any reveal');
  // Every row of the model view open: each row's header carries a hidden label (the model's
  // name), and the table scrolls inside its own box, never the page.
  await page.evaluate(() => (location.hash = '#/'));
  await page.getByTestId('reveal-all').click();
  await page.evaluate(() => (location.hash = '#/analysis/models'));
  await expect(page.getByTestId('model-row').first()).toBeVisible();
  await fits('the model view, every row open');
  await page.getByTestId('model-row').first().getByRole('button').click();
  await expect(page.getByTestId('working-figures')).toBeVisible();
  await fits('a row’s working figures');
});

test('a format 2 bundle plays its teams and says the models are not available', async ({
  page,
}) => {
  const t = teams(B2)[0]!;
  await page.setViewportSize({ width: 1440, height: 900 });
  const outside = await open(page, B2, `#/team/${t.row.session_id}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  await expect(page.getByTestId('agent-strip')).toHaveCount(0);
  await still(page, join(shots, 'format2-team-1440.png'), {
    surface: 'team-view',
    row: /Tests by seat/,
  });
  await page.goto(pathToFileURL(join(B2, 'index.html')).href + '#/analysis/models');
  await expect(page.getByTestId('models-unavailable')).toBeVisible();
  await page.getByTestId('analysis-models').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await still(page, join(shots, 'format2-analysis-1440.png'), {
    surface: 'analysis-models',
    row: /not available/,
  });
  expect(outside).toEqual([]);
});
