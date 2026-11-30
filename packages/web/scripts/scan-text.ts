/**
 * Lists the descriptive text left on every view of both bundles (DESIGN.md section 19: labels,
 * numbers and tooltips, never sentences): each visible block of our own text of five words or more,
 * or one that ends in a full stop. Reads the bundles `pnpm showcase:fixture` assembles; the pages
 * run offline from disk. The agents' own words (radio, steps, reasoning) are data and are listed
 * apart only when `--all` is given.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/scan-text.ts [--all]
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium, type Page } from '@playwright/test';
import type { Showcase, ShowcaseLab } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
const SHOW = process.env.GT3_BUNDLE ?? join(repo, '.tmp', 'showcase-fixture-3');
const LAB = join(repo, '.tmp', 'lab-fixture');
const all = process.argv.includes('--all');
if (!existsSync(join(SHOW, 'index.html'))) throw new Error('Run pnpm showcase:fixture first.');

function readData<T>(dir: string, file: string): T {
  let out: unknown;
  runInNewContext(readFileSync(join(dir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
    __gt3Lab: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out as T;
}

/** The selectors whose text is the agents' or the drivers' own words, not ours. */
const DATA = [
  '.al',
  '.al-item',
  '[data-testid="activity"]',
  '[data-testid="radio-item"]',
  '[data-testid="agent-step"]',
  '.lsp-card',
  '.dv-call',
  '[data-testid="drive-call"]',
  '[data-testid="activity-item"]',
  '[data-testid="lab-step"]',
  '[data-testid="clamp"]',
  '.ag-step',
  '.lc-job__note',
].join(',');

async function scan(p: Page): Promise<{ text: string; where: string; data: boolean }[]> {
  // A string, so the bundler's helpers never reach the page.
  return p.evaluate(`(${SCAN})(${JSON.stringify(DATA)})`);
}

const SCAN = String.raw`(dataSel) => {
  const blocky = (el) => {
    const d = getComputedStyle(el).display;
    return !d.startsWith('inline') && d !== 'contents';
  };
  const hidden = (el) => {
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden') return true;
      if (e.classList.contains('visually-hidden')) return true;
      if (e.getAttribute('aria-hidden') === 'true' && e.tagName !== 'svg') return true;
      if (e.getAttribute('role') === 'tooltip') return true;
    }
    const r = el.getBoundingClientRect();
    return r.width < 2 || r.height < 2;
  };
  const seen = new Set();
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!n.textContent || !n.textContent.trim()) continue;
    let el = n.parentElement;
    while (el && !blocky(el) && el.tagName !== 'text') el = el.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    if (hidden(el)) continue;
    const parts = [];
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = tw.nextNode(); t; t = tw.nextNode()) {
      let ok = true;
      for (let e = t.parentElement; e && e !== el; e = e.parentElement)
        if (e.classList.contains('visually-hidden') || getComputedStyle(e).display === 'none') ok = false;
      if (ok) parts.push(t.textContent);
    }
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    const words = text.split(' ').filter((w) => /[a-z]/i.test(w)).length;
    if (words < 5 && !/[a-z]{3,}\.$/i.test(text)) continue;
    const path = [];
    for (let e = el; e && path.length < 3; e = e.parentElement) {
      const id = e.getAttribute('data-testid');
      const cls = (e.getAttribute('class') || '').split(' ')[0];
      path.push(id ? '[' + id + ']' : cls ? '.' + cls : e.tagName.toLowerCase());
    }
    out.push({ text: text.slice(0, 220), where: path.join(' < '), data: !!el.closest(dataSel) });
  }
  return out;
}`;

const browser = await chromium.launch();
async function view(
  root: string,
  page0: string,
  hash: string,
  name: string,
  ready: string,
  step?: (p: Page) => Promise<void>,
) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, offline: true });
  const p = await ctx.newPage();
  await p.goto(pathToFileURL(join(root, page0)).href + hash);
  await p.getByTestId(ready).and(p.locator('[data-state="ready"]')).waitFor();
  if (step) await step(p);
  await p.waitForTimeout(900);
  const found = (await scan(p)).filter((f) => all || !f.data);
  console.log(`\n=== ${name} (${found.length})`);
  for (const f of found) console.log(`${f.data ? '  [data] ' : '  '}${f.text}\n      ${f.where}`);
  await ctx.close();
}

const index = readData<Showcase>(SHOW, 'data/index.js');
const team = index.teams.find((t) => t.car_id !== null) ?? index.teams[0]!;
const driven =
  index.teams.find(
    (t) =>
      readData<{ driving?: { state?: string } | null }>(SHOW, t.document).driving?.state ===
      'finished',
  ) ?? null;
const S = (hash: string, name: string, step?: (p: Page) => Promise<void>, root = SHOW) =>
  view(root, 'index.html', hash, name, 'showcase', step);
/** Reveal every team: the switch is the analysis's (and a dashboard's), not the first screen's. */
const revealAll = async (p: Page) => {
  await p.getByTestId('open-analysis').click();
  await p.getByTestId('analysis').waitFor();
  await p.getByTestId('reveal-all').click();
};
const revealTeam = async (p: Page) => {
  await p.getByTestId('guess-open').click();
  await p.getByTestId('reveal-team').click();
  await p.keyboard.press('Escape');
};
const replay = async (p: Page) => {
  await p.getByTestId('open-replay').click();
  await p.getByTestId('build-player').waitFor();
  await p.getByTestId('player-toggle').click();
  await p.getByTestId('player-scrubber').focus();
  await p.keyboard.press('End');
};
const eachAgent = (revealed: boolean, record: boolean) => async (p: Page) => {
  if (revealed) await revealTeam(p);
  await replay(p);
  const keys = await p
    .getByTestId('agent-strip')
    .locator('option')
    .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  for (const k of keys.slice(1)) {
    await p.getByTestId('agent-strip').selectOption(k);
    if (record && (await p.getByTestId('agent-view-record').count()))
      await p.getByTestId('agent-view-record').click();
    await p.waitForTimeout(200);
    const found = (await scan(p)).filter((f) => all || !f.data);
    console.log(`  -- agent ${k}${record ? ' record' : ''}`);
    for (const f of found) console.log(`    ${f.text}\n        ${f.where}`);
  }
};

await S('#/', 'first');
await S('#/', 'first, all revealed', async (p) => {
  await revealAll(p);
  await p.getByTestId('back-to-board').click();
});
await S(`#/team/${team.session_id}`, 'dashboard');
await S(`#/team/${team.session_id}`, 'dashboard, revealed', revealTeam);
await S(`#/team/${team.session_id}`, 'replay popup', replay);
await S(`#/team/${team.session_id}`, 'replay popup, revealed', async (p) => {
  await revealTeam(p);
  await replay(p);
});
await S(`#/team/${team.session_id}`, 'replay popup, each agent', eachAgent(false, false));
await S(`#/team/${team.session_id}`, 'replay popup, each agent revealed', eachAgent(true, false));
await S(`#/team/${team.session_id}`, 'replay popup, each agent record', eachAgent(true, true));
await S(`#/team/${team.session_id}`, 'inquiry', async (p) => {
  await revealTeam(p);
  await p.getByTestId('open-inquiry').click();
  await p.getByTestId('inquiry').waitFor();
});
await S('#/analysis', 'analysis');
await S(`#/team/${team.session_id}`, 'analysis, one revealed', async (p) => {
  await revealTeam(p);
  await p.goto(p.url().replace(/#.*$/, '#/analysis'));
  await p.getByTestId('analysis').waitFor();
});
await S('#/', 'analysis, all revealed', async (p) => {
  await revealAll(p);
  for (const r of await p.getByTestId('model-row').all()) await r.locator('button').click();
});
for (const v of ['time', 'votes', 'reasons', 'use', 'teamwork', 'monitors'])
  await S('#/', `analysis table ${v}`, async (p) => {
    await revealAll(p);
    await p.getByTestId(`table-view-${v}`).click();
  });
if (driven) await S(`#/team/${driven.session_id}/drive`, 'drive');
const B2 = join(repo, '.tmp', 'showcase-fixture');
if (existsSync(join(B2, 'index.html'))) await S('#/analysis', 'analysis, format 2', undefined, B2);

if (existsSync(join(LAB, 'index.html'))) {
  const lab = readData<ShowcaseLab>(LAB, 'data/lab-index.js');
  const top = lab.leaderboard.find((r) => r.rank === 1)!;
  const L = (hash: string, name: string, step?: (p: Page) => Promise<void>) =>
    view(LAB, 'index.html', hash, name, 'lab-page', step);
  const key = top.lab_id ?? 'reference';
  await L('#/', 'lab board');
  await L(`#/lab/${key}`, 'lab entry');
  await L('#/lab/reference', 'lab reference');
  const un = lab.leaderboard.find((r) => !r.submitted);
  if (un) await L(`#/lab/${un.lab_id}`, 'lab unsubmitted');
  await L(`#/lab/${key}/steps`, 'lab steps');
  const docFile = top.document;
  const doc = readData<{ replays: { run_id: string }[] }>(LAB, docFile);
  if (doc.replays[0]) await L(`#/lab/${key}/race/${doc.replays[0].run_id}`, 'lab race');
}
await browser.close();
