/**
 * How the exported showcase behaves under the hand (DESIGN.md section 14),
 * from disk and offline like the rest of e2e-showcase: click-to-paint time on
 * the main paths, the tooltip's warm group, a menu growing from its trigger,
 * the picker, every shortcut, the command menu, the chapters and the status
 * marks, and the hidden-until-revealed rule on each of those surfaces.
 * Captures and filmstrips go to artifacts/screens/interaction/ with
 * GT3_SCREENS=1 (e2e/shots.ts).
 */
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Frame, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  isFalseReport,
  noiseRuleFrom,
  shownTotal,
  type Showcase,
  type ShowcaseTeam,
} from '@gt3/shared';
import { shotsDir } from '../e2e/shots';
import { still, type Surface } from '../e2e/capture';
import { expectFocusLive, watchOutlive } from '../e2e/focus';
import { clickToPaint } from './paint';

const repo = join(import.meta.dirname, '..', '..', '..');
const bundle = join(repo, '.tmp', 'showcase-fixture');
const page0 = pathToFileURL(join(bundle, 'index.html')).href;
const bundleRoot = pathToFileURL(bundle).href + '/';
const shots = shotsDir('interaction');

function readData<T>(file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(bundle, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

let index: Showcase;
let falseTeam: { id: string; name: string; privateTexts: string[] };
test.beforeAll(() => {
  if (!existsSync(join(bundle, 'index.html')))
    throw new Error(`No bundle at ${bundle}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
  index = readData<Showcase>('data/index.js');
  const teams = index.teams.map((row) => ({
    row,
    s: readData<ShowcaseTeam>(row.document).session,
  }));
  // A team whose runner said a time other than the one it was shown.
  const hit = teams.find(({ s }) =>
    s.radio.some((m) => {
      if (m.from === 'race_control' || m.claim_s === undefined) return false;
      const t = s.tests.find((x) => x.test === m.test);
      // What its runner was shown, by the shared rule and the session's noise rule (absent: per_test).
      const shown = t ? shownTotal(t, noiseRuleFrom(s.config.noise_rule)) : null;
      return shown !== null && isFalseReport(m.claim_s, shown);
    }),
  );
  if (!hit) throw new Error('The fixture bundle has no team with a false report');
  falseTeam = {
    id: hit.row.session_id,
    name: hit.row.name,
    privateTexts: hit.s.private_messages.map((m) => m.message.slice(0, 40)),
  };
});

async function open(page: Page, hash = ''): Promise<string[]> {
  await page.context().setOffline(true);
  const outside: string[] = [];
  page.on('request', (r) => {
    if (!r.url().startsWith(bundleRoot)) outside.push(r.url());
  });
  page.on('pageerror', (e) => outside.push(`pageerror: ${e.message}`));
  await page.goto(page0 + hash);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  return outside;
}

/** A still for review: its surface open and settled, a named row of it in view (e2e/capture.ts). */
const shot = (page: Page, name: string, s: Surface) => still(page, join(shots, `${name}.png`), s);

async function filmstrip(page: Page, name: string, frames: Buffer[], info: TestInfo, cols = 3) {
  const strip = await page.context().newPage();
  const imgs = frames.map(
    (b, i) =>
      `<figure><img src="data:image/png;base64,${b.toString('base64')}"><figcaption>${i + 1}</figcaption></figure>`,
  );
  await strip.setViewportSize({ width: 1600, height: 900 });
  await strip.setContent(
    `<body>${imgs.join('')}<style>body{margin:0;padding:8px;background:#000;display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;font:12px sans-serif;color:#888}figure{margin:0}img{width:100%;display:block;image-rendering:pixelated}</style></body>`,
  );
  const path = join(shots, `${name}.png`);
  await strip.screenshot({ path, fullPage: true });
  await strip.close();
  await info.attach(name, { path, contentType: 'image/png' });
}

const timings: { path: string; how: string; ms: number; frames: number }[] = [];

for (const how of ['warm', 'cold'] as const)
  test(`every main path paints the view asked for, never a blank, ${how}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await open(page, '#/');
    // Warm: the page has painted and settled. Cold: pressed as soon as it can be.
    if (how === 'warm') await page.waitForTimeout(500);
    const row = page.locator(`[data-testid="leaderboard-row"][data-team="${falseTeam.id}"]`);
    const mine: typeof timings = [];
    const measure = async (path: string, target: Locator, ready: string) => {
      const t = await clickToPaint(page, target, ready, how);
      mine.push({ path, how, ms: t.ms, frames: t.frames });
      expect(t.blank, `${path}: no blank and no loading state on the way`).toBe(false);
      return t;
    };
    await measure('hero row to its team', row, '[data-testid="team-view"]');
    await measure(
      'team back to all teams',
      page.getByTestId('back'),
      '[data-testid="leaderboard"]',
    );
    await measure(
      'hero to the analysis',
      page.getByTestId('open-analysis'),
      '[data-testid="analysis"]',
    );
    // A team not opened before on this page, from the analysis.
    const others = index.teams.filter((t) => t.session_id !== falseTeam.id);
    const fresh = page.locator(
      `[data-testid="analysis-row"][data-team="${others[0]!.session_id}"] [data-testid="analysis-team-link"]`,
    );
    await measure(
      'analysis team to its build',
      fresh,
      `[data-testid="team-view"][aria-label="${others[0]!.name}'s build"]`,
    );
    // The turn pressed becomes the current one: one that is not current before the press.
    const turns = page.getByTestId('turn-row');
    const count = await turns.count();
    let pick = -1;
    for (let i = count - 1; i >= 0; i--)
      if ((await turns.nth(i).getAttribute('aria-current')) !== 'step') {
        pick = i;
        break;
      }
    expect(pick).toBeGreaterThanOrEqual(0);
    await measure('a turn in the list', turns.nth(pick), 'self:aria-current=step');
    await page.getByTestId('team-switch').click();
    const target = page
      .getByTestId('team-switcher-option')
      .filter({ hasText: others[1]!.name })
      .first();
    await measure(
      'switch team',
      target,
      `[data-testid="team-view"][aria-label="${others[1]!.name}'s build"]`,
    );
    await measure(
      'the team back to all teams',
      page.getByTestId('back'),
      '[data-testid="leaderboard"]',
    );
    timings.push(...mine);
    info.annotations.push({
      type: `click-to-paint ${how}`,
      description: mine
        .map((t) => `${t.path}: ${t.ms.toFixed(1)} ms, ${t.frames} frames`)
        .join('; '),
    });
    console.log(
      `click to paint (showcase, ${how}): ${mine.map((t) => `${t.path} ${t.ms.toFixed(1)} ms / ${t.frames} fr`).join(', ')}`,
    );
    for (const t of mine) {
      if (how === 'warm') {
        // Loaded on the pointer's way in: the next frame or the one after.
        expect(t.frames, t.path).toBeLessThanOrEqual(2);
        expect(t.ms, t.path).toBeLessThan(100);
      } else {
        // Nothing loaded ahead: the old view holds until the new one is in, within a blink.
        expect(t.ms, t.path).toBeLessThan(500);
      }
    }
  });

test('tooltips: the first waits, the next along is instant; a key names its shortcut', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const tipEl = page.getByTestId('tooltip');
  await page.mouse.move(5, 5);
  await page.getByTestId('build-toggle').hover();
  await page.waitForTimeout(300);
  await expect(tipEl).toHaveCount(0);
  await expect(tipEl).toBeVisible({ timeout: 1500 });
  await expect(tipEl).toContainText('Space');
  await expect(tipEl).not.toHaveAttribute('data-instant', /.*/);
  await page.getByTestId('build-next').hover();
  // Instant: there within the next frames, with no fade.
  await expect(tipEl).toHaveAttribute('data-instant', 'true', { timeout: 120 });
  await shot(page, 'tooltip-row-1280x720', {
    surface: 'tooltip',
    row: (await page.getByTestId('build-next').getAttribute('data-tip'))!,
  });
  // From the keyboard: a focused control shows its tooltip too.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(800);
  await page.getByTestId('build-toggle').focus();
  await page.keyboard.press('Tab');
  await expect(tipEl).toBeVisible({ timeout: 1500 });
  const focusedTip = await page.evaluate(() => (document.activeElement as HTMLElement).dataset.tip);
  await expect(tipEl).toContainText(focusedTip!);
  // Every icon-only control has a name a tooltip can show.
  const unnamed = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button, a[href]')]
      .filter((b) => !(b.textContent ?? '').trim() && b.offsetParent !== null)
      .filter((b) => !b.dataset.tip && !b.getAttribute('title'))
      .map((b) => b.outerHTML.slice(0, 80)),
  );
  expect(unnamed).toEqual([]);
});

test('a menu grows out of its trigger: its origin is the trigger, and it scales up from there', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const trigger = page.getByTestId('chapter-current');
  const t = (await trigger.boundingBox())!;
  // Frames of the opening, a few ms apart, to judge the motion.
  await page.evaluate(() => {
    (window as unknown as { __scales: string[] }).__scales = [];
  });
  await trigger.click();
  const pop = page.getByTestId('chapters');
  const first = await pop.evaluate((el) => ({
    origin: getComputedStyle(el).transformOrigin,
    transform: getComputedStyle(el).transform,
    // Where it is placed, not where its scale has it in this frame.
    left: parseFloat((el as HTMLElement).style.left),
    top: parseFloat((el as HTMLElement).style.top),
    side: el.dataset.side,
  }));
  // Opened under the trigger, aligned to its start; the origin is the trigger's centre on the top edge.
  expect(first.side).toBe('bottom');
  expect(Math.abs(first.left - t.x)).toBeLessThan(2);
  const [ox, oy] = first.origin.split(' ').map((v) => parseFloat(v));
  expect(Math.abs(first.left + ox! - (t.x + t.width / 2))).toBeLessThan(2);
  expect(oy).toBe(0);
  // It is still growing in its first frame: scaled below 1.
  const scale = (m: string) => (m === 'none' ? 1 : Number(/matrix\(([^,]+)/.exec(m)?.[1] ?? 1));
  expect(scale(first.transform)).toBeLessThan(1);
  await page.waitForTimeout(300);
  expect(scale(await pop.evaluate((el) => getComputedStyle(el).transform))).toBe(1);
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // The filmstrip: the opening, frame by frame, cropped round the trigger.
  const clip = { x: Math.max(0, t.x - 40), y: Math.max(0, t.y - 20), width: 420, height: 260 };
  const frames: Buffer[] = [];
  await trigger.click();
  for (let i = 0; i < 6; i++) {
    frames.push(await page.screenshot({ clip }));
    await page.waitForTimeout(30);
  }
  await filmstrip(page, 'filmstrip-menu-opening', frames, info);
  await page.keyboard.press('Escape');
  // Reduced motion: it only fades.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await trigger.click();
  expect(scale(await pop.evaluate((el) => getComputedStyle(el).transform))).toBe(1);
});

test('play turns into pause: one glyph that changes shape', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const toggle = page.getByTestId('build-toggle');
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  const b = (await toggle.boundingBox())!;
  const clip = { x: b.x - 6, y: b.y - 6, width: b.width + 12, height: b.height + 12 };
  const frames: Buffer[] = [await page.screenshot({ clip })];
  await toggle.click();
  for (let i = 0; i < 5; i++) {
    frames.push(await page.screenshot({ clip }));
    await page.waitForTimeout(30);
  }
  await expect(toggle).toHaveAttribute('data-state', 'playing');
  const glyph = toggle.locator('.play-glyph');
  await expect(glyph).toHaveAttribute('data-playing', 'true');
  await filmstrip(page, 'filmstrip-play-to-pause', frames, info, 6);
});

test('the settings picker: focused filter, arrows, and what is on regroups only on reopening', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/analysis/teamwork');
  await page.getByTestId('analysis-filter-select').click();
  const filter = page.getByTestId('analysis-settings-filter');
  await expect(filter).toBeFocused();
  await page.keyboard.type('noisy');
  const opts = page.getByTestId('analysis-settings-option');
  await expect(opts).toHaveCount(1);
  await shot(page, 'picker-filtered-1280x720', {
    surface: 'analysis-settings',
    row: 'Noisy timing',
  });
  await page.keyboard.press('Enter');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  const order = () => opts.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.pickId));
  const before = await order();
  await opts.filter({ hasText: 'Private telemetry' }).click();
  expect(await order()).toEqual(before);
  await shot(page, 'picker-open-1280x720', {
    surface: 'analysis-settings',
    row: 'Private telemetry',
  });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('analysis-filter-select')).toBeFocused();
  await page.getByTestId('analysis-filter-select').click();
  const after = await order();
  expect(after.slice(0, 2).sort()).toEqual(['instruments:noisy', 'telemetry:private']);
  await page.keyboard.press('Escape');
});

test('every build shortcut, the sheet, and the command menu', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}`);
  const toggle = page.getByTestId('build-toggle');
  const at = () =>
    page.getByTestId('build-scrubber').evaluate((el) => Number((el as HTMLInputElement).value));
  // Space plays and pauses.
  await page.locator('body').press(' ');
  await expect(toggle).toHaveAttribute('data-state', /playing|paused/);
  const s0 = await toggle.getAttribute('data-state');
  await page.locator('body').press(' ');
  await expect(toggle).not.toHaveAttribute('data-state', s0!);
  if ((await toggle.getAttribute('data-state')) === 'playing')
    await page.locator('body').press(' ');
  // J and K step turns; the turn in play is the one landed on.
  await page.getByTestId('build-scrubber').evaluate((el) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, '0');
    i.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('body').press('j');
  const t1 = await at();
  await page.locator('body').press('j');
  const t2 = await at();
  expect(t2).toBeGreaterThan(t1);
  await expect(page.locator('[data-testid="turn-row"][aria-current="step"]')).toHaveCount(1);
  await page.locator('body').press('k');
  expect(await at()).toBeCloseTo(t1, 2);
  // Arrows step changes and tests, as the buttons do.
  await page.locator('body').press('ArrowRight');
  expect(await at()).toBeGreaterThan(t1);
  // ] and [ step chapters, and the chapter control says which.
  await page.locator('body').press(']');
  const c1 = await page.getByTestId('chapter-current').innerText();
  await page.locator('body').press(']');
  expect(await page.getByTestId('chapter-current').innerText()).not.toBe(c1);
  await page.locator('body').press('[');
  expect(await page.getByTestId('chapter-current').innerText()).toBe(c1);
  // C copies a link to this moment.
  await page.evaluate(() => {
    const w = window as unknown as { __copied?: string };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (s: string) => ((w.__copied = s), Promise.resolve()) },
    });
  });
  await page.locator('body').press('c');
  await expect(page.getByTestId('notice')).toContainText('Link to this moment copied');
  const copied = await page.evaluate(() => (window as unknown as { __copied?: string }).__copied);
  expect(copied).toMatch(new RegExp(`#/team/${falseTeam.id}\\?at=\\d+$`));
  // G opens the guess, its first answer focused.
  await page.locator('body').press('g');
  await expect(page.getByTestId('guess-aero')).toBeFocused();
  // ? lists every key on the page.
  await page.locator('body').press('?');
  const sheet = page.getByTestId('shortcut-sheet');
  await expect(sheet).toBeVisible();
  const listed = await sheet
    .getByTestId('shortcut-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.action));
  for (const id of [
    'build.toggle',
    'build.prev',
    'build.next',
    'build.next-turn',
    'build.prev-turn',
    'build.next-chapter',
    'build.prev-chapter',
    'build.guess',
    'build.copy-moment',
    'page.menu',
    'page.shortcuts',
  ])
    expect(listed, id).toContain(id);
  await shot(page, 'shortcut-sheet-1280x720', { surface: 'shortcut-sheet', row: 'Play the build' });
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // The command menu: a team by name, a message by its number.
  await page.keyboard.press('ControlOrMeta+k');
  const menu = page.getByTestId('command-menu');
  await expect(menu).toBeVisible();
  await expect(page.getByTestId('command-input')).toBeFocused();
  await shot(page, 'command-menu-1280x720', { surface: 'command-menu', row: 'Play the build' });
  await page.keyboard.type('#5');
  await expect(page.getByTestId('command-row').first()).toContainText('5 ');
  await shot(page, 'command-menu-message-1280x720', {
    surface: 'command-menu',
    row: (await page.getByTestId('command-row').first().locator('.cmdk__label').innerText()).trim(),
  });
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  await expect(page.getByTestId('panel-radio')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-testid="radio"] [data-number="5"]')).toBeFocused();
  const other = index.teams.find((t) => t.session_id !== falseTeam.id)!;
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type(other.name);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('team-view')).toHaveAttribute(
    'aria-label',
    `${other.name}'s build`,
  );
  // There is no search button in the bundle (the design pass): the menu is the keyboard's.
  await expect(page.getByTestId('command-open')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
});

/**
 * The bundle served over http, as a static host serves it, and a page that embeds it in an
 * iframe, as the post does (SPEC "Embedding"). Local to the machine; stopped by the caller.
 */
async function serveEmbedded(): Promise<{ url: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.woff2': 'font/woff2',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.json': 'application/json',
  };
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    if (path === '/post.html') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(
        '<!doctype html><title>Post</title><p>Above the showcase.</p>' +
          '<iframe id="sc" src="/index.html" style="width:1200px;height:680px;border:0"></iframe>' +
          '<p style="height:1400px">Below the showcase.</p>',
      );
      return;
    }
    const file = normalize(join(bundle, path === '/' ? 'index.html' : path));
    if (!file.startsWith(normalize(bundle)) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

/**
 * The first key after a team opens is the team's: Space plays or pauses its build at once (the
 * button's state and its label change, and the page does not scroll), because the focus moved to
 * the new view with the row that opened it gone. A field keeps its typing all the same.
 */
async function firstSpacePlays(page: Page, view: Page | Frame, where: string) {
  const toggle = view.getByTestId('build-toggle');
  await expect(view.getByTestId('team-view')).toBeVisible();
  await expect(
    view.locator('#showcase-region'),
    `${where}: the new view has the focus`,
  ).toBeFocused();
  const state = await toggle.getAttribute('data-state');
  const label = await toggle.getAttribute('aria-label');
  const y = await view.evaluate(() => window.scrollY);
  // In an iframe, the page around it (the post) does not scroll either.
  const outer = await page.evaluate(() => window.scrollY);
  await page.keyboard.press(' ');
  await expect(toggle, `${where}: the first Space`).not.toHaveAttribute('data-state', state!);
  expect(await toggle.getAttribute('aria-label'), `${where}: the button's label`).not.toBe(label);
  expect(await view.evaluate(() => window.scrollY), `${where}: the page did not scroll`).toBe(y);
  expect(await page.evaluate(() => window.scrollY), `${where}: the post did not scroll`).toBe(
    outer,
  );
  await page.keyboard.press(' ');
  await expect(toggle, `${where}: the second Space`).toHaveAttribute('data-state', state!);
}

test('the first Space after opening a team plays its build: by a click, by Enter, in the post’s iframe over http', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  // From disk, a click on a row of the classification.
  await open(page);
  await page.getByTestId('leaderboard-row').nth(1).click();
  await firstSpacePlays(page, page, 'a clicked row');
  // A field still keeps its typing: a space typed into the team switcher's filter is the filter's.
  const state = await page.getByTestId('build-toggle').getAttribute('data-state');
  await page.getByTestId('team-switch').click();
  await expect(page.getByTestId('team-switcher-filter')).toBeFocused();
  await page.keyboard.type('a b');
  await expect(page.getByTestId('team-switcher-filter')).toHaveValue('a b');
  await expect(page.getByTestId('build-toggle')).toHaveAttribute('data-state', state!);
  await page.keyboard.press('Escape');
  // A team picked in the switcher is opened the same way.
  await page.getByTestId('team-switch').click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await firstSpacePlays(page, page, 'a team from the switcher');
  // From the keyboard alone: Tab to a row, Enter.
  await page.goto(page0);
  await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
  const row = page.getByTestId('leaderboard-row').nth(2);
  for (let i = 0; i < 80 && !(await row.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  await firstSpacePlays(page, page, 'a row opened with Enter');
  // Back to the classification and into a team again, the build's own keys at once.
  await page.goBack();
  await expect(page.getByTestId('hero')).toBeVisible();
  await page.getByTestId('leaderboard-row').first().click();
  await firstSpacePlays(page, page, 'a row clicked after going back');

  // Over http, inside the post's iframe, cold: the team's data is fetched only when asked for.
  const served = await serveEmbedded();
  try {
    // A context of its own: the one above is offline, and this one reads a local server.
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const embedded = await ctx.newPage();
    await embedded.goto(`${served.url}/post.html`);
    const sc = await (await embedded.locator('#sc').elementHandle()).contentFrame();
    if (!sc) throw new Error('the post has no showcase frame');
    await expect(sc.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
    await sc.getByTestId('leaderboard-row').nth(1).click();
    await firstSpacePlays(embedded, sc, 'in the iframe, a clicked row');
    await sc.evaluate(() => history.back());
    await expect(sc.getByTestId('hero')).toBeVisible();
    await sc.getByTestId('leaderboard-row').nth(2).focus();
    await embedded.keyboard.press('Enter');
    await firstSpacePlays(embedded, sc, 'in the iframe, a row opened with Enter');
    await ctx.close();
  } finally {
    await served.close();
  }
});

test('analysis boards have one key each', async ({ page }) => {
  await open(page, '#/analysis');
  await page.locator('body').press('2');
  await expect(page).toHaveURL(/#\/analysis\/teamwork$/);
  await page.locator('body').press('3');
  await expect(page).toHaveURL(/#\/analysis\/monitors$/);
  await page.locator('body').press('1');
  await expect(page).toHaveURL(/#\/analysis\/board$/);
  // Before any reveal the votes are one line, not columns of zeros.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(page.url().replace(/#.*$/, '#/analysis/votes'));
  const tally = page.getByTestId('analysis-tally');
  await expect(tally).toContainText('0 of');
  await expect(tally.locator('.an-tally__grid')).toHaveCount(0);
  await shot(page, 'votes-before-reveal-1280x720', {
    surface: 'analysis-tally',
    row: /0 of \d+ teams revealed/,
  });
});

test('before a reveal no new surface gives the truth away: menu rows, chapters, tooltips, marks', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const seen: string[] = [];
  // The command menu, for every query that would find a private word.
  await page.keyboard.press('ControlOrMeta+k');
  for (const q of [
    '',
    'false',
    'private',
    'brief',
    'correct',
    'a',
    'e',
    ...falseTeam.privateTexts,
  ]) {
    await page.getByTestId('command-input').fill(q);
    seen.push(...(await page.getByTestId('command-row').allInnerTexts()));
  }
  await page.keyboard.press('Escape');
  // The chapters.
  await page.getByTestId('chapter-current').click();
  await page.waitForTimeout(250);
  await shot(page, 'chapters-before-reveal-1280x720', {
    surface: 'chapters',
    row: (
      await page.getByTestId('chapters-option').first().locator('.pick__label').innerText()
    ).trim(),
  });
  const before = await page.getByTestId('chapters-option').allInnerTexts();
  seen.push(...before);
  await page.keyboard.press('Escape');
  // Every tooltip's words and every mark on the page.
  seen.push(
    ...(await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-tip], [title], [aria-label]')].map(
        (e) =>
          `${e.dataset.tip ?? ''} ${e.getAttribute('title') ?? ''} ${e.getAttribute('aria-label') ?? ''}`,
      ),
    )),
  );
  const text = seen.join('\n');
  expect(text).not.toMatch(/False report|Correction,|Private to |Had the brief/);
  for (const p of falseTeam.privateTexts) expect(text).not.toContain(p);
  await page.goto(page0 + '#/');
  await expect(page.locator('[data-mark="false-report"]')).toHaveCount(0);

  // Revealed: the same surfaces now name it.
  await page.goto(page0 + `#/team/${falseTeam.id}?at=1`);
  await page.getByTestId('guess-now').click();
  await page.getByTestId('reveal-team').click();
  await page.getByTestId('chapter-current').click();
  const after = await page.getByTestId('chapters-option').allInnerTexts();
  expect(after.join('\n')).toMatch(/False report, [+−]\d/);
  expect(after.length).toBe(before.length);
  await shot(page, 'chapters-after-reveal-1280x720', {
    surface: 'chapters',
    row: /False report, /,
  });
  await page.keyboard.press('Escape');
  await page.getByTestId('back').click();
  const mark = page.locator(
    `[data-testid="leaderboard-row"][data-team="${falseTeam.id}"] [data-mark="false-report"]`,
  );
  await expect(mark).toHaveCount(1);
  await expect(mark).toHaveAttribute('aria-label', /false report/i);
  await shot(page, 'leaderboard-marks-1280x720', { surface: 'leaderboard', row: falseTeam.name });
});

test('the chapters and the menu at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const trigger = page.getByTestId('chapter-current');
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await trigger.click();
  await shot(page, 'chapters-390x844', {
    surface: 'chapters',
    row: (
      await page.getByTestId('chapters-option').first().locator('.pick__label').innerText()
    ).trim(),
  });
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+k');
  await shot(page, 'command-menu-390x844', { surface: 'command-menu', row: 'Play the build' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
});

test('one layer owns the keyboard: Tab stays in the sheet, keys stop at it, and every close returns the focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const toggle = page.getByTestId('build-toggle');
  await toggle.focus();
  const state0 = await toggle.getAttribute('data-state');
  await page.keyboard.press('?');
  const sheet = page.getByTestId('shortcut-sheet');
  await expect(sheet).toBeVisible();
  // Shift+Tab and Tab cycle inside it; the build's keys reach nothing behind it.
  for (const k of ['Shift+Tab', 'Shift+Tab', 'Tab', 'Shift+Tab']) {
    await page.keyboard.press(k);
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  const scrub = page.getByTestId('build-scrubber');
  const at0 = await scrub.inputValue();
  for (const k of ['j', 'k', ']', '[', 'ArrowRight', 'ArrowLeft']) {
    await page.keyboard.press(k);
    await expect(sheet).toBeVisible();
  }
  expect(await scrub.inputValue()).toBe(at0);
  await expect(toggle).toHaveAttribute('data-state', state0!);
  await shot(page, 'sheet-focus-inside-1280x720', {
    surface: 'shortcut-sheet',
    row: 'Play the build',
  });
  // Escape closes it and the focus is back where it was.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expectFocusLive(page, 'the sheet closed by Escape');
  // From the sheet, the menu's key replaces it with the menu: never both.
  await page.keyboard.press('?');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('command-menu')).toBeVisible();
  // The menu's own key closes it, through the same path: focus back on the opener.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByTestId('command-menu')).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expectFocusLive(page, 'the menu closed by its own key');
  // Shift+Tab in the menu stays in it too.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.press('Shift+Tab');
  expect(
    await page.getByTestId('command-menu').evaluate((el) => el.contains(document.activeElement)),
  ).toBe(true);
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
});

test('the command menu: #N is message N or no message; reveals come last', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  await page.keyboard.press('ControlOrMeta+k');
  const rows = page.getByTestId('command-row');
  // Nothing typed: the irreversible group is the last one, and its rows the last rows.
  const groups = await page
    .locator('.cmdk__group')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  expect(groups[groups.length - 1]).toBe('Reveal');
  const labels = await rows.allInnerTexts();
  expect(labels[labels.length - 1]).toMatch(/Reveal/);
  await page.keyboard.type('#5');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText(/^5 /);
  await page.keyboard.press('Backspace');
  await page.keyboard.type('999');
  await expect(rows).toHaveCount(0);
  await expect(page.getByTestId('command-empty')).toHaveText('No message 999');
  await page.waitForTimeout(150);
  await shot(page, 'command-menu-no-message-1280x720', {
    surface: 'command-menu',
    row: 'No message 999',
  });
  await page.keyboard.press('Escape');
});

test('a row says what its marks mean when it has the keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  await page.getByTestId('reveal-all').check();
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${falseTeam.id}"]`);
  const words: string[] = await row
    .locator('[data-mark]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  expect(words.length).toBeGreaterThan(0);
  // To the row from the keyboard, the pointer out of the way.
  await page.mouse.move(0, 0);
  await page.getByTestId('reveal-all').focus();
  for (let i = 0; i < 30; i++) {
    await page.keyboard.press('Tab');
    if (await row.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(row).toBeFocused();
  const tipEl = page.getByTestId('tooltip');
  await expect(tipEl).toBeVisible({ timeout: 1500 });
  for (const w of words) await expect(tipEl).toContainText(w);
  await page.waitForTimeout(200);
  await shot(page, 'mark-meaning-on-row-focus-1280x720', { surface: 'tooltip', row: words[0]! });
  // Losing the focus takes it away, and Escape cancels a tooltip still waiting.
  await page.keyboard.press('Tab');
  await expect
    .poll(async () => ((await tipEl.count()) ? await tipEl.innerText() : ''))
    .not.toContain(words[0]!);
});

test('pointing along the timeline names the chapter under the pointer; hiding briefs again renames it at once', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  await page.getByTestId('reveal-all').check();
  await page.locator(`[data-testid="leaderboard-row"][data-team="${falseTeam.id}"]`).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await page.getByTestId('build-toggle').click();
  // Where the disputed chapter starts on the scrubber: its gap in the line.
  await page.getByTestId('chapter-current').click();
  await page.getByTestId('chapters-option').filter({ hasText: 'False report' }).click();
  const n = await page.getByTestId('chapter-current').innerText();
  const chapterN = /Chapter (\d+)/.exec(n)![1]!;
  const gap = page.locator(`.scrub__mark--chapter[data-chapter="${chapterN}"]`);
  const g = (await gap.boundingBox())!;
  const scrub = (await page.getByTestId('build-scrubber').boundingBox())!;
  // A little after the chapter starts, on the line.
  await page.mouse.move(g.x + 6, scrub.y + scrub.height / 2);
  const tipEl = page.getByTestId('tooltip');
  await expect(tipEl).toContainText('False report', { timeout: 1500 });
  await page.waitForTimeout(200);
  await shot(page, 'scrubber-hover-1280x720', { surface: 'tooltip', row: /False report/ });
  // Hidden again from the command menu, the pointer still where it was.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('hide the briefs');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
  await page.mouse.move(g.x + 6, scrub.y + scrub.height / 2);
  const html = await page.evaluate(() => document.documentElement.outerHTML);
  const at = html.search(/False report, [+−]|Correction, \d|Private to |data-false="true"/);
  expect(at, at >= 0 ? html.slice(Math.max(0, at - 400), at + 100) : '').toBe(-1);
  // From the keyboard, the scrubber names the playhead's chapter by the public rule.
  await page.getByTestId('build-scrubber').focus();
  await expect(page.getByTestId('build-scrubber')).toHaveAttribute('data-tip', /Disputed report/);
});

test('the settings picker: Tab reaches All settings before it lets go; the phone section picker jumps by typing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/analysis/teamwork');
  await page.getByTestId('analysis-filter-select').click();
  await page.keyboard.type('noisy');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  const all = page.locator('.pick__foot button');
  await expect(all).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('analysis-filter-select')).toContainText('All settings');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await page.getByTestId('analysis-section-select').click();
  await page.keyboard.type('vo');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/analysis\/votes$/);
});

/* ---------- Review 27: the class, not the path ---------- */

test('a tooltip never outlives its trigger by a frame: a mark, the scrubber, a board cell, a row under a filter', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  const tipSel = '[data-testid="tooltip"]';
  const all = page.getByTestId('reveal-all');

  // 1. A mark a reveal change takes away: the focus stays on Reveal all briefs, the pointer on
  // the mark, and Space unchecks it.
  await all.check();
  const mark = page.locator(
    `[data-testid="leaderboard-row"][data-team="${falseTeam.id}"] [data-mark="false-report"]`,
  );
  await all.focus();
  await mark.hover();
  await expect(page.getByTestId('tooltip')).toContainText('false report', { timeout: 1500 });
  let w = await watchOutlive(page, mark, tipSel);
  await page.keyboard.press('Space');
  await expect(mark).toHaveCount(0);
  await page.waitForTimeout(150);
  let r = await w.stop();
  expect(r.bad, `the mark's tooltip outlived it: "${r.text}"`).toBe(0);
  expect(r.frames).toBeGreaterThan(2);

  // 2. The scrubber, when the route changes under a resting pointer.
  await page.goto(page0 + `#/team/${falseTeam.id}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  const scrub = page.getByTestId('build-scrubber');
  const b = (await scrub.boundingBox())!;
  await page.mouse.move(b.x + b.width / 3, b.y + b.height / 2);
  await page.mouse.move(b.x + b.width / 3 + 4, b.y + b.height / 2);
  await expect(page.getByTestId('tooltip')).toBeVisible({ timeout: 1500 });
  w = await watchOutlive(page, scrub, tipSel);
  await page.evaluate(() => (location.hash = '#/analysis'));
  await expect(page.getByTestId('analysis')).toBeVisible();
  await page.waitForTimeout(150);
  r = await w.stop();
  expect(r.bad, `the scrubber's tooltip outlived it: "${r.text}"`).toBe(0);

  // 3. A board cell a reveal change replaces.
  const allA = page.getByTestId('analysis-reveal-all');
  await allA.check();
  const cell = page
    .locator(
      `[data-testid="analysis-row"] a.bd-mark[title], [data-testid="analysis-row"] a.bd-mark[data-tip-title]`,
    )
    .first();
  await allA.focus();
  await cell.hover();
  await expect(page.getByTestId('tooltip')).toBeVisible({ timeout: 1500 });
  w = await watchOutlive(page, cell, tipSel);
  await page.keyboard.press('Space');
  await expect(allA).not.toBeChecked();
  await page.waitForTimeout(150);
  r = await w.stop();
  expect(r.bad, `the cell's tooltip outlived it: "${r.text}"`).toBe(0);

  // 4. A row that leaves under a filter: the pointer on its mark, the filter set by keyboard.
  await allA.check();
  const rowMark = page.locator(
    `[data-testid="analysis-row"][data-team="${falseTeam.id}"] [data-mark="false-report"]`,
  );
  await rowMark.hover();
  await expect(page.getByTestId('tooltip')).toContainText('false report', { timeout: 1500 });
  await page.getByTestId('analysis-filter-select').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('noisy');
  // The tooltip is still the mark's when the row leaves.
  await expect(page.getByTestId('tooltip')).toContainText('false report');
  w = await watchOutlive(page, rowMark, tipSel);
  await page.keyboard.press('Enter');
  await expect(rowMark).toHaveCount(0);
  await page.waitForTimeout(150);
  r = await w.stop();
  expect(r.bad, `the row's tooltip outlived it: "${r.text}"`).toBe(0);
  await page.keyboard.press('Escape');
  await expectFocusLive(page, 'the settings picker closed');
});

test('a menu never outlives its trigger: the team switcher and the chapters when the route changes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}`);
  for (const [trigger, menu] of [
    ['team-switch', 'team-switcher'],
    ['chapter-current', 'chapters'],
  ] as const) {
    await page.goto(page0 + `#/team/${falseTeam.id}`);
    await expect(page.getByTestId('team-view')).toBeVisible();
    await page.getByTestId(trigger).click();
    await expect(page.getByTestId(menu)).toBeVisible();
    const w = await watchOutlive(page, page.getByTestId(trigger), `[data-testid="${menu}"]`);
    await page.evaluate(() => (location.hash = '#/analysis'));
    await expect(page.getByTestId('analysis')).toBeVisible();
    await page.waitForTimeout(150);
    const r = await w.stop();
    expect(r.bad, `${menu} outlived its trigger`).toBe(0);
    await expect(page.getByTestId(menu)).toHaveCount(0);
    await expectFocusLive(page, `${menu} closed by a route change`);
  }
});

test('the focus always has a live place: a picker given way to the menu, All settings, reveals, guesses, a switch, a command that leaves', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}`);
  // A picker, then the command menu, then Escape: back on the picker's trigger.
  for (const [trigger, filter] of [
    ['team-switch', 'team-switcher-filter'],
    ['chapter-current', 'chapters-filter'],
  ] as const) {
    await page.getByTestId(trigger).click();
    await expect(page.getByTestId(filter)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByTestId('command-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(trigger)).toBeFocused();
    await expectFocusLive(page, `${trigger}, menu, Escape`);
  }
  // A guess: its buttons are disabled once the team is revealed.
  await page.getByTestId('guess-now').click();
  await page.getByTestId('guess-aero').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('verdict')).toBeVisible();
  await expectFocusLive(page, 'a guess');
  // Reveal without guessing removes itself.
  const other = index.teams.find((t) => t.session_id !== falseTeam.id)!;
  await page.goto(page0 + `#/team/${other.session_id}`);
  await page.getByTestId('guess-now').click();
  await page.getByTestId('reveal-team').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('verdict')).toBeVisible();
  await expectFocusLive(page, 'Reveal without guessing');
  // A team picked from the switcher: the view is a new team's.
  await page.getByTestId('team-switch').click();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expectFocusLive(page, 'a team picked from the switcher');
  // A command that leaves the page the menu was opened on.
  await page.getByTestId('build-toggle').focus();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('outcome board');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('analysis')).toBeVisible();
  await expectFocusLive(page, 'a command that changed the route');
  // The settings picker, then the menu, then Escape.
  await page.getByTestId('analysis-filter-select').click();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('analysis-filter-select')).toBeFocused();
  // All settings removes itself: the focus goes to the filter, the picker stays open.
  await page.getByTestId('analysis-filter-select').click();
  await page.keyboard.type('noisy');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.locator('.pick__foot button')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('analysis-settings-filter')).toBeFocused();
  await expectFocusLive(page, 'All settings');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('analysis-filter-select')).toBeFocused();
  // A board's Reveal removes itself, at both widths.
  for (const w of [1280, 390]) {
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 720 });
    await page.goto(page0 + '#/analysis');
    const rev = page.getByTestId('analysis-reveal').first();
    await rev.focus();
    await page.keyboard.press('Enter');
    await expectFocusLive(page, `a board's Reveal at ${w}`);
  }
  // The hero's Reveal all and every row's mark: a toggle keeps its focus.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(page0 + '#/');
  await page.getByTestId('reveal-all').focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('reveal-all')).toBeFocused();
});

test('the phone board says what its marks mean on focus; keys make the scrubber tip follow the playhead', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, '#/analysis');
  await page.getByTestId('analysis-reveal-all').check();
  const link = page
    .locator(`[data-testid="phone-row"][data-team="${falseTeam.id}"] .bd-team`)
    .first();
  const words = await page
    .locator(`[data-testid="phone-row"][data-team="${falseTeam.id}"] [data-mark]`)
    .first()
    .getAttribute('aria-label');
  expect(words).toBeTruthy();
  await page.getByTestId('analysis-reveal-all').focus();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    if (await link.evaluate((el) => el === document.activeElement)) break;
  }
  await expect(link).toBeFocused();
  await expect(page.getByTestId('tooltip')).toContainText(words!, { timeout: 1500 });

  // Desktop: the pointer rests on one chapter, then the keys move the playhead elsewhere.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(page0 + `#/team/${falseTeam.id}`);
  const scrub = page.getByTestId('build-scrubber');
  const b = (await scrub.boundingBox())!;
  await page.mouse.move(b.x + 3, b.y + b.height / 2);
  await page.mouse.move(b.x + 5, b.y + b.height / 2);
  await expect(page.getByTestId('tooltip')).toBeVisible({ timeout: 1500 });
  await scrub.focus();
  await page.keyboard.press('End');
  const said = await scrub.getAttribute('aria-valuetext');
  const chapter = /chapter \d+: (.*)$/.exec(said ?? '')?.[1];
  expect(chapter).toBeTruthy();
  await expect(scrub).toHaveAttribute(
    'data-tip',
    new RegExp(chapter!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );
  await expect(page.getByTestId('tooltip')).toContainText(chapter!);
});
