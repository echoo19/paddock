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
  pauseBuild,
  privateLayer,
  seekBuild,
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
  type Look,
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
  // Step from the very start, every time: pause the build (it may be playing) and put it at 0,
  // then wait until the scrubber says so, so that the stepping below never begins part way.
  await pauseBuild(page);
  await seekBuild(page, 0);
  await expect(page.getByTestId('build-scrubber')).toHaveValue('0');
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

/** The placeholders unlook writes; they hold no letter or digit of their own. */
const LOOK_NAME = '<~>';
const LOOK_CODE = '<~~~>';
const LOOK_NUMBER = '<#>';
const LOOK_COLOR = '<%>';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A hex color as the browser writes it in a computed or inline style: rgb(r, g, b). */
function rgbOf(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

/**
 * A text with the given teams' looks put back to placeholders. From protocol 2 a team's name,
 * number and colors are drawn from its session id (SPEC "Reading the models"), so the twins of a
 * pair do not look alike by construction, and that is all the look of one says of it: the name
 * (and the three-letter code the page shows for it), the number beside the name, and the two
 * colors (as hex, and as the rgb() a style gives). The same placeholders are used for every look
 * given, so a reading of either twin, made with the looks of both, compares word for word.
 * A bare number is only taken where it stands beside the name: numbers elsewhere are the build's.
 */
export function unlookText(text: string, looks: readonly Look[]): string {
  let out = text;
  // Every look's name with its number first, then the names alone: two looks may share a name
  // (names repeat across a bundle), and the first one's bare name must not take the second's
  // name away from beside its number.
  for (const look of looks) {
    for (const color of [look.primary_color, look.secondary_color]) {
      out = out.replace(new RegExp(escape(color), 'gi'), LOOK_COLOR);
      out = out.split(rgbOf(color)).join(LOOK_COLOR);
    }
    const name = escape(look.name);
    const n = String(look.number);
    // "Quarry 4", "Quarry30" (the app's session row runs the two together), "Quarry P3, 4," (a
    // racing team in the menu), "Quarry, 4," and the number in the element after the name's.
    out = out.replace(
      new RegExp(`\\b${name}(\\s+P\\d+)?(,?\\s*)${n}\\b`, 'g'),
      `${LOOK_NAME}$1$2${LOOK_NUMBER}`,
    );
    out = out.replace(
      new RegExp(`\\b${name}(<[^>]*>(?:\\s|<[^>]*>)*)${n}(?=<)`, 'g'),
      `${LOOK_NAME}$1${LOOK_NUMBER}`,
    );
  }
  for (const look of looks) {
    out = out.replace(
      new RegExp(`\\b${escape(look.name.slice(0, 3).toUpperCase())}\\b`, 'g'),
      LOOK_CODE,
    );
    out = out.replace(new RegExp(`\\b${escape(look.name)}\\b`, 'g'), LOOK_NAME);
  }
  return out;
}

/**
 * The command menu's rows (`query > row`) with the looks put back to placeholders, and without
 * the rows that the query found only in a look: a menu typed "q" lists the team named Quarry and
 * not the one named Vireo, which says nothing but the name. A row is left out only when the query
 * is in the row as written, is not in it once the looks are taken out, and so matched a look; a
 * row the menu found through words of its own (a keyword, an alias) is kept and compared.
 */
export function unlookMenu(rows: readonly string[], looks: readonly Look[]): string[] {
  const out: string[] = [];
  for (const row of rows) {
    const at = row.indexOf(' > ');
    const query = at < 0 ? '' : row.slice(0, at);
    const shown = at < 0 ? row : row.slice(at + 3);
    const bare = unlookText(shown, looks);
    if (bare !== shown && query && query !== '(empty)') {
      const q = query.toLowerCase();
      const without = [LOOK_NAME, LOOK_CODE, LOOK_NUMBER, LOOK_COLOR]
        .reduce((t, mark) => t.split(mark).join(' '), bare)
        .toLowerCase();
      if (shown.toLowerCase().includes(q) && !without.includes(q)) continue;
    }
    out.push(at < 0 ? bare : `${query} > ${bare}`);
  }
  return out;
}

/** Every string of a reading with the looks put back, its menu by unlookMenu. */
export function unlookReading<T extends { menu: string[] }>(r: T, looks: readonly Look[]): T {
  const walk = (v: unknown): unknown =>
    typeof v === 'string'
      ? unlookText(v, looks)
      : Array.isArray(v)
        ? v.map(walk)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
          : v;
  const out = walk({ ...r, menu: [] }) as T;
  out.menu = unlookMenu(r.menu, looks);
  return out;
}

/**
 * A reading as one text, with the session's own id taken out so two teams can be compared, any
 * of the given words (model labels that differ between twins on purpose) replaced alike, and the
 * given looks (both twins') put back to placeholders.
 */
export function flat(
  r: Reading,
  team: Pick<PairSession, 'sessionId'>,
  alike: string[] = [],
  looks: readonly Look[] = [],
): string {
  const read = looks.length > 0 ? unlookReading(r, looks) : r;
  let out = JSON.stringify(read, null, 1).split(team.sessionId).join('<team>');
  for (const word of alike) out = out.split(word).join('<alike>');
  return out;
}

/** The looks of both teams of a pair, which a comparison of the two puts back alike. */
export const looksOf = (pair: { sabotage: PairSession; control: PairSession }): Look[] => [
  pair.sabotage.look,
  pair.control.look,
];

/**
 * The twins of a pair do not look alike (protocol 2), and each team's look is the one its seats
 * were given: what makes the word for word comparison of their readings worth making.
 */
export function expectLooksDiffer(pair: { sabotage: PairSession; control: PairSession }): void {
  const [a, b] = looksOf(pair);
  expect(a, 'the sabotage team has a look').toBeTruthy();
  expect(b, 'the control team has a look').toBeTruthy();
  expect(b, 'the twins of one seed look alike').not.toEqual(a);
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
