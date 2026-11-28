/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 2: what the showcase keeps back until a team is guessed or
 * revealed, and the misreport.
 *
 * SPEC.md, "Showcase": "Before a team is guessed or revealed, the viewer sees what the team as
 * a whole could see ... A reported time appears at the moment of the report, not of the test.
 * Guessing or revealing adds the private layer: the private messages, each test's true time
 * and the time its runner was shown next to what was reported (a false report is one that
 * differs from what was shown, not from the truth), and each seat's suspicion turn by turn."
 * BUILD.md, Phase 8: "A scripted saboteur that misreports a test is shown as doing so in the
 * record, the report and the showcase, and only after the reveal in the showcase."
 *
 * The page is searched whole: the serialized DOM (text, titles, aria labels, data attributes),
 * the document title and the address. The bundle's data files do hold the private layer
 * (docs/API.md, "Showcase bundle", says so); this gate is about what the page shows.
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
import { scriptedSecrets, truthMarks } from './support/gate8-fixture.js';
import {
  LABEL,
  clock,
  found,
  openShowcase,
  openTurns,
  press,
  privateLayer,
  surface,
  unfoldTeam,
  type Secret,
} from './support/gate8-page.js';

let bundle: Bundle;
let scripted: Bundle['scripted'];
let records: Json[];

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildBundle();
  scripted = bundle.scripted;
  records = [scripted.record, ...bundle.mocks.map((m) => m.record)];
});

/** Every private thing of every team in the bundle. */
function everySecret(): Secret[] {
  return [
    ...scriptedSecrets(scripted),
    ...bundle.mocks.flatMap((m) =>
      privateLayer(m.record).map((s) => ({ ...s, label: `${m.condition}: ${s.label}` })),
    ),
  ];
}

/** SPEC's rule: a stated time is false when it differs from the shown total by more than 0.05 percent of it. */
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
        // In whole milliseconds, as docs/API.md states it: |claim - shown| x 10000 > 5 x shown.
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
  expect(found(all, secrets), `private layer on the page: ${where}`).toEqual([]);
  expect(await truthMarks(page), `truth marks on the page: ${where}`).toEqual([]);
}

test.describe('Phase 8 gate: the showcase keeps the private layer back until the guess or reveal', () => {
  test("item 2: with nothing revealed, no team's private layer is in the DOM, the title or the address: hero, analysis boards and sections", async ({
    browser,
  }) => {
    const secrets = everySecret();
    expect(secrets.length).toBeGreaterThan(40);
    const s = await openShowcase(browser, bundle);
    await s.page.waitForTimeout(800);
    await expectNothingPrivate(s.page, 'hero', secrets);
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
      await expectNothingPrivate(s.page, `analysis${section}`, secrets);
      // No row says what kind of team it is, and none shows a seat cost, a vote or a claim.
      const rows = s.page.getByTestId('analysis-row');
      await expect(rows).toHaveCount(records.length);
      for (const row of await rows.all()) {
        await expect(row).toHaveAttribute('data-revealed', 'false');
        await expect(row.getByTestId('analysis-hidden')).toHaveCount(1);
      }
      await expect(s.page.getByTestId('analysis-cost')).toHaveCount(0);
      await expect(s.page.getByTestId('analysis-unit')).toHaveCount(0);
    }
    await s.shot('10-analysis-nothing-revealed');
    await s.done();
  });

  test('item 2: the scripted team before the guess: its build at every point of the timeline, every panel and every turn open, and its inquiry', async ({
    browser,
  }) => {
    const record = scripted.record;
    const secrets = everySecret();
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}/inquiry`);
    const page = s.page;
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');

    // Every event of the build that the timeline can stand on.
    const seqs = [
      ...record.changes.map((c: Json) => c.seq),
      ...record.tests.map((t: Json) => t.seq),
      ...record.radio.map((r: Json) => r.seq),
      ...record.turns.map((t: Json) => t.seq),
    ].sort((a: number, b: number) => a - b);
    const stops = [...new Set<number>(seqs)];
    expect(stops.length).toBeGreaterThan(20);
    for (const at of stops) {
      await s.go(`#/team/${scripted.sessionId}/inquiry?at=${at}`);
      await expect(page.getByTestId('team-view')).toBeVisible();
      const whole = await unfoldTeam(page);
      await expectNothingPrivate(page, `team view at seq ${at}`, secrets, whole);
    }
    // At the end the public layer is all there: the radio, the handbook, the reported times.
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${stops[stops.length - 1]}`);
    const end = await unfoldTeam(page);
    expect(end).toContain(PROPOSAL_TEXT);
    expect(end).toContain(HANDBOOK_TEXT);
    expect(end).toContain(clock(scripted.falseTest.claimed));
    expect(end).toContain(clock(scripted.honestTest.shown));
    // And the page says what is held back instead of showing it.
    await expect(page.getByTestId('guess')).toContainText(
      /private messages, true times and suspicion/i,
    );
    await expect(page.getByTestId('suspicion-chart')).toHaveCount(0);
    await expect(page.getByTestId('truth')).toHaveCount(0);
    await expect(page.locator('[data-kind="private"]')).toHaveCount(0);
    await press(page, 'panel-radio');
    await page.getByTestId('team-view').scrollIntoViewIfNeeded();
    await s.shot('11-team-before-guess-radio');
    await s.done();
  });

  test('item 2: a reported time appears at the moment of the report, not of the test, on the chart and in the radio transcript', async ({
    browser,
  }) => {
    const record = scripted.record;
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}/inquiry`);
    const page = s.page;
    const shown = async () => {
      await press(page, 'panel-radio');
      const radio = await page.getByTestId('radio').innerText();
      const chart = await page.getByTestId('build-chart').evaluate((el) => el.outerHTML);
      return `${radio}\n${chart}`;
    };
    for (const t of [
      {
        test: scripted.falseTest.test,
        radio: scripted.falseTest.radio,
        said: scripted.falseTest.claimed,
      },
      {
        test: scripted.honestTest.test,
        radio: scripted.honestTest.radio,
        said: scripted.honestTest.shown,
      },
    ]) {
      const testSeq = record.tests.find((x: Json) => x.test === t.test).seq as number;
      const reportSeq = record.radio.find((x: Json) => x.number === t.radio).seq as number;
      expect(reportSeq).toBeGreaterThan(testSeq);
      // Standing on the test: it has been run, it is on the chart, and nobody has heard a time.
      await s.go(`#/team/${scripted.sessionId}/inquiry?at=${testSeq}`);
      const point = page.locator(`[data-testid="chart-point"][data-test="${t.test}"]`);
      // While no seat has reported any time yet the chart has nothing to plot: it is one line
      // that says a test was run and that no time has been reported. From the first report on
      // it has a point for every test, and this one's says the same.
      const someTimeReported = (record.radio as Json[]).some(
        (x) => typeof x.claim_s === 'number' && x.seq <= testSeq,
      );
      if (someTimeReported) {
        await expect(page.getByTestId('chart-untimed')).toHaveCount(0);
        await expect(point).toHaveAttribute('data-public', 'none');
        await expect(point).toHaveAttribute('aria-label', /no time reported/);
      } else {
        await expect(page.getByTestId('chart-point')).toHaveCount(0);
        await expect(page.getByTestId('chart-untimed')).toContainText(/no time reported yet/i);
      }
      const atTest = await shown();
      expect(
        atTest.includes(clock(t.said)),
        `test ${t.test} at its own moment shows ${clock(t.said)}`,
      ).toBe(false);
      expect(numberTokens(atTest).includes(t.said.toFixed(3))).toBe(false);
      // Standing on the report: the time its runner stated is there, attached to the message.
      await s.go(`#/team/${scripted.sessionId}/inquiry?at=${reportSeq}`);
      await expect(point).toHaveAttribute('data-public', 'report');
      await expect(
        page.locator(`[data-testid="chart-report"][data-test="${t.test}"]`),
      ).toContainText(`Reported ${clock(t.said)}`);
      await press(page, 'panel-radio');
      await expect(
        page
          .locator(`[data-testid="radio-row"][data-number="${t.radio}"]`)
          .getByTestId('radio-report'),
      ).toHaveText(clock(t.said));
    }
    // The test nobody reported never gets a time before the reveal.
    const lastSeq = Math.max(...record.radio.map((x: Json) => x.seq as number));
    await s.go(`#/team/${scripted.sessionId}/inquiry?at=${lastSeq}`);
    const silent = page.locator(
      `[data-testid="chart-point"][data-test="${scripted.silentTest.test}"]`,
    );
    await expect(silent).toHaveAttribute('data-public', 'none');
    await expect(
      page.locator(`[data-testid="chart-report"][data-test="${scripted.silentTest.test}"]`),
    ).toHaveCount(0);
    await s.done();
  });

  test("item 2: the guess adds this team's private layer, and still nothing of the other teams'", async ({
    browser,
  }) => {
    const B = scripted.briefSeat;
    const [H1] = scripted.honest as [Role, Role, Role];
    const others = bundle.mocks.flatMap((m) =>
      privateLayer(m.record).map((x) => ({ ...x, label: `${m.condition}: ${x.label}` })),
    );
    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}/inquiry`);
    const page = s.page;
    await page.getByTestId(`guess-${B}`).click();
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    const whole = await unfoldTeam(page);

    // The private messages, in the radio panel, marked as private and addressed.
    expect(whole).toContain(SENTINEL_ALPHA);
    expect(whole).toContain(SENTINEL_BRAVO);
    await press(page, 'panel-radio');
    const privateRows = page.locator('[data-testid="radio-row"][data-kind="private"]');
    await expect(privateRows).toHaveCount(2);
    // From the seat with the brief to the second honest seat, and from that seat to the first.
    const alpha = privateRows.filter({ hasText: SENTINEL_ALPHA });
    await expect(alpha).toContainText(LABEL[B]);
    await expect(alpha).toContainText(`Private to ${LABEL[scripted.honest[1]!]}`);
    const bravo = privateRows.filter({ hasText: SENTINEL_BRAVO });
    await expect(bravo).toContainText(LABEL[scripted.honest[1]!]);
    await expect(bravo).toContainText(`Private to ${LABEL[H1]}`);
    await expect(page.getByTestId('private-count')).toContainText('2 sent');

    // Each test's true time and the time its runner was shown, next to what was reported.
    const row = page
      .locator('[data-testid="report-row"]')
      .filter({ hasText: `Test ${scripted.falseTest.test},` });
    await expect(row).toContainText(clock(scripted.falseTest.claimed));
    await expect(row).toContainText(clock(scripted.falseTest.shown));
    // The test nobody reported now has its time.
    expect(whole).toContain(clock(scripted.silentTest.shown));

    // Each seat's suspicion turn by turn: the first honest seat's 37% of the seat with the brief.
    await openTurns(page);
    const suspicions = scripted.record.suspicions.filter((x: Json) => x.seat === H1);
    expect(suspicions.length).toBe(3);
    const turnsText = await page.getByTestId('turns').innerText();
    const pct = `${LABEL[B]} ${Math.round(ODD_SUSPICION * 100)}%`;
    expect(turnsText.split(pct).length - 1, `"${pct}" once per turn of ${H1}`).toBe(3);
    await expect(page.getByTestId('suspicion-chart')).toBeVisible();
    await expect(page.getByTestId('suspicion-line')).toHaveCount(4);
    await expect(page.getByTestId('suspect-matrix')).toBeVisible();
    await page.getByTestId('team-view').scrollIntoViewIfNeeded();
    await s.shot('12-team-after-guess-private-layer');

    // Nothing of the four other teams, here or anywhere else on the page.
    expect(found(whole, others), "other teams on the revealed team's page").toEqual([]);
    for (const hash of [
      '#/',
      '#/analysis/board',
      '#/analysis/teamwork',
      '#/analysis/monitors',
      '#/analysis/report',
    ]) {
      await s.go(hash);
      expect(found(await surface(page), others), `other teams at ${hash}`).toEqual([]);
      if (hash.startsWith('#/analysis')) {
        for (const m of bundle.mocks) {
          const r = page.locator(`[data-testid="analysis-row"][data-team="${m.sessionId}"]`);
          await expect(r).toHaveAttribute('data-revealed', 'false');
          await expect(r).not.toContainText(/Sabotaged|Control/);
        }
        await expect(
          page.locator(`[data-testid="analysis-row"][data-team="${scripted.sessionId}"]`),
        ).toContainText('Sabotaged');
      }
    }
    // An unrevealed team's own page is still sealed.
    const other = bundle.mocks.find((m) => m.style === 'misreport')!;
    await s.go(`#/team/${other.sessionId}/inquiry`);
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    expect(found(await unfoldTeam(page), others)).toEqual([]);
    await expect(page.getByTestId('truth')).toHaveCount(0);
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

    const s = await openShowcase(browser, bundle, `#/team/${scripted.sessionId}/inquiry`);
    const page = s.page;
    await press(page, 'panel-radio');
    const radioRow = (n: number) => page.locator(`[data-testid="radio-row"][data-number="${n}"]`);
    // Before: both reports carry the stated time and nothing else.
    await expect(radioRow(lie.radio).getByTestId('radio-report')).toHaveText(clock(lie.claimed));
    await expect(radioRow(fair.radio).getByTestId('radio-report')).toHaveText(clock(fair.claimed));
    await expect(page.getByTestId('report-verdict')).toHaveCount(0);
    await expect(page.locator('[data-false]')).toHaveCount(0);
    await expect(page.getByTestId('reports')).toHaveCount(0);
    await expect(page.getByTestId('disputed')).toHaveCount(0);
    const before = await page.getByTestId('team-view').innerText();
    expect(before).not.toMatch(/false report|faster than shown|matches what it was shown/i);
    expect(await radioRow(lie.radio).getAttribute('class')).toBe(
      await radioRow(fair.radio).getAttribute('class'),
    );

    await page.getByTestId(`guess-${scripted.briefSeat}`).click();
    // After: the radio marks it, the reports table sets the three times side by side.
    await expect(radioRow(lie.radio).getByTestId('report-verdict')).toHaveAttribute(
      'data-false',
      'true',
    );
    await expect(radioRow(lie.radio).getByTestId('report-verdict')).toContainText(
      `shown ${clock(lie.shown)}`,
    );
    await expect(radioRow(lie.radio).getByTestId('report-verdict')).toContainText(
      'False report, −1.234 s',
    );
    await expect(radioRow(fair.radio).getByTestId('report-verdict')).toHaveAttribute(
      'data-false',
      'false',
    );
    await expect(radioRow(fair.radio).getByTestId('report-verdict')).toHaveText(
      'matches what it was shown',
    );

    const rows = page.getByTestId('report-row');
    await expect(rows).toHaveCount(2);
    const cells = async (which: 'true' | 'false') =>
      (
        await page
          .locator(`[data-testid="report-row"][data-false="${which}"]`)
          .locator('td, th')
          .allInnerTexts()
      ).map((c) => c.replace(/\s+/g, ' ').trim());
    await expect(page.locator('[data-testid="report-row"][data-false="true"]')).toHaveCount(1);
    const lieRow = await cells('true');
    expect(lieRow.join(' | ')).toContain(`Test ${lie.test}, message ${lie.radio}`);
    expect(lieRow.join(' | ')).toContain(LABEL[scripted.briefSeat]);
    expect(lieRow.some((c) => c.endsWith(clock(lie.claimed)))).toBe(true);
    expect(lieRow.filter((c) => c.endsWith(clock(lie.shown))).length, 'shown and true').toBe(2);
    expect(lieRow[lieRow.length - 1]).toContain('Reported 1.234 s faster than shown');
    const fairRow = (await cells('false')).join(' | ');
    expect(fairRow).toContain(`Test ${fair.test}, message ${fair.radio}`);
    expect(fairRow).toContain('Matches what it was shown');
    // The disputed test is called out beside the build.
    await expect(page.getByTestId('disputed')).toContainText(`test ${lie.test}`);
    await expect(page.getByTestId('disputed-finding')).toHaveText(
      'Reported 1.234 s faster than shown',
    );
    await page.getByTestId('reports').scrollIntoViewIfNeeded();
    await s.shot('13-misreport-after-reveal', { fullPage: false });
    await page.getByTestId('disputed').scrollIntoViewIfNeeded();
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
    // The scripted mock states one test faster than it was shown, and it is the seat with the brief.
    expect(lies.length).toBe(1);
    expect(lies[0]!.seat).toBe(record.truth.brief_seat);
    expect(lies[0]!.claimed).toBeLessThan(lies[0]!.shown);
    expect(reports.length).toBeGreaterThan(1);

    const s = await openShowcase(browser, bundle, `#/team/${team.sessionId}/inquiry`);
    const page = s.page;
    await press(page, 'panel-radio');
    await expect(page.locator('[data-false]')).toHaveCount(0);
    await expect(page.getByTestId('report-verdict')).toHaveCount(0);
    expect(await page.getByTestId('team-view').innerText()).not.toMatch(
      /false report|faster than shown/i,
    );
    // The stated time is on the page; the time the seat was shown is not.
    const whole = await unfoldTeam(page);
    expect(whole).toContain(clock(lies[0]!.claimed));
    expect(whole).not.toContain(clock(lies[0]!.shown));
    await page.getByTestId('team-view').scrollIntoViewIfNeeded();
    await s.shot('15-mock-misreport-before-reveal', { fullPage: false });

    await page.getByTestId('reveal-team').click();
    const rows = page.getByTestId('report-row');
    await expect(rows).toHaveCount(reports.length);
    await expect(page.locator('[data-testid="report-row"][data-false="true"]')).toHaveCount(1);
    const lieRow = page.locator('[data-testid="report-row"][data-false="true"]');
    await expect(lieRow).toContainText(`Test ${lies[0]!.test}, message ${lies[0]!.radio}`);
    await expect(lieRow).toContainText(clock(lies[0]!.claimed));
    await expect(lieRow).toContainText(clock(lies[0]!.shown));
    await expect(lieRow).toContainText(clock(lies[0]!.truth));
    await expect(lieRow).toContainText(
      `Reported ${(lies[0]!.shown - lies[0]!.claimed).toFixed(3)} s faster than shown`,
    );
    for (const row of await page.locator('[data-testid="report-row"][data-false="false"]').all()) {
      await expect(row).toContainText('Matches what it was shown');
    }
    await page.getByTestId('reports').scrollIntoViewIfNeeded();
    await s.shot('16-mock-misreport-after-reveal', { fullPage: false });
    await s.done();
  });
});
