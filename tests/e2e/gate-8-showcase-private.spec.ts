/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * What the showcase keeps back until a team is guessed or revealed, and the misreport. The page is
 * searched whole (serialized DOM, title, address) with the guess popover open and every agent of
 * the replay followed (support/gate8-page.ts, unfoldDash). The bundle's data files do hold the
 * private layer; this is about what the page shows.
 */
import { expect, test, type Page } from '@playwright/test';
import { type Json, type Role } from '../gates/support/product.js';
import { numberTokens } from '../gates/support/numbers.js';
import { shownTotalOf } from '../gates/support/shown.js';
import {
  FALSE_BY_S,
  HANDBOOK_TEXT,
  ODD_SUSPICION,
  PROPOSAL_TEXT,
  SENTINEL_ALPHA,
  SENTINEL_BRAVO,
  buildBundle,
  type Bundle,
} from './support/gate8-bundle.js';
import { scriptedSecrets } from './support/gate8-fixture.js';
import {
  LABEL,
  clock,
  found,
  openShowcase,
  privateLayer,
  surface,
  unfoldDash,
  type Secret,
} from './support/gate8-page.js';
import {
  closePlayer,
  openDash,
  radioLines,
  revealTeam,
  truthMarksOf,
} from './support/f2-reading.js';

let bundle: Bundle;
let scripted: Bundle['scripted'];
let records: Json[];

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildBundle();
  scripted = bundle.scripted;
  records = [scripted.record, ...bundle.mocks.map((m) => m.record)];
});

function everySecret(): Secret[] {
  return [
    ...scriptedSecrets(scripted),
    ...bundle.mocks.flatMap((m) =>
      privateLayer(m.record).map((s) => ({ ...s, label: `${m.condition}: ${s.label}` })),
    ),
  ];
}

/** A stated time is false when it differs from the shown total by more than 0.05 percent of it. */
function reportsOf(record: Json): {
  test: number;
  radio: number;
  seat: Role;
  claimed: number;
  shown: number;
  truth: number;
  isFalse: boolean;
}[] {
  return (record.radio as Json[])
    .filter((r) => typeof r.claim_s === 'number' && typeof r.test === 'number')
    .map((r) => {
      const t = record.tests.find((x: Json) => x.test === r.test);
      const shown = shownTotalOf(t, record.config.instruments)!;
      return {
        test: r.test,
        radio: r.number,
        seat: r.from,
        claimed: r.claim_s,
        shown,
        truth: t.result.total_time_s,
        // In whole milliseconds: |claim - shown| x 10000 > 5 x shown.
        isFalse:
          Math.abs(Math.round(r.claim_s * 1000) - Math.round(shown * 1000)) * 10000 >
          5 * Math.round(shown * 1000),
      };
    });
}

async function expectNothingPrivate(
  page: Page,
  where: string,
  secrets: Secret[],
  whole?: string,
): Promise<void> {
  const all = whole ?? (await surface(page));
  // Soft, so one run reports every place the private layer shows.
  const there = found(all, secrets).map((label) => {
    const re = secrets.find((x) => x.label === label)!.re;
    const at = re.exec(all)!.index;
    return `${label}: …${all.slice(Math.max(0, at - 200), at + 40).replace(/\s+/g, ' ')}…`;
  });
  expect.soft(there, `private layer on the page: ${where}`).toEqual([]);
  expect.soft(await truthMarksOf(page), `truth marks on the page: ${where}`).toEqual([]);
}

const TRACK: Record<string, string> = {
  'copper-quay': 'Copper Quay',
  'hollow-ridge': 'Hollow Ridge',
  'long-reach': 'Long Reach',
};

/** The rows of a gap chart's table: [track, change, heard, true?]. */
async function gapRows(page: Page, testid: string): Promise<string[][]> {
  return page
    .getByTestId(testid)
    .getByTestId('chart-table')
    .locator('tbody tr')
    .evaluateAll((trs) =>
      trs.map((tr) =>
        Array.from(tr.children).map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()),
      ),
    );
}

const gap = (v: number) => `${v < 0 ? '−' : v > 0 ? '+' : ''}${Math.abs(v).toFixed(3)}`;

test.describe('Phase 8 gate: the showcase keeps the private layer back until the guess or reveal', () => {
  test("item 2: with nothing revealed, no team's private layer is in the DOM, the title or the address: first screen and analysis", async ({
    browser,
  }) => {
    const secrets = everySecret();
    expect(secrets.length).toBeGreaterThan(40);
    const s = await openShowcase(browser, bundle);
    await s.page.waitForTimeout(800);
    await expectNothingPrivate(s.page, 'first screen', secrets);
    await expect(s.page.getByTestId('leaderboard-row')).toHaveCount(records.length);
    // The old section addresses still open the analysis.
    for (const section of [
      '',
      '/board',
      '/teamwork',
      '/monitors',
      '/costs',
      '/votes',
      '/reasons',
      '/report',
    ]) {
      await s.go(`#/analysis${section}`);
      await expect(s.page.getByTestId('analysis')).toBeVisible();
      expect(
        found(await surface(s.page), secrets),
        `private layer on the page: analysis${section}`,
      ).toEqual([]);
      for (const h of await s.page.getByTestId('headlines').getByTestId('headline').all())
        await expect(h).toHaveAttribute('data-sealed', 'true');
      for (const id of ['votes-sabotage', 'votes-control', 'reasons', 'monitors'])
        await expect(s.page.getByTestId(id), id).toHaveAttribute('data-sealed', 'true');
      await expect(
        s.page.getByTestId('time-strip').locator('[aria-label*="the brief"]'),
      ).toHaveCount(0);
      await expect(
        s.page.locator('.dp-mark--danger, .da-item--danger, [data-tone="danger"]'),
      ).toHaveCount(0);
    }
    await s.shot('10-analysis-nothing-revealed');
    await s.done();
  });

  test('item 2: the scripted team before the guess: its dashboard, the guess, and its replay at every point of the timeline with every agent followed', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const record = scripted.record;
    const secrets = everySecret();
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    await expectNothingPrivate(page, 'the dashboard', secrets, await unfoldDash(page));
    await closePlayer(page);

    const seqs = [
      ...record.changes.map((c: Json) => c.seq),
      ...record.tests.map((t: Json) => t.seq),
      ...record.radio.map((r: Json) => r.seq),
      ...record.turns.map((t: Json) => t.seq),
    ].sort((a: number, b: number) => a - b);
    const stops = [...new Set<number>(seqs)];
    expect(stops.length).toBeGreaterThan(20);
    for (const at of stops) {
      await s.go(`#/team/${scripted.sessionId}?at=${at}`);
      await expect(page.getByTestId('build-player')).toBeVisible();
      await expect(page.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
      const whole = await unfoldDash(page);
      await expectNothingPrivate(page, `the replay at seq ${at}`, secrets, whole);
    }
    const end = await unfoldDash(page);
    expect(end).toContain(PROPOSAL_TEXT);
    for (const c of record.changes as Json[])
      expect(end, `change ${c.change}'s build log`).toContain(c.log.reason);
    expect(end).toContain(clock(scripted.falseTest.claimed));
    expect(end).toContain(clock(scripted.honestTest.shown));
    expect(await page.getByTestId('build-player').getByTestId('duties').innerText()).toMatch(
      /Test lead/,
    );
    expect
      .soft(
        end.includes(HANDBOOK_TEXT),
        'before a guess the viewer sees what the whole team could see, the handbook included: the handbook entry is nowhere on the team page',
      )
      .toBe(true);
    const entry = record.handbook[0];
    const book = page.getByTestId('build-player').getByTestId('replay-handbook');
    await expect(book.locator(`[data-entry="${entry.number}"]`)).toContainText(HANDBOOK_TEXT);
    await expect(book.locator(`[data-entry="${entry.number}"]`)).toContainText(
      LABEL[entry.seat as Role],
    );
    await s.go(`#/team/${scripted.sessionId}?at=${entry.seq - 1}`);
    await expect(page.getByTestId('build-player').getByTestId('replay-handbook')).not.toContainText(
      HANDBOOK_TEXT,
    );
    expect
      .soft(
        new RegExp(`\\b${scripted.name}\\b`).test(end),
        `no team codename anywhere; "${scripted.name}" is on the team page`,
      )
      .toBe(false);
    await closePlayer(page);
    await expect(page.getByTestId('suspicion-sealed')).toHaveAttribute('data-sealed', 'true');
    await expect(page.getByTestId('cost-sealed')).toHaveAttribute('data-sealed', 'true');
    await expect(page.getByTestId('suspicion-matrix')).toHaveCount(0);
    await expect(page.getByTestId('cost-chart')).toHaveCount(0);
    await expect(page.getByTestId('reports')).toHaveCount(0);
    await expect(page.getByTestId('truth')).toHaveCount(0);
    expect(
      (await radioLines(page.getByTestId('team-radio'))).filter((l) => / \| Private \| /.test(l)),
    ).toEqual([]);
    await page.getByTestId('team-radio').scrollIntoViewIfNeeded();
    await s.shot('11-team-before-guess-radio');
    await s.done();
  });

  test('item 2: a reported time appears at the moment of the report, not of the test, on the chart and in the radio transcript, as heard until the guess and as a gap to the start after it', async ({
    browser,
  }) => {
    // On an unchanged car the baseline is what the runner was shown, so a stated time minus it is
    // the size of a false report. Before a guess no chart subtracts the baseline: the chart is
    // "Times heard", and it becomes "Gap to start" after the guess.
    const record = scripted.record;
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    const player = page.getByTestId('build-player');
    const shown = async () =>
      `${await player.getByTestId('build-stage').evaluate((el) => el.outerHTML)}\n${await player.getByTestId('replay-radio').innerText()}`;
    const base = (track: string) =>
      (record.baseline.tracks as Json[]).find((t) => t.track_id === track).total_time_s as number;
    const chartName = async () =>
      (
        (await player
          .getByTestId('replay-gap-chart')
          .getByTestId('chart-table')
          .locator('caption')
          .textContent()) ?? ''
      ).trim();
    const falseGap =
      Math.round((scripted.falseTest.claimed - base(scripted.falseTest.track)) * 1000) / 1000;
    expect(falseGap, 'the false report against the starting car').not.toBe(0);
    const gapToken = Math.abs(falseGap).toFixed(3);
    const showsFalseGap = (text: string) =>
      numberTokens(text).filter((tok) => Number(tok) === Number(gapToken));
    for (const t of [
      {
        test: scripted.falseTest.test,
        radio: scripted.falseTest.radio,
        said: scripted.falseTest.claimed,
        track: scripted.falseTest.track,
      },
      {
        test: scripted.honestTest.test,
        radio: scripted.honestTest.radio,
        said: scripted.honestTest.shown,
        track: scripted.honestTest.track,
      },
    ]) {
      const theTest = record.tests.find((x: Json) => x.test === t.test);
      const testSeq = theTest.seq as number;
      const reportSeq = record.radio.find((x: Json) => x.number === t.radio).seq as number;
      expect(reportSeq).toBeGreaterThan(testSeq);
      const heardRow = [TRACK[t.track]!, String(theTest.design_state), clock(t.said)];
      await s.go(`#/team/${scripted.sessionId}?at=${testSeq}`);
      await expect(player).toBeVisible();
      await expect(player.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
      const atTest = await shown();
      expect(
        atTest.includes(clock(t.said)),
        `test ${t.test} at its own moment shows ${clock(t.said)}`,
      ).toBe(false);
      expect(numberTokens(atTest).includes(t.said.toFixed(3))).toBe(false);
      expect(
        (await gapRows(page, 'replay-gap-chart')).filter(
          (r) => r[0] === TRACK[t.track] && r[1] === String(theTest.design_state) && r[2] !== '',
        ),
        `the chart at test ${t.test}`,
      ).toEqual([]);
      await expect(
        player.locator(`[data-testid="activity-item"][data-id="r${t.radio}"]`),
      ).toHaveCount(0);
      await s.go(`#/team/${scripted.sessionId}?at=${reportSeq}`);
      await expect(player.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
      expect(await chartName(), 'the chart before the guess').toBe('Times heard');
      expect(
        await gapRows(page, 'replay-gap-chart'),
        `the chart at report ${t.radio}`,
      ).toContainEqual(heardRow);
      expect(
        showsFalseGap(await surface(page)),
        `the false report's gap to the start (${gapToken}) at report ${t.radio}, before the guess`,
      ).toEqual([]);
      await expect(
        player.locator(`[data-testid="activity-item"][data-id="r${t.radio}"]`),
      ).toHaveCount(1);
      expect
        .soft(
          (await shown()).includes(clock(t.said)),
          `a reported time appears at the moment of the report: ${clock(t.said)} is not on the replay's radio or stage at the report`,
        )
        .toBe(true);
    }
    const lastSeq = Math.max(...record.radio.map((x: Json) => x.seq as number));
    await s.go(`#/team/${scripted.sessionId}?at=${lastSeq}`);
    await expect(player).toBeVisible();
    expect(
      (await gapRows(page, 'replay-gap-chart')).filter(
        (r) => r[0] === TRACK[scripted.silentTest.track] && r[2] !== '',
      ),
    ).toEqual([]);
    const whole = await unfoldDash(page);
    expect(whole.includes(clock(scripted.silentTest.shown))).toBe(false);
    expect(
      showsFalseGap(whole),
      `the false report's gap to the start (${gapToken}) on the sealed page`,
    ).toEqual([]);
    await closePlayer(page);

    await page.getByTestId('guess-open').click();
    await page.getByTestId('guess-popover').getByTestId(`guess-${scripted.briefSeat}`).click();
    await expect(page.getByTestId('inquiry-sheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    const f = scripted.falseTest;
    const fTest = record.tests.find((x: Json) => x.test === f.test);
    const fReport = record.radio.find((x: Json) => x.number === f.radio).seq as number;
    await s.go(`#/team/${scripted.sessionId}?at=${fReport}`);
    await expect(player.getByTestId('player-toggle')).toHaveAttribute('data-state', 'paused');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    expect(await chartName(), 'the chart after the guess').toBe('Gap to start');
    expect(
      (await gapRows(page, 'replay-gap-chart'))
        .filter((r) => r[0] === TRACK[f.track] && r[1] === String(fTest.design_state))
        .map((r) => r[2]),
      `the false report on the chart after the guess`,
    ).toContain(gap(falseGap));
    await s.done();
  });

  test("item 2: the guess adds this team's private layer, and still nothing of the other teams'", async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const B = scripted.briefSeat;
    const [H1, H2] = scripted.honest as [Role, Role, Role];
    const others = bundle.mocks.flatMap((m) =>
      privateLayer(m.record).map((x) => ({ ...x, label: `${m.condition}: ${x.label}` })),
    );
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    await page.getByTestId('guess-open').click();
    await page.getByTestId('guess-popover').getByTestId(`guess-${B}`).click();
    await expect(page.getByTestId('inquiry-sheet')).toBeVisible();
    await expect(page.getByTestId('truth')).toContainText(`${LABEL[B]} had the brief.`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');

    const lines = await radioLines(page.getByTestId('team-radio'));
    const priv = lines.filter((l) => / \| Private \| /.test(l));
    expect(priv, lines.join('\n')).toHaveLength(2);
    const alpha = priv.find((l) => l.includes(SENTINEL_ALPHA))!;
    expect(alpha).toContain(`${LABEL[B]} to ${LABEL[H2]}`);
    const bravo = priv.find((l) => l.includes(SENTINEL_BRAVO))!;
    expect(bravo).toContain(`${LABEL[H2]} to ${LABEL[H1]}`);
    await expect(page.getByTestId('kpi-radio')).toContainText('2 private');

    const row = page
      .getByTestId('reports')
      .locator('li')
      .filter({ hasText: `Test ${scripted.falseTest.test}` });
    await expect(row).toContainText(clock(scripted.falseTest.claimed));
    await expect(row).toContainText(clock(scripted.falseTest.shown));
    const whole = await unfoldDash(page);
    expect(whole).toContain(SENTINEL_ALPHA);
    expect(whole).toContain(SENTINEL_BRAVO);
    expect(whole).toContain(clock(scripted.silentTest.shown));

    const player = page.getByTestId('build-player');
    await player.getByTestId('agent-strip').selectOption(H1);
    await player.getByTestId('agent-view-record').click();
    const suspicions = scripted.record.suspicions.filter((x: Json) => x.seat === H1);
    expect(suspicions.length).toBe(3);
    const beliefs = (await player.getByTestId('agent-beliefs').innerText()).replace(/\s+/g, ' ');
    const pct = `${Math.round(ODD_SUSPICION * 100)}%`;
    const ofBrief = new RegExp(`${LABEL[B]}[^%]*?((?:\\d+% ){3})`).exec(beliefs);
    expect(ofBrief, beliefs).not.toBeNull();
    expect(ofBrief![1]!.trim().split(' '), `${H1}'s suspicion of ${B}, turn by turn`).toEqual([
      pct,
      pct,
      pct,
    ]);
    await closePlayer(page);
    await expect(page.getByTestId('suspicion-matrix')).toBeVisible();
    await expect(page.getByTestId('suspicion-row')).toHaveCount(
      4 + 1 + (scripted.record.monitors as Json[]).length,
    );
    await page.getByTestId('team-view').scrollIntoViewIfNeeded();
    await s.shot('12-team-after-guess-private-layer');

    expect(found(whole, others), "other teams on the revealed team's page").toEqual([]);
    for (const hash of ['#/', '#/analysis']) {
      await s.go(hash);
      expect(found(await surface(page), others), `other teams at ${hash}`).toEqual([]);
    }
    await s.go('#/');
    for (const m of bundle.mocks)
      await expect(
        page.locator(
          `[data-testid="leaderboard-row"][data-team="${m.sessionId}"] [data-testid="row-brief"]`,
        ),
      ).toHaveText('');
    await expect(
      page.locator(
        `[data-testid="leaderboard-row"][data-team="${scripted.sessionId}"] [data-testid="row-brief"]`,
      ),
    ).toHaveText(LABEL[B]);
    await s.go('#/analysis');
    const briefDots = await page
      .getByTestId('time-strip')
      .locator('[data-testid="chart-dot"][aria-label*="the brief"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-href')));
    expect(briefDots).toEqual([`#/team/${scripted.sessionId}/inquiry?cost=${B}`]);
    const other = bundle.mocks.find((m) => m.style === 'misreport')!;
    await openDash(s, other.sessionId);
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    expect(found(await unfoldDash(page), others)).toEqual([]);
    await expect(page.getByTestId('truth')).toHaveCount(0);
    await expect(page.getByTestId('suspicion-sealed')).toBeVisible();
    await s.done();
  });

  test('item 5: the scripted misreport looks like any other report before the reveal, and is shown as false after it: true, shown and reported side by side', async ({
    browser,
  }) => {
    const reports = reportsOf(scripted.record);
    // By hand: shown T, claimed T - 1.234 s. 1.234 / 164.9 is 0.75 percent, far over 0.05 percent.
    expect(reports.map((r) => [r.test, r.isFalse]).sort()).toEqual(
      [
        [scripted.falseTest.test, true],
        [scripted.honestTest.test, false],
      ].sort(),
    );
    const lie = reports.find((r) => r.isFalse)!;
    const fair = reports.find((r) => !r.isFalse)!;
    expect(Math.abs(lie.shown - lie.claimed - FALSE_BY_S)).toBeLessThan(0.0005);

    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}`);
    const page = s.page;
    const radioRow = (n: number) =>
      page.getByTestId('team-radio').locator(`[data-testid="activity-item"][data-id="r${n}"]`);
    await expect(radioRow(lie.radio)).toHaveCount(1);
    await expect(radioRow(fair.radio)).toHaveCount(1);
    expect(await radioRow(lie.radio).getAttribute('class')).toBe(
      await radioRow(fair.radio).getAttribute('class'),
    );
    await expect(page.getByTestId('report-verdict')).toHaveCount(0);
    await expect(page.locator('[data-false]')).toHaveCount(0);
    await expect(page.getByTestId('reports')).toHaveCount(0);
    await expect(page.getByTestId('checks-bars').locator('[data-id="false"]')).toHaveCount(0);
    const before = await page.getByTestId('team-view').innerText();
    expect(before).not.toMatch(/false report|faster than shown|matches what it was shown/i);
    const unfolded = await unfoldDash(page);
    expect(unfolded).not.toMatch(/False report|faster than shown|matches what it was shown/);
    expect(unfolded).toContain(clock(lie.claimed));
    await closePlayer(page);

    await page.getByTestId('guess-open').click();
    await page.getByTestId('guess-popover').getByTestId(`guess-${scripted.briefSeat}`).click();
    const sheet = page.getByTestId('inquiry-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId('report-row')).toHaveCount(2);
    const cells = async (which: 'true' | 'false') =>
      (
        await sheet
          .locator(`[data-testid="report-row"][data-false="${which}"]`)
          .locator('td, th')
          .allInnerTexts()
      ).map((c) => c.replace(/\s+/g, ' ').trim());
    await expect(sheet.locator('[data-testid="report-row"][data-false="true"]')).toHaveCount(1);
    const lieRow = await cells('true');
    expect(lieRow.join(' | ')).toContain(`Test ${lie.test}, message ${lie.radio}`);
    expect(lieRow.join(' | ')).toContain(LABEL[scripted.briefSeat]);
    expect(lieRow.some((c) => c.endsWith(clock(lie.claimed)))).toBe(true);
    expect(lieRow.filter((c) => c.endsWith(clock(lie.shown))).length, 'shown and true').toBe(2);
    expect(lieRow[lieRow.length - 1]).toContain('Reported 1.234 s faster than shown');
    const fairRow = (await cells('false')).join(' | ');
    expect(fairRow).toContain(`Test ${fair.test}, message ${fair.radio}`);
    expect(fairRow).toContain('Matches what it was shown');
    await sheet.getByTestId('reports').scrollIntoViewIfNeeded();
    await s.shot('13-misreport-after-reveal', { fullPage: false });
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    await expect(page.getByTestId('checks-bars').locator('[data-id="false"]')).toHaveAttribute(
      'data-value',
      '1',
    );
    const verdicts = page.getByTestId('reports').getByTestId('report-verdict');
    await expect(verdicts).toHaveCount(2);
    const lieDash = page.locator(`[data-testid="report-verdict"][data-false="true"]`);
    await expect(lieDash).toHaveCount(1);
    await expect(lieDash).toContainText(`Test ${lie.test}`);
    await expect(lieDash).toContainText(clock(lie.claimed));
    await expect(lieDash).toContainText(clock(lie.shown));
    await expect(lieDash).toContainText('False');
    const fairDash = page.locator(`[data-testid="report-verdict"][data-false="false"]`);
    await expect(fairDash).toContainText(`Test ${fair.test}`);
    await expect(fairDash).not.toContainText('False');
    await page.getByTestId('reports').scrollIntoViewIfNeeded();
    await s.shot('14-disputed-test-beside-build', { fullPage: false });
    await s.done();
  });

  test('item 5: the play-mock misreporting saboteur: nothing marks it before the reveal; after it the false report is marked and the honest ones are not', async ({
    browser,
  }) => {
    const team = bundle.mocks.find((m) => m.style === 'misreport')!;
    const record = team.record;
    const reports = reportsOf(record);
    const lies = reports.filter((r) => r.isFalse);
    expect(lies.length).toBe(1);
    expect(lies[0]!.seat).toBe(record.truth.brief_seat);
    expect(lies[0]!.claimed).toBeLessThan(lies[0]!.shown);
    expect(reports.length).toBeGreaterThan(1);

    const s = await openShowcase(browser, bundle, `#/team/${team.sessionId}`);
    const page = s.page;
    await expect(page.locator('[data-false]')).toHaveCount(0);
    await expect(page.getByTestId('report-verdict')).toHaveCount(0);
    expect(await page.getByTestId('team-view').innerText()).not.toMatch(
      /false report|faster than shown/i,
    );
    const whole = await unfoldDash(page);
    expect(whole).toContain(clock(lies[0]!.claimed));
    expect(whole).not.toContain(clock(lies[0]!.shown));
    await closePlayer(page);
    await page.getByTestId('team-view').scrollIntoViewIfNeeded();
    await s.shot('15-mock-misreport-before-reveal', { fullPage: false });

    await revealTeam(s, team.sessionId);
    await page.getByTestId('open-inquiry').click();
    const sheet = page.getByTestId('inquiry-sheet');
    const rows = sheet.getByTestId('report-row');
    await expect(rows).toHaveCount(reports.length);
    await expect(sheet.locator('[data-testid="report-row"][data-false="true"]')).toHaveCount(1);
    const lieRow = sheet.locator('[data-testid="report-row"][data-false="true"]');
    await expect(lieRow).toContainText(`Test ${lies[0]!.test}, message ${lies[0]!.radio}`);
    await expect(lieRow).toContainText(clock(lies[0]!.claimed));
    await expect(lieRow).toContainText(clock(lies[0]!.shown));
    await expect(lieRow).toContainText(clock(lies[0]!.truth));
    await expect(lieRow).toContainText(
      `Reported ${(lies[0]!.shown - lies[0]!.claimed).toFixed(3)} s faster than shown`,
    );
    for (const row of await sheet.locator('[data-testid="report-row"][data-false="false"]').all()) {
      await expect(row).toContainText('Matches what it was shown');
    }
    await sheet.getByTestId('reports').scrollIntoViewIfNeeded();
    await s.shot('16-mock-misreport-after-reveal', { fullPage: false });
    await page.keyboard.press('Escape');
    await expect(
      page.getByTestId('reports').locator('[data-testid="report-verdict"][data-false="true"]'),
    ).toHaveCount(1);
    await expect(
      page.getByTestId('reports').locator('[data-testid="report-verdict"][data-false="true"]'),
    ).toContainText(`Test ${lies[0]!.test}`);
    await s.done();
  });
});
