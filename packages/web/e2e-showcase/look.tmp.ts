import { chromium } from '@playwright/test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const repo = join(import.meta.dirname, '..', '..', '..');
const out = join(repo, '.tmp', 'look');
const dir = process.env.LOOK_DIR ?? 'real-mine';
const page0 = pathToFileURL(join(repo, '.tmp', dir, 'index.html')).href;
const [w, h, hash, ...steps] = process.argv.slice(2);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: Number(w), height: Number(h) }, offline: true });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('page error:', e.message));
await page.goto(page0 + (hash ?? ''));
await page.waitForTimeout(900);
for (const s of steps) {
  const [op, arg, arg2] = s.split('::');
  if (op === 'click') await page.locator(arg!).first().click();
  else if (op === 'hover') await page.locator(arg!).first().hover();
  else if (op === 'press') await page.keyboard.press(arg!);
  else if (op === 'type') await page.keyboard.type(arg!);
  else if (op === 'wait') await page.waitForTimeout(Number(arg));
  else if (op === 'eval') console.log(await page.evaluate(arg!));
  else if (op === 'shot') await page.screenshot({ path: join(out, `${arg}.png`), fullPage: arg2 === 'full' });
}
await browser.close();
