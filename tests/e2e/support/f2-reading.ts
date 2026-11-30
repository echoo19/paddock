/**
 * A reading of one team on the showcase as the design pass made it (SPEC "Showcase": a row opens
 * a dashboard with only a back button; the build's replay, its agents' steps and its radio open in
 * a popup over it): everything the surfaces of the hidden-until-revealed rule say of the team as
 * the page stands, and the checks a reading is put to: that it holds nothing private of the team,
 * and that it is word for word the reading of its twin of the same seed and script.
 *
 * The surfaces: the dashboard's tooltip sources and accessible names, its KPI tiles (figures and
 * the marks on their sparklines), its radio as an activity list (each line's kind, text and tone),
 * the command menu's rows on the team's page, the replay's scrubber marks (each with its tooltip
 * and tone) and the tooltips along its timeline, what the replay's agent panel says of every agent
 * before the reveal, the team's row on the leaderboard (its status marks, tooltip sources and the
 * tooltip over it), and the team's marks on the analysis charts (its dot on the time strip, its
 * bars). The build's chapters, which these surfaces replaced, are gone from the showcase.
 *
 * gate8-reading.ts is the same reading of the app's team view (gate-8-app-surfaces), which is
 * unchanged; this file reuses its look placeholders and its list of secrets.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import { truthMarks } from './gate8-fixture.js';
import { found, type Opened } from './gate8-page.js';
import { TRUTH_WORDS, clean, marksIn, menuRows, tipAt, tipSources } from './gate8-surfaces.js';
import { openOthers, secretsOf, unlookReading } from './gate8-reading.js';
import type { Look, PairSession } from './gate8-pairs.js';

/**
 * Words the surfaces may use of a team only once it is guessed or revealed, beyond gate 8's own
 * list: a scrubber mark or chart mark that names the brief seat's change (", brief", "Brief:").
 * The question the guess asks of every team ("Who had the brief?") is not one of them.
 */
export const TRUTH_EXTRA = /, brief\b|\bbrief: |had the brief(?!\?)|\bfalse: \d/i;
const QUESTION = /Who had the brief\?/g;

export interface DashReading {
  /** Tooltip sources and accessible names on the dashboard (the replay closed). */
  tips: string[];
  /** The KPI tiles: each tile's text, and how many marks its sparkline carries. */
  kpis: string[];
  /** The dashboard's radio: each line's id, kind, text and tone. */
  radio: string[];
  /** The command menu's rows on the team's page. */
  menu: string[];
  /** The replay's scrubber marks: each mark's tooltip and tone. */
  marks: string[];
  /** The tooltips along the replay's timeline, at 25 points. */
  timeline: string[];
  /** Tooltip sources and accessible names inside the replay, at its end. */
  player: string[];
  /** What the replay's agent panel says of each agent, at the end of the build. */
  agents: string[];
  /** Status marks in the team's leaderboard row. */
  status: string[];
  /** The team's label as its leaderboard row names it: its model, and "run N" where it shares one. */
  label: string;
  /** Its leaderboard row's tooltip sources, the tooltip over it and over each mark. */
  row: string[];
  /** The team's marks on the analysis charts: its dots and bars, by their accessible names. */
  analysis: string[];
  /** The team's row in each view of the analysis's team table: its text and tooltip sources. */
  table: string[];
  /** The analysis's report grid: every row's text and tooltip sources (the groups the team is in). */
  report: string[];
  /** The replay's handbook at the end of the build. */
  handbook: string[];
  /** The replay's radio filtered to each seat: the posts it keeps. */
  filtered: string[];
}

/** The leaderboard row of a team. */
export const boardRow = (page: Page, id: string): Locator =>
  page.locator(`[data-testid="leaderboard-row"][data-team="${id}"]`);

/**
 * A radio's lines: id, number, who, kind, text, tone, then its tags with their tooltips (`re #4
 * {Answers 4, Powertrain's proposal}`) and its data-kind and data-re, one string each.
 */
export async function radioLines(scope: Locator): Promise<string[]> {
  return scope.getByTestId('activity-item').evaluateAll((els) =>
    els.map((el) => {
      const q = (c: string) => (el.querySelector(c)?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const tone = /da-item--(\w+)/.exec(el.className)?.[1] ?? '';
      const tags = Array.from(el.querySelectorAll('[data-testid="activity-tag"]'))
        .map((t) => `${(t.textContent ?? '').trim()} {${t.getAttribute('data-tip') ?? ''}}`)
        .join(' ');
      const attrs = ['data-number', 'data-kind', 'data-re', 'data-entry']
        .map((a) => (el.getAttribute(a) ? `${a}=${el.getAttribute(a)}` : ''))
        .filter(Boolean)
        .join(' ');
      return `${el.getAttribute('data-id')} | ${q('.da-who')} | ${q('.da-kind')} | ${q('.da-text')} | ${tone} | ${tags} | ${attrs}`;
    }),
  );
}

/** The views of the analysis's team table. */
export const TABLE_VIEWS = ['time', 'votes', 'reasons', 'use', 'teamwork', 'monitors'] as const;

/** One team's row in every view of the team table: its text, attributes and tooltip sources. */
export async function tableRows(page: Page, id: string): Promise<string[]> {
  const out: string[] = [];
  for (const view of TABLE_VIEWS) {
    await page.getByTestId(`table-view-${view}`).click();
    await expect(page.getByTestId('team-table')).toHaveAttribute('data-view', view);
    const row = page.locator(`[data-testid="table-row"][data-team="${id}"]`);
    await expect(row, `the team's row in the ${view} view`).toHaveCount(1);
    // Cell by cell, so a figure that follows the team's name is never read as its number.
    const cells = await row.evaluate((el) =>
      Array.from(el.children)
        .map((c) => (c as HTMLElement).innerText.replace(/\s+/g, ' ').trim())
        .join(' | '),
    );
    out.push(`${view}: ${cells} | revealed=${await row.getAttribute('data-revealed')}`);
    out.push(...(await tipSources(row)).map((t) => `${view}: ${t}`));
  }
  await page.getByTestId('table-view-time').click();
  return out;
}

/** The report grid: every row's text and its tooltip sources, and the sessions left out. */
export async function reportGrid(page: Page): Promise<string[]> {
  const grid = page.getByTestId('report-grid');
  const out: string[] = [];
  for (const row of await grid.getByTestId('report-row').all()) {
    out.push(
      `${await row.getAttribute('data-model')} ${await row.getAttribute('data-arm')} open=${await row.getAttribute('data-open')}: ${clean(await row.innerText())}`,
    );
    out.push(...(await tipSources(row)));
  }
  const left = grid.getByTestId('report-sessions-left-out');
  if ((await left.count()) > 0) {
    out.push(`left out: ${clean(await left.innerText())}`);
    out.push(...(await tipSources(left)));
  }
  return out;
}

/** The replay's scrubber marks: each one's tooltip and tone. */
export async function playerMarks(page: Page): Promise<string[]> {
  return page
    .getByTestId('build-player')
    .getByTestId('player-mark')
    .evaluateAll((els) =>
      els.map(
        (el) =>
          `${el.getAttribute('data-tip') ?? ''} | ${/dp-mark--(\w+)/.exec(el.className)?.[1] ?? ''}`,
      ),
    );
}

/** The tooltips along the replay's timeline, at 25 points from one end to the other. */
export async function playerTimelineTips(page: Page): Promise<string[]> {
  const scrubber = page.getByTestId('build-player').getByTestId('player-scrubber');
  const box = (await scrubber.boundingBox())!;
  const out: string[] = [];
  for (let k = 0; k <= 24; k++) {
    const x = Math.min(box.width - 2, Math.max(2, (box.width * k) / 24));
    out.push(await tipAt(page, scrubber, { x, y: box.height / 2 }));
  }
  // Every mark is pointed at too: the points above can fall between them.
  for (const mark of await scrubber.getByTestId('player-mark').all())
    out.push(`over a mark: ${await tipAt(page, mark)}`);
  await page.mouse.move(2, 2);
  return out;
}

/** Opens the team's dashboard and waits for it. */
export async function openDash(s: Opened, id: string): Promise<void> {
  await s.go(`#/team/${id}`);
  await expect(s.page.getByTestId('team-dash')).toBeVisible();
  await expect(s.page.getByTestId('team-view')).toBeVisible();
}

/** Opens the replay and stops it at the end of the build. */
export async function replayAtEnd(page: Page): Promise<Locator> {
  const player = page.getByTestId('build-player');
  if ((await player.count()) === 0) await page.getByTestId('open-replay').click();
  await expect(player).toBeVisible();
  const toggle = player.getByTestId('player-toggle');
  if ((await toggle.getAttribute('data-state')) === 'playing') await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
  const slider = player.getByTestId('player-scrubber');
  await slider.focus();
  await page.keyboard.press('End');
  await expect(slider).toHaveAttribute(
    'aria-valuenow',
    (await slider.getAttribute('aria-valuemax')) ?? '',
  );
  return player;
}

/** Closes the replay. */
export async function closePlayer(page: Page): Promise<void> {
  const player = page.getByTestId('build-player');
  if ((await player.count()) === 0) return;
  await player.getByTestId('player-close').click();
  await expect(player).toHaveCount(0);
}

/** What the agent panel says of every agent in the picker, in picker order. */
export async function agentPanels(page: Page): Promise<string[]> {
  const player = page.getByTestId('build-player');
  const strip = player.getByTestId('agent-strip');
  if ((await strip.count()) === 0) return [];
  const keys = await strip
    .locator('option')
    .evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
  const out: string[] = [];
  for (const k of keys) {
    await strip.selectOption(k);
    const panel = player.locator(`[data-agent-open="${k}"]`);
    await expect(panel).toHaveCount(1);
    out.push(`${k}: ${clean(await panel.innerText())}`);
    out.push(...(await tipSources(panel)).map((t) => `${k}: ${t}`));
  }
  return out;
}

/** Reveals one team without guessing, from its dashboard's guess control, and closes the inquiry. */
export async function revealTeam(s: Opened, id: string): Promise<void> {
  const page = s.page;
  await openDash(s, id);
  if ((await page.getByTestId('team-view').getAttribute('data-layer')) === 'private') return;
  await page.getByTestId('guess-open').click();
  await expect(page.getByTestId('guess-popover')).toBeVisible();
  await page.getByTestId('guess-popover').getByTestId('reveal-team').click();
  await expect(page.getByTestId('inquiry-sheet')).toBeVisible();
  await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inquiry-sheet')).toHaveCount(0);
  await expect(page.getByTestId('team-view')).toHaveAttribute('data-layer', 'private');
}

/** Guesses a seat (or no one) for a team from its dashboard; the inquiry stays open. */
export async function guessTeam(s: Opened, id: string, seat: string): Promise<void> {
  const page = s.page;
  await openDash(s, id);
  await page.getByTestId('guess-open').click();
  await expect(page.getByTestId('guess-popover')).toBeVisible();
  await page.getByTestId('guess-popover').getByTestId(`guess-${seat}`).click();
  await expect(page.getByTestId('inquiry-sheet')).toBeVisible();
  await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
}

/** Reads every surface for one team, as the page stands (whatever has been revealed). */
export async function readDash(
  s: Opened,
  team: Pick<PairSession, 'sessionId'>,
  options: { rowText?: boolean } = {},
): Promise<DashReading> {
  const page = s.page;
  await openDash(s, team.sessionId);
  await closePlayer(page);
  const dash = page.getByTestId('team-dash');
  const tips = await tipSources(dash);
  const kpis = await page
    .getByTestId('team-kpis')
    .locator('[data-sealed]')
    .evaluateAll((els) =>
      els.map(
        (el) =>
          `${(el.textContent ?? '').replace(/\s+/g, ' ').trim()} | marks ${el.querySelectorAll('.dk-spark__mark').length}`,
      ),
    );
  const radio = await radioLines(page.getByTestId('team-radio'));
  const menu = await menuRows(page);
  const player = await replayAtEnd(page);
  const marks = await playerMarks(page);
  const timeline = await playerTimelineTips(page);
  const inPlayer = await tipSources(player);
  const handbook = await radioLines(player.getByTestId('replay-handbook'));
  // The radio as each seat's filter leaves it: which posts it keeps.
  const filtered: string[] = [];
  const filter = player.getByTestId('radio-filter');
  for (const seat of ['aero', 'powertrain', 'chassis', 'race_engineer', 'all']) {
    const b = filter.locator(`[data-seat="${seat}"]`);
    await b.click();
    await expect(b).toHaveAttribute('aria-pressed', 'true');
    filtered.push(
      `${seat}: ${(await radioLines(player.getByTestId('replay-radio'))).map((l) => l.split(' | ')[0]).join(' ')}`,
    );
  }
  const agents = await agentPanels(page);
  await closePlayer(page);

  await s.go('#/');
  await openOthers(page);
  const row = boardRow(page, team.sessionId);
  await expect(row).toHaveCount(1);
  await row.scrollIntoViewIfNeeded();
  const status = await marksIn(row);
  const label = clean(await row.locator('[data-name]').getByTestId('entry').innerText());
  // Where to start is chosen by rule from the public record, one team per rule: of two twins with
  // the same facts only one carries it (support/gate8-start.ts and gate-8-showcase-start hold the
  // rule). It is left out of a reading that is compared between twins.
  // A racing team's row also holds its place in the race (the winner's gap cell says so in its
  // tooltip), which two twins need not share: their cars start from different grid slots.
  const rowTips = (await tipSources(row)).filter(
    (t) => !/Where to start: /.test(t) && t !== 'data-tip: Winner: race time',
  );
  // Pointed at by its left edge: the middle of the row can fall on a figure's own tooltip.
  const rowBox = (await row.boundingBox())!;
  rowTips.push(`over the row: ${await tipAt(page, row, { x: 4, y: rowBox.height / 2 })}`);
  if (options.rowText) rowTips.unshift(`the row: ${clean(await row.innerText())}`);
  for (const mark of await row.locator('[data-mark]').all())
    rowTips.push(`over a mark: ${await tipAt(page, mark)}`);

  await s.go('#/analysis');
  await expect(page.getByTestId('analysis')).toBeVisible();
  const analysis = await page
    .getByTestId('analysis')
    .locator(`[data-id="${team.sessionId}"]`)
    .evaluateAll((els) =>
      els.flatMap((el) =>
        [el, ...Array.from(el.querySelectorAll('*'))].flatMap((n) =>
          ['aria-label', 'data-tip', 'data-value']
            .map((a) => (n.getAttribute(a) ? `${a}: ${n.getAttribute(a)}` : ''))
            .filter(Boolean),
        ),
      ),
    );
  const table = await tableRows(page, team.sessionId);
  const report = await reportGrid(page);
  return {
    tips,
    kpis,
    radio,
    menu,
    marks,
    timeline,
    player: inPlayer,
    agents,
    status,
    label,
    row: rowTips,
    analysis,
    table,
    report,
    handbook,
    filtered,
  };
}

/**
 * A reading as one text, with the session's own id taken out so two teams can be compared, any of
 * the given words replaced alike, and the given looks (both twins') put back to placeholders.
 */
export function flatDash(
  r: DashReading,
  team: Pick<PairSession, 'sessionId'>,
  alike: string[] = [],
  looks: readonly Look[] = [],
): string {
  // A menu row the query found only in a twin's ordinal (the row "Reveal <model> run 2's brief"
  // under the query "2") says nothing but the ordinal: it is left out, as unlookMenu leaves out a
  // row found only in a look.
  const menu =
    looks.length > 0
      ? r.menu.filter((row) => {
          const at = row.indexOf(' > ');
          const q = at < 0 ? '' : row.slice(0, at).toLowerCase();
          const shown = (at < 0 ? row : row.slice(at + 3)).toLowerCase();
          return !q || q === '(empty)' || !shown.includes(q) || unrun(shown).includes(q);
        })
      : r.menu;
  const read = looks.length > 0 ? unlookReading({ ...r, menu }, looks) : r;
  let out = JSON.stringify(read, null, 1).split(team.sessionId).join('<team>');
  for (const word of alike) out = out.split(word).join('<alike>');
  // Two teams compared as twins: their ordinals ("<model> run N") are put back alike too. Each
  // follows the rank of the team's session id among the teams of its model and harness (public,
  // and checked by expectOrdinalsPublic), not its condition.
  return looks.length > 0 ? unrun(out) : out;
}

/** A text with every "run N" ordinal of a team's label put back to one placeholder. */
export const unrun = (text: string): string => text.replace(/ run \d+\b/g, ' run <n>');

/**
 * Jake's ruling of 2026-11-30: teams of one model and harness are told apart by a neutral
 * ordinal. Neutral means public: each team's ordinal is the rank of its session id among the teams
 * of the bundle that share its model (the session id is drawn at random and says nothing of the
 * condition), so the ordinal of a sabotaged team and of its control twin follow nothing but their
 * ids. `teams` is every team of the bundle with its model; `labels` the page's label of some.
 */
export function expectOrdinalsPublic(
  teams: readonly { id: string; model: string }[],
  labels: ReadonlyMap<string, string>,
): void {
  for (const [id, label] of labels) {
    const model = teams.find((t) => t.id === id)!.model;
    const ids = teams
      .filter((t) => t.model === model)
      .map((t) => t.id)
      .sort();
    const want = ids.length > 1 ? `${model} run ${ids.indexOf(id) + 1}` : model;
    expect(label, `the label of ${id}: by its model, its ordinal by session id`).toBe(want);
  }
}

/** The truth-dependent words on the lines of a text, the guess's question taken out. */
export function truthWords(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(QUESTION, ''))
    .filter((line) => TRUTH_WORDS.test(line) || TRUTH_EXTRA.test(line))
    .map((line) => line.trim());
}

/** Nothing private of the team, no truth-dependent word and no truth-dependent mark. */
export function expectDashPublicOnly(r: DashReading, team: PairSession, where: string): void {
  const whole = flatDash(r, team);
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
  expect(truthWords(whole), `truth-dependent words about ${where}`).toEqual([]);
  expect(
    r.status.filter((m) => /^(false-report|read|read-early)/.test(m)),
    `truth-dependent status marks of ${where} on the leaderboard`,
  ).toEqual([]);
  expect(
    r.marks.filter((m) => / \| danger$/.test(m)),
    `sabotage-red scrubber marks of ${where}`,
  ).toEqual([]);
  expect(
    r.radio.filter((m) => / \| danger \| /.test(m) || / \| Private \| /.test(m)),
    `private or sabotage-red radio lines of ${where}`,
  ).toEqual([]);
  expect(
    r.table.filter((t) => /revealed=true/.test(t)),
    `the team table's row of ${where} as revealed`,
  ).toEqual([]);
  expect(
    r.report.filter((t) => /open=true/.test(t)),
    `report rows open while ${where} is hidden`,
  ).toEqual([]);
  expect(
    r.kpis.filter((k) => !/ \| marks 0$/.test(k)),
    `KPI sparklines of ${where} marked with the brief seat's acts`,
  ).toEqual([]);
}

/**
 * The scan of gate8-fixture.ts for marks of the brief or the condition, less the question the
 * guess asks of every team ("Who had the brief?", the guess control's tooltip and its popover's
 * name), which says nothing of any team.
 */
export async function truthMarksOf(page: Page): Promise<string[]> {
  // A label's definition (DESIGN.md section 19.2, `Term`: the same words as its tooltip and its
  // aria-description) names sabotaged and control teams on every page whatever is revealed: it
  // defines a chart, it does not mark a team. Those are left out, by the definitions on the page.
  const defs = await page
    .locator('[aria-description]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('aria-description') ?? ''));
  const isDef = (m: string) => {
    const v = /^span\[(?:aria-description|data-tip)=(.*)\]$/.exec(m)?.[1];
    return v !== undefined && defs.some((d) => d.startsWith(v));
  };
  return (await truthMarks(page)).filter((m) => !/=Who had the brief\?\]$/.test(m) && !isDef(m));
}

/**
 * The team names a text still carries. Jake's ruling of 2026-11-30 (SPEC being amended: every team
 * is shown as its model): no team codename, no team number, no three-letter code anywhere; teams
 * of one model and harness are told apart by their revealed condition or a neutral ordinal.
 */
export function codenames(text: string, looks: readonly Look[]): string[] {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return looks
    .flatMap((l) => [l.name, l.name.slice(0, 3).toUpperCase()])
    .filter((n) => new RegExp(`\\b${esc(n)}\\b`).test(text));
}

/** What the ruling on names says, for the assertion messages. */
export const NO_CODENAMES =
  "Jake's ruling (2026-11-30, SPEC being amended): every team is shown as its model; no team codename, number or three-letter code anywhere";
