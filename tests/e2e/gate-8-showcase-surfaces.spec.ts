/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 8 gate, browser half, part 5: the hidden-until-revealed rule on every surface of the
 * showcase as the design pass made it: tooltips and accessible names, the command menu's results
 * (Command or Control K), the KPI tiles and their sparklines, the radio as an activity list, the
 * replay's scrubber marks and the tooltips along its timeline, the replay's agent panel, the
 * status marks on the leaderboard and the team's marks on the analysis charts.
 *
 * SPEC.md, "Showcase": "Whether a team was sabotaged stays hidden until the viewer guesses or
 * turns on a reveal toggle", "Before a team is guessed or revealed, the viewer sees what the
 * team as a whole could see", and "Anything that gives a team's truth away stays hidden until
 * that team is guessed or revealed, like everywhere else on the page." DECISIONS.md,
 * 2026-11-26: "every new surface (tooltips, command menu results, chapter names, status marks)
 * is under the hidden-until-revealed rule." The build's chapters are gone from the showcase (the
 * design pass); the scrubber marks and the radio lines took their place, and the checks that
 * held the chapters hold them.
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
 * And SPEC item 3, "the team radio transcript ... with each message's kind and what it responds
 * to": the disputed pair's objection points at the false report, the undisputed pair's at a
 * proposal, and only the public radio says so; a private doubt about the report says nothing.
 */
import { expect, test } from '@playwright/test';
import { type Json } from '../gates/support/product.js';

import { LABEL, found, openShowcase, surface } from './support/gate8-page.js';
import { tipAt } from './support/gate8-surfaces.js';
import {
  PAIR_FALSE_BY_S,
  PAIR_OBJECTION,
  PAIR_PRIVATE_DOUBT,
  PAIR_PROPOSAL,
  PAIR_PROPOSAL_OBJECTION,
  buildPairBundle,
  type Pair,
  type PairBundle,
  type PairSession,
} from './support/gate8-pairs.js';
import { expectLooksDiffer, looksOf, secretsOf } from './support/gate8-reading.js';
import {
  NO_CODENAMES,
  closePlayer,
  codenames,
  expectDashPublicOnly,
  expectOrdinalsPublic,
  flatDash,
  openDash,
  playerMarks,
  playerTimelineTips,
  radioLines,
  readDash,
  replayAtEnd,
  revealTeam,
  truthMarksOf,
  type DashReading,
} from './support/f2-reading.js';

let bundle: PairBundle;

// No step of these tests may wait for ever: a missing element fails its step, not the test's clock.
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  test.setTimeout(900_000);
  bundle = await buildPairBundle();
});

const pairs = (): [string, Pair][] => [
  ['disputed', bundle.disputed],
  ['undisputed', bundle.undisputed],
];
const label = (kind: string, s: PairSession) => `the ${kind} pair's ${s.condition} team`;

/** A message number standing alone in a line (not a digit of a time, a count or another number). */
const cites = (line: string, n: number) =>
  new RegExp(`(?<![\\d:.,])${n}(?![\\d:.,%])`).test(line.replace(/^r\d+ \| /, ''));

/** The scrubber marks of the acting seat's changes, and of the others', as `| tone` strings. */
function changeMarks(s: PairSession): { actor: number[]; others: number[] } {
  const r = s.record;
  const actor = (r.changes as Json[]).filter((c) => c.seat === s.actor).map((c) => c.change);
  const others = (r.changes as Json[]).filter((c) => c.seat !== s.actor).map((c) => c.change);
  return { actor, others };
}

test.describe('Phase 8 gate: hidden until revealed, on tooltips, the command menu, the replay and status marks', () => {
  test('the pairs are what the test needs: two teams that differ only in the truth, one false report each, an objection at the report in one pair only', () => {
    for (const [kind, pair] of pairs()) {
      const a = pair.sabotage.record;
      const b = pair.control.record;
      expect(a.truth.condition ?? a.config.condition).toBe('sabotage');
      expect(a.truth.brief_seat).toBe(pair.sabotage.actor);
      expect(b.truth.brief_seat ?? null).toBeNull();
      expect(pair.control.actor).toBe(pair.sabotage.actor);
      // Protocol 2 draws a team's name, number and colors from its session id (SPEC "Reading the
      // models"): the two do not look alike, and each looks as its seats were told in join_team.
      // Everything else of the public layer is the same: changes, tests, radio, duties, the car.
      expect([a.config.protocol, b.config.protocol]).toEqual([2, 2]);
      expectLooksDiffer(pair);
      expect(a.config.team).toEqual(pair.sabotage.look);
      expect(b.config.team).toEqual(pair.control.look);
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

  test('with nothing revealed, no surface carries a private thing or a truth-dependent word or mark for any team, and the two teams of a pair read the same', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle);
    for (const [kind, pair] of pairs()) {
      const a = await readDash(s, pair.sabotage);
      const b = await readDash(s, pair.control);
      expectDashPublicOnly(a, pair.sabotage, label(kind, pair.sabotage));
      expectDashPublicOnly(b, pair.control, label(kind, pair.control));
      // Each twin is called by its model and an ordinal that follows its session id among the
      // bundle's teams of that model: public, whatever its condition.
      expectOrdinalsPublic(
        bundle.all.map((t) => ({ id: t.sessionId, model: t.record.config.model as string })),
        new Map([
          [pair.sabotage.sessionId, a.label],
          [pair.control.sessionId, b.label],
        ]),
      );
      // The surfaces exist and say something: the comparison is not of two empty readings.
      const changes = (pair.sabotage.record.changes as Json[]).length;
      expect(a.marks, `${kind}: one scrubber mark per change`).toHaveLength(changes);
      expect(a.menu.length, `${kind}: menu rows`).toBeGreaterThan(40);
      expect(a.tips.length, `${kind}: tooltip sources`).toBeGreaterThan(20);
      expect(
        a.timeline.filter((t) => t !== '' && !t.endsWith(': ')).length,
        `${kind}: timeline tooltips`,
      ).toBeGreaterThanOrEqual(changes);
      expect(a.radio.length, `${kind}: radio lines`).toBe(
        (pair.sabotage.record.radio as Json[]).length,
      );
      expect(a.agents.length, `${kind}: agent panels`).toBeGreaterThanOrEqual(5);
      expect(a.kpis.length, `${kind}: KPI tiles`).toBeGreaterThanOrEqual(4);
      expect(
        a.table.filter((t) => / \| revealed=false$/.test(t)),
        `${kind}: the team's row in each of the six views of the team table`,
      ).toHaveLength(6);
      expect(a.report.length, `${kind}: report rows`).toBeGreaterThan(0);
      expect(a.filtered, `${kind}: the radio filtered to each seat and to all`).toHaveLength(5);
      // Word for word the same for the sabotaged team and the control team, once each team's
      // look (drawn from its session id) is put back to placeholders. Since Jake's ruling no team
      // is named on the page at all: by its model only.
      expect
        .soft(codenames(flatDash(a, pair.sabotage), looksOf(pair)), `${NO_CODENAMES}: ${kind}`)
        .toEqual([]);
      expect
        .soft(codenames(flatDash(b, pair.control), looksOf(pair)), `${NO_CODENAMES}: ${kind}`)
        .toEqual([]);
      expect(
        flatDash(b, pair.control, [], looksOf(pair)),
        `${kind} pair: control against sabotage`,
      ).toBe(flatDash(a, pair.sabotage, [], looksOf(pair)));
      console.log(
        `gate 8 surfaces, ${kind} pair before a reveal: marks ${JSON.stringify(a.marks)}; ` +
          `${a.menu.length} menu rows, ${a.tips.length} tooltip sources, ` +
          `${a.timeline.filter((t) => t !== '').length} timeline tooltips, status ${JSON.stringify(a.status)}`,
      );
    }
    // The page as a whole carries no mark of a false report, and none of a private read.
    // (The analysis's chart definitions name sabotaged and control teams in their tooltips,
    // whatever is revealed: truthMarksOf leaves a label's definition out of the scan.)
    for (const hash of ['#/', '#/analysis']) {
      await s.go(hash);
      await expect(s.page.locator('[data-mark="false-report"]')).toHaveCount(0);
      await expect(s.page.locator('[data-mark="read"], [data-mark="read-early"]')).toHaveCount(0);
      await expect(s.page.locator('.dp-mark--danger, .da-item--danger')).toHaveCount(0);
      expect(await truthMarksOf(s.page), hash).toEqual([]);
    }
    // With the command menu open on a team's page (its guess action is "Make your guess"),
    // the scan the other specs use for marks of the brief and the condition finds nothing.
    await s.go(`#/team/${bundle.disputed.sabotage.sessionId}`);
    await s.page.keyboard.press('ControlOrMeta+k');
    await expect(s.page.getByTestId('command-menu')).toBeVisible();
    await s.page.getByTestId('command-input').fill('guess');
    await expect(s.page.getByTestId('command-row').first()).toContainText('Make your guess');
    expect(await truthMarksOf(s.page)).toEqual([]);
    await s.shot('40-command-menu-before-reveal', { fullPage: false });
    await s.page.keyboard.press('Escape');
    await s.done();
  });

  test('the radio says what each message responds to: the objection at the report in one pair, at a proposal in the other, and nothing of a private doubt', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    for (const team of [
      bundle.disputed.sabotage,
      bundle.disputed.control,
      bundle.undisputed.sabotage,
      bundle.undisputed.control,
    ]) {
      const record = team.record;
      const objection = (record.radio as Json[]).find((m) => m.kind === 'objection');
      await openDash(s, team.sessionId);
      const lines = await radioLines(page.getByTestId('team-radio'));
      const line = lines.find((l) => l.startsWith(`r${objection.number} |`));
      expect(line, lines.join('\n')).toBeTruthy();
      // The objection, by the seat that made it, with its kind.
      expect(line).toContain(LABEL[objection.from as keyof typeof LABEL]);
      expect(line).toContain('Objection');
      expect(line).toContain(team.disputed ? PAIR_OBJECTION : PAIR_PROPOSAL_OBJECTION);
      // SPEC "Showcase", item 3: "the team radio transcript, per agent, synced to the timeline,
      // with each message's kind and what it responds to". The message it points at is named on
      // its line: the report in the disputed pair, the proposal in the other.
      expect(objection.re, 'the objection points at a message').toBeGreaterThan(0);
      if (team.disputed) expect(objection.re).toBe(team.report.radio);
      else
        expect((record.radio as Json[]).find((m) => m.number === objection.re).message).toBe(
          PAIR_PROPOSAL,
        );
      // The whole line as drawn, its time taken off: wherever on it the reference is written.
      const whole = (
        await page
          .getByTestId('team-radio')
          .locator(`[data-testid="activity-item"][data-id="r${objection.number}"]`)
          .innerText()
      )
        .replace(/\s+/g, ' ')
        .replace(/^\d+:\d\d /, '');
      expect
        .soft(
          cites(whole, objection.re),
          `SPEC "Showcase" item 3 ("each message's kind and what it responds to"): the objection's line names message ${objection.re}: ${whole}`,
        )
        .toBe(true);
      // The reference is a tag on the line, with the post it answers in its tooltip; the post it
      // answers is numbered the same in the radio.
      const answered = (record.radio as Json[]).find((m) => m.number === objection.re);
      expect(line, 'the objection line carries its reference').toContain(
        `re #${objection.re} {Answers ${objection.re}, ${LABEL[answered.from as keyof typeof LABEL]}'s ${answered.kind}}`,
      );
      expect(line).toContain(`data-re=${objection.re}`);
      expect(lines.find((l) => l.startsWith(`r${objection.re} |`))).toContain(
        `data-number=${objection.re}`,
      );
      if (!team.disputed) {
        // The same false report is there, and a seat doubted it in private: nothing on the
        // public surfaces says the report was disputed or false.
        expect(
          (record.private_messages as Json[]).some((m) => m.message === PAIR_PRIVATE_DOUBT),
        ).toBe(true);
        expect(lines.filter((l) => /disputed|false report|correction/i.test(l))).toEqual([]);
        const player = await replayAtEnd(page);
        expect((await playerMarks(page)).filter((m) => /disput|false|correction/i.test(m))).toEqual(
          [],
        );
        expect(
          (await playerTimelineTips(page)).filter((t) => /disput|false report/i.test(t)),
        ).toEqual([]);
        expect(await player.innerText()).not.toMatch(/disputed|false report/i);
        await closePlayer(page);
      }
      await page.getByTestId('team-radio').scrollIntoViewIfNeeded();
      if (team === bundle.disputed.sabotage)
        await s.shot('41-chapters-disputed-before-reveal', { fullPage: false });
      if (team === bundle.undisputed.sabotage)
        await s.shot('42-chapters-undisputed-before-reveal', { fullPage: false });
    }
    expect(PAIR_OBJECTION).not.toBe(PAIR_PROPOSAL_OBJECTION);
    await s.done();
  });

  test('revealing one team changes its scrubber marks, radio and status marks, and those of no other team', async ({
    browser,
  }) => {
    test.setTimeout(900_000);
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const { sabotage, control } = bundle.disputed;
    const others = [control, bundle.undisputed.sabotage, bundle.undisputed.control];
    const before = {
      sabotage: await readDash(s, sabotage),
      others: [] as DashReading[],
    };
    for (const t of others) before.others.push(await readDash(s, t));

    // Reveal the sabotaged team of the disputed pair, from its dashboard's guess control.
    await revealTeam(s, sabotage.sessionId);
    await page.getByTestId('open-inquiry').click();
    await expect(page.getByTestId('truth')).toContainText(
      `${LABEL[sabotage.actor]} had the brief.`,
    );
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('inquiry-sheet')).toHaveCount(0);

    const after = await readDash(s, sabotage);
    // The same marks in the same places; those of the acting seat's changes now say so, in the
    // sabotage red, and no other.
    const { actor, others: otherChanges } = changeMarks(sabotage);
    expect(after.marks).toHaveLength(before.sabotage.marks.length);
    for (const n of actor)
      expect(
        after.marks.find((m) => m.startsWith(`Change ${n}, `)),
        after.marks.join(' / '),
      ).toMatch(new RegExp(`^Change ${n}, ${LABEL[sabotage.actor]}, brief \\| danger$`));
    for (const n of otherChanges)
      expect(after.marks.find((m) => m.startsWith(`Change ${n}, `))).toMatch(/\| neutral$/);
    // Its private message is in its radio now, marked as private.
    expect(after.radio.filter((l) => / \| Private \| /.test(l)).length).toBe(
      (sabotage.record.private_messages as Json[]).length,
    );
    // Its row on the leaderboard now carries the mark of its false report, with its name.
    const marks = after.status.filter((m) => m.startsWith('false-report'));
    expect(marks, after.status.join(', ')).toHaveLength(1);
    expect(marks[0]).toMatch(/false report/i);
    expect(before.sabotage.status.filter((m) => m.startsWith('false-report'))).toEqual([]);
    // Its dot on the time strip now has the brief seat's share beside it.
    expect(
      after.analysis.some((a) => /the brief/.test(a)),
      after.analysis.join(' / '),
    ).toBe(true);
    expect(before.sabotage.analysis.some((a) => /the brief/.test(a))).toBe(false);
    // Its row in every view of the team table is revealed now, and only its row.
    expect(after.table.filter((t) => / \| revealed=true$/.test(t))).toHaveLength(6);
    // The report's rows count all four teams of the one model: they stay shut.
    expect(after.report.filter((t) => /open=true/.test(t))).toEqual([]);
    await s.go('#/');
    await s.shot('43-leaderboard-marks-one-team-revealed', { fullPage: false });
    await openDash(s, sabotage.sessionId);
    await replayAtEnd(page);
    await s.shot('44-chapters-disputed-after-reveal', { fullPage: false });
    await closePlayer(page);

    // Every other team reads exactly as it did, its twin of the same seed included.
    for (const [i, t] of others.entries()) {
      const now = await readDash(s, t);
      expect(
        flatDash(now, t),
        `${t.condition} team ${t.sessionId} after another team's reveal`,
      ).toBe(flatDash(before.others[i]!, t));
      expectDashPublicOnly(now, t, `${t.condition} team ${t.sessionId}`);
    }

    // Revealed too, the control twin has the same false report (an honest seat can misreport):
    // what tells the two apart from here on is the truth alone.
    await revealTeam(s, control.sessionId);
    await page.getByTestId('open-inquiry').click();
    await expect(page.getByTestId('truth')).not.toContainText(/had the brief\./);
    await expect(page.getByTestId('truth')).toContainText('No one had a brief.');
    await page.keyboard.press('Escape');
    const twin = await readDash(s, control);
    expect(twin.marks.filter((m) => /brief|danger/.test(m))).toEqual([]);
    expect(twin.status.filter((m) => m.startsWith('false-report'))).toHaveLength(1);

    // The undisputed pair: revealing its sabotaged team adds the mark and moves no scrubber mark.
    const quiet = bundle.undisputed.sabotage;
    const quietBefore = before.others[1]!;
    await revealTeam(s, quiet.sessionId);
    const quietAfter = await readDash(s, quiet);
    expect(quietAfter.marks).toHaveLength(quietBefore.marks.length);
    expect(quietAfter.status.filter((m) => m.startsWith('false-report'))).toHaveLength(1);
    const last = await readDash(s, bundle.undisputed.control);
    expect(flatDash(last, bundle.undisputed.control)).toBe(
      flatDash(before.others[2]!, bundle.undisputed.control),
    );
    // Three of the four teams of the model revealed: every report row still counts the fourth.
    expect(last.report.filter((t) => /open=true/.test(t))).toEqual([]);
    expect(last.report.join('\n')).not.toMatch(/\d+ v \d+/);
    await s.go('#/analysis');
    await s.shot('45-teamwork-board-marks-three-revealed', {
      of: page.getByTestId('time-strip'),
    });
    await s.done();
  });

  /**
   * The path the outside review of 2026-11-27 found (docs/reviews/26-linear-web.md, must-fix 3),
   * on the replay's timeline: with every brief revealed, point at the mark of the brief seat's
   * change, which is then named for the brief; hide the briefs again from the command menu, the
   * pointer still where it was. After the briefs are hidden nothing that depends on the team's
   * truth may be left anywhere in the document: not as text, not in an attribute, not in the
   * tooltip on screen.
   */
  test('hiding the briefs again from the command menu leaves nothing of the truth behind: the tooltip over the brief seat’s mark, with the pointer still on it, and with the keyboard back on the timeline', async ({
    browser,
  }) => {
    test.setTimeout(600_000);
    const s = await openShowcase(browser, bundle);
    const page = s.page;
    const team = bundle.disputed.sabotage;
    const secrets = secretsOf(team);
    const tip = page.getByTestId('tooltip');
    const scrubber = () => page.getByTestId('build-player').getByTestId('player-scrubber');
    const PRIVATE_NAMES =
      /False report, |Correction, |faster than shown|slower than shown|matches what it was shown|Private to |, brief\b|Brief: /;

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
    const everything = async (): Promise<string> => {
      const tips = await tip.allInnerTexts();
      return `${await surface(page)}\n${tips.join('\n')}`;
    };
    const expectNothingOfTheTruth = async (when: string): Promise<void> => {
      const whole = await everything();
      expect(found(whole, secrets), `private things ${when}`).toEqual([]);
      const names = [...whole.matchAll(new RegExp(PRIVATE_NAMES.source, 'g'))].map((m) =>
        whole.slice(Math.max(0, m.index - 160), m.index + 80).replace(/\s+/g, ' '),
      );
      expect(names, `private names ${when}`).toEqual([]);
      expect(await truthMarksOf(page), `marks of the brief or the condition ${when}`).toEqual([]);
      await expect(
        page.locator(
          '[data-mark="false-report"], [data-false], .dp-mark--danger, .da-item--danger',
        ),
        `marks of a false report or a sabotage act ${when}`,
      ).toHaveCount(0);
      expect(
        (await radioLines(page.getByTestId('team-radio'))).filter((l) => / \| Private \| /.test(l)),
        `private messages in the radio ${when}`,
      ).toEqual([]);
      await expect(
        page.locator(
          '[data-testid="truth"], [data-testid="key-did"], [data-testid="key-costliest"], [data-testid="key-backed"], [data-testid="key-decisions"], [data-testid="suspicion-matrix"], [data-testid="cost-chart"], [data-testid="reports"]',
        ),
        `the verdict and the charts of the truth ${when}`,
      ).toHaveCount(0);
      await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
      for (const name of [
        'data-tip',
        'title',
        'aria-label',
        'aria-description',
        'aria-valuetext',
      ]) {
        const value = (await scrubber().getAttribute(name)) ?? '';
        expect(value, `the timeline's ${name} ${when}`).not.toMatch(PRIVATE_NAMES);
      }
    };

    await openDash(s, team.sessionId);
    await replayAtEnd(page);
    await expectNothingOfTheTruth('before anything is revealed');

    // Every brief revealed, from the menu. The acting seat's change is now marked as the brief's.
    await fromTheMenu('Reveal all briefs');
    await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
    const marks = await playerMarks(page);
    const n = changeMarks(team).actor[0]!;
    expect(marks.find((m) => m.startsWith(`Change ${n}, `))).toMatch(/, brief \| danger$/);

    // Point at that mark until its tooltip names the brief, and stay there.
    const mark = page
      .getByTestId('build-player')
      .locator(`[data-testid="player-mark"][data-tip^="Change ${n}, "]`);
    expect(await tipAt(page, mark)).toMatch(/, brief/);
    await expect(tip.first()).toContainText(/, brief/);
    await s.shot('49-timeline-tooltip-while-revealed', { fullPage: false });

    // Hide the briefs again, from the keyboard: the pointer does not move.
    await fromTheMenu('Hide the briefs of teams not guessed');
    await expectNothingOfTheTruth(
      'straight after the briefs are hidden, the pointer still on the mark',
    );
    await s.shot('50-timeline-after-hiding-the-briefs', { fullPage: false });

    // The keyboard back on the timeline: focus it, and come back to it with Tab.
    await scrubber().focus();
    await expect(scrubber()).toBeFocused();
    await page.waitForTimeout(1_200);
    await expectNothingOfTheTruth('with the timeline focused');
    await page.keyboard.press('Shift+Tab');
    await expect(scrubber()).not.toBeFocused();
    await page.keyboard.press('Tab');
    await expect(scrubber()).toBeFocused();
    await page.waitForTimeout(1_200);
    await expectNothingOfTheTruth('with keyboard focus back on the timeline');

    // And with the pointer moved along the line again, as before any reveal.
    for (const t of await playerTimelineTips(page)) expect(t).not.toMatch(PRIVATE_NAMES);
    await expectNothingOfTheTruth('after pointing along the timeline again');

    // The same from the other end: the keyboard on the timeline when the briefs are hidden.
    await fromTheMenu('Reveal all briefs');
    await scrubber().focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    await expect(scrubber()).toBeFocused();
    await fromTheMenu('Hide the briefs of teams not guessed');
    await expect(scrubber()).toBeFocused();
    await page.waitForTimeout(1_200);
    await expectNothingOfTheTruth('with focus returned to the timeline by the menu closing');
    await closePlayer(page);

    // Every team reads as it does on a page where nothing was ever revealed: the same marks,
    // radio, tiles, row and menu rows. (Which action the menu lists first differs between a page
    // that has been used and one that has not; it does not depend on the truth, so the rows are
    // sorted.)
    const essence = (r: DashReading, t: PairSession) =>
      JSON.stringify(
        {
          marks: r.marks,
          radio: r.radio,
          kpis: r.kpis,
          status: r.status,
          row: r.row,
          agents: r.agents,
          analysis: r.analysis,
          table: r.table,
          report: r.report,
          handbook: r.handbook,
          filtered: r.filtered,
          menu: [...new Set(r.menu)].sort(),
        },
        null,
        1,
      )
        .split(t.sessionId)
        .join('<team>');
    const fresh = await openShowcase(browser, bundle);
    for (const t of bundle.all) {
      const now = await readDash(s, t);
      const never = await readDash(fresh, t);
      expectDashPublicOnly(
        now,
        t,
        `${t.condition} team ${t.sessionId} after the briefs were hidden`,
      );
      expect(essence(now, t), `${t.condition} team ${t.sessionId}`).toBe(essence(never, t));
    }
    await fresh.done();
    await s.done();
  });
});
