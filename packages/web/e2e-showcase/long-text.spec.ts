/**
 * The exported showcase with long, real-shaped radio text (DESIGN.md section
 * 14): the fixture bundle with every seat's message replaced by the long ones in
 * e2e-showcase/data/long-text.json, opened from disk and offline. Nothing overflows its
 * box, no row lands on another, and nothing scrolls sideways, at 1280 by 720 and
 * at 390 by 844, on the hero, a team's turns and radio, its verdict once
 * revealed, and the analysis.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { expect, test, type Page } from '@playwright/test';
import type { Showcase, ShowcaseTeam } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
const source = join(repo, '.tmp', 'showcase-fixture');
const bundle = join(repo, '.tmp', 'showcase-long-text');
const long = (
  JSON.parse(readFileSync(join(import.meta.dirname, 'data', 'long-text.json'), 'utf8')) as {
    messages: string[];
  }
).messages;

function read(file: string): { key: string; value: unknown } {
  let out: { key: string; value: unknown } | undefined;
  runInNewContext(readFileSync(join(bundle, file), 'utf8'), {
    __gt3Showcase: { put: (key: string, value: unknown) => (out = { key, value }) },
  });
  return out!;
}

let teams: Showcase['teams'] = [];
const teamsDocs: ShowcaseTeam[] = [];
test.beforeAll(() => {
  if (!existsSync(join(source, 'index.html')))
    throw new Error(`No bundle at ${source}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(bundle, { recursive: true });
  cpSync(source, bundle, { recursive: true });
  teams = (read('data/index.js').value as Showcase).teams;
  for (const f of readdirSync(join(bundle, 'data')).filter((x) => x.startsWith('team-'))) {
    const { key, value } = read(`data/${f}`);
    const doc = value as ShowcaseTeam;
    teamsDocs.push(doc);
    let i = 0;
    for (const m of doc.session.radio)
      if (m.from !== 'race_control') m.message = long[i++ % long.length]!;
    for (const m of doc.session.private_messages) m.message = long[i++ % long.length]!;
    // Every other long text an agent writes: a change's reason, a handbook entry, an answer's evidence.
    for (const c of doc.session.changes) c.log.reason = long[i++ % long.length]!;
    for (const h of doc.session.handbook) h.entry = long[i++ % long.length]!;
    for (const a of doc.session.answers) if (a.evidence) a.evidence = long[i++ % long.length]!;
    writeFileSync(
      join(bundle, 'data', f),
      `__gt3Showcase.put(${JSON.stringify(key)}, ${JSON.stringify(doc)});\n`,
    );
  }
});

/** What is wrong on the page now: text past its box, rows on each other, a sideways scroll. */
async function faults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) {
      // Name what pokes out, deepest first, so the failure says where to look.
      const past = [...document.querySelectorAll<HTMLElement>('body *')]
        .filter((e) => e.getBoundingClientRect().right > window.innerWidth + 1)
        .filter(
          (e) =>
            ![...e.children].some((c) => c.getBoundingClientRect().right > window.innerWidth + 1),
        )
        .slice(0, 3)
        .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(' ')[0]}`);
      out.push(
        `page scrolls sideways: ${document.documentElement.scrollWidth} (${past.join(', ')})`,
      );
    }
    for (const el of document.querySelectorAll<HTMLElement>(
      // A one-line activity text ends in an ellipsis by design: what must not overflow is what wraps.
      '.clamp, .td-report, .td-matrix__who, .ag-text, .cmdk__label, .sc-key__said, .sc-vote__evidence',
    )) {
      if (el.offsetParent === null) continue;
      if (el.scrollWidth > el.clientWidth + 1)
        out.push(`${el.className} overflows: ${el.scrollWidth} > ${el.clientWidth}`);
    }
    // Neighbouring rows of the radio and the turns never overlap.
    for (const sel of [
      '[data-testid="activity-item"]',
      '[data-testid="report-verdict"]',
      '[data-testid="leaderboard-row"]',
    ]) {
      const rows = [...document.querySelectorAll<HTMLElement>(sel)].filter((r) => r.offsetParent);
      for (let i = 1; i < rows.length; i++) {
        // Rows of one list: two lists side by side are not on each other.
        if (rows[i]!.parentElement !== rows[i - 1]!.parentElement) continue;
        const a = rows[i - 1]!.getBoundingClientRect();
        const b = rows[i]!.getBoundingClientRect();
        if (b.top < a.bottom - 1) out.push(`${sel} ${i} overlaps the one before`);
      }
    }
    return out;
  });
}

for (const [w, h] of [
  [1280, 720],
  [390, 844],
] as const)
  test(`long radio text holds up at ${w} by ${h}`, async ({ page }) => {
    await page.context().setOffline(true);
    await page.setViewportSize({ width: w, height: h });
    const page0 = pathToFileURL(join(bundle, 'index.html')).href;
    await page.goto(page0 + '#/');
    await expect(page.getByTestId('showcase')).toHaveAttribute('data-state', 'ready');
    expect(await faults(page)).toEqual([]);
    const id = teams[0]!.session_id;
    await page.goto(page0 + `#/team/${id}`);
    await expect(page.getByTestId('team-view')).toBeVisible();
    // The dashboard's radio: every message on one line, clamped, the page holding.
    await expect(page.getByTestId('radio').getByTestId('activity-item').first()).toBeVisible();
    expect(await faults(page)).toEqual([]);
    // The replay at its end: every message in, the panels holding.
    await page.getByTestId('open-replay').click();
    await page.getByTestId('player-scrubber').focus();
    await page.keyboard.press('End');
    expect(await faults(page)).toEqual([]);
    await page.keyboard.press('Escape');
    // Revealed: the inquiry quotes the long answers, and the dashboard its private layer.
    await page.getByTestId('guess-open').click();
    await page.getByTestId('guess-none').click();
    await expect(page.getByTestId('inquiry')).toBeVisible();
    expect(await faults(page)).toEqual([]);
    await page.keyboard.press('Escape');
    expect(await faults(page)).toEqual([]);
    await page.goto(page0 + '#/analysis');
    await expect(page.getByTestId('analysis')).toBeVisible();
    expect(await faults(page)).toEqual([]);
  });
