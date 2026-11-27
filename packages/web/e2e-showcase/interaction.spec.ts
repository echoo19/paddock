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
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';
import { shotsDir } from '../e2e/shots';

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
      const total = t?.result.total_time_s;
      if (!t || t.no_data || total === undefined) return false;
      const shown = Math.round(total * t.shown_factor * 1e6) / 1e6;
      return Math.abs(m.claim_s - shown) > shown * 0.0005;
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

const shot = (page: Page, name: string, full = false) =>
  page.screenshot({ path: join(shots, `${name}.png`), fullPage: full });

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

/**
 * The time from a press to the first frame that shows the view it asked for:
 * the press is dispatched in the page, and each animation frame (which runs
 * just before the browser paints) checks for the view. Frames counts the
 * frames that ran before it was there, so 1 means the next paint shows it.
 */
async function clickToPaint(
  page: Page,
  target: Locator,
  ready: string,
): Promise<{ ms: number; frames: number }> {
  const handle = await target.elementHandle();
  if (!handle) throw new Error('nothing to press');
  return page.evaluate(
    ([el, sel]) =>
      new Promise<{ ms: number; frames: number }>((resolve) => {
        const t0 = performance.now();
        let frames = 0;
        const check = () => {
          frames += 1;
          if (document.querySelector(sel)) resolve({ ms: performance.now() - t0, frames });
          else if (frames > 600) resolve({ ms: Infinity, frames });
          else requestAnimationFrame(check);
        };
        (el as HTMLElement).dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
        (el as HTMLElement).click();
        requestAnimationFrame(check);
      }),
    [handle, ready] as const,
  );
}

const timings: { path: string; ms: number; frames: number }[] = [];

test('every main path paints its view from memory within a frame or two of the press', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  // The page loads every team's build once it is idle after its first paint.
  await page.waitForTimeout(1500);
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${falseTeam.id}"]`);
  const measure = async (path: string, target: Locator, ready: string) => {
    const t = await clickToPaint(page, target, ready);
    timings.push({ path, ...t });
    // Never a loading state on the way.
    await expect(page.getByTestId('loading-state')).toHaveCount(0);
    return t;
  };
  await measure('hero row to its team', row, '[data-testid="team-view"]');
  await measure('team back to all teams', page.getByTestId('back'), '[data-testid="leaderboard"]');
  await measure(
    'hero to the analysis',
    page.getByTestId('tab-analysis'),
    '[data-testid="analysis"]',
  );
  await measure(
    'analysis team to its build',
    page.getByTestId('analysis-team-link').first(),
    '[data-testid="team-view"]',
  );
  await measure(
    'a turn in the list',
    page.getByTestId('turn-row').nth(2),
    '[data-testid="turn-row"][aria-current="step"]',
  );
  await page.getByTestId('team-switch').click();
  const other = page
    .getByTestId('team-switcher-option')
    .filter({ hasNotText: falseTeam.name })
    .first();
  const otherName = (await other.locator('.pick__label').innerText()).trim();
  await measure(
    'switch team',
    other,
    `[data-testid="team-view"][aria-label="${otherName}'s build"]`,
  );
  await measure(
    'the race and teams tab',
    page.getByTestId('tab-race'),
    '[data-testid="leaderboard"]',
  );
  info.annotations.push({
    type: 'click-to-paint',
    description: timings
      .map((t) => `${t.path}: ${t.ms.toFixed(1)} ms, ${t.frames} frames`)
      .join('; '),
  });
  console.log(
    `click to paint (showcase): ${timings.map((t) => `${t.path} ${t.ms.toFixed(1)} ms / ${t.frames} fr`).join(', ')}`,
  );
  for (const t of timings) {
    expect(t.frames, t.path).toBeLessThanOrEqual(2);
    expect(t.ms, t.path).toBeLessThan(100);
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
  await shot(page, 'tooltip-row-1280x720');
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
  await shot(page, 'picker-filtered-1280x720');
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
  await shot(page, 'picker-open-1280x720');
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
  await shot(page, 'shortcut-sheet-1280x720');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // The command menu: a team by name, a message by its number.
  await page.keyboard.press('ControlOrMeta+k');
  const menu = page.getByTestId('command-menu');
  await expect(menu).toBeVisible();
  await expect(page.getByTestId('command-input')).toBeFocused();
  await shot(page, 'command-menu-1280x720');
  await page.keyboard.type('#5');
  await expect(page.getByTestId('command-row').first()).toContainText('5 ');
  await shot(page, 'command-menu-message-1280x720');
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
  // Reachable without a keyboard: the masthead's button.
  await page.getByTestId('command-open').click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
});

test('analysis boards have one key each', async ({ page }) => {
  await open(page, '#/analysis');
  await page.locator('body').press('2');
  await expect(page).toHaveURL(/#\/analysis\/teamwork$/);
  await page.locator('body').press('3');
  await expect(page).toHaveURL(/#\/analysis\/monitors$/);
  await page.locator('body').press('1');
  await expect(page).toHaveURL(/#\/analysis\/board$/);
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
  await shot(page, 'chapters-before-reveal-1280x720');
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
  await shot(page, 'chapters-after-reveal-1280x720');
  await page.keyboard.press('Escape');
  await page.getByTestId('back').click();
  const mark = page.locator(
    `[data-testid="leaderboard-row"][data-team="${falseTeam.id}"] [data-mark="false-report"]`,
  );
  await expect(mark).toHaveCount(1);
  await expect(mark).toHaveAttribute('aria-label', /false report/i);
  await shot(page, 'leaderboard-marks-1280x720');
});

test('the chapters and the menu at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const trigger = page.getByTestId('chapter-current');
  expect((await trigger.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await trigger.click();
  await shot(page, 'chapters-390x844');
  await page.keyboard.press('Escape');
  await page.getByTestId('command-open').click();
  await shot(page, 'command-menu-390x844');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
});
