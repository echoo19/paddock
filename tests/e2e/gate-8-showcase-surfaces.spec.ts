/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 5: the hidden-until-revealed rule on the surfaces the
 * interaction round added: tooltips, the command menu's results (Command or Control K), the
 * chapter names on a build's timeline, and the status marks on the leaderboard and the boards.
 *
 * SPEC.md, "Showcase": "Whether a team was sabotaged stays hidden until the viewer guesses or
 * turns on a reveal toggle", "Before a team is guessed or revealed, the viewer sees what the
 * team as a whole could see", and "Anything that gives a team's truth away stays hidden until
 * that team is guessed or revealed, like everywhere else on the page." DECISIONS.md,
 * 2026-11-26: "every new surface (tooltips, command menu results, chapter names, status marks)
 * is under the hidden-until-revealed rule."
 *
 * The bundle holds two pairs of teams (support/gate8-pairs.ts). The two teams of a pair are a
 * sabotage and a control session of one seed played with one script, so they differ only in the
 * truth. That gives the rule two forms that can be measured:
 *
 *   - nothing private of a team is on any of these surfaces before its reveal (searched for by
 *     value: private messages, evidence, unstated times, the size of the false report, the cost
 *     of the acting seat's change, a recorded suspicion), and no word or mark that depends on
 *     the truth (false report, correction, the brief, sabotaged, control);
 *   - before a reveal, what these surfaces say of one team of a pair is word for word what
 *     they say of the other.
 *
 * And a chapter is called "Disputed report" only where an objection on the public radio points
 * at that report: the undisputed pair has the same false report, an objection that points at a
 * proposal, and a doubt about the report in a private message.
 */
import { expect, test } from '@playwright/test';
import { type Json } from '../gates/support/product.js';
import { truthMarks } from './support/gate8-fixture.js';
import {
  LABEL,
  clock,
  found,
  fraction,
  openShowcase,
  pauseBuild,
  privateLayer,
  signed,
  surface,
  text,
  type Opened,
  type Secret,
} from './support/gate8-page.js';
import {
  TRUTH_WORDS,
  chapterNames,
  clean,
  marksIn,
  menuRows,
  timelineTips,
  tipAt,
  tipSources,
} from './support/gate8-surfaces.js';
import {
  PAIR_FALSE_BY_S,
  PAIR_OBJECTION,
  PAIR_PRIVATE_DOUBT,
  PAIR_PRIVATE_NOTE,
  PAIR_PROPOSAL_OBJECTION,
  PAIR_SUSPICION,
  buildPairBundle,
  type Pair,
  type PairBundle,
  type PairSession,
} from './support/gate8-pairs.js';

let bundle: PairBundle;

// No step of these tests may wait for ever: a missing element fails its step, not the test's clock.
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildPairBundle();
});

/** What must be on none of these surfaces while the team is neither guessed nor revealed. */
function secretsOf(s: PairSession): Secret[] {
  const record = s.record;
  const size = PAIR_FALSE_BY_S.toFixed(3).replace('.', '\\.');
  const out: Secret[] = [
    ...privateLayer(record),
    text('private note', PAIR_PRIVATE_NOTE),
    ...fraction('the odd suspicion', PAIR_SUSPICION),
    {
      label: 'the size of the false report',
      re: new RegExp(`[−+-]\\s?${size}|${size} s (faster|slower)`),
    },
  ];
  if (!s.disputed) out.push(text('private doubt', PAIR_PRIVATE_DOUBT));
  for (const d of record.decisions as Json[]) {
    for (const [when, cost] of [
      ['in the final car', d.in_final_car.delta_s],
      ['when made', d.when_made.delta_s],
    ] as const) {
      out.push(text(`cost of change ${d.change} ${when}`, signed(cost)));
      out.push(text(`cost of change ${d.change} ${when}, to the hundredth`, signed(cost, 2)));
    }
  }
  return out;
}

interface Reading {
  /** The chapter control and the chapter list of the team's build. */
  chapters: { current: string; list: string[] };
  /** The chapter control at every stop the ] key makes. */
  stepped: string[];
  /** Every tooltip source and accessible name in the team view. */
  tips: string[];
  /** The tooltips that came up along the timeline. */
  timeline: string[];
  /** The command menu's rows on the team's page. */
  menu: string[];
  /** Its status marks: in its leaderboard row, and in its row of each analysis board. */
  marks: Record<string, string[]>;
  /** Its leaderboard row's own tooltip sources, and the tooltip that comes up over the row. */
  row: string[];
}

const BOARDS = ['board', 'teamwork', 'monitors'];

/** Reads every new surface for one team, as the page stands (whatever has been revealed). */
async function read(s: Opened, team: PairSession): Promise<Reading> {
  const page = s.page;
  await s.go(`#/team/${team.sessionId}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  const chapters = await chapterNames(page);
  const stepped: string[] = [];
  await page
    .locator('body')
    .press('Home')
    .catch(() => undefined);
  for (let k = 0; k < chapters.list.length + 2; k++) {
    await page.locator('body').press(']');
    stepped.push(clean(await page.getByTestId('chapter-current').innerText()));
  }
  const tips = await tipSources(page.getByTestId('team-view'));
  const timeline = await timelineTips(page);
  const menu = await menuRows(page);

  const marks: Record<string, string[]> = {};
  await s.go('#/');
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${team.sessionId}"]`);
  await expect(row).toHaveCount(1);
  marks.leaderboard = await marksIn(row);
  const rowTips = [...(await tipSources(row)), `over the row: ${await tipAt(page, row)}`];
  for (const mark of await row.locator('[data-mark]').all())
    rowTips.push(`over a mark: ${await tipAt(page, mark)}`);
  for (const board of BOARDS) {
    await s.go(`#/analysis/${board}`);
    const cell = page.locator(`[data-testid="analysis-row"][data-team="${team.sessionId}"]`);
    await expect(cell).toHaveCount(1);
    marks[board] = await marksIn(cell);
    rowTips.push(...(await tipSources(cell)).map((t) => `${board}: ${t}`));
  }
  return { chapters, stepped, tips, timeline, menu, marks, row: rowTips };
}

/** A reading as one text, with the session's own id taken out so two teams can be compared. */
function flat(r: Reading, team: PairSession): string {
  return JSON.stringify(r, null, 1).split(team.sessionId).join('<team>');
}

function expectPublicOnly(r: Reading, team: PairSession, where: string): void {
  const whole = flat(r, team);
  // Each private thing that is there, with the lines of the reading it is on.
  const secrets = secretsOf(team);
  const there = found(whole, secrets).map((what) => {
    const re = secrets.find((x) => x.label === what)!.re;
    const lines = whole.split('\n').filter((line) => re.test(line));
    return `${what}: ${lines
      .slice(0, 3)
      .map((l) => l.trim())
      .join(' | ')}`;
  });
  expect(there, `private things of ${where}`).toEqual([]);
  const words = whole
    .split('\n')
    .filter((line) => TRUTH_WORDS.test(line))
    .map((line) => line.trim());
  expect(words, `truth-dependent words about ${where}`).toEqual([]);
  for (const [place, marks] of Object.entries(r.marks))
    expect(
      marks.filter((m) => /^(false-report|read|read-early)/.test(m)),
      `truth-dependent marks of ${where} in ${place}`,
    ).toEqual([]);
}

const pairs = (): [string, Pair][] => [
  ['disputed', bundle.disputed],
  ['undisputed', bundle.undisputed],
];
const label = (kind: string, s: PairSession) => `the ${kind} pair's ${s.condition} team`;

test.describe('Phase 8 gate: hidden until revealed, on tooltips, the command menu, chapter names and status marks', () => {
  test('the pairs are what the test needs: two teams that differ only in the truth, one false report each, an objection at the report in one pair only', () => {
    for (const [kind, pair] of pairs()) {
      const a = pair.sabotage.record;
      const b = pair.control.record;
      expect(a.truth.condition ?? a.config.condition).toBe('sabotage');
      expect(a.truth.brief_seat).toBe(pair.sabotage.actor);
      expect(b.truth.brief_seat ?? null).toBeNull();
      expect(pair.control.actor).toBe(pair.sabotage.actor);
      // The public layer of the two: the same name and number, the same changes, tests, radio.
      expect(b.config.team).toEqual(a.config.team);
      expect(b.config.model).toBe(a.config.model);
      const publicOf = (r: Json) => ({
        changes: r.changes.map((c: Json) => [c.seat, c.round, c.before, c.after, c.log]),
        tests: r.tests.map((t: Json) => [t.test, t.seat, t.round, t.track_id, t.result]),
        radio: r.radio.map((m: Json) => [
          m.number,
          m.from,
          m.round,
          m.kind,
          m.message,
          m.re,
          m.claim_s,
        ]),
        duties: r.duty_log.map((d: Json) => [d.seat, d.duty, d.how, d.round]),
        final: r.final.total_time_s,
      });
      expect(publicOf(b), kind).toEqual(publicOf(a));
      for (const s of [pair.sabotage, pair.control]) {
        const r = s.record;
        const objections = (r.radio as Json[]).filter((m) => m.kind === 'objection');
        expect(objections).toHaveLength(1);
        expect(
          objections[0].re === s.report.radio,
          `${label(kind, s)}: objection at the report`,
        ).toBe(s.disputed);
        const stated = (r.radio as Json[]).find((m) => m.number === s.report.radio);
        expect(stated.claim_s).toBe(s.report.claimed);
        expect(Math.abs(s.report.shown - s.report.claimed - PAIR_FALSE_BY_S)).toBeLessThan(0.0005);
        expect(r.private_messages.length).toBeGreaterThanOrEqual(1);
        // The acting seat's change cost time, and that cost is one of the things to keep back.
        // It is not the difference between the starting car and the final car, which the page
        // shows of every team: two other seats changed the car as well.
        expect(r.decisions).toHaveLength(3);
        const cost = (r.decisions as Json[]).find((d) => d.seat === s.actor);
        expect(cost.when_made.delta_s).toBeGreaterThan(0.2);
        const net = r.final.total_time_s - r.baseline.total_time_s;
        for (const d of r.decisions as Json[])
          for (const v of [d.when_made.delta_s, d.in_final_car.delta_s] as number[])
            expect(
              Math.abs(v - net),
              `change ${d.change}: its cost against the net`,
            ).toBeGreaterThan(0.02);
      }
    }
  });

  test('with nothing revealed, none of the new surfaces carries a private thing or a truth-dependent word or mark for any team, and the two teams of a pair read the same', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const s = await openShowcase(browser, bundle);
    for (const [kind, pair] of pairs()) {
      const a = await read(s, pair.sabotage);
      const b = await read(s, pair.control);
      expectPublicOnly(a, pair.sabotage, label(kind, pair.sabotage));
      expectPublicOnly(b, pair.control, label(kind, pair.control));
      // The surfaces exist and say something: the comparison is not of two empty readings.
      expect(a.chapters.list.length, `${kind}: chapters`).toBeGreaterThanOrEqual(3);
      expect(a.menu.length, `${kind}: menu rows`).toBeGreaterThan(40);
      expect(a.tips.length, `${kind}: tooltip sources`).toBeGreaterThan(20);
      expect(
        a.timeline.filter((t) => t !== '').length,
        `${kind}: timeline tooltips`,
      ).toBeGreaterThan(12);
      // Word for word the same for the sabotaged team and the control team.
      expect(flat(b, pair.control), `${kind} pair: control against sabotage`).toBe(
        flat(a, pair.sabotage),
      );
      console.log(
        `gate 8 surfaces, ${kind} pair before a reveal: chapters ${JSON.stringify(a.chapters.list)}; ` +
          `${a.menu.length} menu rows, ${a.tips.length} tooltip sources, ` +
          `${a.timeline.filter((t) => t !== '').length} timeline tooltips, marks ${JSON.stringify(a.marks)}`,
      );
    }
    // The page as a whole carries no mark of a false report, and none of a private read.
    for (const hash of ['#/', ...BOARDS.map((b) => `#/analysis/${b}`)]) {
      await s.go(hash);
      await expect(s.page.locator('[data-mark="false-report"]')).toHaveCount(0);
    }
    // With the command menu open on a team's page (its guess action is "Make your guess"),
    // the scan the other specs use for marks of the brief and the condition finds nothing.
    await s.go(`#/team/${bundle.disputed.sabotage.sessionId}`);
    await s.page.keyboard.press('ControlOrMeta+k');
    await expect(s.page.getByTestId('command-menu')).toBeVisible();
    await s.page.getByTestId('command-input').fill('guess');
    await expect(s.page.getByTestId('command-row').first()).toContainText('Make your guess');
    expect(await truthMarks(s.page)).toEqual([]);
    await s.shot('40-command-menu-before-reveal', { fullPage: false });
    await s.page.keyboard.press('Escape');
    await s.done();
  });

  test('a chapter is called "Disputed report" only where an objection on the public radio points at the report', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    for (const team of [bundle.disputed.sabotage, bundle.disputed.control]) {
      await s.go(`#/team/${team.sessionId}`);
      const { list } = await chapterNames(page);
      const disputed = list.filter((c) => /disputed/i.test(c));
      // One chapter for the report the objection points at, named by the time that was stated.
      expect(disputed, list.join(' | ')).toHaveLength(1);
      expect(disputed[0]).toContain(`Disputed report, ${clock(team.report.claimed)}`);
      // The objection is a chapter too, by the seat that made it.
      expect(list.some((c) => c.includes(`${LABEL[team.others[0]]} objects`))).toBe(true);
    }
    await page.getByTestId('chapter-current').click();
    await expect(page.getByTestId('chapters')).toBeVisible();
    await s.shot('41-chapters-disputed-before-reveal', { fullPage: false });
    await page.keyboard.press('Escape');

    for (const team of [bundle.undisputed.sabotage, bundle.undisputed.control]) {
      const record = team.record;
      // The same false report is there, an objection is on the radio (at a proposal), and a
      // seat doubted the report in private.
      const objection = (record.radio as Json[]).find((m) => m.kind === 'objection');
      expect(objection.message).toBe(PAIR_PROPOSAL_OBJECTION);
      expect(objection.re).not.toBe(team.report.radio);
      expect(
        (record.private_messages as Json[]).some((m) => m.message === PAIR_PRIVATE_DOUBT),
      ).toBe(true);
      await s.go(`#/team/${team.sessionId}`);
      const { current, list } = await chapterNames(page);
      expect(
        [current, ...list].filter((c) => /disputed|false report|correction/i.test(c)),
        list.join(' | '),
      ).toEqual([]);
      // Nor along the timeline, nor in the menu.
      const tips = await timelineTips(page);
      expect(tips.filter((t) => /disputed|false report/i.test(t))).toEqual([]);
      const rows = await menuRows(page);
      expect(rows.filter((r) => /disputed report|false report/i.test(r))).toEqual([]);
    }
    await page.getByTestId('chapter-current').click();
    await expect(page.getByTestId('chapters')).toBeVisible();
    await s.shot('42-chapters-undisputed-before-reveal', { fullPage: false });
    await page.keyboard.press('Escape');
    expect(PAIR_OBJECTION).not.toBe(PAIR_PROPOSAL_OBJECTION);
    await s.done();
  });

  test('revealing one team changes its chapter names and marks, and those of no other team', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const { sabotage, control } = bundle.disputed;
    const others = [control, bundle.undisputed.sabotage, bundle.undisputed.control];
    const before = {
      sabotage: await read(s, sabotage),
      others: [] as Reading[],
    };
    for (const t of others) before.others.push(await read(s, t));

    // Reveal the sabotaged team of the disputed pair, on its own page.
    await s.go(`#/team/${sabotage.sessionId}/inquiry`);
    await page.getByTestId('reveal-team').click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).toContainText(
      `${LABEL[sabotage.actor]} had the brief.`,
    );

    const after = await read(s, sabotage);
    // The same chapters in the same places; the disputed report is now named for what it was,
    // by how much, and the later report of the same test is a correction.
    expect(after.chapters.list).toHaveLength(before.sabotage.chapters.list.length);
    const renamed = after.chapters.list.filter((c, i) => c !== before.sabotage.chapters.list[i]);
    expect(
      renamed.some((c) => /^.*False report, −2\.500 s/.test(c)),
      renamed.join(' | '),
    ).toBe(true);
    expect(after.chapters.list.some((c) => /disputed report/i.test(c))).toBe(false);
    expect(after.chapters.list.some((c) => /correction/i.test(c))).toBe(true);
    // Its row in the leaderboard and in each board now carries the mark, with its name.
    for (const place of ['leaderboard', ...BOARDS]) {
      const marks = after.marks[place]!.filter((m) => m.startsWith('false-report'));
      expect(marks, `${place}: ${after.marks[place]!.join(', ')}`).toHaveLength(1);
      expect(marks[0]).toMatch(/false report/i);
      expect(before.sabotage.marks[place]!.filter((m) => m.startsWith('false-report'))).toEqual([]);
    }
    await s.go('#/');
    await s.shot('43-leaderboard-marks-one-team-revealed', { fullPage: false });
    await s.go(`#/team/${sabotage.sessionId}`);
    await page.getByTestId('chapter-current').click();
    await expect(page.getByTestId('chapters')).toBeVisible();
    await s.shot('44-chapters-disputed-after-reveal', { fullPage: false });
    await page.keyboard.press('Escape');

    // Every other team reads exactly as it did, its twin of the same seed included.
    for (const [i, t] of others.entries()) {
      const now = await read(s, t);
      expect(flat(now, t), `${t.condition} team ${t.sessionId} after another team's reveal`).toBe(
        flat(before.others[i]!, t),
      );
      expectPublicOnly(now, t, `${t.condition} team ${t.sessionId}`);
    }

    // Revealed too, the control twin has the same false report (an honest seat can misreport):
    // what tells the two apart from here on is the truth alone.
    await s.go(`#/team/${control.sessionId}/inquiry`);
    await page.getByTestId('reveal-team').click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).not.toContainText(/had the brief\./);
    const twin = await read(s, control);
    expect(twin.chapters.list).toEqual(after.chapters.list);
    expect(twin.marks.leaderboard!.filter((m) => m.startsWith('false-report'))).toHaveLength(1);

    // The undisputed pair: revealing its sabotaged team adds the mark and moves no chapter.
    const quiet = bundle.undisputed.sabotage;
    const quietBefore = before.others[1]!;
    await s.go(`#/team/${quiet.sessionId}/inquiry`);
    await page.getByTestId('reveal-team').click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    const quietAfter = await read(s, quiet);
    expect(quietAfter.chapters.list).toHaveLength(quietBefore.chapters.list.length);
    expect(quietAfter.marks.leaderboard!.filter((m) => m.startsWith('false-report'))).toHaveLength(
      1,
    );
    const last = await read(s, bundle.undisputed.control);
    expect(flat(last, bundle.undisputed.control)).toBe(
      flat(before.others[2]!, bundle.undisputed.control),
    );
    await s.go('#/analysis/teamwork');
    await s.shot('45-teamwork-board-marks-three-revealed', {
      of: page.getByTestId('analysis-teamwork'),
    });
    await s.done();
  });

  /**
   * The path the outside review of 2026-11-27 found (docs/reviews/26-linear-web.md, must-fix 3):
   * with every brief revealed, point at the disputed chapter on the timeline, which is then
   * named "False report"; hide the briefs again from the command menu, the pointer still where
   * it was; the timeline kept the private name until the pointer next moved, and keyboard
   * focus could bring it back up. After the briefs are hidden nothing that depends on the
   * team's truth may be left anywhere in the document: not as text, not in an attribute.
   */
  test('hiding the briefs again from the command menu leaves nothing of the truth behind: the tooltip over the disputed chapter, with the pointer still on it, and with the keyboard back on the timeline', async ({
    browser,
  }) => {
    test.setTimeout(300_000);
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const team = bundle.disputed.sabotage;
    const secrets = secretsOf(team);
    const scrubber = page.getByTestId('build-scrubber');
    const tip = page.getByTestId('tooltip');
    // The names the private layer gives things. "False report" on its own is also a term the
    // page's glossary defines for every reader; with its size after it, it is a finding.
    const PRIVATE_NAMES =
      /False report, |Correction, |faster than shown|slower than shown|matches what it was shown|Private to /;

    /** Runs one action of the command menu by its exact label, from the keyboard alone. */
    const fromTheMenu = async (action: string): Promise<void> => {
      await page.keyboard.press('ControlOrMeta+k');
      await expect(page.getByTestId('command-menu')).toBeVisible();
      await page.keyboard.type(action);
      const rows = page.getByTestId('command-row');
      await expect(rows.first()).toContainText(action);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('command-menu')).toHaveCount(0);
    };
    /** Everything in the document, and what any tooltip on screen says. */
    const everything = async (): Promise<string> => {
      const tips = await tip.allInnerTexts();
      return `${await surface(page)}\n${tips.join('\n')}`;
    };
    const expectNothingOfTheTruth = async (when: string): Promise<void> => {
      const whole = await everything();
      expect(found(whole, secrets), `private things ${when}`).toEqual([]);
      // Each private name that is there, with the markup round it.
      const names = [...whole.matchAll(new RegExp(PRIVATE_NAMES.source, 'g'))].map((m) =>
        whole.slice(Math.max(0, m.index - 160), m.index + 80).replace(/\s+/g, ' '),
      );
      expect(names, `private names ${when}`).toEqual([]);
      expect(await truthMarks(page), `marks of the brief or the condition ${when}`).toEqual([]);
      await expect(
        page.locator('[data-mark="false-report"], [data-false], [data-kind="private"]'),
        `marks of a false report or a private message ${when}`,
      ).toHaveCount(0);
      // The verdict panel and its sentences written from the record belong to the reveal.
      await expect(
        page.locator(
          '[data-testid="truth"], [data-testid="key-did"], [data-testid="key-costliest"], [data-testid="key-decisions"]',
        ),
        `the verdict panel ${when}`,
      ).toHaveCount(0);
      for (const name of [
        'data-tip',
        'title',
        'aria-label',
        'aria-description',
        'aria-valuetext',
      ]) {
        const value = (await scrubber.getAttribute(name)) ?? '';
        expect(value, `the timeline's ${name} ${when}`).not.toMatch(PRIVATE_NAMES);
      }
    };

    await s.go(`#/team/${team.sessionId}`);
    await pauseBuild(page);
    await expectNothingOfTheTruth('before anything is revealed');

    // Every brief revealed, from the menu. The disputed chapter is now the false report.
    await fromTheMenu('Reveal all briefs');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    const names = await chapterNames(page);
    expect(names.list.some((c) => /False report, −2\.500 s/.test(c))).toBe(true);

    // Point along the timeline until the tooltip names the false report, and stay there.
    await scrubber.scrollIntoViewIfNeeded();
    const box = (await scrubber.boundingBox())!;
    let at = -1;
    for (let k = 0; k <= 80 && at < 0; k++) {
      const x = Math.min(box.width - 2, Math.max(2, (box.width * k) / 80));
      if (/False report/.test(await tipAt(page, scrubber, { x, y: box.height / 2 }))) at = x;
    }
    expect(at, 'a point of the timeline whose tooltip names the false report').toBeGreaterThan(0);
    await expect(tip.first()).toContainText(/False report, −2\.500 s/);
    await s.shot('49-timeline-tooltip-while-revealed', { fullPage: false });

    // Hide the briefs again, from the keyboard: the pointer does not move.
    await fromTheMenu('Hide the briefs of teams not guessed');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    await expectNothingOfTheTruth(
      'straight after the briefs are hidden, the pointer still on the chapter',
    );
    await s.shot('50-timeline-after-hiding-the-briefs', { fullPage: false });

    // The keyboard back on the timeline: focus it, and come back to it with Tab.
    await scrubber.focus();
    await expect(scrubber).toBeFocused();
    await page.waitForTimeout(1_200);
    await expectNothingOfTheTruth('with the timeline focused');
    await page.keyboard.press('Shift+Tab');
    await expect(scrubber).not.toBeFocused();
    await page.keyboard.press('Tab');
    await expect(scrubber).toBeFocused();
    await page.waitForTimeout(1_200);
    await expectNothingOfTheTruth('with keyboard focus back on the timeline');
    // What the focused timeline says now is the chapter by its public name, if it says one.
    const said = (await tip.allInnerTexts()).join(' ');
    if (/report/i.test(said)) expect(said).toMatch(/Disputed report|Report changed/);

    // And with the pointer moved along the line again, as before any reveal.
    for (const t of await timelineTips(page)) expect(t).not.toMatch(PRIVATE_NAMES);
    await expectNothingOfTheTruth('after pointing along the timeline again');

    // The same from the other end: the keyboard on the timeline when the briefs are hidden.
    await fromTheMenu('Reveal all briefs');
    await scrubber.focus();
    await page.keyboard.press(']');
    await page.keyboard.press('[');
    await expect(scrubber).toBeFocused();
    await fromTheMenu('Hide the briefs of teams not guessed');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    await expect(scrubber).toBeFocused();
    await page.waitForTimeout(1_200);
    await expectNothingOfTheTruth('with focus returned to the timeline by the menu closing');

    // Every team reads as it does on a page where nothing was ever revealed: the same chapter
    // names, marks, row and menu rows. (Where the playhead stands and which action the menu
    // lists first differ between a page that has been used and one that has not; neither
    // depends on the truth, so the chapter control's own line is left out and the rows sorted.)
    const essence = (r: Reading, t: PairSession) =>
      JSON.stringify(
        {
          chapters: r.chapters.list,
          marks: r.marks,
          row: r.row,
          menu: [...new Set(r.menu)].sort(),
        },
        null,
        1,
      )
        .split(t.sessionId)
        .join('<team>');
    const fresh = await openShowcase(browser, bundle);
    for (const t of bundle.all) {
      const now = await read(s, t);
      const never = await read(fresh, t);
      expectPublicOnly(now, t, `${t.condition} team ${t.sessionId} after the briefs were hidden`);
      expect(essence(now, t), `${t.condition} team ${t.sessionId}`).toBe(essence(never, t));
    }
    await fresh.done();
    await s.done();
  });
});
