/**
 * How the exported showcase behaves under the hand (DESIGN.md section 14),
 * from disk and offline like the rest of e2e-showcase: click-to-paint time on
 * the main paths, the tooltip's warm group, a menu growing from its trigger,
 * the picker, every shortcut, the command menu, the chapters and the status
 * marks, and the hidden-until-revealed rule on each of those surfaces.
 * Captures and filmstrips go to artifacts/screens/interaction/ with
 * GT3_SCREENS=1 (e2e/shots.ts).
 */
import { labelOf, revealAllFromBoard } from './labels';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import {
  isFalseReport,
  noiseRuleFrom,
  shownTotal,
  type Showcase,
  type ShowcaseTeam,
} from '@gt3/shared';
import { shotsDir } from '../e2e/shots';
import { still, type Surface } from '../e2e/capture';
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
    name: labelOf(index, hit.row.session_id),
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
    // A row to start with opens the replay at its moment: closed, the dashboard is there.
    if (await page.getByTestId('build-player').count()) await page.keyboard.press('Escape');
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
    // A team not opened before on this page, from the analysis: its dot on the time strip.
    const others = index.teams.filter((t) => t.session_id !== falseTeam.id);
    const fresh = page.locator(
      `[data-testid="time-strip"] [data-testid="chart-strip-row"][data-id="${others[0]!.session_id}"] [data-testid="chart-dot"]`,
    );
    await measure(
      'analysis team to its dashboard',
      fresh.first(),
      `[data-testid="team-view"][aria-label="${labelOf(index, others[0]!.session_id)}'s build"]`,
    );
    // The replay opens over the dashboard.
    await measure('the replay', page.getByTestId('open-replay'), '[data-testid="build-player"]');
    await page.keyboard.press('Escape');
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
  await open(page, `#/team/${falseTeam.id}`);
  const tipEl = page.getByTestId('tooltip');
  await page.mouse.move(5, 5);
  await page.getByTestId('open-replay').hover();
  await page.waitForTimeout(300);
  await expect(tipEl).toBeVisible({ timeout: 1500 });
  await expect(tipEl).toContainText('P');
  await page.getByTestId('guess-open').hover();
  // Instant: there within the next frames, with no fade.
  await expect(tipEl).toHaveAttribute('data-instant', 'true', { timeout: 120 });
  await shot(page, 'tooltip-row-1280x720', {
    surface: 'tooltip',
    row: (await page.getByTestId('guess-open').getAttribute('data-tip'))!,
  });
  // From the keyboard: a focused control shows its tooltip too.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(800);
  await page.getByTestId('open-replay').focus();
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
  await open(page, `#/team/${falseTeam.id}`);
  const trigger = page.getByTestId('guess-open');
  const t = (await trigger.boundingBox())!;
  // Frames of the opening, a few ms apart, to judge the motion.
  await page.evaluate(() => {
    (window as unknown as { __scales: string[] }).__scales = [];
  });
  await trigger.click();
  const pop = page.getByTestId('guess-popover');
  const first = await pop.evaluate((el) => ({
    width: (el as HTMLElement).getBoundingClientRect().width,
    origin: getComputedStyle(el).transformOrigin,
    transform: getComputedStyle(el).transform,
    // Where it is placed, not where its scale has it in this frame.
    left: parseFloat((el as HTMLElement).style.left),
    top: parseFloat((el as HTMLElement).style.top),
    side: el.dataset.side,
    scale: (() => {
      const m = getComputedStyle(el).transform;
      return m === 'none' ? 1 : Number(/matrix\(([^,]+)/.exec(m)?.[1] ?? 1);
    })(),
  }));
  // Opened under the trigger, aligned to its end; the origin is the trigger's centre on the top edge.
  expect(first.side).toBe('bottom');
  expect(Math.abs(first.left + first.width / first.scale - (t.x + t.width))).toBeLessThan(2);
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
  // A moment in the address opens the replay paused there.
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const toggle = page.getByTestId('player-toggle');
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

test('the dashboard’s keys, the sheet, and the command menu', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}`);
  // P opens the replay, playing; Space in it pauses and plays; Escape closes it.
  await page.locator('body').press('p');
  const toggle = page.getByTestId('player-toggle');
  await expect(toggle).toHaveAttribute('data-state', 'playing');
  await page.getByTestId('player-scrubber').focus();
  await page.keyboard.press(' ');
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  // Arrows, Home and End move the scrubber.
  const at = () => page.getByTestId('player-scrubber').getAttribute('aria-valuenow');
  await page.keyboard.press('Home');
  expect(await at()).toBe('0');
  await page.keyboard.press('ArrowRight');
  expect(Number(await at())).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('build-player')).toHaveCount(0);
  // G opens the guess.
  await page.locator('body').press('g');
  await expect(page.getByTestId('guess-popover')).toBeVisible();
  await page.keyboard.press('Escape');
  // ? lists every key on the page.
  await page.locator('body').press('?');
  const sheet = page.getByTestId('shortcut-sheet');
  await expect(sheet).toBeVisible();
  const listed = await sheet
    .getByTestId('shortcut-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.action));
  for (const id of ['team.replay', 'team.guess', 'page.menu', 'page.shortcuts'])
    expect(listed, id).toContain(id);
  await shot(page, 'shortcut-sheet-1280x720', {
    surface: 'shortcut-sheet',
    row: 'Replay the build',
  });
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // The command menu: another team by name.
  await page.keyboard.press('ControlOrMeta+k');
  const menu = page.getByTestId('command-menu');
  await expect(menu).toBeVisible();
  await expect(page.getByTestId('command-input')).toBeFocused();
  await shot(page, 'command-menu-1280x720', { surface: 'command-menu', row: 'Replay the build' });
  const other = index.teams.find((t) => t.session_id !== falseTeam.id)!;
  await page.keyboard.type(labelOf(index, other.session_id));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('team-view')).toHaveAttribute(
    'aria-label',
    `${labelOf(index, other.session_id)}'s build`,
  );
  // There is no search button in the bundle (the design pass): the menu is the keyboard's.
  await expect(page.getByTestId('command-open')).toHaveCount(0);
});

test('before a reveal no new surface gives the truth away: menu rows, tooltips, marks, the replay', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}?at=1`);
  const seen: string[] = [];
  // The replay is open at the moment: its marks and panels are part of the page.
  await expect(page.getByTestId('build-player')).toBeVisible();
  await page.keyboard.press('Escape');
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
  await page.getByTestId('open-replay').click();
  // Every tooltip's words and every mark on the page, the replay's too.
  seen.push(
    ...(await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('[data-tip], [title], [aria-label]')].map(
        (e) =>
          `${e.dataset.tip ?? ''} ${e.getAttribute('title') ?? ''} ${e.getAttribute('aria-label') ?? ''}`,
      ),
    )),
  );
  const text = seen.join('\n');
  expect(text).not.toMatch(/False report|Correction,|Private to |Had the brief|, brief/);
  for (const p of falseTeam.privateTexts) expect(text).not.toContain(p);
  await page.keyboard.press('Escape');
  await page.goto(page0 + '#/');
  await expect(page.locator('[data-mark="false-report"]')).toHaveCount(0);

  // Revealed: the dashboard names the false report, and the leaderboard marks it.
  await page.goto(page0 + `#/team/${falseTeam.id}`);
  await page.getByTestId('guess-open').click();
  await page.getByTestId('reveal-team').click();
  await page.keyboard.press('Escape');
  await expect(
    page.locator('[data-testid="report-verdict"][data-false="true"]').first(),
  ).toBeVisible();
  await page.getByTestId('back').click();
  const mark = page.locator(
    `[data-testid="leaderboard-row"][data-team="${falseTeam.id}"] [data-mark="false-report"]`,
  );
  await expect(mark).toHaveCount(1);
  await expect(mark).toHaveAttribute('aria-label', /false report/i);
  await shot(page, 'leaderboard-marks-1280x720', { surface: 'leaderboard', row: 'Best lap' });
});

test('the dashboard and the menu at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, `#/team/${falseTeam.id}`);
  expect((await page.getByTestId('open-replay').boundingBox())!.height).toBeGreaterThanOrEqual(32);
  await page.keyboard.press('ControlOrMeta+k');
  await shot(page, 'command-menu-390x844', { surface: 'command-menu', row: 'Replay the build' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
});

test('one layer owns the keyboard: Tab stays in the replay, keys stop at it, and every close returns the focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, `#/team/${falseTeam.id}`);
  const replay = page.getByTestId('open-replay');
  await replay.click();
  const player = page.getByTestId('build-player');
  await expect(player).toBeVisible();
  await expect(page.getByTestId('player-close')).toBeFocused();
  // Tab and Shift+Tab cycle inside it.
  for (const k of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(k);
    expect(await player.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  // The dashboard's keys reach nothing behind it.
  await page.keyboard.press('g');
  await expect(page.getByTestId('guess-popover')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(player).toHaveCount(0);
  await expect(replay).toBeFocused();
  // The sheet over the dashboard: Escape closes it, the focus back where it was.
  await replay.focus();
  await page.keyboard.press('?');
  const sheet = page.getByTestId('shortcut-sheet');
  await expect(sheet).toBeVisible();
  for (const k of ['Shift+Tab', 'Tab']) {
    await page.keyboard.press(k);
    expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(replay).toBeFocused();
});

test('a row says what its marks mean when it has the keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, '#/');
  await revealAllFromBoard(page);
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${falseTeam.id}"]`);
  const words: string[] = await row
    .locator('[data-mark]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  expect(words.length).toBeGreaterThan(0);
  // To the row from the keyboard, the pointer out of the way.
  await page.mouse.move(0, 0);
  await page.getByTestId('open-analysis').focus();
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

/* ---------- Review 27: the class, not the path ---------- */
