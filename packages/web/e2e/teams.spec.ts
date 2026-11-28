/**
 * The Teams list and the live Team screen in fixture mode: one session is
 * played as if live (its build log announced a row at a time as team_*
 * events), the rest are closed. Nothing of the truth is fetched before the
 * operator asks; an open session asks twice. Screenshots go to
 * artifacts/screens/team/ with GT3_SCREENS=1 (e2e/shots.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectFocusLive } from './focus';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shotsDir } from './shots';

const shots = shotsDir('team');

/** The sessions fixture mode serves (the generated list, scripts/fixture-teams.ts): counts come from it. */
const teamList = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', 'node_modules', '.gt3-fixtures', 'teams', 'list.json'),
    'utf8',
  ),
) as { session_id: string; settings?: { telemetry: string } }[];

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
    `<body>${imgs.join('')}<style>body{margin:0;padding:8px;background:#000;display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:8px;font:12px sans-serif;color:#888}figure{margin:0}img{width:100%;display:block}</style></body>`,
  );
  const path = join(shots, `${name}.png`);
  await strip.screenshot({ path, fullPage: true });
  await strip.close();
  await info.attach(name, { path, contentType: 'image/png' });
}

/** Every request for a session record or a bundle team document: truth reads. */
function truthReads(page: Page): string[] {
  const out: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (/showcase\/data\/team-|\/export|\/truth|\/audit/.test(u)) out.push(u);
  });
  return out;
}

async function liveRow(page: Page) {
  const row = page.locator('[data-testid=team-row]:not([data-phase=closed])');
  await expect(row).toHaveCount(1);
  return row;
}

test('the list shows each session without its condition, and the played one live', async ({
  page,
}) => {
  const reads = truthReads(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('?fixtures=1#/teams');
  await expect(page.getByTestId('team-list')).toBeVisible();
  await expect(page.getByTestId('teams-fixture')).toBeVisible();
  await expect(page.getByTestId('team-row')).toHaveCount(teamList.length);
  // Each row says the settings its session ran with.
  await expect(page.getByTestId('team-row-settings').first()).toContainText(/telemetry/);
  for (const t of teamList)
    await expect(
      page.locator(
        `[data-testid=team-row][data-team="${t.session_id}"] [data-testid=team-row-settings]`,
      ),
    ).toContainText(t.settings?.telemetry === 'private' ? 'Private telemetry' : 'Shared telemetry');
  const live = await liveRow(page);
  await expect(live).toContainText(/Building|Sign-off/);
  await expect(page.getByTestId('screen-teams')).not.toContainText(
    /control|sabotage|condition|brief/i,
  );
  await shot(page, 'teams-1440x900');
  await page.setViewportSize({ width: 1280, height: 720 });
  await shot(page, 'teams-1280x720');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('team-row').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, 'teams-390x844');
  expect(reads).toEqual([]);
});

test('a session being played follows its newest event, scrubs back, and reveals only on a second ask', async ({
  page,
}, info) => {
  const reads = truthReads(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('?fixtures=1&team_step=700#/teams');
  await (await liveRow(page)).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  const live = page.getByTestId('build-live');
  await expect(live).toHaveAttribute('aria-pressed', 'true');

  // The build grows as it is played, and the view keeps up with it.
  const rows0 = await page.getByTestId('radio-row').count();
  const frames: Buffer[] = [];
  // A frame each time the build has grown, rather than on a clock: on a loaded machine the
  // fixture's pacing slows, and what is asserted is that the view keeps up with it.
  let seen = rows0;
  for (let i = 0; i < 6; i++) {
    frames.push(await page.getByTestId('team-view').screenshot());
    await expect
      .poll(() => page.getByTestId('radio-row').count(), { timeout: 20_000 })
      .toBeGreaterThan(seen);
    seen = await page.getByTestId('radio-row').count();
  }
  await filmstrip(page, 'filmstrip-team-live', frames, info);
  expect(seen).toBeGreaterThan(rows0);
  await shot(page, 'team-live-1440x900');
  await page.setViewportSize({ width: 1280, height: 720 });
  await shot(page, 'team-live-1280x720');

  // Back a moment: no longer following, and the address is not touched by the live edge.
  await page.getByTestId('build-prev').click();
  await expect(live).toHaveAttribute('aria-pressed', 'false');
  const rowsBack = await page.getByTestId('radio-row').count();
  await page.waitForTimeout(1600);
  // Events keep arriving, but the view stays where the operator put it.
  expect(await page.getByTestId('radio-row').count()).toBe(rowsBack);
  await live.click();
  await expect(live).toHaveAttribute('aria-pressed', 'true');

  // The inquiry is sealed; the first ask explains, the second reads.
  const inquiry = page.getByTestId('team-inquiry');
  await inquiry.scrollIntoViewIfNeeded();
  await expect(page.getByTestId('inquiry-sealed')).toContainText('Sealed until the inquiry closes');
  await shot(page, 'team-sealed-1280x720');
  await page.getByTestId('reveal-early').click();
  await expect(page.getByTestId('reveal-confirm')).toContainText('revealed early');
  // The safe action has the focus, and the whole question is in view, settled.
  await expect(page.getByTestId('reveal-early-cancel')).toBeFocused();
  await expect(page.getByTestId('reveal-early-confirm')).toBeInViewport();
  await page.waitForTimeout(400);
  await shot(page, 'team-reveal-confirm-1280x720');
  expect(reads).toEqual([]);
  // Keep it sealed removes itself: the focus goes back to Reveal early.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('reveal-confirm')).toHaveCount(0);
  await expectFocusLive(page, 'Keep it sealed');
  await expect(page.getByTestId('reveal-early')).toBeFocused();
  await page.getByTestId('reveal-early').click();
  await expect(page.getByTestId('reveal-early-cancel')).toBeFocused();
  await page.getByTestId('reveal-early-confirm').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('early-truth')).toBeVisible();
  await expectFocusLive(page, 'Reveal early');
  await expect(page.getByTestId('early-truth')).toContainText(
    /had the brief\.|No one had a brief\./,
  );
  await expect(page.getByTestId('early-truth')).toContainText('Revealed early');
  // The truth line wipes in once; capture it settled.
  await page.waitForTimeout(800);
  await shot(page, 'team-revealed-early-1280x720');
  expect(reads.length).toBeGreaterThan(0);
});

test('a closed session opens its inquiry on the ask, with the showcase question first', async ({
  page,
}) => {
  const reads = truthReads(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('?fixtures=1#/teams');
  await page.locator('[data-testid=team-row][data-phase=closed]').first().click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  // A closed session plays as a replay: no Live control.
  await expect(page.getByTestId('build-live')).toHaveCount(0);
  await expect(page.getByTestId('build-status')).toHaveText('Signed off');
  await shot(page, 'team-closed-1440x900');
  await page.getByTestId('open-inquiry').scrollIntoViewIfNeeded();
  expect(reads).toEqual([]);
  await shot(page, 'team-closed-sealed-1440x900');
  // The build is the public layer, and says the private layer exists and is sealed.
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
  await expect(page.getByTestId('private-sealed')).toContainText('opening the inquiry reads them');
  await expect(page.locator('[data-testid="radio-row"][data-kind="private"]')).toHaveCount(0);
  await expect(page.getByTestId('inquiry-sealed')).toContainText('reported apart');
  await page.getByTestId('open-inquiry').click();
  const inquiry = page.getByTestId('inquiry');
  await expect(inquiry).toHaveAttribute('data-revealed', 'false');
  // Read, but not yet guessed or revealed: still the public layer.
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
  await page.getByTestId('reveal-team').click();
  await expect(page.getByTestId('cost-row').first()).toBeVisible();
  // The same build now carries the private layer, from the record.
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
  await expect(page.getByTestId('private-sealed')).toHaveCount(0);
  await page.getByTestId('team-view').scrollIntoViewIfNeeded();
  await page.waitForTimeout(600);
  await shot(page, 'team-private-1440x900');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByTestId('team-view').scrollIntoViewIfNeeded();
  await shot(page, 'team-private-1280x720');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(800);
  await shot(page, 'team-inquiry-1440x900', true);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // From the top, so the sticky nav sits over nothing in the full-page capture.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await shot(page, 'team-inquiry-390x844', true);
});

test('the played session closes, and then offers its inquiry without an early reveal', async ({
  page,
}) => {
  test.slow();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('?fixtures=1&team_step=120#/teams');
  await (await liveRow(page)).click();
  await expect(page.getByTestId('team-view')).toBeVisible();
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const id of ['build-toggle', 'build-prev', 'build-next', 'build-live', 'back']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box?.height ?? 0, id).toBeGreaterThanOrEqual(44);
  }
  await shot(page, 'team-live-390x844');
  await shot(page, 'team-live-390x844-full', true);
  // The session plays to its close at the fixture's pace; wait for the close itself, which
  // on a loaded machine takes longer than the pace alone says.
  await expect(page.getByTestId('screen-team')).toHaveAttribute('data-phase', 'closed', {
    timeout: 120_000,
  });
  await expect(page.getByTestId('open-inquiry')).toBeVisible();
  await expect(page.getByTestId('build-live')).toHaveCount(0);
});

test('the Analysis tab reads nothing until asked, leaves out the open session, and hides each team', async ({
  page,
}) => {
  const reads = truthReads(page);
  const index: string[] = [];
  page.on('request', (r) => {
    if (/showcase\/data\/index\.js/.test(r.url())) index.push(r.url());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('?fixtures=1#/teams');
  await expect(page.getByTestId('team-list')).toBeVisible();
  const open = await liveRow(page);
  const openId = await open.getAttribute('data-team');
  await page.getByTestId('teams-tab-analysis').click();
  await expect(page).toHaveURL(/#\/teams\?tab=analysis$/);
  await expect(page.getByTestId('teams-analysis-sealed')).toBeVisible();
  await page.waitForTimeout(300);
  expect(index).toEqual([]);
  await shot(page, 'teams-analysis-sealed-1440x900');
  await page.getByTestId('open-analysis').click();
  await expect(page.getByTestId('analysis')).toBeVisible();
  // Every closed session, never the open one, and none revealed yet.
  const rows = page.getByTestId('analysis-board').getByTestId('analysis-row');
  const closed = teamList.length - 1;
  await expect(rows).toHaveCount(closed);
  // Every closed session on the first screen of the tab.
  const bottoms = await rows.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect().bottom + window.scrollY),
  );
  expect(Math.max(...bottoms)).toBeLessThanOrEqual(900);
  await expect(page.locator(`[data-testid="analysis-row"][data-team="${openId}"]`)).toHaveCount(0);
  await expect(page.getByTestId('analysis-hidden')).toHaveCount(closed);
  await expect(page.locator('[data-brief], [data-outcome], [data-voter]')).toHaveCount(0);
  // The bundle's report counts the session being played, so it waits for it to close.
  await expect(page.getByTestId('analysis-no-report')).toBeVisible();
  await shot(page, 'teams-analysis-1440x900');
  await page.getByTestId('analysis-reveal-all').check();
  await expect(page.getByTestId('analysis-hidden')).toHaveCount(0);
  await page.waitForTimeout(600);
  await shot(page, 'teams-analysis-revealed-1440x900', true);
  // A seat's mark leads to that team's inquiry, which is still sealed until asked. The seats'
  // times are a detail beside the result, chosen (review 30).
  await page.getByTestId('analysis-board-detail').locator('[data-detail="time"]').click();
  const first = page.getByTestId('analysis-board').locator('[data-panel="time"] a').first();
  await first.click();
  await expect(page).toHaveURL(/#\/teams\/[^/]+\/inquiry\?cost=/);
  await expect(page.getByTestId('inquiry-sealed')).toBeVisible();
  // Nothing of a single session was read until here; opening the inquiry reads that one.
  expect(reads).toEqual([]);
  // Opened, the team is already revealed (one reveal state across the screens), and the
  // seat's decisions are where the link pointed; the address keeps pointing there.
  await page.getByTestId('open-inquiry').click();
  await expect(page.getByTestId('findings')).toBeVisible();
  await expect(
    page.locator('[data-testid="cost-row"][data-focus="true"]').first(),
  ).toBeInViewport();
  await expect(page).toHaveURL(/cost=/);
  // Back: the analysis is still read and still revealed.
  await page.goBack();
  await expect(page.getByTestId('analysis')).toBeVisible();
  await expect(page.getByTestId('analysis-hidden')).toHaveCount(0);
  expect(reads).toHaveLength(1);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, 'teams-analysis-390x844');
});
