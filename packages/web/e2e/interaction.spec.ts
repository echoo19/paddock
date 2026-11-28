/**
 * How the app behaves under the hand (DESIGN.md section 14), in fixture mode:
 * click-to-paint time between the main screens, the race's keys in the one
 * registry and its sheet, the command menu's places, the session list's status
 * marks, and the scroll a reader left restored on back. Captures go to
 * artifacts/screens/interaction/ with GT3_SCREENS=1 (e2e/shots.ts).
 */
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { shotsDir } from './shots';
import { still, type Surface } from './capture';
import type {} from '../src/race/test-api';

const shots = shotsDir('interaction');
/** A still for review: its surface open and settled, a named row of it in view (e2e/capture.ts). */
const shot = (page: Page, name: string, s: Surface) => still(page, join(shots, `${name}.png`), s);

/**
 * As in e2e-showcase/interaction.spec.ts: the press, then each frame until the
 * view asked for is there. Warm: the pointer rests on the target first; cold: an
 * immediate tap, nothing loaded ahead. A frame with no screen or with a loading
 * state on the way is a blank.
 */
async function clickToPaint(page: Page, target: Locator, ready: string, how: 'warm' | 'cold') {
  if (how === 'warm') {
    await target.hover();
    await page.waitForTimeout(150);
  }
  const handle = await target.elementHandle();
  if (!handle) throw new Error('nothing to press');
  return page.evaluate(
    ([el, sel]) =>
      new Promise<{ ms: number; frames: number; blank: boolean; undrawn: number }>((resolve) => {
        const t0 = performance.now();
        let frames = 0;
        let blank = false;
        // Frames where a race screen is up but its stage has not drawn yet.
        let undrawn = 0;
        const check = () => {
          frames += 1;
          if (
            document.querySelector('[data-testid="loading-state"], [data-state="loading"]') ||
            !document.querySelector('main [data-testid^="screen-"]')
          )
            blank = true;
          if (document.querySelector('[data-testid="race-stage"][data-drawn="false"]'))
            undrawn += 1;
          if (document.querySelector(sel))
            resolve({ ms: performance.now() - t0, frames, blank, undrawn });
          else if (frames > 900) resolve({ ms: Infinity, frames, blank, undrawn });
          else requestAnimationFrame(check);
        };
        (el as HTMLElement).click();
        requestAnimationFrame(check);
      }),
    [handle, ready] as const,
  );
}

for (const how of ['warm', 'cold'] as const)
  test(`the main screens paint the screen asked for, never a blank, ${how}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    // Cold: straight from a cold load, nothing loaded ahead (the idle loads have not run).
    await page.goto('?fixtures=1#/garage');
    await expect(page.getByTestId('garage-card').first()).toBeVisible();
    if (how === 'warm') {
      // The navigation's screens load once the first has painted and the page is idle.
      await page.waitForTimeout(1500);
    }
    const timings: { path: string; ms: number; frames: number; undrawn: number }[] = [];
    const measure = async (path: string, target: Locator, ready: string) => {
      const t = await clickToPaint(page, target, ready, how);
      timings.push({ path, ms: t.ms, frames: t.frames, undrawn: t.undrawn });
      expect(t.blank, `${path}: no blank and no loading state on the way`).toBe(false);
    };
    await measure(
      // To the first frame the stage has drawn, not only the screen around it.
      'garage to the race, first drawn frame',
      page.getByTestId('nav-race'),
      '[data-testid="race-stage"][data-drawn="true"]',
    );
    await measure(
      'race to standings',
      page.getByTestId('nav-standings'),
      '[data-testid="screen-standings"] [data-testid="standings-table"]',
    );
    await measure('standings to teams', page.getByTestId('nav-teams'), '[data-testid="team-list"]');
    await measure(
      'teams to a closed session',
      page.locator('[data-testid=team-row][data-phase=closed]').first(),
      '[data-testid="team-view"]',
    );
    await measure(
      'a session to the garage',
      page.getByTestId('nav-garage'),
      '[data-testid="garage-card"]',
    );
    console.log(
      `click to paint (app, ${how}): ${timings.map((t) => `${t.path} ${t.ms.toFixed(1)} ms / ${t.frames} fr${t.undrawn ? ` (${t.undrawn} undrawn)` : ''}`).join(', ')}`,
    );
    for (const t of timings) {
      if (how === 'warm') {
        expect(t.frames, t.path).toBeLessThanOrEqual(2);
        expect(t.ms, t.path).toBeLessThan(100);
      } else {
        // The old screen holds while the new one loads: within a blink, never a blank.
        expect(t.ms, t.path).toBeLessThan(1500);
      }
    }
  });

test('a first visit to a race holds the old screen until the race is in, then cuts to it', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/garage');
  await expect(page.getByTestId('garage-card').first()).toBeVisible();
  const frames: Buffer[] = [];
  const nav = page.getByTestId('nav-race');
  const box = (await nav.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 8; i++) {
    frames.push(await page.screenshot());
    // Each frame shows the garage or the race, never an empty stage.
    const state = await page.evaluate(() => ({
      garage: !!document.querySelector('[data-testid="screen-garage"]'),
      race: !!document.querySelector('[data-testid="race-stage"][data-drawn="true"]'),
      loading: !!document.querySelector(
        '[data-testid="screen-race"][data-state="loading"], [data-testid="race-stage"][data-drawn="false"]',
      ),
    }));
    // Each frame shows the garage, or the race with a drawn stage: never an undrawn one.
    expect(state.loading, `frame ${i}`).toBe(false);
    expect(state.garage || state.race, `frame ${i}`).toBe(true);
    if (state.race && i >= 3) break;
    await page.waitForTimeout(60);
  }
  await expect(page.getByTestId('screen-race')).toHaveAttribute('data-state', 'ready');
  const strip = await page.context().newPage();
  const imgs = frames.map(
    (b, i) =>
      `<figure><img src="data:image/png;base64,${b.toString('base64')}"><figcaption>${i + 1}</figcaption></figure>`,
  );
  await strip.setViewportSize({ width: 1600, height: 900 });
  await strip.setContent(
    `<body>${imgs.join('')}<style>body{margin:0;padding:8px;background:#000;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;font:12px sans-serif;color:#888}figure{margin:0}img{width:100%;display:block}</style></body>`,
  );
  const path = join(shots, 'filmstrip-cold-race-visit.png');
  await strip.screenshot({ path, fullPage: true });
  await strip.close();
  await info.attach('filmstrip-cold-race-visit', { path, contentType: 'image/png' });
});

test("a race loaded ahead keeps the reader's place: paused and moved at once, it stays there", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/garage');
  await expect(page.getByTestId('garage-card').first()).toBeVisible();
  // Loaded on the pointer's way in, then pressed.
  await page.getByTestId('nav-race').hover();
  await page.waitForTimeout(300);
  await page.getByTestId('nav-race').click();
  await expect(page.getByTestId('race-stage')).toHaveAttribute('data-ready', 'true');
  // The reader takes over as soon as the stage is up.
  await page.evaluate(() => {
    window.__gt3?.pause();
    window.__gt3?.seek(20);
  });
  const stage = await page.getByTestId('race-stage').elementHandle();
  // Long enough for any second fetch of the race to have come back and been drawn.
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => window.__gt3?.time())).toBeCloseTo(20, 1);
  expect(await page.evaluate(() => window.__gt3?.state()?.playing)).toBe(false);
  // The same stage, not one remounted on new objects.
  expect(await stage?.evaluate((el) => el.isConnected)).toBe(true);
});

test('two sessions of one name show their numbers in the session list, and no two rows read alike', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/teams');
  const rows = page.locator('[data-testid=team-row]');
  await expect(rows.first()).toBeVisible();
  const seen = await rows.evaluateAll((els) =>
    els.map((el) => {
      const team = el.querySelector('.tm-row__team')!;
      return {
        name: (team.firstChild?.textContent ?? '').trim(),
        number: team.querySelector('.tm-row__num')?.textContent ?? null,
        when: el.querySelector('.tm-row__when')?.textContent ?? '',
      };
    }),
  );
  const byName = new Map<string, typeof seen>();
  for (const r of seen) byName.set(r.name, [...(byName.get(r.name) ?? []), r]);
  const shared = [...byName.entries()].filter(([, rs]) => rs.length > 1);
  expect(shared.length).toBeGreaterThan(0);
  for (const [name, rs] of shared)
    expect(
      rs.every((r) => r.number !== null),
      `${name}: every row has its number`,
    ).toBe(true);
  // Name, number and creation time together tell every row apart.
  expect(new Set(seen.map((r) => `${r.name}|${r.number}|${r.when}`)).size).toBe(seen.length);
});

test('the command menu finds a session on the Teams screen by its name', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/teams');
  const first = page.locator('[data-testid=team-row][data-phase=closed]').first();
  const id = await first.getAttribute('data-team');
  const name = await first
    .locator('.tm-row__team')
    .evaluate((el) => (el.firstChild?.textContent ?? '').trim());
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type(name);
  await expect(
    page.locator('.cmdk__group[aria-label="Sessions"] [data-testid="command-row"]').first(),
  ).toContainText(name);
  await page.waitForTimeout(150);
  await shot(page, 'command-menu-sessions-1280x720', { surface: 'command-menu', row: name });
  // The rows of that name; pick the one for this session.
  const rows = page.locator('.cmdk__group[aria-label="Sessions"] [data-testid="command-row"]');
  const n = await rows.count();
  let hit = -1;
  for (let i = 0; i < n; i++)
    if ((await rows.nth(i).getAttribute('data-row-id')) === `item:session:${id}`) hit = i;
  expect(hit).toBeGreaterThanOrEqual(0);
  await rows.nth(hit).click();
  await expect(page).toHaveURL(new RegExp(`#/teams/${id}(\\?at=\\d+)?$`));
  await expect(page.getByTestId('team-view')).toBeVisible();
});

test("the race's keys are the registry's: the sheet lists them and the command menu runs them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/race/sample');
  await page.waitForFunction(() => window.__gt3?.ready === true);
  await page.evaluate(() => window.__gt3?.pause());
  await page.locator('body').press('?');
  const sheet = page.getByTestId('shortcut-sheet');
  const listed = await sheet
    .getByTestId('shortcut-row')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.action));
  for (const id of ['race.toggle', 'race.back', 'race.forward', 'race.restart', 'race.camera'])
    expect(listed).toContain(id);
  await shot(page, 'race-shortcuts-1280x720', {
    surface: 'shortcut-sheet',
    row: (await sheet.getByTestId('shortcut-row').first().innerText()).split('\n')[0]!.trim(),
  });
  await page.keyboard.press('Escape');
  // The command menu runs the same action: Play.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('play the race');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('playback-toggle')).toHaveAttribute('data-state', 'playing');
  // And takes the reader anywhere in the app.
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('standings');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('screen-standings')).toBeVisible();
});

test('the session list marks a session whose private layer this page read, and the one being played', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/teams');
  const closed = page.locator('[data-testid=team-row][data-phase=closed]').first();
  const id = await closed.getAttribute('data-team');
  await expect(closed.locator('[data-mark]')).toHaveCount(0);
  await closed.click();
  await page.getByTestId('open-inquiry').click();
  await expect(page.getByTestId('inquiry')).toBeVisible();
  await page.getByTestId('back').click();
  const row = page.locator(`[data-testid=team-row][data-team="${id}"]`);
  await expect(row.locator('[data-mark="read"]')).toHaveAttribute(
    'aria-label',
    'Private layer read',
  );
  // The session being played keeps its live dot, in the phase cell.
  await expect(
    page.locator('[data-testid=team-row]:not([data-phase=closed]) .status__dot'),
  ).toHaveCount(1);
  await shot(page, 'teams-list-marks-1280x720', {
    surface: 'team-list',
    row: await page
      .locator('[data-testid=team-row] .tm-row__team')
      .first()
      .evaluate((el) => (el.firstChild?.textContent ?? '').trim()),
  });
});

test('back returns to where the reader left a screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('?fixtures=1#/garage');
  await expect(page.getByTestId('garage-card').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.waitForTimeout(100);
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(300);
  await page.getByTestId('nav-standings').click();
  await expect(page.getByTestId('screen-standings')).toBeVisible();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.goBack();
  await expect(page.getByTestId('screen-garage')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
});
