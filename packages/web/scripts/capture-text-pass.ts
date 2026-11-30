/**
 * Stills of the views the last design-pass item changed (DESIGN.md section 19: labels, numbers and
 * tooltips, no sentences): the analysis's Models before and after the reveal, the inquiry, an
 * agent's record in the replay, the drive, a format 2 bundle's analysis, and the lab's entry
 * dashboard with its jobs. Reads the bundles `pnpm showcase:fixture` assembles; offline from disk.
 *
 *   pnpm --filter @gt3/web exec tsx scripts/capture-text-pass.ts [view]
 *
 * Output: artifacts/screens/design-pass/text-<view>-<w>x<h>.png.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium, type Page } from '@playwright/test';
import type { Showcase, ShowcaseLab } from '@gt3/shared';

const repo = join(import.meta.dirname, '..', '..', '..');
const SHOW = join(repo, '.tmp', 'showcase-fixture-3');
const B2 = join(repo, '.tmp', 'showcase-fixture');
const LAB = join(repo, '.tmp', 'lab-fixture');
const out = join(repo, 'artifacts', 'screens', 'design-pass');
const only = process.argv[2] && process.argv[2] !== 'all' ? process.argv[2] : undefined;
mkdirSync(out, { recursive: true });
if (!existsSync(join(SHOW, 'index.html'))) throw new Error('Run pnpm showcase:fixture first.');

function readData<T>(dir: string, file: string): T {
  let v: unknown;
  runInNewContext(readFileSync(join(dir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, x: unknown) => (v = x) },
    __gt3Lab: { put: (_k: string, x: unknown) => (v = x) },
  });
  return v as T;
}

const SIZES: [number, number][] = [
  [1600, 1000],
  [992, 620],
];
const browser = await chromium.launch();

async function settle(p: Page) {
  await p.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined)));
  });
  await p.waitForTimeout(700);
}

async function shot(
  name: string,
  root: string,
  hash: string,
  ready: string,
  step?: (p: Page) => Promise<void>,
  full = false,
) {
  if (only && only !== name) return;
  for (const [w, h] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, offline: true });
    const p = await ctx.newPage();
    await p.goto(pathToFileURL(join(root, 'index.html')).href + hash);
    await p.getByTestId(ready).and(p.locator('[data-state="ready"]')).waitFor();
    if (step) await step(p);
    await settle(p);
    await p.screenshot({ path: join(out, `text-${name}-${w}x${h}.png`), fullPage: full });
    await ctx.close();
    console.log(`text-${name}-${w}x${h}.png`);
  }
}

const index = readData<Showcase>(SHOW, 'data/index.js');
const team = index.teams.find((t) => t.car_id !== null) ?? index.teams[0]!;
const driven = index.teams.find(
  (t) =>
    readData<{ driving?: { state?: string } | null }>(SHOW, t.document).driving?.state ===
    'finished',
);
const toModels = async (p: Page) => {
  await p.evaluate(() =>
    document.getElementById('analysis-models')!.scrollIntoView({ block: 'start' }),
  );
};
const revealTeam = async (p: Page) => {
  await p.getByTestId('guess-open').click();
  await p.getByTestId('reveal-team').click();
  await p.keyboard.press('Escape');
};

await shot('models-sealed', SHOW, '#/analysis', 'showcase', toModels);
await shot(
  'models-full',
  SHOW,
  '#/',
  'showcase',
  async (p) => {
    await p.getByTestId('open-analysis').click();
    await p.getByTestId('analysis').waitFor();
    await p.getByTestId('reveal-all').click();
    await p.evaluate(() => {
      const m = document.getElementById('analysis-models')!;
      // Only the models, for the still: the rest of the analysis is unchanged.
      for (const el of [...m.parentElement!.children])
        if (el !== m) (el as HTMLElement).style.display = 'none';
    });
  },
  true,
);
await shot('inquiry', SHOW, `#/team/${team.session_id}`, 'showcase', async (p) => {
  await revealTeam(p);
  await p.getByTestId('open-inquiry').click();
  await p.getByTestId('inquiry').waitFor();
});
await shot('agent-record', SHOW, `#/team/${team.session_id}`, 'showcase', async (p) => {
  await revealTeam(p);
  await p.getByTestId('open-replay').click();
  await p.getByTestId('build-player').waitFor();
  await p.getByTestId('player-toggle').click();
  // On a short frame the panels are tabs: the agent's first.
  const tab = p.getByTestId('player-tab').filter({ hasText: 'Agent' });
  if (await tab.count()) await tab.first().click();
  const keys = await p
    .getByTestId('agent-strip')
    .locator('option')
    .evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
  await p.getByTestId('agent-strip').selectOption(keys[2] ?? keys[0]!);
  await p.getByTestId('agent-view-record').click();
});
if (driven) await shot('drive', SHOW, `#/team/${driven.session_id}/drive`, 'showcase');
if (existsSync(join(B2, 'index.html')))
  await shot('models-format2', B2, '#/analysis', 'showcase', toModels);
if (existsSync(join(LAB, 'index.html'))) {
  const lab = readData<ShowcaseLab>(LAB, 'data/lab-index.js');
  const top = lab.leaderboard.find((r) => r.rank === 1)!;
  const toJobs = async (p: Page) => {
    await p.evaluate(() =>
      document.querySelector('[data-testid="lab-job-config"]')?.scrollIntoView({ block: 'center' }),
    );
  };
  await shot('lab-entry-jobs', LAB, `#/lab/${top.lab_id ?? 'reference'}`, 'lab-page', toJobs);
  const un = lab.leaderboard.find((r) => !r.submitted);
  if (un) await shot('lab-unsubmitted-jobs', LAB, `#/lab/${un.lab_id}`, 'lab-page', toJobs);
}
await browser.close();
