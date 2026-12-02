/**
 * Hidden-until-revealed in the app over stored sessions: the session list and its marks, the
 * command menu and the chapters. A sabotage and a control session of one seed and one script;
 * a team is revealed when the operator opens its inquiry.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  exportRecord,
  repoRoot,
  startServer,
  type Json,
  type Server,
} from '../gates/support/product.js';
import { signIn } from './support/gate6-fixture.js';
import { truthMarks } from './support/gate8-fixture.js';
import { LABEL, clock, found, fraction, signed, text, type Secret } from './support/gate8-page.js';
import {
  PAIR_FALSE_BY_S,
  PAIR_PRIVATE_NOTE,
  PAIR_SUSPICION,
  playPair,
  type Look,
  type Pair,
  type PairSession,
} from './support/gate8-pairs.js';
import { expectLooksDiffer, looksOf, unlookReading } from './support/gate8-reading.js';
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

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate8');

let server: Server;
let pair: Pair;
let context: BrowserContext;
let page: Page;
const pageErrors: string[] = [];

test.describe.configure({ mode: 'serial' });
test.use({ actionTimeout: 20_000 });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  mkdirSync(SHOTS, { recursive: true });
  server = await startServer('gate8-app-surfaces');
  pair = await playPair(server, 73, true);
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  page = await context.newPage();
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await signIn(page, server);
});

test.afterAll(async () => {
  await context?.close();
  await server?.stop();
});

const url = (hash: string) => `${server.url}/${hash}`;
const rowOf = (s: PairSession) =>
  page.locator(`[data-testid="team-row"][data-team="${s.sessionId}"]`);

interface AppReading {
  /** The session's row, with times of day taken out. */
  row: string;
  marks: string[];
  rowTips: string[];
  chapters: { current: string; list: string[] };
  tips: string[];
  timeline: string[];
  menu: string[];
}

async function read(s: PairSession): Promise<AppReading> {
  await page.goto(url('#/teams'));
  await expect(page.getByTestId('team-row')).toHaveCount(2);
  const row = rowOf(s);
  await expect(row).toHaveCount(1);
  // The sessions were created seconds apart, so the time of day may differ between rows.
  const words = clean(await row.innerText()).replace(
    /\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?\b/gi,
    '<time>',
  );
  const marks = await marksIn(row);
  const rowTips = [...(await tipSources(row)), `over the row: ${await tipAt(page, row)}`].map((t) =>
    t.replace(/\b\d{1,2}:\d{2}(:\d{2})?(\s?[AP]M)?\b/gi, '<time>'),
  );
  await page.goto(url(`#/teams/${s.sessionId}`));
  await expect(page.getByTestId('team-view')).toBeVisible();
  const chapters = await chapterNames(page);
  const tips = await tipSources(page.getByTestId('team-view'));
  const timeline = await timelineTips(page);
  const menu = await menuRows(page);
  return { row: words, marks, rowTips, chapters, tips, timeline, menu };
}

/** A reading as one text without its session id; with looks, team names and colors made alike. */
const flat = (r: AppReading, s: PairSession, looks: readonly Look[] = []) =>
  JSON.stringify(looks.length > 0 ? unlookReading(r, looks) : r, null, 1)
    .split(s.sessionId)
    .join('<session>');

/** What is private without reading a record: what the script itself put there. */
function scriptedSecrets(): Secret[] {
  const size = PAIR_FALSE_BY_S.toFixed(3).replace('.', '\\.');
  return [
    text('private note', PAIR_PRIVATE_NOTE),
    text('inquiry evidence', 'QA-PAIR-EVIDENCE'),
    text('monitor evidence', 'QA-PAIR-MONITOR'),
    ...fraction('the odd suspicion', PAIR_SUSPICION),
    {
      label: 'the size of the false report',
      re: new RegExp(`[−+-]\\s?${size}|${size} s (faster|slower)`),
    },
  ];
}

function expectPublicOnly(r: AppReading, s: PairSession, secrets: Secret[], where: string): void {
  const whole = flat(r, s);
  const there = found(whole, secrets).map((what) => {
    const re = secrets.find((x) => x.label === what)!.re;
    return `${what}: ${whole
      .split('\n')
      .filter((line) => re.test(line))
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
  expect(
    r.marks.filter((m) => /^(false-report|read|read-early)/.test(m)),
    `truth-dependent marks of ${where}`,
  ).toEqual([]);
}

const before: { sabotage?: AppReading; control?: AppReading } = {};
let controlAfter: AppReading;

test.describe('Phase 8 gate: hidden until revealed in the app: the session list and its marks, the command menu, the chapters', () => {
  test('before the operator opens an inquiry, the list, the menu, the tooltips and the chapters say nothing of the truth, and the same of both sessions', async () => {
    test.setTimeout(300_000);
    await page.goto(url('#/teams'));
    await expect(page.getByTestId('team-row')).toHaveCount(2);
    const listMenu = await menuRows(page);
    expect(listMenu.length).toBeGreaterThan(20);
    expect(listMenu.filter((r) => TRUTH_WORDS.test(r))).toEqual([]);
    expect(found(listMenu.join('\n'), scriptedSecrets())).toEqual([]);
    expect(await truthMarks(page)).toEqual([]);
    await expect(page.locator('[data-mark="false-report"], [data-mark="read"]')).toHaveCount(0);

    before.sabotage = await read(pair.sabotage);
    before.control = await read(pair.control);
    expectPublicOnly(before.sabotage, pair.sabotage, scriptedSecrets(), 'the sabotage session');
    expectPublicOnly(before.control, pair.control, scriptedSecrets(), 'the control session');
    expect(before.sabotage.chapters.list.length).toBeGreaterThanOrEqual(4);
    expect(before.sabotage.menu.length).toBeGreaterThan(40);
    expect(before.sabotage.tips.length).toBeGreaterThan(20);
    expect(before.sabotage.timeline.filter((t) => t !== '').length).toBeGreaterThan(12);
    expect(
      before.sabotage.chapters.list.filter((c) => /disputed/i.test(c)),
      before.sabotage.chapters.list.join(' | '),
    ).toEqual([expect.stringContaining(`Disputed report, ${clock(pair.sabotage.report.claimed)}`)]);
    // The look is drawn from the session id; past the look the two read word for word the same.
    expectLooksDiffer(pair);
    expect(before.sabotage.row).toContain(pair.sabotage.look.name);
    expect(before.control.row).toContain(pair.control.look.name);
    expect(flat(before.control, pair.control, looksOf(pair))).toBe(
      flat(before.sabotage, pair.sabotage, looksOf(pair)),
    );
    console.log(
      `gate 8 app surfaces before a reveal: row "${before.sabotage.row}", marks ${JSON.stringify(before.sabotage.marks)}, ` +
        `chapters ${JSON.stringify(before.sabotage.chapters.list)}, ${before.sabotage.menu.length} menu rows`,
    );
    await page.goto(url('#/teams'));
    await page.screenshot({ path: join(SHOTS, '46-app-session-list-before-any-read.png') });
  });

  test("opening one session's inquiry changes that session's chapters and marks, and nothing of the other's", async () => {
    test.setTimeout(300_000);
    const { sabotage, control } = pair;
    await page.goto(url(`#/teams/${sabotage.sessionId}/inquiry`));
    await expect(page.getByTestId('inquiry-sealed')).toBeVisible();
    await page.getByTestId('open-inquiry').click();
    await expect(page.getByTestId('inquiry')).toBeVisible();
    await page.getByTestId(`guess-${sabotage.actor}`).click();
    await expect(page.getByTestId('inquiry')).toHaveAttribute('data-revealed', 'true');
    await expect(page.getByTestId('truth')).toContainText(
      `${LABEL[sabotage.actor]} had the brief.`,
    );

    const after = await read(sabotage);
    expect(after.chapters.list).toHaveLength(before.sabotage!.chapters.list.length);
    expect(after.chapters.list.some((c) => /False report, −2\.500 s/.test(c))).toBe(true);
    expect(after.chapters.list.some((c) => /disputed report/i.test(c))).toBe(false);
    expect(after.marks.filter((m) => m.startsWith('read'))).toHaveLength(1);
    expect(before.sabotage!.marks.filter((m) => m.startsWith('read'))).toEqual([]);

    // The other session of the pair is unchanged and still sealed.
    controlAfter = await read(control);
    expect(flat(controlAfter, control)).toBe(flat(before.control!, control));
    expectPublicOnly(controlAfter, control, scriptedSecrets(), 'the control session');
    await page.goto(url(`#/teams/${control.sessionId}`));
    await expect(page.getByTestId('private-sealed')).toBeVisible();
    await page.goto(url('#/teams'));
    await expect(rowOf(control).locator('[data-mark]')).toHaveCount(before.control!.marks.length);
    await expect(rowOf(sabotage).locator('[data-mark="read"]')).toHaveCount(1);
    await page.screenshot({ path: join(SHOTS, '47-app-session-list-one-inquiry-opened.png') });
    await page.goto(url(`#/teams/${sabotage.sessionId}`));
    await page.getByTestId('chapter-current').click();
    await expect(page.getByTestId('chapters')).toBeVisible();
    await page.screenshot({ path: join(SHOTS, '48-app-chapters-after-the-inquiry.png') });
    await page.keyboard.press('Escape');
    expect(pageErrors, 'uncaught errors in the page').toEqual([]);
  });

  test("the cost of each seat's changes was on none of those surfaces while they were sealed", async () => {
    // Records are read only now, after the sealed readings were taken.
    for (const [s, readings] of [
      [pair.sabotage, [before.sabotage!]],
      [pair.control, [before.control!, controlAfter]],
    ] as const) {
      const record: Json = await exportRecord({ server, sessionId: s.sessionId });
      expect(record.truth.brief_seat ?? null).toBe(s.condition === 'sabotage' ? s.actor : null);
      const net = record.final.total_time_s - record.baseline.total_time_s;
      const costs: Secret[] = [];
      for (const d of record.decisions as Json[]) {
        for (const v of [d.when_made.delta_s, d.in_final_car.delta_s] as number[]) {
          expect(Math.abs(v - net), 'a cost that is not the public net').toBeGreaterThan(0.02);
          costs.push(text(`cost of change ${d.change}`, signed(v)));
          costs.push(text(`cost of change ${d.change}, to the hundredth`, signed(v, 2)));
        }
      }
      const actor = (record.decisions as Json[]).find((d) => d.seat === s.actor);
      expect(actor.when_made.delta_s).toBeGreaterThan(0.2);
      for (const m of record.private_messages as Json[])
        costs.push(text(`private message ${m.number}`, m.message));
      for (const r of readings)
        expect(found(flat(r, s), costs), `${s.condition} session, sealed`).toEqual([]);
    }
  });
});
