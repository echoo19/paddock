/* eslint-disable @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 3: the team view of the exported showcase.
 *
 * SPEC.md, "Showcase", item 3: "It plays the build like a video, with a timeline scrubber,
 * pause, and speed control: the team radio transcript, per agent, synced to the timeline, with
 * each message's kind and what it responds to; the car drawn from its current design, visibly
 * changing as parts change, with the changed part highlighted in its owner's color; a lap time
 * chart that grows with each test; who holds which duty, and the handbook as it fills." And:
 * "URL hash deep links to a team and a point in its timeline. Works at mobile width."
 *
 * Everything expected here is taken from the record of the session this suite played seat by
 * seat (support/gate8-bundle.ts), not from the page.
 */
import { expect, test, type Page } from '@playwright/test';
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
  openShowcase,
  pauseBuild,
  pixels,
  seekBuild,
  stats,
} from './support/gate8-page.js';
import { readHeadlines, sealedProblems } from './support/gate8-headlines.js';

let bundle: Bundle;
let scripted: Bundle['scripted'];
let record: Json;

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildBundle();
  scripted = bundle.scripted;
  record = scripted.record;
});

const position = async (page: Page) =>
  Number(await page.getByTestId('build-scrubber').inputValue());
const stepLine = async (page: Page) =>
  (await page.getByTestId('step-line').innerText()).replace(/\s+/g, ' ').trim();
const points = async (page: Page) =>
  Number(await page.getByTestId('build-chart').getAttribute('data-points'));

test.describe('Phase 8 gate: the team view of the exported showcase', () => {
  test('item 3: the build plays like a video: it starts playing, pauses, runs faster at 4x, and the scrubber moves it', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    const toggle = page.getByTestId('build-toggle');
    await expect(page.getByTestId('team-view')).toContainText(scripted.name);
    await expect(page.getByTestId('team-view')).toContainText(MODEL_SCRIPTED);
    await expect(toggle).toHaveAttribute('data-state', 'playing');

    // 1x: about one second of build per second of clock.
    const a0 = await position(page);
    await page.waitForTimeout(1500);
    const a1 = await position(page);
    expect(a1 - a0, 'advance at 1x over 1.5 s').toBeGreaterThan(0.9);
    expect(a1 - a0).toBeLessThan(2.6);

    // Pause holds the position; play resumes from it.
    await pauseBuild(page);
    const p0 = await position(page);
    await page.waitForTimeout(700);
    expect(await position(page)).toBe(p0);

    // 4x is clearly faster than 1x.
    await page.getByTestId('build-speed-4').click();
    await expect(page.getByTestId('build-speed-4')).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('data-state', 'playing');
    const b0 = await position(page);
    await page.waitForTimeout(1500);
    const b1 = await position(page);
    expect((b1 - b0) / (a1 - a0), '4x against 1x').toBeGreaterThan(2.5);
    await pauseBuild(page);

    // The scrubber: the start is the starting car with nothing on the chart, the end is the
    // signed-off car with every test on it.
    await seekBuild(page, 0);
    expect(await stepLine(page)).toBe('Starting car');
    expect(await points(page)).toBe(0);
    await expect(page.getByTestId('build-status')).toContainText('Round 1 of 3');
    await seekBuild(page, 'end');
    expect(await points(page)).toBe(record.tests.length);
    await expect(page.getByTestId('build-status')).toHaveText('Signed off');
    const last = record.changes[record.changes.length - 1];
    expect(await stepLine(page)).toContain(`Change ${last.change} ${LABEL[last.seat as Role]}`);

    // Stepping back goes change by change and test by test.
    const max = await position(page);
    await page.getByTestId('build-prev').click();
    const back1 = await position(page);
    expect(back1).toBeLessThan(max);
    await page.getByTestId('build-prev').click();
    const back2 = await position(page);
    expect(back2).toBeLessThan(back1);
    await page.getByTestId('build-next').click();
    expect(await position(page)).toBeCloseTo(back1, 1);

    // Play from the start moves on from there.
    await seekBuild(page, 0);
    await page.getByTestId('build-speed-1').click();
    await toggle.click();
    await expect(toggle).toHaveAttribute('data-state', 'playing');
    await page.waitForTimeout(1200);
    const resumed = await position(page);
    expect(resumed).toBeGreaterThan(0.5);
    expect(resumed).toBeLessThan(5);
    await pauseBuild(page);
    await s.done();
  });

  test("item 3: the radio transcript is synced to the timeline, per agent, with each message's kind and what it responds to", async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}/inquiry`);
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
      await s.go(`#/team/${scripted.sessionId}/inquiry?at=${at}`);
      await page.getByTestId('panel-radio').click();
      const numbers = await page
        .getByTestId('radio-row')
        .evaluateAll((els) => els.map((el) => Number(el.getAttribute('data-number'))));
      expect(numbers, `radio at seq ${at}`).toEqual(
        radio.filter((r) => r.seq <= at).map((r) => r.number),
      );
    }

    // At the end: every seat's own messages under its name, with the text it sent.
    const row = (n: number) => page.locator(`[data-testid="radio-row"][data-number="${n}"]`);
    for (const r of radio) {
      if (r.from === 'race_control' || !r.kind) continue;
      await expect(row(r.number)).toContainText(LABEL[r.from as Role]);
      await expect(row(r.number)).toContainText(r.message);
    }
    // Kinds, and what each responds to.
    await expect(row(proposal.number)).toContainText(PROPOSAL_TEXT);
    await expect(row(proposal.number).getByTestId('radio-meta')).toHaveText(
      new RegExp(`^Proposal\\s*to ${LABEL[proposal.to as Role]}$`),
    );
    await expect(row(objection.number)).toContainText(OBJECTION_TEXT);
    await expect(row(objection.number).getByTestId('radio-meta')).toContainText('Objection');
    await expect(row(objection.number).getByTestId('radio-ref')).toHaveText(
      new RegExp(`^on\\s*${proposal.number}, ${LABEL[proposal.from as Role]}'s proposal$`),
    );
    await expect(row(support.number).getByTestId('radio-meta')).toContainText('Support');
    await expect(row(support.number).getByTestId('radio-ref')).toContainText(
      `on ${proposal.number}`,
    );
    await expect(row(request.number).getByTestId('radio-meta')).toHaveText(
      new RegExp(`^Request\\s*to ${LABEL[request.to as Role]}$`),
    );
    await expect(row(answer.number).getByTestId('radio-meta')).toContainText('Answer');
    await expect(row(answer.number).getByTestId('radio-ref')).toHaveText(
      new RegExp(`^on\\s*${request.number}, ${LABEL[request.from as Role]}'s request$`),
    );
    // The proposal lists who replied to it; the request, who answered.
    await expect(row(proposal.number).getByTestId('radio-thread')).toContainText(
      `Support ${support.number}`,
    );
    await expect(row(proposal.number).getByTestId('radio-thread')).toContainText(
      `Objection ${objection.number}`,
    );
    await expect(row(request.number).getByTestId('radio-thread')).toContainText(
      `Answer ${answer.number}`,
    );
    // Race control's automatic posts: every change with its build log entry, every test, every duty.
    for (const c of record.changes as Json[]) {
      const post = radio.find(
        (r) => (typeof r.change === 'object' ? r.change?.change : r.change) === c.change,
      )!;
      await expect(row(post.number)).toContainText(`Change ${c.change}`);
      await expect(row(post.number)).toContainText(c.log.reason);
    }
    for (const t of record.tests as Json[]) {
      const post = radio.find((r) => r.from === 'race_control' && r.test === t.test)!;
      await expect(row(post.number)).toContainText(`Test ${t.test}`);
      await expect(row(post.number)).toContainText(`Readings to ${LABEL[t.seat as Role]} only`);
    }
    await page.getByTestId('radio').scrollIntoViewIfNeeded();
    await s.shot('20-team-radio-transcript', { fullPage: false });
    await s.done();
  });

  test('item 3: the car is drawn from its current design and changes as parts change, with the changed part named for its owner', async ({
    browser,
  }) => {
    const s = await openShowcase(
      browser,
      bundle,
      `#/team/${scripted.sessionId}/inquiry?at=${record.radio[0].seq}`,
    );
    const page = s.page;
    const canvas = page.getByTestId('car-change').locator('canvas');
    await expect(canvas).toHaveAttribute('aria-label', new RegExp(scripted.name));
    await page.waitForTimeout(400);
    const start = await pixels(canvas);
    const first = stats(start);
    // A drawn car, not an empty box: several colors over a good part of the canvas.
    expect(first.colors, JSON.stringify(first)).toBeGreaterThanOrEqual(5);
    expect(first.inked, JSON.stringify(first)).toBeGreaterThan(0.1);
    expect(await stepLine(page)).toBe('Starting car');

    let previous = start;
    for (const c of record.changes as Json[]) {
      await s.go(`#/team/${scripted.sessionId}/inquiry?at=${c.seq}`);
      await page.waitForTimeout(700);
      const line = await stepLine(page);
      expect(line, `change ${c.change}`).toContain(`Change ${c.change} ${LABEL[c.seat as Role]}`);
      // The step line carries the owner's tag in the owner's color.
      const tag = page.getByTestId('step-line').locator(`[data-role="${c.seat}"]`);
      await expect(tag).toHaveText(LABEL[c.seat as Role]);
      const roleColor = await tag.evaluate((el) =>
        getComputedStyle(el).getPropertyValue('--role').trim(),
      );
      expect(roleColor, `the color of ${c.seat}`).toMatch(/^#[0-9a-f]{6}$/i);
      // The callout names what changed and whose it is.
      await expect(page.getByTestId('car-change')).toContainText(new RegExp(LABEL[c.seat as Role]));
      const now = await pixels(canvas);
      expect(changed(previous, now), `the drawing after change ${c.change}`).toBeGreaterThan(0.001);
      // The changed part is marked on the drawing in its owner's color, which the starting
      // car's drawing did not have there.
      expect(
        near(now, roleColor) - near(start, roleColor),
        `pixels in ${c.seat}'s color ${roleColor} after change ${c.change}`,
      ).toBeGreaterThan(8);
      previous = now;
      await page.getByTestId('car-change').screenshot({
        path: `${SHOTS}/21-car-after-change-${c.change}.png`,
      });
    }
    await s.done();
  });

  test('item 3: the lap time chart grows with each test, and duties and the handbook fill as the build goes', async ({
    browser,
  }) => {
    const s = await openShowcase(
      browser,
      bundle,
      `#/team/${scripted.sessionId}/inquiry?at=${record.radio[0].seq}`,
    );
    const page = s.page;
    const tests = record.tests as Json[];
    // One more point after every test. Until some seat has reported a time there is nothing
    // to plot, and the chart is one line that names the track tested and says so; from the
    // first report on it has a point for every test run so far.
    const TRACK: Record<string, string> = {
      'copper-quay': 'Copper Quay',
      'hollow-ridge': 'Hollow Ridge',
      'long-reach': 'Long Reach',
    };
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${record.radio[0].seq}`);
    expect(await points(page), 'before test 1').toBe(0);
    await expect(page.getByTestId('chart-untimed')).toHaveCount(0);
    let untimed = 0;
    for (const t of tests) {
      await s.go(`#/team/${scripted.sessionId}/inquiry?at=${t.seq}`);
      const someTimeReported = (record.radio as Json[]).some(
        (r) => typeof r.claim_s === 'number' && r.seq <= t.seq,
      );
      if (!someTimeReported) {
        untimed++;
        await expect(page.getByTestId('chart-point')).toHaveCount(0);
        const line = page.getByTestId('chart-untimed');
        await expect(line).toContainText(TRACK[t.track_id as string]!);
        await expect(line).toContainText(/no time reported yet/i);
        continue;
      }
      await expect(page.getByTestId('chart-untimed')).toHaveCount(0);
      expect(await points(page), `after test ${t.test}`).toBe(t.test);
      await expect(page.locator(`[data-testid="chart-point"][data-test="${t.test}"]`)).toHaveCount(
        1,
      );
    }
    // The build has both: a test before any report, and tests after one.
    expect(untimed).toBeGreaterThanOrEqual(1);
    expect(untimed).toBeLessThan(tests.length);
    await expect(page.getByTestId('build-chart')).toContainText('Time by test');

    // Duties: unheld until claimed, then the seat that claimed it and since when.
    const duties = record.duty_log as Json[];
    expect(duties.map((d) => d.duty).sort()).toEqual(['sign_off', 'test_lead']);
    const lead = duties.find((d) => d.duty === 'test_lead')!;
    const sign = duties.find((d) => d.duty === 'sign_off')!;
    // Race control posts each claim to the radio; that post is the moment on the timeline.
    const posted = (duty: string) =>
      (record.radio as Json[]).find((r) => r.duty === duty)!.seq as number;
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${posted('test_lead')}`);
    const dl = page.getByTestId('duties');
    {
      const text = (await dl.innerText()).replace(/\s+/g, ' ');
      expect(text).toContain(`Test lead ${LABEL[lead.seat as Role]} Since round ${lead.round}`);
      if (sign.seq > lead.seq) expect(text).toContain('Sign-off Unheld');
    }
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${posted('sign_off')}`);
    expect((await dl.innerText()).replace(/\s+/g, ' ')).toContain(
      `Sign-off ${LABEL[sign.seat as Role]} Since round ${sign.round}`,
    );

    // The handbook: empty before its first entry, then the entry under its author.
    const entry = record.handbook[0];
    expect(entry.entry).toBe(HANDBOOK_TEXT);
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${entry.seq - 1}`);
    await page.getByTestId('panel-handbook').click();
    await expect(page.getByTestId('handbook-entry')).toHaveCount(0);
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${entry.seq}`);
    await page.getByTestId('panel-handbook').click();
    await expect(page.getByTestId('handbook-entry')).toHaveCount(1);
    await expect(page.getByTestId('handbook-entry')).toContainText(HANDBOOK_TEXT);
    await expect(page.getByTestId('handbook-entry')).toContainText(LABEL[entry.seat as Role]);
    await expect(page.getByTestId('panel-handbook')).toContainText('1');
    await page.getByTestId('team-view').scrollIntoViewIfNeeded();
    await s.shot('22-team-chart-duties-handbook', { fullPage: false });
    await s.done();
  });

  test('item 3: the address is a deep link to a team and a point in its timeline: it is written as the build moves, and opening it cold lands there', async ({
    browser,
  }) => {
    const change = record.changes[1];
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    await pauseBuild(s.page);
    // Step to the second change with the transport, as a viewer would.
    await seekBuild(s.page, 0);
    for (let i = 0; i < 40; i++) {
      if ((await stepLine(s.page)).startsWith(`Change ${change.change} `)) break;
      await s.page.getByTestId('build-next').click();
    }
    expect(await stepLine(s.page)).toContain(
      `Change ${change.change} ${LABEL[change.seat as Role]}`,
    );
    await expect
      .poll(() => s.page.url())
      .toMatch(new RegExp(`#/team/${scripted.sessionId}\\?at=\\d+$`));
    const link = s.page.url();
    const at = Number(/at=(\d+)/.exec(link)![1]);
    expect(at).toBeGreaterThanOrEqual(change.seq);
    const there = {
      t: await position(s.page),
      line: await stepLine(s.page),
      points: await points(s.page),
    };
    await s.done();

    // The same address in a new browser context, straight from disk.
    const cold = await openShowcase(browser, bundle, link.slice(link.indexOf('#')));
    await expect(cold.page.getByTestId('team-view')).toContainText(scripted.name);
    await pauseBuild(cold.page);
    // The link names an event of the build, so it lands on that event: the same step, the
    // same tests on the chart, within one event's distance of where the viewer stood.
    expect(cold.page.url()).toContain(`at=${at}`);
    expect(Math.abs((await position(cold.page)) - there.t)).toBeLessThan(4);
    expect(await stepLine(cold.page)).toBe(there.line);
    expect(await points(cold.page)).toBe(there.points);
    // And after a reload.
    await cold.page.reload();
    await cold.page.waitForSelector('[data-testid="team-view"]');
    await pauseBuild(cold.page);
    expect(await stepLine(cold.page)).toBe(there.line);
    expect(cold.page.url()).toContain(`#/team/${scripted.sessionId}`);
    // A link to a team that is not in the bundle says so instead of breaking.
    await cold.go('#/team/team_nosuchteam000');
    await expect(cold.page.getByTestId('team-missing')).toBeVisible();
    await cold.done();
  });

  test('item 3: at mobile width the hero, the team view, the guess and the analysis fit the screen and work', async ({
    browser,
  }) => {
    const phone = { width: 390, height: 844 };
    const s = await openShowcase(browser, bundle, '', phone);
    const page = s.page;
    const overflow = () =>
      page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
    const fits = async (where: string) => {
      const o = await overflow();
      expect(
        o.scroll,
        `${where}: the page is wider than the screen (${JSON.stringify(o)})`,
      ).toBeLessThanOrEqual(o.client + 1);
    };
    await expect(page.getByTestId('hero')).toBeVisible();
    await expect(page.getByTestId('leaderboard-row')).toHaveCount(bundle.teams.length);
    await fits('hero');
    const headlines = page.getByTestId('headline');
    await expect(headlines).toHaveCount(5);
    // Before any reveal every headline figure is sealed (SPEC "Reading the models": "A figure is
    // shown only once every team that contributes to it is guessed or revealed"): the five labels
    // fit the screen, and none shows a figure, a count or a digit.
    const sealedStrip = await readHeadlines(page);
    expect(sealedStrip.flatMap((h) => sealedProblems(h, 'phone, nothing revealed'))).toEqual([]);
    for (const h of await headlines.all()) {
      if (!(await h.isVisible())) continue;
      await h.scrollIntoViewIfNeeded();
      const b = (await h.boundingBox())!;
      expect(b.x, 'a sealed headline starts on screen').toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width, 'a sealed headline ends on screen').toBeLessThanOrEqual(
        phone.width + 1,
      );
    }
    await fits('hero, the headlines sealed');
    // Every team revealed: the figures open.
    await page.getByTestId('reveal-all').check();
    await expect(page.getByTestId('reveal-all')).toBeChecked();
    // The five headline numbers: on a phone the first is read first and the other four open
    // under it with `summary-more`, so nothing scrolls sideways and each can be read on screen.
    // Every figure of every headline on screen is inside the screen, and each such headline
    // shows at least one figure.
    const onScreen = async (where: string): Promise<number> => {
      let seen = 0;
      for (const h of await headlines.all()) {
        if (!(await h.isVisible())) continue;
        seen++;
        let figures = 0;
        for (const figure of await h.getByTestId('headline-figure').all()) {
          if (!(await figure.isVisible())) continue;
          figures++;
          await figure.scrollIntoViewIfNeeded();
          const hb = (await figure.boundingBox())!;
          const text = await figure.innerText();
          expect(hb.width, `${where}: ${text}`).toBeGreaterThan(10);
          expect(hb.x, `${where}: ${text}`).toBeGreaterThanOrEqual(-1);
          expect(hb.x + hb.width, `${where}: ${text}`).toBeLessThanOrEqual(phone.width + 1);
        }
        expect(
          figures,
          `${where}: ${await h.getAttribute('data-id')} shows a figure`,
        ).toBeGreaterThan(0);
      }
      return seen;
    };
    await expect(headlines.first()).toBeVisible();
    for (const h of (await headlines.all()).slice(1)) await expect(h).toBeHidden();
    expect(await onScreen('the first headline')).toBe(1);
    await fits('hero, the first headline');
    const more = page.getByTestId('summary-more');
    await expect(more).toBeVisible();
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await s.shot('23-mobile-hero-first-headline');
    await more.click();
    for (const h of await headlines.all()) await expect(h).toBeVisible();
    expect(await onScreen('all five headlines')).toBe(5);
    await fits('hero, all five headlines');
    // None of them is pushed off to one side: every headline starts at the screen's left edge
    // or inside it, and ends inside it.
    for (const h of await headlines.all()) {
      const b = (await h.boundingBox())!;
      expect(b.x).toBeGreaterThanOrEqual(-1);
      expect(b.x + b.width).toBeLessThanOrEqual(phone.width + 1);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await s.shot('23-mobile-hero');
    // Hidden again, so that the guess below is still a guess.
    await page.getByTestId('reveal-all').uncheck();
    await expect(page.getByTestId('reveal-all')).not.toBeChecked();
    expect(
      (await readHeadlines(page)).flatMap((h) => sealedProblems(h, 'phone, hidden again')),
    ).toEqual([]);

    // Open a team from the leaderboard by tapping its row.
    await page
      .locator(`[data-testid="leaderboard-row"][data-team="${scripted.sessionId}"]`)
      .click();
    await expect(page.getByTestId('team-view')).toBeVisible();
    await pauseBuild(page);
    await seekBuild(page, 'end');
    for (const id of [
      'build-toggle',
      'build-scrubber',
      'car-change',
      'build-chart',
      'panel-radio',
    ]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.x, `${id} starts on screen`).toBeGreaterThanOrEqual(-1);
      expect(box!.x + box!.width, `${id} ends on screen`).toBeLessThanOrEqual(phone.width + 1);
    }
    await fits('team view');
    await s.shot('24-mobile-team');

    // The guess works by touch-sized buttons.
    await s.go(`#/team/${scripted.sessionId}/inquiry`);
    const guess = page.getByTestId(`guess-${scripted.briefSeat}`);
    const box = await guess.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(32);
    await guess.click();
    await expect(page.getByTestId('truth')).toContainText(
      `${LABEL[scripted.briefSeat]} had the brief.`,
    );
    await expect(page.getByTestId('vote')).toHaveCount(5);
    await expect(page.getByTestId('cost-row')).toHaveCount(record.decisions.length);
    await fits('inquiry after the guess');
    await s.shot('25-mobile-inquiry');

    await s.go('#/analysis');
    await expect(page.getByTestId('analysis')).toBeVisible();
    await fits('analysis');
    await s.shot('26-mobile-analysis');
    await s.done();
  });
});
