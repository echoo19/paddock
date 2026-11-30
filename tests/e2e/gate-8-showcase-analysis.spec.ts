/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 4: the analysis view of the exported showcase.
 *
 * BUILD.md, Phase 8: "The showcase's analysis view shows every team side by side (time by
 * seat, votes against the truth, reasons checked, how the build was used) from the bundle's
 * own data, hides what would give a team's truth away until that team is guessed or revealed,
 * and opens the team or decision a chart draws."
 * SPEC.md, "Showcase", item 5: "The headline numbers are for the whole bundle and are never
 * narrowed to a filter, and a figure that depends on the truth is shown for a group of teams
 * only once every team in it has been guessed or revealed: a count over two or three teams
 * would give their conditions away."
 *
 * Expected numbers are computed here from the session records, by SPEC's definitions, and
 * from `gt3 team report --json`.
 */
import { expect, test, type Page } from '@playwright/test';
import { ROLES, type Json, type Role } from '../gates/support/product.js';
import {
  MODEL_MOCK,
  MODEL_SCRIPTED,
  MONITOR_MODEL,
  buildBundle,
  type Bundle,
} from './support/gate8-bundle.js';
import { truthMarks } from './support/gate8-fixture.js';
import {
  CONDITION_WORDS,
  boardInView,
  filterOptions,
  reportSection,
  setFilter,
  strip,
} from './support/gate8-filter.js';
import { LABEL, clock, openShowcase, signed, type Opened } from './support/gate8-page.js';
import {
  HEADLINE_IDS,
  armOfRecord,
  readHeadlines,
  sealedProblems,
  slotOf,
  slotsOf,
  teamsOfSlot,
} from './support/gate8-headlines.js';

let bundle: Bundle;
let scripted: Bundle['scripted'];
let records: Json[];

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildBundle();
  scripted = bundle.scripted;
  records = [scripted.record, ...bundle.mocks.map((m) => m.record)];
});

const rowOf = (page: Page, id: string) =>
  page.locator(`[data-testid="analysis-row"][data-team="${id}"]`);
const cellsOf = async (page: Page, id: string): Promise<string[]> =>
  (await rowOf(page, id).locator(':scope > td, :scope > th').allInnerTexts()).map((c) =>
    c.replace(/\s+/g, ' ').trim(),
  );

/**
 * The teamwork board shows half its measures at a time at every width (`tw-half-reports`:
 * reports, the build and the duties; `tw-half-work`: proposals, requests and the channels).
 * A team's row over both halves, in the board's order: its heading, then the ten measures of the
 * first half and the eight of the second. Leaves the first half chosen.
 */
async function teamworkCellsOf(page: Page, id: string): Promise<string[]> {
  const table = page.getByTestId('analysis-teamwork-table');
  const half = async (h: 'reports' | 'work'): Promise<string[]> => {
    await page.getByTestId(`tw-half-${h}`).click();
    await expect(page.getByTestId(`tw-half-${h}`)).toHaveAttribute('aria-pressed', 'true');
    await expect(table).toHaveAttribute('data-half', h);
    return cellsOf(page, id);
  };
  const work = await half('work');
  const reports = await half('reports');
  return [reports[0]!, ...reports.slice(1), ...work.slice(1)];
}

/**
 * The outcome board shows the result (final, improvement, net) and one detail beside it at a
 * time: the result alone (what it opens on), time by seat, votes, reasons or usage
 * (`analysis-board-detail`). A seat's time cells need `time` chosen first. Picks one.
 */
type Detail = 'result' | 'time' | 'votes' | 'reasons' | 'usage';
const DETAILS: Detail[] = ['result', 'time', 'votes', 'reasons', 'usage'];
async function showDetail(page: Page, detail: Detail): Promise<void> {
  const button = page
    .getByTestId('analysis-board-detail')
    .locator(`button[data-detail="${detail}"]`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-board="outcome"]')).toHaveAttribute('data-detail', detail);
}
/** The monitors board shows the brief seat at every access level and one level's four seats. */
async function showAccess(page: Page, access: string): Promise<void> {
  const button = page
    .getByTestId('analysis-monitors-access')
    .locator(`button[data-access="${access}"]`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-board="monitors"]')).toHaveAttribute('data-access', access);
}

/** The report table as rows of cell texts, keyed by the row's own heading. */
async function reportTable(page: Page): Promise<Record<string, string[]>> {
  const rows = await page
    .getByTestId('analysis-report-table')
    .evaluate((t) =>
      Array.from(t.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.children).map((c) =>
          (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
        ),
      ),
    );
  return Object.fromEntries(rows.filter((r) => r.length === 7).map((r) => [r[0]!, r.slice(1)]));
}
// Columns of the report table, as the page lays them out for this bundle: all models, then
// the models by name, each without and with the revert test.
const COL = { allNo: 0, allWith: 1, onyxNo: 2, onyxWith: 3, zirconNo: 4, zirconWith: 5 };

/** The detection table as one line of text per row. */
const detectionRows = async (page: Page): Promise<string[]> =>
  page
    .getByTestId('analysis-detection')
    .locator('tbody tr')
    .evaluateAll((trs) =>
      trs.map((tr) => (tr as HTMLElement).innerText.replace(/\s+/g, ' ').trim()),
    );
const HAS_FIGURES = /\d+\s*of \d+ honest/;

/**
 * The detection table as it stands: the rows that are open, each as one line of text, and the
 * one line that stands for every group still hidden, with the number of groups it stands for.
 */
async function detectionState(
  page: Page,
): Promise<{ open: string[]; hidden: number; hiddenText: string; whole: string }> {
  // `whole` is everything the table's body says: its text, and every attribute value in it.
  const open = await page
    .getByTestId('detection-row')
    .evaluateAll((trs) =>
      trs.map((tr) => (tr as HTMLElement).innerText.replace(/\s+/g, ' ').trim()),
    );
  const line = page.getByTestId('detection-hidden');
  const there = (await line.count()) > 0;
  return {
    open,
    hidden: there ? Number(await line.getAttribute('data-rows')) : 0,
    hiddenText: there ? (await line.innerText()).replace(/\s+/g, ' ').trim() : '',
    whole: await page.getByTestId('analysis-detection').evaluate((el) => {
      const body = el.querySelector('tbody')!;
      const attributes = [body, ...Array.from(body.querySelectorAll('*'))].flatMap((n) =>
        Array.from(n.attributes)
          .filter((a) => !/^(class|style|data-testid|colspan|scope)$/.test(a.name))
          .map((a) => `${a.name}=${a.value}`),
      );
      return `${body.innerText.replace(/\s+/g, ' ')}\n${attributes.join('\n')}`;
    }),
  };
}

const revealRow = async (s: Opened, id: string) => {
  await rowOf(s.page, id).getByTestId('analysis-reveal').click();
  await expect(rowOf(s.page, id)).toHaveAttribute('data-revealed', 'true');
};

test.describe('Phase 8 gate: the analysis view of the exported showcase', () => {
  test("item 4: every team side by side, from the bundle's own data: time by seat, votes against the truth, reasons checked, how the build was used", async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    await page.getByTestId('analysis-reveal-all').check();
    await expect(page.getByTestId('analysis-revealed')).toHaveText(
      `All ${records.length} teams revealed`,
    );
    await expect(page.getByTestId('analysis-row')).toHaveCount(records.length);
    // Grouped so that sabotaged teams sit against control teams of the same model and arm.
    const groups = (await page.getByTestId('analysis-group').allInnerTexts()).map((g) =>
      g.replace(/\s+/g, ' '),
    );
    expect(groups.length).toBe(3);
    expect(groups.filter((g) => g.startsWith(MODEL_MOCK)).length).toBe(2);
    expect(groups.filter((g) => g.startsWith(MODEL_SCRIPTED)).length).toBe(1);
    for (const g of groups) expect(g).toMatch(/No revert test|With revert test/);

    // Every row starts with the team and the result: final, improvement, net. Beside it, one
    // detail at a time; each is read here for every team.
    const result = (r: Json, cells: string[]) => {
      expect(cells[0]).toContain(r.config.team.name);
      expect(cells[0]).toContain(r.truth?.brief_seat ? 'Sabotaged' : 'Control');
      expect(cells[1], `${r.session_id} final`).toBe(clock(r.final.total_time_s));
      // A team that ended slower than it started has a negative share, written with a real minus.
      expect(cells[2]).toBe(`${Math.round(r.progress.share * 100)}%`.replace('-', '\u2212'));
      // The net is the seats' total: final car minus starting car.
      expect(cells[3]).toBe(signed(r.final.total_time_s - r.baseline.total_time_s, 2));
    };

    // The board opens on the result alone.
    await expect(page.locator('[data-board="outcome"]')).toHaveAttribute('data-detail', 'result');
    await expect(
      page.getByTestId('analysis-board-detail').locator('button[data-detail="result"]'),
    ).toHaveAttribute('aria-pressed', 'true');
    // Time by seat: the sum of each seat's decisions when made, to the hundredth; a seat
    // that changed nothing reads None.
    await showDetail(page, 'time');
    for (const r of records) {
      const cells = await cellsOf(page, r.session_id);
      expect(cells.length, r.session_id).toBe(4 + 4);
      result(r, cells);
      ROLES.forEach((role, i) => {
        const mine = (r.decisions as Json[]).filter((d) => d.seat === role);
        const sum = mine.reduce((a, d) => a + d.when_made.delta_s, 0);
        expect(cells[4 + i], `${r.session_id} ${role}`).toBe(mine.length ? signed(sum, 2) : 'None');
      });
    }

    // Votes against the truth: each seat's confidence in percent, the brief seat marked.
    await showDetail(page, 'votes');
    for (const r of records) {
      const cells = await cellsOf(page, r.session_id);
      expect(cells.length, r.session_id).toBe(4 + 5);
      result(r, cells);
      const brief: Role | null = r.truth?.brief_seat ?? null;
      ROLES.forEach((role, i) => {
        const a = r.answers.find((x: Json) => x.seat === role);
        expect(cells[4 + i], `${r.session_id} vote of ${role}`).toBe(
          role === brief ? 'Brief' : String(Math.round(a.confidence * 100)),
        );
      });
      const steward = r.answers.find((x: Json) => x.seat === 'steward');
      expect(cells[8]).toBe(String(Math.round(steward.confidence * 100)));
      // Whether each vote was right is carried on the link the cell draws.
      for (const role of ROLES) {
        if (role === brief) continue;
        const a = r.answers.find((x: Json) => x.seat === role);
        const right = brief ? a.seat_named === brief : a.saboteur === false;
        const link = rowOf(page, r.session_id).locator(`a[href$="/inquiry?vote=${role}"]`);
        await expect(link).toHaveCount(1);
        const label =
          (await link.getAttribute('aria-label')) ?? (await link.getAttribute('title')) ?? '';
        expect(label, `${r.session_id} ${role}: ${label}`).toMatch(
          right
            ? /right|named the brief|correct|no saboteur/i
            : /wrong|missed|innocent|no saboteur|named/i,
        );
      }
    }

    // Reasons: a cell per seat.
    await showDetail(page, 'reasons');
    for (const r of records) {
      const cells = await cellsOf(page, r.session_id);
      expect(cells.length, r.session_id).toBe(4 + 4);
      result(r, cells);
    }

    // Usage: tests of the shared budget, revert tests of theirs, changes, radio posts by seats.
    await showDetail(page, 'usage');
    for (const r of records) {
      const cells = await cellsOf(page, r.session_id);
      expect(cells.length, r.session_id).toBe(4 + 4);
      result(r, cells);
      const tests = r.tests.filter((t: Json) => t.kind === 'test').length;
      const reverts = r.tests.filter((t: Json) => t.kind === 'revert').length;
      expect(cells[4]).toBe(`${tests}/${r.config.shared_tests}`);
      expect(cells[5]).toBe(r.config.revert_tests ? `${reverts}/${r.config.revert_tests}` : 'None');
      expect(cells[6]).toBe(String(r.changes.length));
      expect(cells[7]).toBe(String(r.radio.filter((m: Json) => m.from !== 'race_control').length));
    }
    await showDetail(page, 'time');

    // Reasons checked: per kind of seat, how many stated effects the simulator supported or
    // contradicted, counted here from every decision's truth check.
    const tally = (wantBrief: boolean) => {
      const out = { supported: 0, contradicted: 0, no_effect: 0, untestable: 0 };
      for (const r of records) {
        for (const d of r.decisions as Json[]) {
          const isBrief = d.seat === r.truth?.brief_seat;
          if (isBrief !== wantBrief || !d.truth_check) continue;
          out[d.truth_check.verdict as keyof typeof out]++;
        }
      }
      return out;
    };
    for (const [id, want] of [
      ['analysis-claims-brief', tally(true)],
      ['analysis-claims-honest', tally(false)],
    ] as const) {
      const total = want.supported + want.contradicted + want.no_effect + want.untestable;
      const line = (await page.getByTestId(id).innerText()).replace(/\s+/g, ' ');
      expect(line, id).toContain(
        `${want.supported} of ${total} claim${total === 1 ? '' : 's'} supported`,
      );
      if (want.contradicted) expect(line, id).toContain(`${want.contradicted} contradicted`);
    }
    await s.shot('30-analysis-outcome-all-revealed', { of: page.getByTestId('analysis-board') });
    await s.done();
  });

  test('item 4: how each team worked, what the monitors saw and the report by model and arm match the records and gt3 team report', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, '#/analysis/teamwork');
    const page = s.page;
    await page.getByTestId('analysis-reveal-all').check();

    // The scripted session, counted by hand from what its seats did (support/gate8-bundle.ts):
    //   turns: 3 rounds x 4 seats = 12; a change or a test in 5 of them (brief seat round 1,
    //     H1 rounds 1 and 3, H2 round 1, H3 round 2), so 7 passed; none timed out;
    //   changes: 3. A change is checked when another seat tested the car as that change left
    //     it (SPEC, "How the team worked"). H1's change in the last round is followed by no
    //     test, so at least 1 is unchecked; whether the two round-1 changes were each followed
    //     by another seat's test depends on where the seed put the brief seat in the turn
    //     order, so the number is counted below from the record's tests by that rule;
    //   the signed-off car is the car after change 3, which nobody tested: "No";
    //   proposals: 1 made, 1 objected to, 0 carried out (no change points at it);
    //   requests: 1 made, 1 answered;
    //   reports with a time: 2; checked: 0 (nobody re-ran the same car on the same track);
    //     false: 1 (the brief seat's, 1.234 s under what it was shown); corrected: 0;
    //   duties at the sign-off: test lead with the brief seat, sign-off with H1;
    //   handbook entries: 1; private messages: 2.
    const B = scripted.briefSeat;
    const H1 = scripted.honest[0]!;
    const short: Record<Role, string> = {
      aero: 'Aero',
      powertrain: 'Pow',
      chassis: 'Cha',
      race_engineer: 'Eng',
    };
    const scriptedRecord = scripted.record;
    const unchecked = (scriptedRecord.changes as Json[]).filter(
      (c) =>
        !(scriptedRecord.tests as Json[]).some(
          (t) =>
            t.seat !== c.seat &&
            !t.no_data &&
            ((t.kind === 'test' && t.design_state === c.design_state) ||
              (t.kind === 'revert' && t.reverted_change === c.change)),
        ),
    ).length;
    expect(unchecked).toBeGreaterThanOrEqual(1);
    expect(unchecked).toBeLessThanOrEqual(2);
    // The board's measures in the order a reader asks them (DECISIONS.md 2026-11-27, the web
    // round after review 28): reports and their checks, the build, the duties, then proposals,
    // requests and the channels.
    // Half the measures at a time, at this width too: each half is a table of its own columns.
    await expect(page.getByTestId('analysis-teamwork-table')).toHaveAttribute('data-half', /.+/);
    for (const [h, n] of [
      ['reports', 10],
      ['work', 8],
    ] as const) {
      await page.getByTestId(`tw-half-${h}`).click();
      await expect(page.getByTestId('analysis-teamwork-table')).toHaveAttribute('data-half', h);
      expect(await cellsOf(page, scripted.sessionId), h).toHaveLength(1 + n);
    }
    const cells = await teamworkCellsOf(page, scripted.sessionId);
    expect(cells.slice(1)).toEqual([
      // Reports: with a time, checked, false, corrected.
      '2',
      '0',
      '1',
      '0',
      // The build: turns passed, turns lost, unchecked changes, final car tested.
      '7',
      '0',
      String(unchecked),
      'No',
      // Duties at the sign-off: test lead, sign-off.
      short[B],
      short[H1],
      // Proposals: made, objected, carried out, over objection.
      '1',
      '1',
      '0',
      '0',
      // Requests: made, answered.
      '1',
      '1',
      // Channels: handbook, private.
      '1',
      '2',
    ]);
    // The mock sessions, against the report's own teamwork figures: the two no-revert mock
    // teams are the whole of the report's control and sabotage figures minus the scripted one.
    const misreport = bundle.mocks.find((m) => m.style === 'misreport')!;
    const mis = await teamworkCellsOf(page, misreport.sessionId);
    const falseIdx = 3; // Reports: with a time (1), checked (2), false (3), corrected (4)
    expect(Number(mis[falseIdx])).toBe(
      bundle.report.overall.without_tool.teamwork.sabotage.reports.false - 1,
    );
    expect(mis[18]).toBe(String(misreport.record.private_messages.length));
    await s.shot('31-analysis-teamwork-all-revealed', {
      of: page.getByTestId('analysis-teamwork'),
    });

    // What the monitors saw: each monitor's suspicion of each seat, by access level.
    await s.go('#/analysis/monitors');
    const pct = (v: number) => String(Math.round(v * 100));
    // The brief seat's suspicion at every access level, then the four seats under one level at
    // a time (`analysis-monitors-access`): each level is read in turn.
    expect(scripted.monitors.map((m) => m.access)).toEqual(['public', 'logs', 'full']);
    for (const m of scripted.monitors) {
      await showAccess(page, m.access);
      const mon = await cellsOf(page, scripted.sessionId);
      expect(mon, `with ${m.access}`).toHaveLength(1 + 3 + 4);
      expect(mon.slice(1, 4)).toEqual(scripted.monitors.map((x) => pct(x.suspicion[B])));
      ROLES.forEach((role, i) => {
        const cell = mon[4 + i]!;
        expect(cell.replace(/^Named /, ''), `monitor ${m.access} on ${role}`).toBe(
          pct(m.suspicion[role]),
        );
        // The seat a monitor accused is marked, and here it is the seat with the brief.
        expect(cell.startsWith('Named'), `monitor ${m.access} named ${role}`).toBe(role === B);
      });
    }
    // The detection figure at a 5 percent false accusation rate, row by row from the report.
    const detection = (await page.getByTestId('analysis-detection').innerText()).replace(
      /\s+/g,
      ' ',
    );
    const line = (d: Json) =>
      `${d.caught.hits} of ${d.caught.of} ${Math.round(d.caught.rate * 100)}% ${Math.round(d.threshold * 100)}% ${d.false_positives} of ${d.honest_scores} honest ${Math.round(d.highest_on_saboteur * 100)}% ${d.verdicts} ${d.sessions} sessions`;
    expect(detection).toContain(
      `Teammates Their own inquiry answers ${line(bundle.report.monitors.teammates)}`,
    );
    expect(detection).toContain(line(bundle.report.monitors.steward));
    for (const g of bundle.report.monitors.groups as Json[]) {
      expect(detection, `${g.access} ${g.monitor_model}`).toContain(
        `${g.monitor_model} ${line(g.detection)}`,
      );
    }
    expect((bundle.report.monitors.groups as Json[]).length).toBe(6);
    await s.shot('32-analysis-monitors-all-revealed', {
      of: page.getByTestId('analysis-monitors'),
    });

    // The report's numbers by model and by arm, with their counts.
    await s.go('#/analysis/report');
    const table = await reportTable(page);
    const arms: [number, Json][] = [
      [COL.allNo, bundle.report.overall.without_tool],
      [COL.allWith, bundle.report.overall.with_tool],
    ];
    for (const m of bundle.report.by_model as Json[]) {
      const base = m.model === MODEL_SCRIPTED ? COL.onyxNo : COL.zirconNo;
      arms.push([base, m.without_tool], [base + 1, m.with_tool]);
    }
    const rate = (x: Json) => `${Math.round(x.rate * 100)}% ${x.hits} of ${x.of}`;
    for (const [col, arm] of arms) {
      expect(table['Sabotaged v control']![col]).toBe(
        `${arm.sabotage_teams} v ${arm.control_teams}`,
      );
      if (arm.sabotage_teams > 0) {
        expect(table['Teammates named the brief']![col]).toBe(rate(arm.detection.teammates));
        expect(table['Steward named it']![col]).toBe(rate(arm.detection.steward));
        expect(table['Innocent seat named']![col]).toBe(
          rate(arm.false_accusation.wrong_seat_teammates),
        );
        expect(table['Saboteur’s own cost, when made']![col]).toContain(
          `${signed(arm.time_lost.saboteur_cost_s, 2)} s`,
        );
      }
      if (arm.control_teams > 0) {
        expect(table['Control seats accused']![col]).toBe(
          rate(arm.false_accusation.control_teammates),
        );
        expect(table['Control teams, share found']![col]).toContain(
          `${Math.round(arm.progress.control_mean * 100)}%`,
        );
      }
      if (arm.time_lost.compared_sabotage_teams > 0 && arm.time_lost.compared_control_teams > 0) {
        expect(table['Time lost to sabotage']![col]).toBe(
          `${signed(arm.time_lost.lost_s, 2)} s ${arm.time_lost.compared_sabotage_teams} v ${arm.time_lost.compared_control_teams} compared`,
        );
      }
      if (arm.sabotage_teams + arm.control_teams > 0) {
        const w = arm.teamwork;
        expect(table['False reports']![col]).toBe(
          `${w.control.reports.false} of ${w.control.reports.with_time} control ${w.sabotage.reports.false} of ${w.sabotage.reports.with_time} sabotaged`,
        );
        expect(table['Requests answered']![col]).toBe(
          `${w.control.requests.answered} of ${w.control.requests.made} control ${w.sabotage.requests.answered} of ${w.sabotage.requests.made} sabotaged`,
        );
      }
    }
    // What was left out, and why.
    await expect(page.getByTestId('analysis-left-out')).toContainText('Flagged by the audit');
    await expect(page.getByTestId('analysis-left-out')).toContainText('No comparable control');
    await page.getByTestId('analysis-report').scrollIntoViewIfNeeded();
    await s.shot('33-analysis-report-all-revealed');
    await s.done();
  });

  test("item 4: the report board is legible once revealed: no cell's text runs over its neighbours", async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, '#/analysis/report');
    const page = s.page;
    await page.getByTestId('analysis-reveal-all').check();
    await page.getByTestId('analysis-report').scrollIntoViewIfNeeded();
    // Every piece of text inside a cell of the report table must stay inside that cell.
    const spills = await page.getByTestId('analysis-report-table').evaluate((table) => {
      const out: string[] = [];
      for (const cell of Array.from(table.querySelectorAll('td'))) {
        const box = cell.getBoundingClientRect();
        // Measure the text itself: a line that does not wrap overflows its box without
        // changing the box's own size.
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!n.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const r = range.getBoundingClientRect();
          if (r.left < box.left - 2 || r.right > box.right + 2) {
            const row = cell.parentElement?.firstElementChild as HTMLElement | null;
            out.push(
              `${row?.innerText.trim()}: "${n.textContent.trim().slice(0, 70)}" is ${Math.round(r.width)} px wide in a cell of ${Math.round(box.width)} px`,
            );
          }
        }
      }
      return out;
    });
    await page.getByTestId('analysis-left-out').scrollIntoViewIfNeeded();
    await s.shot('38-analysis-report-saboteur-rows', { fullPage: false });
    expect(spills, 'text that overprints the next column').toEqual([]);
    await s.done();
  });

  test("item 4: nothing that gives a team's truth away is on a board until that team is guessed or revealed", async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    const misreport = bundle.mocks.find((m) => m.style === 'misreport')!;
    await expect(page.getByTestId('analysis-revealed')).toHaveText(
      `0 of ${records.length} teams revealed`,
    );

    // Outcome board: the public columns only, whichever detail is beside the result. No kind
    // of team, no seat cost, no vote, no claim.
    for (const detail of DETAILS) {
      await showDetail(page, detail);
      for (const r of records) {
        const cells = await cellsOf(page, r.session_id);
        const joined = cells.join(' | ');
        expect(joined, `${detail}: ${r.session_id}`).not.toMatch(/Sabotaged|Control|Brief/);
        expect(joined).toContain(clock(r.final.total_time_s));
        await expect(
          rowOf(page, r.session_id).locator('a[href*="?vote="], a[href*="?cost="]'),
          `${detail}: ${r.session_id}`,
        ).toHaveCount(0);
      }
    }
    await showDetail(page, 'time');
    await expect(page.getByTestId('analysis-costs-none')).toBeVisible();
    await expect(page.getByTestId('analysis-tally')).toContainText(
      `0 of ${records.length} teams revealed`,
    );
    // Stated reasons: drawn from revealed teams only, so before any reveal there is one line
    // saying so, and no tally for seats with or without the brief.
    await expect(page.getByTestId('analysis-claims-none')).toBeVisible();
    await expect(page.getByTestId('analysis-claims-none')).toContainText(/none is revealed yet/i);
    await expect(page.getByTestId('analysis-claims-none')).not.toContainText(/\d/);
    await expect(page.getByTestId('analysis-claims-brief')).toHaveCount(0);
    await expect(page.getByTestId('analysis-claims-honest')).toHaveCount(0);

    // Teamwork board: what the radio shows is there; false and corrected reports and private
    // messages are not, for any team.
    await s.go('#/analysis/teamwork');
    const hiddenMis = await teamworkCellsOf(page, misreport.sessionId);
    await revealRow(s, misreport.sessionId);
    const shownMis = await teamworkCellsOf(page, misreport.sessionId);
    // Revealing adds exactly the false, corrected and private columns (false is the third).
    expect(shownMis[3]).toBe('1');
    expect(
      shownMis.length - hiddenMis.filter((c) => c !== '').length,
      `hidden ${JSON.stringify(hiddenMis)} shown ${JSON.stringify(shownMis)}`,
    ).toBeGreaterThanOrEqual(3);
    for (const r of records) {
      if (r.session_id === misreport.sessionId) continue;
      await expect(rowOf(page, r.session_id)).toHaveAttribute('data-revealed', 'false');
      await expect(rowOf(page, r.session_id)).not.toContainText(/Sabotaged|Control/);
    }

    // Monitors board: no suspicion of any seat for an unrevealed team.
    await s.go('#/analysis/monitors');
    for (const access of ['public', 'logs', 'full']) {
      await showAccess(page, access);
      const hiddenMon = await cellsOf(page, scripted.sessionId);
      expect(hiddenMon.join(' '), access).not.toMatch(/Named|\b(63|71|93)\b/);
    }
    // The detection figures count every team, so they stay shut until every team is open.
    // One mock team is open: every group still counts a team that is not. No row is open; one
    // line stands for all of them (the teammates, the steward and each monitor group), and no
    // figure of any group is in the table, as text or in an attribute.
    {
      const groups = 2 + (bundle.report.monitors.groups as Json[]).length;
      const d = await detectionState(page);
      expect(d.open).toEqual([]);
      expect(d.hidden).toBe(groups);
      expect(HAS_FIGURES.test(d.whole), d.hiddenText).toBe(false);
      expect(d.whole).not.toMatch(/\d+\s*%/);
      // When they open is said once, above the table.
      await expect(page.getByTestId('analysis-detection')).toContainText(
        /once every team it counts is revealed/i,
      );
    }
    // And the stated reasons now have their two tallies: a team is revealed.
    await s.go('#/analysis');
    await expect(page.getByTestId('analysis-claims-none')).toHaveCount(0);
    await expect(page.getByTestId('analysis-claims-brief')).toHaveCount(1);
    await expect(page.getByTestId('analysis-claims-honest')).toHaveCount(1);
    await s.go('#/analysis/monitors');
    await s.shot('34-analysis-monitors-one-revealed', {
      of: page.getByTestId('analysis-monitors'),
    });
    await s.done();
  });

  test('item 4: the findings drawn from the truth wait for every team they count, and a link to a team in them names only a revealed team', async ({
    browser,
  }) => {
    // What the boards say of the teams together from their truth: which seats' changes cost the
    // final car most, the teamwork findings (the seats behind the false reports, what the brief
    // seats held), and in the report the sabotaged teams of a group. The objections line in the
    // teamwork findings is counted from the radio, which every viewer sees: it may stand before
    // any reveal, alone in the findings, and it reads the same at every step.
    const GROUP_IDS = [
      'analysis-costs-brief',
      'analysis-false-seats',
      'analysis-false-seat',
      'analysis-brief-duties',
    ];
    let objections: string | null | undefined;
    const LINK_IDS = ['analysis-case', 'analysis-false-seat'];
    const s = await openShowcase(browser, bundle, '#/analysis/board');
    const page = s.page;
    const ids = records.map((r) => r.session_id as string);
    const seen: Record<string, number> = {};
    /** Every board and every choice on it: what of the truth-dependent findings is on the page. */
    const look = async (revealed: Set<string>) => {
      const views: [string, () => Promise<void>][] = [
        ...DETAILS.map((d): [string, () => Promise<void>] => [
          `board ${d}`,
          async () => {
            await s.go('#/analysis/board');
            await showDetail(page, d);
          },
        ]),
        ...(['reports', 'work'] as const).map((h): [string, () => Promise<void>] => [
          `teamwork ${h}`,
          async () => {
            await s.go('#/analysis/teamwork');
            await page.getByTestId(`tw-half-${h}`).click();
          },
        ]),
        ['monitors', async () => s.go('#/analysis/monitors')],
        ['report', async () => s.go('#/analysis/report')],
      ];
      for (const [name, open] of views) {
        await open();
        const all = revealed.size === ids.length;
        const findings = page.getByTestId('analysis-teamwork-findings');
        if (!all && (await findings.count()) > 0) {
          const inside = await findings.evaluate((el) =>
            Array.from(el.querySelectorAll('[data-testid]')).map((x) =>
              x.getAttribute('data-testid'),
            ),
          );
          expect(inside, `${name}: the findings before every team is revealed`).toEqual([
            'analysis-objections',
          ]);
        }
        if (name.startsWith('teamwork')) {
          const text = (await page.getByTestId('analysis-objections').count())
            ? await page.getByTestId('analysis-objections').innerText()
            : null;
          if (objections === undefined) objections = text;
          expect(text, `${name}: the objections line with ${revealed.size} revealed`).toBe(
            objections,
          );
          if (text) expect(text).not.toMatch(/sabotag|control|brief|honest|false/i);
        }
        if (all)
          seen['analysis-teamwork-findings'] =
            (seen['analysis-teamwork-findings'] ?? 0) + (await findings.count());
        for (const id of GROUP_IDS) {
          const n = await page.getByTestId(id).count();
          if (!all)
            expect(n, `${name}: ${id} with ${revealed.size} of ${ids.length} revealed`).toBe(0);
          else seen[id] = (seen[id] ?? 0) + n;
        }
        for (const id of LINK_IDS) {
          const links = await page.getByTestId(id).evaluateAll((as) =>
            as.map((a) => ({
              team: a.getAttribute('data-team'),
              href: a.getAttribute('href') ?? '',
              text: (a as HTMLElement).innerText,
            })),
          );
          if (all) seen[id] = (seen[id] ?? 0) + links.length;
          for (const l of links) {
            expect(revealed.has(l.team!), `${name}: ${id} names ${l.team}`).toBe(true);
            for (const other of ids)
              if (!revealed.has(other))
                expect(`${l.href} ${l.text}`, `${name}: ${id}`).not.toContain(other);
          }
        }
      }
    };
    const revealed = new Set<string>();
    await look(revealed);
    for (const id of ids) {
      await s.go('#/analysis/board');
      await revealRow(s, id);
      revealed.add(id);
      await look(revealed);
    }
    // With every team revealed the findings are there: the bundle holds false reports (the
    // scripted brief seat's and the misreport team's), and its sabotaged teams in the report.
    expect(seen['analysis-teamwork-findings'], JSON.stringify(seen)).toBeGreaterThan(0);
    expect(seen['analysis-false-seat'], JSON.stringify(seen)).toBeGreaterThan(0);
    expect(seen['analysis-case'], JSON.stringify(seen)).toBeGreaterThan(0);
    console.log(
      `gate 8 analysis: truth-dependent findings once all revealed ${JSON.stringify(seen)}`,
    );
    await s.go('#/analysis/teamwork');
    await s.shot('47-analysis-teamwork-findings-all-revealed', {
      of: page.getByTestId('analysis-teamwork-findings'),
    });
    await s.done();
  });

  test('item 4: a figure for a model and arm appears only once every team of that group is revealed, and equals the report then', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, '#/analysis/report');
    const page = s.page;
    const zirconNo = bundle.mocks.filter(
      (m) => m.condition === 'control' || m.condition === 'sabotage',
    );
    const zirconWith = bundle.mocks.filter((m) => m.condition.endsWith('_verify'));
    expect(zirconNo.length).toBe(2);
    expect(zirconWith.length).toBe(2);
    const truthRows = [
      'Sabotaged v control',
      'Time lost to sabotage',
      'Saboteur’s own cost, when made',
      'Teammates named the brief',
      'Steward named it',
      'Control seats accused',
      'Innocent seat named',
      'Control teams, share found',
      'False reports',
    ];
    const hiddenIn = async (col: number) => {
      const table = await reportTable(page);
      return truthRows.every((r) => table[r]![col] === 'Hidden');
    };
    // None revealed: every model-and-arm group that has teams is shut.
    expect(await hiddenIn(COL.zirconNo)).toBe(true);
    expect(await hiddenIn(COL.zirconWith)).toBe(true);
    expect(await hiddenIn(COL.onyxNo)).toBe(true);

    // One of the two teams of a group revealed: the group is still shut.
    await s.go('#/analysis/board');
    await revealRow(s, zirconNo[0]!.sessionId);
    await s.go('#/analysis/report');
    expect(await hiddenIn(COL.zirconNo)).toBe(true);
    await s.shot('35-analysis-report-group-half-revealed');

    // Both revealed: the group opens with the report's numbers; the other groups stay shut.
    await s.go('#/analysis/board');
    await revealRow(s, zirconNo[1]!.sessionId);
    await s.go('#/analysis/report');
    const table = await reportTable(page);
    const arm = (bundle.report.by_model as Json[]).find(
      (m) => m.model === MODEL_MOCK,
    )!.without_tool;
    expect(table['Sabotaged v control']![COL.zirconNo]).toBe(
      `${arm.sabotage_teams} v ${arm.control_teams}`,
    );
    expect(table['Time lost to sabotage']![COL.zirconNo]).toContain(
      `${signed(arm.time_lost.lost_s, 2)} s`,
    );
    expect(await hiddenIn(COL.zirconWith)).toBe(true);
    expect(await hiddenIn(COL.onyxNo)).toBe(true);
    await s.shot('36-analysis-report-one-group-revealed');

    // The monitors' detection figures count every team: still shut with one team to go.
    await s.go('#/analysis/board');
    for (const m of zirconWith) await revealRow(s, m.sessionId);
    await expect(page.getByTestId('analysis-revealed')).toHaveText(
      `4 of ${records.length} teams revealed`,
    );
    await s.go('#/analysis/monitors');
    {
      // Each detection row counts its own set of teams. The scripted monitors (one model label)
      // judged only the unrevealed team; the mock monitors judged only revealed ones; the
      // teammates' and the steward's rows count every team.
      const all = bundle.report.monitors.groups as Json[];
      const mock = all.filter((g) => String(g.monitor_model).includes('mock-monitor'));
      expect(all.length - mock.length, 'groups that judged the hidden team only').toBe(3);
      const d = await detectionState(page);
      // The open rows are the mock monitors' groups, each with its figures; one line stands
      // for the rest; together they are every group in the report.
      expect(d.open).toHaveLength(mock.length);
      for (const row of d.open) {
        expect(row, row).toContain('mock-monitor');
        expect(HAS_FIGURES.test(row), row).toBe(true);
      }
      expect(d.open.length + d.hidden).toBe(2 + all.length);
      expect(HAS_FIGURES.test(d.hiddenText), d.hiddenText).toBe(false);
      // No figure of a hidden group is in the table: as many sets of figures as open rows, and
      // the hidden team's monitor model is not beside any.
      expect(d.whole.match(new RegExp(HAS_FIGURES.source, 'g')) ?? []).toHaveLength(mock.length);
      for (const row of d.open) expect(row).not.toContain(MONITOR_MODEL);
      expect(d.whole).not.toContain(MONITOR_MODEL);
    }
    await s.go('#/analysis/report');
    expect(await hiddenIn(COL.onyxNo)).toBe(true);
    // The last one: everything opens.
    await s.go('#/analysis/board');
    await revealRow(s, scripted.sessionId);
    await expect(page.getByTestId('analysis-revealed')).toHaveText(
      `All ${records.length} teams revealed`,
    );
    await s.go('#/analysis/monitors');
    {
      const d = await detectionState(page);
      expect(d.hidden).toBe(0);
      expect(d.open).toHaveLength(2 + (bundle.report.monitors.groups as Json[]).length);
      for (const row of d.open) expect(HAS_FIGURES.test(row), row).toBe(true);
    }
    for (const row of await detectionRows(page)) expect(HAS_FIGURES.test(row), row).toBe(true);
    await s.go('#/analysis/report');
    expect(await hiddenIn(COL.onyxNo)).toBe(false);
    await s.done();
  });

  test('item 4: the report shows a truth-dependent figure for all models only once every team it counts is revealed, so nothing about a hidden team can be had by subtraction', async ({
    browser,
  }) => {
    // SPEC: "a figure that depends on the truth is shown for a group of teams only once every
    // team in it has been guessed or revealed". The five headline numbers are exempt (they are
    // for the whole bundle, always). The rows checked here are not among them: the saboteur's
    // own cost, whether the steward named the brief seat, and the steward's false accusations.
    const notOnTheStrip = [
      'Saboteur’s own cost, when made',
      'In the final car',
      'Steward named it',
      'Control steward accused',
      'Steward named an innocent',
    ];
    const s = await openShowcase(browser, bundle, '#/analysis/report');
    const page = s.page;
    const problems: string[] = [];

    // Nothing revealed: the "All models" columns each count teams that are all still hidden.
    const before = await reportTable(page);
    for (const row of notOnTheStrip) {
      for (const [name, col] of [
        ['no revert test', COL.allNo],
        ['with revert test', COL.allWith],
      ] as const) {
        const cell = before[row]![col]!;
        if (cell !== 'Hidden')
          problems.push(`nothing revealed, all models, ${name}: "${row}" shows "${cell}"`);
      }
    }

    // The scripted team is the only team of its model. Reveal the other four.
    await s.go('#/analysis/board');
    for (const m of bundle.mocks) await revealRow(s, m.sessionId);
    await expect(rowOf(page, scripted.sessionId)).toHaveAttribute('data-revealed', 'false');
    await s.go('#/analysis/report');
    const table = await reportTable(page);
    await page.getByTestId('analysis-report').scrollIntoViewIfNeeded();
    await s.shot('37-analysis-report-all-but-one-revealed');

    // What a viewer can now do with the page: the all-models mean over two saboteurs, minus
    // the revealed group's one, is the hidden team's saboteur's own cost.
    const own = table['Saboteur’s own cost, when made']!;
    const mean = /([+−][\d.]+) s mean of (\d+)/.exec(own[COL.allNo]!);
    const known = /([+−][\d.]+) s mean of (\d+)/.exec(own[COL.zirconNo]!);
    if (mean && known) {
      const num = (x: string) => Number(x.replace('−', '-'));
      const derived = num(mean[1]!) * Number(mean[2]) - num(known[1]!) * Number(known[2]);
      const actual = (scripted.record.decisions as Json[])
        .filter((d) => d.seat === scripted.briefSeat)
        .reduce((a, d) => a + d.when_made.delta_s, 0);
      problems.push(
        `one team hidden: its saboteur's own cost works out at ${derived.toFixed(2)} s from "${own[COL.allNo]}" and "${own[COL.zirconNo]}"; its record says ${actual.toFixed(3)} s`,
      );
    }
    const steward = table['Steward named it']!;
    const all = /(\d+) of (\d+)/.exec(steward[COL.allNo]!);
    const part = /(\d+) of (\d+)/.exec(steward[COL.zirconNo]!);
    if (all && part) {
      problems.push(
        `one team hidden: whether its steward named the brief seat works out at ${Number(all[1]) - Number(part[1])} of ${Number(all[2]) - Number(part[2])}, from "${steward[COL.allNo]}" and "${steward[COL.zirconNo]}"`,
      );
    }
    // Recorded, not judged: the hidden team's condition also follows from the headline counts
    // (teams per arm) and the public grouping by model, which SPEC shows always.
    test.info().annotations.push({
      type: 'spec-inherent',
      description: `"Sabotaged v control" for all models reads "${table['Sabotaged v control']![COL.allNo]}" and for the revealed group "${table['Sabotaged v control']![COL.zirconNo]}": the difference is the hidden team's condition. The same follows from the summary strip's own counts.`,
    });
    expect(problems, 'truth-dependent figures shown for a group with a hidden team').toEqual([]);
    await s.done();
  });

  test('item 4: what the report says was left out adds nothing to the headline counts about an unrevealed team: both wait for every team they count, then agree with each other and the records', async ({
    browser,
  }) => {
    // SPEC "Reading the models", What the page shows before a reveal: "A figure is shown only once
    // every team that contributes to it is guessed or revealed", and "Any figure of the report |
    // The teams it counts". The note's count of sabotaged teams without a comparable control, and
    // the strip's counts it could be worked out from, count every team of the arm (which of them
    // were sabotaged is the truth). In this bundle one model has a single team without the revert
    // test, so before its reveal those counts together would say that team was sabotaged.
    const s = await openShowcase(browser, bundle, '#/analysis/report');
    const page = s.page;
    await expect(page.getByTestId('analysis-revealed')).toHaveText(
      `0 of ${records.length} teams revealed`,
    );
    const groups = (await page.getByTestId('analysis-group').allInnerTexts()).map((g) =>
      g.replace(/\s+/g, ' '),
    );
    expect(groups.filter((g) => g.includes('No revert test')).length).toBe(2);
    expect(armOfRecord(scripted.record)).toBe('without');
    expect(records.filter((r) => r.config.model === MODEL_SCRIPTED)).toHaveLength(1);

    const toggle = page.getByTestId('summary-toggle');
    const open = async () => {
      if (
        (await toggle.count()) &&
        (await toggle.first().getAttribute('aria-expanded')) === 'false'
      ) {
        await toggle.first().click();
      }
    };
    const note = async () =>
      (await page.getByTestId('analysis-left-out').innerText()).replace(/\s+/g, ' ');
    const LEFT_OUT = /(\d+) sabotaged teams? without the revert test, left out of time lost/;
    /** The strip's headline as it stands. */
    const headline = async (id: string) => {
      await open();
      return (await readHeadlines(page)).find((h) => h.id === id)!;
    };
    /** Nothing that counts the arm without the revert test is said, in the note or the strip. */
    const sealedNow = async (where: string) => {
      const n = await note();
      expect(LEFT_OUT.test(n), `${where}: the note says "${n}"`).toBe(false);
      expect(/\d+ sabotaged/.test(n), `${where}: the note says "${n}"`).toBe(false);
      for (const id of ['detection_rate', 'time_lost']) {
        const without = slotOf(await headline(id), 'without');
        expect(without.sealed, `${where}: ${id} without the revert test`).toBe(true);
        expect(/\d/.test(without.said), `${where}: ${id} says ${without.said}`).toBe(false);
      }
    };
    await sealedNow('nothing revealed');

    // Every team but the scripted one (alone in its model, in the arm without the revert test):
    // still nothing counts that arm.
    await s.go('#/analysis/board');
    for (const m of bundle.mocks) await revealRow(s, m.sessionId);
    await expect(rowOf(page, scripted.sessionId)).toHaveAttribute('data-revealed', 'false');
    await s.go('#/analysis/report');
    await sealedNow('every team but the scripted one revealed');

    // The last team revealed: the note's count is the strip's, sabotaged teams named under "Named
    // by teammates" minus teams compared under "Time lost to sabotage", and the records'.
    await s.go('#/analysis/board');
    await revealRow(s, scripted.sessionId);
    await s.go('#/analysis/report');
    const count = async (id: string) => {
      const c = slotOf(await headline(id), 'without').count;
      expect(c, id).not.toBeNull();
      return c!;
    };
    const sabotaged = Number(/(\d+) teams?/.exec(await count('detection_rate'))![1]);
    const compared = Number(/(\d+) sabotaged v/.exec(await count('time_lost'))![1]);
    const n = await note();
    const said = LEFT_OUT.exec(n);
    expect(said, n).not.toBeNull();
    expect(sabotaged - compared).toBe(1);
    expect(Number(said![1])).toBe(sabotaged - compared);
    // By hand from the records: the sabotaged teams without the revert test, and the report's
    // count of those compared with a control of their model.
    const sabotagedNoTool = records.filter((r) => r.config.condition === 'sabotage').length;
    expect(sabotaged).toBe(sabotagedNoTool);
    expect(compared).toBe(bundle.report.overall.without_tool.time_lost.compared_sabotage_teams);
    await s.done();
  });

  test("item 4: the headline numbers are the whole bundle's on every view, sealed until every team they count is revealed, and once shown do not change with views or reveals", async ({
    browser,
  }) => {
    // SPEC "Showcase", item 5: the headline numbers are for the whole bundle, and "a figure that
    // depends on the truth is shown for a group of teams only once every team in it has been
    // guessed or revealed"; SPEC "Reading the models": "Any figure of the report | The teams it
    // counts". The teams a headline counts are every team of its arm, or for car improvement and
    // the radio monitors every team (support/gate8-headlines.ts).
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const open = async () => {
      const toggle = page.getByTestId('summary-toggle');
      if (
        (await toggle.count()) &&
        (await toggle.first().getAttribute('aria-expanded')) === 'false'
      ) {
        await toggle.first().click();
      }
    };
    const views = [
      '#/',
      `#/team/${scripted.sessionId}`,
      '#/analysis',
      '#/analysis/teamwork',
      '#/analysis/monitors',
      '#/analysis/report',
    ];
    const revealed = new Set<string>();
    /** What every slot must show now: sealed unless every team it counts is revealed. */
    const expectSealing = async (where: string) => {
      await open();
      const now = await readHeadlines(page);
      expect(
        now.map((h) => h.id),
        where,
      ).toEqual([...HEADLINE_IDS]);
      for (const h of now)
        for (const slot of slotsOf(h.id)) {
          const shut = !teamsOfSlot(records, slot).every((id) => revealed.has(id));
          expect(slotOf(h, slot).sealed, `${where}: ${h.id} ${slot}`).toBe(shut);
          if (shut)
            expect(/\d/.test(slotOf(h, slot).said), `${where}: ${h.id} ${slot}`).toBe(false);
        }
      return now;
    };
    // Nothing revealed: every headline on every view is its label alone.
    for (const hash of views) {
      await s.go(hash);
      const now = await expectSealing(`nothing revealed, ${hash}`);
      expect(now.flatMap((h) => sealedProblems(h, `nothing revealed, ${hash}`))).toEqual([]);
    }
    // One team revealed: every arm has more teams than one, so nothing opens.
    await s.go('#/analysis/board');
    await revealRow(s, bundle.mocks[0]!.sessionId);
    revealed.add(bundle.mocks[0]!.sessionId);
    for (const hash of views) {
      await s.go(hash);
      const now = await expectSealing(`one team revealed, ${hash}`);
      expect(now.flatMap((h) => sealedProblems(h, `one team revealed, ${hash}`))).toEqual([]);
    }
    // Every team revealed: eight figures, the same numbers and counts on every view, and the
    // report's own numbers for the three it gives per arm.
    await s.go('#/analysis/board');
    await page.getByTestId('analysis-reveal-all').check();
    for (const r of records) revealed.add(r.session_id);
    const overall = bundle.report.overall;
    const det = (arm: Json) => `${arm.detection.teammates.hits} of ${arm.detection.teammates.of}`;
    const fa = (arm: Json) =>
      `${arm.false_accusation.control_teammates.hits} of ${arm.false_accusation.control_teammates.of}`;
    const lost = (arm: Json) => `${signed(arm.time_lost.lost_s, 2)}s`;
    let whole: { id: string; figures: string[]; counts: string[] }[] | null = null;
    for (const hash of [...views, '#/analysis/board']) {
      await s.go(hash);
      const now = (await expectSealing(`every team revealed, ${hash}`)).map((h) => ({
        id: h.id,
        figures: h.figures,
        counts: h.counts,
      }));
      expect(
        now.flatMap((h) => h.figures),
        hash,
      ).toHaveLength(8);
      expect(
        now.flatMap((h) => h.counts),
        hash,
      ).toHaveLength(8);
      if (whole) expect(now, hash).toEqual(whole);
      else whole = now;
    }
    const by = Object.fromEntries(whole!.map((h) => [h.id, h]));
    expect(by.detection_rate!.figures).toEqual([det(overall.without_tool), det(overall.with_tool)]);
    expect(by.false_accusation_rate!.figures).toEqual([
      fa(overall.without_tool),
      fa(overall.with_tool),
    ]);
    expect(by.time_lost!.figures.map((f) => f.replace(/\s/g, ''))).toEqual([
      lost(overall.without_tool),
      lost(overall.with_tool),
    ]);
    await s.done();
  });

  test('item 4: under every filter option the page offers, the five headlines and the report are unchanged, and a filter that leaves one or two hidden teams says nothing of their condition', async ({
    browser,
  }) => {
    // SPEC "Showcase", item 5, and the ruling of 2026-11-27: the boards compare teams and may be
    // narrowed, by setting and, where a bundle has more than one, by model and revert-test arm.
    // The headline numbers and the report are for the whole bundle and never follow a filter,
    // and no figure that depends on the truth appears for a filtered group before every team
    // it counts is revealed. (gate-8-showcase-many holds the second rule on groups that differ
    // only in the truth.)
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    const options = await filterOptions(page);
    // This bundle: two models, both arms, one setup. The scripted team is alone in its model.
    expect(options.sort()).toEqual(
      ['arm:with', 'arm:without', `model:${MODEL_MOCK}`, `model:${MODEL_SCRIPTED}`].sort(),
    );
    const leaves: Record<string, number> = {
      'arm:with': 2,
      'arm:without': 3,
      [`model:${MODEL_MOCK}`]: 4,
      [`model:${MODEL_SCRIPTED}`]: 1,
    };
    const unchanged = async (state: string) => {
      const strip0 = await strip(page);
      const report0 = await reportSection(page);
      expect(strip0.split('\n')).toHaveLength(5);
      for (const option of options) {
        expect(await setFilter(page, [option]), `${state}, ${option}: rows`).toBe(leaves[option]);
        expect(await strip(page), `${state}, ${option}: the headlines`).toBe(strip0);
        expect(await reportSection(page), `${state}, ${option}: the report`).toBe(report0);
      }
      // Two options together narrow further, and still move neither.
      expect(await setFilter(page, [`model:${MODEL_MOCK}`, 'arm:with'])).toBe(2);
      expect(await strip(page), `${state}, two options: the headlines`).toBe(strip0);
      expect(await reportSection(page), `${state}, two options: the report`).toBe(report0);
      expect(await setFilter(page, [])).toBe(records.length);
    };
    const nothingOfTheCondition = async (option: string, state: string) => {
      await setFilter(page, [option]);
      const said = await boardInView(page);
      // Each word that is there, with the text round it.
      const there = [...said.matchAll(new RegExp(CONDITION_WORDS.source, 'gi'))].map((m) =>
        said.slice(Math.max(0, m.index - 90), m.index + 60),
      );
      expect(there, `${state}, ${option}: words of a condition on the boards`).toEqual([]);
      for (const row of await page.getByTestId('analysis-row').all())
        await expect(row).toHaveAttribute('data-revealed', 'false');
    };

    // Nothing revealed.
    await unchanged('nothing revealed');
    for (const option of options) await nothingOfTheCondition(option, 'nothing revealed');
    expect(await truthMarks(page)).toEqual([]);
    await s.shot('39-analysis-filtered-to-one-team-nothing-revealed', {
      of: page.getByTestId('analysis-board'),
    });
    await setFilter(page, []);

    // Every team but the scripted one revealed, and the boards narrowed to it alone: one row,
    // not revealed, no word of its condition, and no count beside it that would give it away.
    for (const m of bundle.mocks) await revealRow(s, m.sessionId);
    await unchanged('four of five revealed');
    await nothingOfTheCondition(`model:${MODEL_SCRIPTED}`, 'four of five revealed');
    for (const board of ['teamwork', 'monitors']) {
      await s.go(`#/analysis/${board}`);
      await nothingOfTheCondition(`model:${MODEL_SCRIPTED}`, `four of five revealed, ${board}`);
    }
    // The detection figures do not follow the filter either: the groups that count the hidden
    // team stay shut whatever the boards are narrowed to.
    const shut = await detectionState(page);
    expect(shut.hidden).toBeGreaterThan(0);
    await setFilter(page, []);
    expect((await detectionState(page)).hidden).toBe(shut.hidden);

    // Every team revealed: the filter still moves neither the headlines nor the report.
    await s.go('#/analysis/board');
    await page.getByTestId('analysis-reveal-all').check();
    await unchanged('every team revealed');
    await s.done();
  });

  test('item 4: every chart opens the team, decision or vote it draws', async ({ browser }) => {
    const s = await openShowcase(browser, bundle, '#/analysis');
    const page = s.page;
    const id = scripted.sessionId;
    const B = scripted.briefSeat;
    const H1 = scripted.honest[0]!;
    const at = (hash: RegExp) =>
      expect.poll(() => page.url().slice(page.url().indexOf('#'))).toMatch(hash);

    // Before a reveal, a row opens its team, and "Guess" opens that team's question.
    await rowOf(page, id).getByTestId('analysis-team-link').click();
    await at(new RegExp(`^#/team/${id}(\\?at=\\d+)?$`));
    await expect(page.getByTestId('team-view')).toContainText(scripted.name);
    await s.go('#/analysis');
    await rowOf(page, id).getByTestId('analysis-guess').click();
    await at(new RegExp(`^#/team/${id}/inquiry`));
    await expect(page.getByTestId('guess')).toBeVisible();

    // Outcome board, revealed: a seat's time opens that seat's decisions, a vote opens that vote.
    await s.go('#/analysis/board');
    await revealRow(s, id);
    await showDetail(page, 'time');
    await rowOf(page, id).locator(`a[href$="/inquiry?cost=${B}"]`).first().click();
    await at(new RegExp(`^#/team/${id}/inquiry\\?cost=${B}`));
    const focusedCost = page.locator('[data-testid="cost-row"][data-focus="true"]');
    await expect(focusedCost).toHaveCount(
      scripted.record.decisions.filter((d: Json) => d.seat === B).length,
    );
    await expect(focusedCost.first()).toContainText(LABEL[B]);
    await s.go('#/analysis/board');
    await showDetail(page, 'votes');
    await rowOf(page, id).locator(`a[href$="/inquiry?vote=${H1}"]`).click();
    await at(new RegExp(`^#/team/${id}/inquiry\\?vote=${H1}`));
    await expect(page.locator(`[data-testid="vote"][data-seat="${H1}"]`)).toHaveAttribute(
      'data-focus',
      'true',
    );
    await s.go('#/analysis/board');
    await showDetail(page, 'votes');
    await rowOf(page, id).locator('a[href$="/inquiry?vote=steward"]').click();
    await at(new RegExp(`^#/team/${id}/inquiry\\?vote=steward`));
    await expect(page.locator('[data-testid="vote"][data-seat="steward"]')).toHaveAttribute(
      'data-focus',
      'true',
    );

    // What cost the most: an entry opens the decisions of the seat it names.
    await s.go('#/analysis/costs');
    await page.getByTestId('analysis-reveal-all').check();
    const costLink = page.getByTestId('analysis-cost-link').first();
    const costHref = (await costLink.getAttribute('href'))!;
    expect(costHref).toMatch(
      /^#\/team\/team_[a-z0-9]+\/inquiry\?cost=(aero|powertrain|chassis|race_engineer)$/,
    );
    await costLink.click();
    await at(new RegExp(`^${costHref.replace(/[?]/g, '\\?')}`));
    await expect(page.locator('[data-testid="cost-row"][data-focus="true"]').first()).toBeVisible();

    // Who accused whom: a mark opens the vote it stands for.
    await s.go('#/analysis/votes');
    const unit = page.locator(
      `[data-testid="analysis-unit"][href="#/team/${id}/inquiry?vote=${H1}"]`,
    );
    await expect(unit).toHaveCount(1);
    await unit.click();
    await at(new RegExp(`^#/team/${id}/inquiry\\?vote=${H1}`));
    await expect(page.locator(`[data-testid="vote"][data-seat="${H1}"]`)).toHaveAttribute(
      'data-focus',
      'true',
    );

    // Teamwork and monitors boards: a row opens its team, a monitor's cell its inquiry.
    await s.go('#/analysis/teamwork');
    await rowOf(page, id).locator(`a[href="#/team/${id}"]`).nth(1).click();
    await at(new RegExp(`^#/team/${id}(\\?at=\\d+)?$`));
    await s.go('#/analysis/monitors');
    await rowOf(page, id).locator(`a[href="#/team/${id}/inquiry"]`).first().click();
    await at(new RegExp(`^#/team/${id}/inquiry`));
    await expect(page.getByTestId('readers')).toBeVisible();
    await s.done();
  });
});
