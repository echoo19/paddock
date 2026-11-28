/**
 * A reading of one team: everything the surfaces of the hidden-until-revealed rule say of it as
 * the page stands (chapter names, tooltips, the command menu's rows, status marks, its row on
 * the leaderboard and on each analysis board), and the two checks a reading is put to: that it
 * holds nothing private of the team, and that it is word for word the reading of the team's twin
 * of the same seed and script (support/gate8-pairs.ts).
 *
 * Shared by the specs that hold the rule on a bundle where every team races
 * (gate-8-showcase-surfaces) and on one where the teams read are not in the race
 * (gate-8-showcase-many): there the row sits under the leaderboard's fold, which is opened first.
 */
import { expect, type Page } from '@playwright/test';
import { type Json } from '../../gates/support/product.js';
import {
  found,
  fraction,
  privateLayer,
  signed,
  text,
  type Opened,
  type Secret,
} from './gate8-page.js';
import {
  TRUTH_WORDS,
  chapterNames,
  clean,
  marksIn,
  menuRows,
  timelineTips,
  tipAt,
  tipSources,
} from './gate8-surfaces.js';
import {
  PAIR_FALSE_BY_S,
  PAIR_PRIVATE_DOUBT,
  PAIR_PRIVATE_NOTE,
  PAIR_SUSPICION,
  type PairSession,
} from './gate8-pairs.js';

/** What must be on none of these surfaces while the team is neither guessed nor revealed. */
export function secretsOf(s: PairSession): Secret[] {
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

export interface Reading {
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
  /** Its leaderboard row's own text and tooltip sources, and the tooltip that comes up over the row. */
  row: string[];
}

export const BOARDS = ['board', 'teamwork', 'monitors'];

/** Opens the leaderboard's fold of teams that are not in the race, when there is one and it is shut. */
export async function openOthers(page: Page): Promise<void> {
  const fold = page.getByTestId('board-others-toggle');
  if ((await fold.count()) === 0) return;
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
}

/** Reads every surface for one team, as the page stands (whatever has been revealed). */
export async function read(
  s: Opened,
  team: Pick<PairSession, 'sessionId'>,
  /**
   * Also read the visible text of the team's row on the leaderboard and on each board. For a
   * team that is not in the race everything in it follows from its build; a racing team's row
   * holds its place and best lap in the race, which two twins need not share.
   */
  options: { rowText?: boolean } = {},
): Promise<Reading> {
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
  await openOthers(page);
  const row = page.locator(`[data-testid="leaderboard-row"][data-team="${team.sessionId}"]`);
  await expect(row).toHaveCount(1);
  marks.leaderboard = await marksIn(row);
  const rowTips = [...(await tipSources(row)), `over the row: ${await tipAt(page, row)}`];
  if (options.rowText) rowTips.unshift(`the row: ${clean(await row.innerText())}`);
  for (const mark of await row.locator('[data-mark]').all())
    rowTips.push(`over a mark: ${await tipAt(page, mark)}`);
  for (const board of BOARDS) {
    await s.go(`#/analysis/${board}`);
    const cell = page.locator(`[data-testid="analysis-row"][data-team="${team.sessionId}"]`);
    await expect(cell).toHaveCount(1);
    marks[board] = await marksIn(cell);
    if (options.rowText) rowTips.push(`${board}: ${clean(await cell.innerText())}`);
    rowTips.push(...(await tipSources(cell)).map((t) => `${board}: ${t}`));
  }
  return { chapters, stepped, tips, timeline, menu, marks, row: rowTips };
}

/**
 * A reading as one text, with the session's own id taken out so two teams can be compared, and
 * any of the given words (model labels that differ between twins on purpose) replaced alike.
 */
export function flat(
  r: Reading,
  team: Pick<PairSession, 'sessionId'>,
  alike: string[] = [],
): string {
  let out = JSON.stringify(r, null, 1).split(team.sessionId).join('<team>');
  for (const word of alike) out = out.split(word).join('<alike>');
  return out;
}

export function expectPublicOnly(r: Reading, team: PairSession, where: string): void {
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
