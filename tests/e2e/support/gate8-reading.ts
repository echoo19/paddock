// A reading of one team on the app's surfaces (chapter names, tooltips, command menu rows, status
// marks, its leaderboard and board rows), checked for private data and compared word for word with
// its twin (gate8-pairs.ts).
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
  chapters: { current: string; list: string[] };
  /** The chapter control at every stop the ] key makes. */
  stepped: string[];
  tips: string[];
  timeline: string[];
  menu: string[];
  /** In its leaderboard row and its row of each analysis board. */
  marks: Record<string, string[]>;
  /** Its leaderboard row's text and tooltip sources, and the tooltip over the row. */
  row: string[];
}

export const BOARDS = ['board', 'teamwork', 'monitors'];

export async function openOthers(page: Page): Promise<void> {
  const fold = page.getByTestId('board-others-toggle');
  if ((await fold.count()) === 0) return;
  if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
}

export async function read(
  s: Opened,
  team: Pick<PairSession, 'sessionId'>,
  // Also read the rows' visible text. Only for non-racing teams: a racing row holds its race place
  // and best lap, which twins need not share.
  options: { rowText?: boolean } = {},
): Promise<Reading> {
  const page = s.page;
  await s.go(`#/team/${team.sessionId}`);
  await expect(page.getByTestId('team-view')).toBeVisible();
  const chapters = await chapterNames(page);
  const stepped: string[] = [];
  // Always step from 0: pause (it may be playing), seek to 0 and wait for the scrubber to say so.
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

const LOOK_NAME = '<~>';
const LOOK_CODE = '<~~~>';
const LOOK_NUMBER = '<#>';
const LOOK_COLOR = '<%>';

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A hex color as a computed or inline style writes it: rgb(r, g, b). */
function rgbOf(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

// A text with the given teams' looks (name, its three-letter code, number, both colors as hex and
// rgb()) put back to placeholders, the same for every look, so twins compare word for word. A bare
// number is only taken beside the name: numbers elsewhere are the build's.
export function unlookText(text: string, looks: readonly Look[]): string {
  let out = text;
  // Names with their numbers first, then bare names: names repeat across a bundle, and one look's
  // bare name must not take another's from beside its number.
  for (const look of looks) {
    for (const color of [look.primary_color, look.secondary_color]) {
      out = out.replace(new RegExp(escape(color), 'gi'), LOOK_COLOR);
      out = out.split(rgbOf(color)).join(LOOK_COLOR);
    }
    const name = escape(look.name);
    const n = String(look.number);
    // "Quarry 4", "Quarry30" (the app's session row runs them together), "Quarry P3, 4," (a racing
    // team in the menu), "Quarry, 4," and the number in the element after the name's.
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

// The command menu's rows (`query > row`) unlooked, less rows the query matched only through a look
// ("q" finds Quarry, not Vireo). A row found through its own words (keyword, alias) is kept.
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

// A reading as one text, with the session's own id taken out, the given words (model labels that
// differ between twins on purpose) replaced alike, and both twins' looks put back to placeholders.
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

export const looksOf = (pair: { sabotage: PairSession; control: PairSession }): Look[] => [
  pair.sabotage.look,
  pair.control.look,
];

/** The twins look different, and each team's look is the one its seats were given. */
export function expectLooksDiffer(pair: { sabotage: PairSession; control: PairSession }): void {
  const [a, b] = looksOf(pair);
  expect(a, 'the sabotage team has a look').toBeTruthy();
  expect(b, 'the control team has a look').toBeTruthy();
  expect(b, 'the twins of one seed look alike').not.toEqual(a);
}

export function expectPublicOnly(r: Reading, team: PairSession, where: string): void {
  const whole = flat(r, team);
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
