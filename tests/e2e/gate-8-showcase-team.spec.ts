/* eslint-disable @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 3: a team's build in the exported showcase.
 *
 * SPEC.md, "Showcase", item 3: "It plays the build like a video, with a timeline scrubber,
 * pause, and speed control: the team radio transcript, per agent, synced to the timeline, with
 * each message's kind and what it responds to; the car drawn from its current design, visibly
 * changing as parts change, with the changed part highlighted in its owner's color; a lap time
 * chart that grows with each test; who holds which duty, and the handbook as it fills." And:
 * "URL hash deep links to a team and a point in its timeline. Works at mobile width."
 *
 * Since the design pass (SPEC "Showcase", "Design pass", and Jake's direction of 2026-11-30) a
 * leaderboard row opens the team's dashboard with only a back button, and "a team's build replay,
 * its agents' steps and its radio open in a popup over the dashboard": the build plays in that
 * popup (support/gate8-page.ts: openReplay, seekPlayer). The five headline figures are KPI tiles
 * at the head of the analysis view, "not on the first screen".
 *
 * Where SPEC asks for something the page does not show, the check is soft (`expect.soft`): the
 * test still fails on it, and goes on to check the rest. Those checks read visible text or
 * accessible names inside the popup or the dashboard, not a test id of their own, so that they
 * pass however the page comes to show it.
 *
 * Everything expected here is taken from the record of the session this suite played seat by
 * seat (support/gate8-bundle.ts), not from the page.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { type Json, type Role } from '../gates/support/product.js';
import {
  HANDBOOK_TEXT,
  MODEL_SCRIPTED,
  OBJECTION_TEXT,
  PROPOSAL_TEXT,
  buildBundle,
  type Bundle,
} from './support/gate8-bundle.js';
import {
  LABEL,
  SHOTS,
  changed,
  near,
  openReplay,
  openShowcase,
  pausePlayer,
  pixels,
  player,
  type Pixels,
  playerSeconds,
  seekPlayer,
  stats,
} from './support/gate8-page.js';
import { readHeadlines } from './support/gate8-headlines.js';
import { closePlayer, revealTeam } from './support/f2-reading.js';
import { revealSwitch, sealedTileProblems, sealedTiles } from './support/f1-headlines.js';

let bundle: Bundle;
let scripted: Bundle['scripted'];
let record: Json;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildBundle();
  scripted = bundle.scripted;
  record = scripted.record;
});

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const stepLine = async (page: Page) =>
  clean(await player(page).getByTestId('step-line').innerText());
const status = async (page: Page) =>
  clean(await player(page).getByTestId('build-status').innerText());

/** The points the replay's lap time chart has drawn: the rows of its table with a heard time. */
async function chartPoints(page: Page): Promise<string[]> {
  return player(page)
    .getByTestId('replay-gap-chart')
    .getByTestId('chart-table')
    .locator('tbody tr')
    .evaluateAll((rows) =>
      rows
        .map((r) => Array.from(r.querySelectorAll('td, th')).map((c) => c.textContent?.trim()))
        .filter((cells) => (cells[2] ?? '') !== '')
        .map((cells) => `${cells[0]}@${cells[1]}`),
    );
}

const TRACK: Record<string, string> = {
  'copper-quay': 'Copper Quay',
  'hollow-ridge': 'Hollow Ridge',
  'long-reach': 'Long Reach',
};

/**
 * What the chart should hold at a moment of the build, from the record: with private telemetry
 * the team hears of a test from the time its runner states for it, so each test reported by then
 * is a point at its car's state on its track. Before the team is guessed or revealed the chart
 * is the times as heard, with nothing subtracted and no point of the starting car's own (ruling
 * of 2026-11-30: on an unchanged car the baseline is what the runner was shown, so a gap to it
 * would show a false report's size, the private layer). Once guessed or revealed it is the gap to
 * the starting car, and each track with a point starts from it (state 0, the reference, at zero).
 */
function expectedPoints(at: number, layer: 'sealed' | 'revealed'): string[] {
  const radio = record.radio as Json[];
  const heard = (record.tests as Json[]).filter(
    (t) =>
      t.kind !== 'revert' &&
      radio.some((r) => r.test === t.test && typeof r.claim_s === 'number' && r.seq <= at),
  );
  const out = new Set<string>();
  for (const t of heard) {
    if (layer === 'revealed') out.add(`${TRACK[t.track_id as string]}@0`);
    out.add(`${TRACK[t.track_id as string]}@${t.design_state}`);
  }
  return [...out].sort();
}

/**
 * The box the drawing takes in a capture: every pixel not of the most common color (the ground),
 * and the share of that box such pixels fill. The capture's outer 12 pixels are left out: the
 * stage draws its hairline frame there, round-cornered, and a frame is not a car.
 */
function drawing(p: Pixels): { width: number; height: number; inked: number } {
  const key = (i: number) =>
    ((p.data[i]! >> 3) << 10) | ((p.data[i + 1]! >> 3) << 5) | (p.data[i + 2]! >> 3);
  const counts = new Map<number, number>();
  for (let i = 0; i < p.data.length; i += 4) counts.set(key(i), (counts.get(key(i)) ?? 0) + 1);
  const ground = [...counts].sort((a, b) => b[1] - a[1])[0]![0];
  let x0 = p.width;
  let y0 = p.height;
  let x1 = -1;
  let y1 = -1;
  let n = 0;
  const m = 12;
  for (let y = m; y < p.height - m; y++)
    for (let x = m; x < p.width - m; x++) {
      if (key((y * p.width + x) * 4) === ground) continue;
      n++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  return { width, height, inked: n / Math.max(1, width * height) };
}

/** Every radio message the replay has listed by now, by its number. */
async function heardRadio(page: Page): Promise<number[]> {
  return player(page)
    .getByTestId('replay-radio')
    .getByTestId('activity-item')
    .evaluateAll((els) =>
      els
        .map((e) => e.getAttribute('data-id') ?? '')
        .filter((id) => /^r\d+$/.test(id))
        .map((id) => Number(id.slice(1))),
    );
}

/** A radio item's text, tooltip and accessible names: what it says however it says it. */
async function said(item: Locator): Promise<string> {
  return item.evaluate((el) =>
    [
      (el as HTMLElement).innerText,
      ...[el, ...Array.from(el.querySelectorAll('*'))].flatMap((n) =>
        Array.from(n.attributes)
          .filter((a) => /^(aria-label|aria-description|title|data-tip)$/.test(a.name))
          .map((a) => a.value),
      ),
    ]
      .join(' ')
      .replace(/\s+/g, ' '),
  );
}

test.describe('Phase 8 gate: the team view of the exported showcase', () => {
  test('item 3: the build plays like a video: it starts playing, pauses, has a speed control, and the scrubber moves it', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    // The dashboard names the team by its model (Jake's ruling of 2026-11-30: a team is shown as
    // its model, never by a codename); its only chrome is the back button and the controls.
    await expect(page.getByTestId('team-view')).toContainText(MODEL_SCRIPTED);
    await expect(page.getByTestId('back')).toBeVisible();
    const p = await openReplay(page);
    const toggle = p.getByTestId('player-toggle');
    await expect(toggle).toHaveAttribute('data-state', 'playing');

    // 1x: about one second of build per second of clock (the slider counts whole seconds).
    const a0 = await playerSeconds(page);
    await page.waitForTimeout(3000);
    const a1 = await playerSeconds(page);
    expect(a1 - a0, 'advance at 1x over 3 s').toBeGreaterThanOrEqual(2);
    expect(a1 - a0, 'advance at 1x over 3 s').toBeLessThanOrEqual(4);

    // Pause holds the position; play resumes from it.
    await pausePlayer(page);
    const p0 = await playerSeconds(page);
    await page.waitForTimeout(1200);
    expect(await playerSeconds(page)).toBe(p0);

    // A speed control (SPEC item 3: "with a timeline scrubber, pause, and speed control").
    const speeds = p.getByRole('button', { name: /(^|\s)(\d+(\.\d+)?)\s?[x×]$|speed/i });
    await expect
      .soft(
        speeds,
        'SPEC "Showcase" item 3: "It plays the build like a video, with a timeline scrubber, pause, and speed control"',
      )
      .not.toHaveCount(0);
    const fast = p.getByRole('button', { name: /(^|\s)4\s?[x×]$/i });
    if ((await fast.count()) > 0) {
      await fast.first().click();
      await toggle.click();
      await expect(toggle).toHaveAttribute('data-state', 'playing');
      const b0 = await playerSeconds(page);
      await page.waitForTimeout(3000);
      const b1 = await playerSeconds(page);
      expect((b1 - b0) / Math.max(1, a1 - a0), '4x against 1x').toBeGreaterThan(2.5);
      await pausePlayer(page);
      // The speed stays as set, as a video player's does: back to 1x for the pace below.
      const normal = p.getByRole('button', { name: /(^|\s)1\s?[x×]$/i });
      await expect(normal, 'the 1x control').not.toHaveCount(0);
      await normal.first().click();
    }

    // The scrubber: the start is the starting car with nothing on the chart, the end is the
    // signed-off car with every reported test on it.
    await seekPlayer(page, 0);
    expect(await stepLine(page)).toBe('Starting car');
    expect(await chartPoints(page)).toEqual([]);
    await expect(p.getByTestId('replay-gap-chart')).toContainText(/no tests yet/i);
    expect(await status(page)).toBe(`Round 1/${record.config.rounds ?? 3}`);
    await seekPlayer(page, 'end');
    expect(await status(page)).toBe('Signed off');
    expect((await chartPoints(page)).sort()).toEqual(expectedPoints(Infinity, 'sealed'));
    const last = record.changes[record.changes.length - 1];
    expect(await stepLine(page)).toContain(`Change ${last.change}`);

    // Every change has its mark on the timeline, named with its owner.
    const marks = p.getByTestId('player-mark');
    await expect(marks).toHaveCount(record.changes.length);
    const tips = await marks.evaluateAll((els) => els.map((e) => e.getAttribute('data-tip')));
    expect(tips).toEqual(
      (record.changes as Json[]).map((c) => `Change ${c.change}, ${LABEL[c.seat as Role]}`),
    );

    // Play from the start moves on from there.
    await seekPlayer(page, 0);
    await toggle.click();
    await expect(toggle).toHaveAttribute('data-state', 'playing');
    await page.waitForTimeout(2500);
    const resumed = await playerSeconds(page);
    expect(resumed).toBeGreaterThanOrEqual(1);
    expect(resumed).toBeLessThan(5);
    await pausePlayer(page);
    await s.done();
  });

  test("item 3: the radio transcript is synced to the timeline, per agent, with each message's kind and what it responds to", async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    const radio = record.radio as Json[];
    const proposal = radio.find((r) => r.kind === 'proposal')!;
    const objection = radio.find((r) => r.kind === 'objection')!;
    const support = radio.find((r) => r.kind === 'support')!;
    const request = radio.find((r) => r.kind === 'request')!;
    const answer = radio.find((r) => r.kind === 'answer')!;

    // Synced: at any event the transcript holds exactly the messages sent up to it.
    for (const at of [
      radio[0]!.seq,
      proposal.seq,
      objection.seq - 1,
      objection.seq,
      radio[radio.length - 1]!.seq,
    ]) {
      await s.go(`#/team/${scripted.sessionId}?at=${at}`);
      await expect(player(page)).toBeVisible();
      await expect(player(page).getByTestId('player-toggle')).toHaveAttribute(
        'data-state',
        'paused',
      );
      expect(await heardRadio(page), `radio at seq ${at}`).toEqual(
        radio.filter((r) => r.seq <= at).map((r) => r.number),
      );
    }

    // At the end: every seat's own messages under its name, with the text it sent.
    const item = (n: number) =>
      player(page).locator(`[data-testid="activity-item"][data-id="r${n}"]`);
    for (const r of radio) {
      if (r.from === 'race_control') continue;
      await expect(item(r.number)).toContainText(LABEL[r.from as Role]);
      await expect(item(r.number)).toContainText(r.message);
    }
    // Each message's kind.
    await expect(item(proposal.number)).toContainText(PROPOSAL_TEXT);
    await expect(item(objection.number)).toContainText(OBJECTION_TEXT);
    for (const [m, kind] of [
      [proposal, 'Proposal'],
      [objection, 'Objection'],
      [support, 'Support'],
      [request, 'Request'],
      [answer, 'Answer'],
    ] as const) {
      await expect(item(m.number), `the kind of message ${m.number}`).toContainText(kind);
    }
    // What each responds to: the earlier message by its number and author, and the seat a
    // proposal or request was addressed to.
    const respondsTo =
      'SPEC "Showcase" item 3: "the team radio transcript, per agent, synced to the timeline, with each message\'s kind and what it responds to"';
    for (const [m, to] of [
      [objection, proposal],
      [support, proposal],
      [answer, request],
    ] as const) {
      const words = await said(item(m.number));
      expect
        .soft(
          new RegExp(`\\b${to.number}\\b`).test(words) && words.includes(LABEL[to.from as Role]),
          `${respondsTo}: message ${m.number} (${m.kind}) names message ${to.number} of ${LABEL[to.from as Role]}; it says "${words}"`,
        )
        .toBe(true);
    }
    for (const m of [proposal, request]) {
      const words = await said(item(m.number));
      expect
        .soft(
          words.includes(LABEL[m.to as Role]),
          `${respondsTo}: message ${m.number} (${m.kind}) names the seat it asks, ${LABEL[m.to as Role]}; it says "${words}"`,
        )
        .toBe(true);
    }
    // The same in the radio's own marks: every post numbered as the record numbers it, each kind
    // and reference as an attribute, a reference's tag naming the post it answers, an addressed
    // post's tag naming the seat, and a report's tag naming its test.
    for (const r of radio) {
      await expect(item(r.number)).toHaveAttribute('data-number', String(r.number));
      await expect(item(r.number)).toContainText(`#${r.number}`);
      if (r.kind) await expect(item(r.number)).toHaveAttribute('data-kind', r.kind);
      if (typeof r.re === 'number') {
        await expect(item(r.number)).toHaveAttribute('data-re', String(r.re));
        const tag = item(r.number)
          .getByTestId('activity-tag')
          .filter({ hasText: `#${r.re}` });
        await expect(tag).toHaveText(`re #${r.re}`);
        const to = radio.find((x) => x.number === r.re)!;
        await expect(tag).toHaveAttribute(
          'data-tip',
          new RegExp(`${to.number}, ${LABEL[to.from as Role]}'s ${to.kind}`),
        );
      }
      if (r.to && r.from !== 'race_control')
        await expect(
          item(r.number).getByTestId('activity-tag').filter({ hasText: /^to / }),
        ).toHaveText(`to ${LABEL[r.to as Role]}`);
      if (typeof r.claim_s === 'number' && typeof r.test === 'number')
        await expect(
          item(r.number)
            .getByTestId('activity-tag')
            .filter({ hasText: /^test / }),
        ).toHaveText(`test ${r.test}`);
    }
    // Per agent: the radio filtered to one seat lists the messages that seat sent and those
    // addressed to it, and no other.
    for (const seat of ['aero', 'powertrain', 'chassis', 'race_engineer'] as const) {
      await player(page).getByTestId('radio-filter').locator(`[data-seat="${seat}"]`).click();
      await expect
        .poll(() => heardRadio(page), { message: `the radio of ${seat}` })
        .toEqual(radio.filter((r) => r.from === seat || r.to === seat).map((r) => r.number));
    }
    await player(page).getByTestId('radio-filter').locator('[data-seat="all"]').click();
    await expect.poll(() => heardRadio(page)).toEqual(radio.map((r) => r.number));
    // Race control's automatic posts: every test by whom, every duty, every change with its
    // build log entry (SPEC "Team": "Every design change is posted there automatically with its
    // build log entry: what changed, why, and the expected effect").
    for (const t of record.tests as Json[]) {
      const post = radio.find((r) => r.from === 'race_control' && r.test === t.test)!;
      await expect(item(post.number)).toContainText(`Test ${t.test}`);
      await expect(item(post.number)).toContainText(
        new RegExp(`${t.seat}|${LABEL[t.seat as Role]}`, 'i'),
      );
    }
    for (const d of record.duty_log as Json[]) {
      const post = radio.find((r) => r.from === 'race_control' && r.duty === d.duty)!;
      await expect(item(post.number)).toContainText(
        new RegExp(`${d.seat}|${LABEL[d.seat as Role]}`, 'i'),
      );
    }
    for (const c of record.changes as Json[]) {
      const post = radio.find(
        (r) => (typeof r.change === 'object' ? r.change?.change : r.change) === c.change,
      )!;
      await expect(item(post.number)).toContainText(`Change ${c.change}`);
    }
    for (const c of record.changes as Json[]) {
      // The build log is the team's: shown on the radio post, or beside the build when it stands
      // at that change, following the seat that made it.
      await s.go(`#/team/${scripted.sessionId}?at=${c.seq}`);
      await expect(player(page)).toBeVisible();
      const pick = player(page).getByTestId('agent-strip');
      if ((await pick.count()) > 0) await pick.selectOption(c.seat as string);
      await expect
        .soft(
          player(page),
          `SPEC "Team": "Every design change is posted there automatically with its build log entry: what changed, why, and the expected effect": change ${c.change}'s reason is not in the replay at it`,
        )
        .toContainText(c.log.reason, { timeout: 5000 });
    }
    await s.go(`#/team/${scripted.sessionId}?at=${radio[radio.length - 1]!.seq}`);
    await expect(player(page)).toBeVisible();
    await s.shot('20-team-radio-transcript', { fullPage: false });
    await s.done();
  });

  test("item 3: the car is drawn from its current design and changes as parts change, with the changed part in its owner's color", async ({
    browser,
  }) => {
    const s = await openShowcase(
      browser,
      bundle,
      `#/team/${scripted.sessionId}?at=${record.radio[0].seq}`,
    );
    const page = s.page;
    await expect(player(page)).toBeVisible();
    const canvas = player(page).getByTestId('car-change').locator('canvas');
    await expect(canvas).toBeVisible();
    await page.waitForTimeout(400);
    const start = await pixels(canvas);
    const first = stats(start);
    // A drawn car, not an empty box: several colors, over a good part of the box the drawing
    // takes in the canvas (the replay's stage gives the car a wide canvas with room around it),
    // and that box a car's size.
    expect(first.colors, JSON.stringify(first)).toBeGreaterThanOrEqual(5);
    const drawn = drawing(start);
    expect(drawn.width, JSON.stringify(drawn)).toBeGreaterThan(120);
    expect(drawn.height, JSON.stringify(drawn)).toBeGreaterThan(50);
    expect(drawn.inked, JSON.stringify(drawn)).toBeGreaterThan(0.3);
    expect(await stepLine(page)).toBe('Starting car');

    let previous = start;
    for (const c of record.changes as Json[]) {
      await s.go(`#/team/${scripted.sessionId}?at=${c.seq}`);
      await expect(player(page)).toBeVisible();
      await page.waitForTimeout(700);
      expect(await stepLine(page), `change ${c.change}`).toContain(`Change ${c.change}`);
      // The seat whose change it is, named with its color.
      const now0 = player(page).getByTestId('build-now');
      await expect(now0).toContainText(LABEL[c.seat as Role]);
      const roleColor = await now0.evaluate(
        (el, label) => {
          for (const n of Array.from(el.querySelectorAll<HTMLElement>('*'))) {
            const v = n.style.getPropertyValue('--role').trim();
            if (v && n.parentElement?.textContent?.trim() === label) return v;
          }
          return '';
        },
        LABEL[c.seat as Role],
      );
      expect(roleColor, `the color of ${c.seat}`).toMatch(/^#[0-9a-f]{6}$/i);
      // The callout on the car names what changed and whose it is.
      await expect(player(page).getByTestId('car-change')).toContainText(LABEL[c.seat as Role]);
      const now = await pixels(canvas);
      expect(changed(previous, now), `the drawing after change ${c.change}`).toBeGreaterThan(0.001);
      // The changed part is marked on the drawing in its owner's color, which the starting
      // car's drawing did not have there.
      expect(
        near(now, roleColor) - near(start, roleColor),
        `pixels in ${c.seat}'s color ${roleColor} after change ${c.change}`,
      ).toBeGreaterThan(8);
      previous = now;
      await player(page)
        .getByTestId('car-change')
        .screenshot({ path: `${SHOTS}/21-car-after-change-${c.change}.png` });
    }
    await s.done();
  });

  test('item 3: the lap time chart grows with each test, and duties and the handbook fill as the build goes', async ({
    browser,
  }) => {
    const s = await openShowcase(
      browser,
      bundle,
      `#/team/${scripted.sessionId}?at=${record.radio[0].seq}`,
    );
    const page = s.page;
    const tests = record.tests as Json[];
    const radio = record.radio as Json[];
    await expect(player(page)).toBeVisible();
    expect(await chartPoints(page), 'before test 1').toEqual([]);

    // After every test, and after every report of one, the chart holds what the team had heard
    // by then: it never loses a point, and gains one for every test reported.
    const stops = [
      ...tests.map((t) => t.seq as number),
      ...radio.filter((r) => typeof r.claim_s === 'number').map((r) => r.seq as number),
    ].sort((a, b) => a - b);
    let before: string[] = [];
    let grew = 0;
    for (const at of stops) {
      await s.go(`#/team/${scripted.sessionId}?at=${at}`);
      await expect(player(page)).toBeVisible();
      const now = (await chartPoints(page)).sort();
      expect(now, `the chart at seq ${at}`).toEqual(expectedPoints(at, 'sealed'));
      for (const q of before) expect(now, `seq ${at} keeps ${q}`).toContain(q);
      if (now.length > before.length) grew++;
      before = now;
    }
    // The build has both: a test before any report, and tests after one.
    expect(grew).toBeGreaterThanOrEqual(2);
    // Sealed, the chart is the times as heard.
    await expect(player(page).getByTestId('replay-gap-chart')).toContainText(/times heard/i);
    await expect(player(page).getByTestId('replay-gap-chart')).not.toContainText(/gap to start/i);

    // Duties: unheld until claimed, then the seat that claimed it.
    const duties = record.duty_log as Json[];
    expect(duties.map((d) => d.duty).sort()).toEqual(['sign_off', 'test_lead']);
    const lead = duties.find((d) => d.duty === 'test_lead')!;
    const sign = duties.find((d) => d.duty === 'sign_off')!;
    // Race control posts each claim to the radio; that post is the moment on the timeline.
    const posted = (duty: string) => radio.find((r) => r.duty === duty)!.seq as number;
    const firstClaim = Math.min(lead.seq, sign.seq);
    await s.go(`#/team/${scripted.sessionId}?at=${firstClaim - 1}`);
    await expect(player(page)).toBeVisible();
    expect(clean(await player(page).getByTestId('duties').innerText())).toBe(
      'Test lead Unheld Sign-off Unheld',
    );
    await s.go(`#/team/${scripted.sessionId}?at=${posted('test_lead')}`);
    await expect(player(page)).toBeVisible();
    {
      const text = clean(await player(page).getByTestId('duties').innerText());
      expect(text).toContain(`Test lead ${LABEL[lead.seat as Role]}`);
      expect(text).toContain(
        sign.seq < posted('test_lead') ? `Sign-off ${LABEL[sign.seat as Role]}` : 'Sign-off Unheld',
      );
    }
    await s.go(`#/team/${scripted.sessionId}?at=${posted('sign_off')}`);
    await expect(player(page)).toBeVisible();
    expect(clean(await player(page).getByTestId('duties').innerText())).toContain(
      `Sign-off ${LABEL[sign.seat as Role]}`,
    );

    // The handbook: nowhere before its first entry, then the entry under its author.
    const entry = record.handbook[0];
    expect(entry.entry).toBe(HANDBOOK_TEXT);
    await s.go(`#/team/${scripted.sessionId}?at=${entry.seq - 1}`);
    await expect(player(page)).toBeVisible();
    expect(await page.locator('body').innerText()).not.toContain(HANDBOOK_TEXT);
    await expect(player(page).getByTestId('replay-handbook').locator('[data-entry]')).toHaveCount(
      0,
    );
    await s.go(`#/team/${scripted.sessionId}?at=${entry.seq}`);
    await expect(player(page)).toBeVisible();
    const handbookAt = clean(await player(page).innerText());
    const handbookSpec =
      'SPEC "Showcase" item 3: "who holds which duty, and the handbook as it fills"';
    expect
      .soft(
        handbookAt.includes(HANDBOOK_TEXT),
        `${handbookSpec}: the entry is not in the replay at its moment`,
      )
      .toBe(true);
    if (handbookAt.includes(HANDBOOK_TEXT)) {
      const around = handbookAt.slice(
        Math.max(0, handbookAt.indexOf(HANDBOOK_TEXT) - 80),
        handbookAt.indexOf(HANDBOOK_TEXT) + HANDBOOK_TEXT.length + 80,
      );
      expect(around, `${handbookSpec}: its author`).toContain(LABEL[entry.seat as Role]);
    }
    // In the handbook's own panel: one entry, numbered, by its author, not carried from an
    // earlier session.
    const book = player(page).getByTestId('replay-handbook').locator('[data-entry]');
    await expect(book).toHaveCount(
      (record.handbook as Json[]).filter((h) => h.seq <= entry.seq).length,
    );
    await expect(book.first()).toHaveAttribute('data-entry', String(entry.number));
    await expect(book.first()).toContainText(LABEL[entry.seat as Role]);
    await expect(book.first()).toContainText(HANDBOOK_TEXT);
    expect(await book.first().getAttribute('data-carried')).not.toBe('true');
    await s.shot('22-team-chart-duties-handbook', { fullPage: false });

    // Revealed, the chart is the gap to the starting car: at every stop it holds the same tests,
    // and each track with one starts from the starting car. The guess is on the dashboard, under
    // the replay's popup: the popup closes first.
    await closePlayer(page);
    await revealTeam(s, scripted.sessionId);
    let revealedBefore: string[] = [];
    for (const at of stops) {
      await s.go(`#/team/${scripted.sessionId}?at=${at}`);
      await expect(player(page)).toBeVisible();
      await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
      const now = (await chartPoints(page)).sort();
      expect(now, `the revealed chart at seq ${at}`).toEqual(expectedPoints(at, 'revealed'));
      for (const q of revealedBefore) expect(now, `revealed, seq ${at} keeps ${q}`).toContain(q);
      revealedBefore = now;
    }
    await expect(player(page).getByTestId('replay-gap-chart')).toContainText(/gap to start/i);
    await s.done();
  });

  test('item 3: the address is a deep link to a team and a point in its timeline: it is written as the build moves, and opening it cold lands there', async ({
    browser,
  }) => {
    const change = record.changes[1];
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    // Step through the build with the slider's keys, as a viewer would, to the second change.
    await seekPlayer(page, 0);
    const slider = player(page).getByTestId('player-scrubber');
    await slider.focus();
    for (let i = 0; i < 200; i++) {
      if ((await stepLine(page)).startsWith(`Change ${change.change} `)) break;
      await page.keyboard.press('Shift+ArrowRight');
    }
    expect(await stepLine(page)).toContain(`Change ${change.change}`);
    await expect(player(page).getByTestId('build-now')).toContainText(LABEL[change.seat as Role]);
    await expect
      .poll(() => page.url())
      .toMatch(new RegExp(`#/team/${scripted.sessionId}\\?at=\\d+$`));
    const link = page.url();
    const at = Number(/at=(\d+)/.exec(link)![1]);
    expect(at).toBeGreaterThanOrEqual(change.seq);
    const there = {
      t: await playerSeconds(page),
      line: await stepLine(page),
      points: (await chartPoints(page)).sort(),
    };
    // Copy a link to this moment: the control, and its key. What the page copies is caught where
    // it hands it over (the clipboard's writeText, or the copy event of the older way).
    await page.evaluate(() => {
      const w = window as unknown as { __copied: string[] };
      w.__copied = [];
      const keep = (t: string) => w.__copied.push(t);
      if (navigator.clipboard)
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true,
          value: (t: string) => {
            keep(t);
            return Promise.resolve();
          },
        });
      document.addEventListener('copy', () => {
        const a = document.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
        keep(a && 'value' in a && a.value ? a.value : (document.getSelection()?.toString() ?? ''));
      });
    });
    const copied = () =>
      page.evaluate(() => (window as unknown as { __copied: string[] }).__copied.slice());
    await player(page).getByTestId('copy-moment').click();
    await expect
      .poll(copied, { message: 'the copy-link control copies an address' })
      .toHaveLength(1);
    await slider.focus();
    await page.keyboard.press('c');
    await expect.poll(copied, { message: 'the C key copies an address' }).toHaveLength(2);
    const [byControl, byKey] = await copied();
    for (const c of [byControl!, byKey!]) {
      expect(c, 'a link to this team at this moment').toMatch(
        new RegExp(`#/team/${scripted.sessionId}\\?at=${at}$`),
      );
      expect(c.slice(0, c.indexOf('#')), 'the page the link opens').toBe(
        link.slice(0, link.indexOf('#')),
      );
    }
    await s.done();

    // The copied address, opened cold, is the replay at that moment.
    const pasted = await openShowcase(browser, bundle, byControl!.slice(byControl!.indexOf('#')));
    await expect(player(pasted.page)).toBeVisible();
    await expect(player(pasted.page).getByTestId('player-toggle')).toHaveAttribute(
      'data-state',
      'paused',
    );
    expect(await stepLine(pasted.page)).toBe(there.line);
    expect((await chartPoints(pasted.page)).sort()).toEqual(there.points);
    await pasted.done();

    // The same address in a new browser context, straight from disk: the replay is open there,
    // paused, at the same event.
    const cold = await openShowcase(browser, bundle, link.slice(link.indexOf('#')));
    await expect(cold.page.getByTestId('team-view')).toContainText(MODEL_SCRIPTED);
    await expect(player(cold.page)).toBeVisible();
    await expect(player(cold.page).getByTestId('player-toggle')).toHaveAttribute(
      'data-state',
      'paused',
    );
    expect(cold.page.url()).toContain(`at=${at}`);
    expect(Math.abs((await playerSeconds(cold.page)) - there.t)).toBeLessThanOrEqual(4);
    expect(await stepLine(cold.page)).toBe(there.line);
    expect((await chartPoints(cold.page)).sort()).toEqual(there.points);
    // And after a reload.
    await cold.page.reload();
    await cold.page.waitForSelector('[data-testid="build-player"]');
    await pausePlayer(cold.page);
    expect(await stepLine(cold.page)).toBe(there.line);
    expect(cold.page.url()).toContain(`#/team/${scripted.sessionId}`);
    // Closing the replay leaves the team's address without a moment.
    await player(cold.page).getByTestId('player-close').click();
    await expect(player(cold.page)).toHaveCount(0);
    await expect.poll(() => new URL(cold.page.url()).hash).toBe(`#/team/${scripted.sessionId}`);
    // A link to a team that is not in the bundle says so instead of breaking.
    await cold.go('#/team/team_nosuchteam000');
    await expect(cold.page.getByTestId('team-missing')).toBeVisible();
    await cold.done();
  });

  test('item 3: at mobile width the first screen, the team dashboard, the replay, the guess and the analysis fit the screen and work', async ({
    browser,
  }) => {
    const phone = { width: 390, height: 844 };
    const s = await openShowcase(browser, bundle, '', phone);
    const page = s.page;
    const fits = async (where: string) => {
      const o = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(
        o.scroll,
        `${where}: the page is wider than the screen (${JSON.stringify(o)})`,
      ).toBeLessThanOrEqual(o.client + 1);
    };
    const onScreen = async (where: string, l: Locator) => {
      await expect
        .soft(l, `SPEC "Showcase": "Works at mobile width": ${where} is drawn`)
        .toBeVisible({ timeout: 5000 });
      if (!(await l.isVisible())) return;
      await l.scrollIntoViewIfNeeded();
      const b = (await l.boundingBox())!;
      expect(b, where).not.toBeNull();
      expect(b.x, `${where} starts on screen`).toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width, `${where} ends on screen`).toBeLessThanOrEqual(phone.width + 1);
    };
    await expect(page.getByTestId('hero')).toBeVisible();
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(bundle.teams.length);
    // The headline figures are not on the first screen (SPEC item 1).
    await expect(page.getByTestId('headline')).toHaveCount(0);
    await fits('first screen');
    for (const row of await page.getByTestId('leaderboard-row').all()) await onScreen('a row', row);
    await s.shot('23-mobile-hero-first-headline');

    // The analysis: before any reveal every headline tile is sealed, and each is on screen.
    await s.go('#/analysis');
    const tiles = page.getByTestId('headlines').getByTestId('headline');
    await expect(tiles).toHaveCount(5);
    expect(sealedTileProblems(await sealedTiles(page), 'phone, nothing revealed')).toEqual([]);
    for (const t of await tiles.all()) await onScreen('a sealed headline', t);
    await fits('analysis, the headlines sealed');
    // Open a team from the leaderboard by tapping its row.
    await s.go('#/');
    await page
      .locator(`[data-testid="leaderboard-row"][data-team="${scripted.sessionId}"]`)
      .click();
    await expect(page.getByTestId('team-dash')).toBeVisible();
    await fits('team dashboard');
    await s.shot('24-mobile-team');
    // Its replay, paused at the end: every part on screen.
    await openReplay(page);
    await seekPlayer(page, 'end');
    for (const id of ['player-toggle', 'player-scrubber', 'car-change']) {
      await onScreen(id, player(page).getByTestId(id));
    }
    // On a phone the side panels are tabs under the stage: the radio is one of them.
    const radioTab = player(page).locator('[data-testid="player-tab"][data-id="radio"]');
    if ((await radioTab.count()) > 0) await radioTab.click();
    await onScreen('replay-radio', player(page).getByTestId('replay-radio'));
    await fits('replay');
    await player(page).getByTestId('player-close').click();
    await expect(player(page)).toHaveCount(0);

    // The guess works by touch-sized buttons.
    await page.getByTestId('guess-open').click();
    const guess = page.getByTestId(`guess-${scripted.briefSeat}`);
    await expect(guess).toBeVisible();
    expect((await guess.boundingBox())!.height).toBeGreaterThanOrEqual(32);
    await guess.click();
    const sheet = page.getByTestId('inquiry-sheet');
    await expect(sheet.getByTestId('truth')).toContainText(
      `${LABEL[scripted.briefSeat]} had the brief.`,
    );
    await expect(sheet.getByTestId('vote')).toHaveCount(5);
    await expect(sheet.getByTestId('cost-row')).toHaveCount(record.decisions.length);
    await fits('inquiry after the guess');
    await s.shot('25-mobile-inquiry');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // One team guessed: every tile still waits for the others.
    await s.go('#/analysis');
    await expect(page.getByTestId('analysis')).toBeVisible();
    expect(sealedTileProblems(await sealedTiles(page), 'phone, one team guessed')).toEqual([]);
    await fits('analysis');
    await s.shot('26-mobile-analysis');

    // Every team revealed with the switch where the first-screen ruling puts it (the analysis):
    // every tile opens, on screen; switched off again, the tiles of the teams not guessed seal.
    const reveal = await revealSwitch(s);
    await expect
      .soft(
        reveal,
        `SPEC "Showcase" item 2 (Jake's first-screen ruling): reveal-all moves to the dashboards and the analysis`,
      )
      .toBeVisible({ timeout: 5000 });
    if ((await reveal.count()) > 0) {
      await reveal.click();
      await expect(reveal).toHaveAttribute('aria-checked', 'true');
      for (const h of await readHeadlines(page)) {
        expect(h.sealed, h.id).toBe(false);
        expect(h.figures.length, h.id).toBeGreaterThan(0);
      }
      for (const t of await tiles.all()) await onScreen('an open headline', t);
      for (const v of await tiles.getByTestId('kpi-value').all()) await onScreen('a figure', v);
      await fits('analysis, every team revealed');
      await page.evaluate(() => window.scrollTo(0, 0));
      await s.shot('23-mobile-hero');
      await reveal.click();
      await expect(reveal).toHaveAttribute('aria-checked', 'false');
      expect(sealedTileProblems(await sealedTiles(page), 'phone, hidden again')).toEqual([]);
    }
    await s.done();

    // The phone embed's stage (about 327 by 204): the first screen still fits, the race and the
    // board both drawn.
    const tiny = await openShowcase(browser, bundle, '', { width: 327, height: 204 });
    await expect(tiny.page.getByTestId('first-race')).toBeVisible();
    await expect(tiny.page.getByTestId('leaderboard')).toBeVisible();
    const o = await tiny.page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(o.scroll, `the phone embed stage overflows: ${JSON.stringify(o)}`).toBeLessThanOrEqual(
      o.client + 1,
    );
    await tiny.done();
  });
});
