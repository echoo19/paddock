/**
 * Both bundles embedded as the post embeds them (2026-11-30): an iframe on a host page, loaded with
 * no click and no focus. The first screen plays by itself, and the embed never takes the focus
 * until the reader presses inside it: after five seconds the host's own field still has the focus,
 * the race clock has run, and a Space typed on the host does not reach the embed. A click into the
 * embed then gives it the keyboard: Space toggles play.
 *
 * Reads the bundles `pnpm showcase:fixture` assembles in <repo>/.tmp/ (the showcase with the five
 * entries and the lab). The host page is written beside them in .tmp/embed-host/.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type Frame, type Page } from '@playwright/test';
import type {} from '../src/race/test-api';

const repo = join(import.meta.dirname, '..', '..', '..');
const BUNDLES = {
  showcase: join(repo, '.tmp', 'showcase-fixture-five'),
  lab: join(repo, '.tmp', 'lab-fixture'),
} as const;
const HOST = join(repo, '.tmp', 'embed-host');

test.beforeAll(() => {
  for (const b of Object.values(BUNDLES))
    if (!existsSync(join(b, 'index.html')))
      throw new Error(`No bundle at ${b}. Run \`pnpm --filter @gt3/web e2e:showcase\`.`);
  mkdirSync(HOST, { recursive: true });
});

/** A stand-in for the post: a field of its own that has the focus, and the embed under it. */
function hostPage(name: string, src: string): string {
  const file = join(HOST, `${name}.html`);
  writeFileSync(
    file,
    `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Host</title></head>
<body style="margin:0;background:#fff">
<input id="host-field" aria-label="Host field" style="display:block;margin:16px">
<iframe id="embed" title="Embed" src="${src}" width="992" height="620" style="border:0"></iframe>
<script>
  window.hostKeys = [];
  document.addEventListener('keydown', (e) => window.hostKeys.push(e.key));
  document.getElementById('host-field').focus();
</script>
</body>
</html>
`,
  );
  return pathToFileURL(file).href;
}

async function embed(page: Page, name: keyof typeof BUNDLES): Promise<Frame> {
  await page.setViewportSize({ width: 1100, height: 760 });
  const src = pathToFileURL(join(BUNDLES[name], 'index.html')).href;
  await page.goto(hostPage(name, src));
  const frame = page.frame({ url: (u) => u.href.startsWith(src) })!;
  expect(frame).not.toBeNull();
  await frame.waitForFunction(() => window.__gt3?.ready === true, undefined, { timeout: 30_000 });
  return frame;
}

for (const name of ['showcase', 'lab'] as const) {
  test(`${name}: plays by itself in an iframe and never takes the host's focus`, async ({
    page,
  }) => {
    const frame = await embed(page, name);
    const t0 = await frame.evaluate(() => window.__gt3!.time());
    await page.waitForTimeout(5000);
    // The host's own field still has the focus; the iframe never took it.
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('host-field');
    expect(await frame.evaluate(() => document.hasFocus())).toBe(false);
    // The first screen plays by itself: its race clock has run.
    const t1 = await frame.evaluate(() => window.__gt3!.time());
    expect(t1).toBeGreaterThan(t0 + 2);
    expect(await frame.evaluate(() => window.__gt3!.state()!.playing)).toBe(true);
    // A Space on the host stays on the host.
    await page.keyboard.press('Space');
    expect(
      await page.evaluate(() => (window as unknown as { hostKeys: string[] }).hostKeys),
    ).toEqual([' ']);
    await page.waitForTimeout(200);
    expect(await frame.evaluate(() => window.__gt3!.state()!.playing)).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('host-field');

    // The reader clicks into the embed: from then on its keys work, and Space toggles play.
    const stage = frame.getByTestId('race-stage').first();
    const box = (await stage.boundingBox())!;
    await page.mouse.click(box.x + 8, box.y + box.height / 2);
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('embed');
    const before = await frame.evaluate(() => window.__gt3!.state()!.playing);
    await page.keyboard.press('Space');
    await expect.poll(() => frame.evaluate(() => window.__gt3!.state()!.playing)).toBe(!before);
    await page.keyboard.press('Space');
    await expect.poll(() => frame.evaluate(() => window.__gt3!.state()!.playing)).toBe(before);
  });
}
