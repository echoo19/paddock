// Scratch: open a bundle from disk at a size, run steps, take shots. Not committed.
import { chromium } from '@playwright/test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [dir, w, h, hash, ...steps] = process.argv.slice(2);
const out = join(import.meta.dirname, '..', '..', '..', '.tmp', 'look');
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: Number(w), height: Number(h) } });
await p.goto(pathToFileURL(join(dir!, 'index.html')).href + hash);
await p.waitForTimeout(700);
for (const s of steps) {
  const [op, a, c] = s.split('::');
  if (op === 'click') await p.locator(a!).first().click();
  else if (op === 'press') await p.keyboard.press(a!);
  else if (op === 'type') await p.keyboard.type(a!);
  else if (op === 'wait') await p.waitForTimeout(Number(a));
  else if (op === 'go') {
    await p.evaluate((x) => (location.hash = x), a!);
    await p.waitForTimeout(500);
  } else if (op === 'scroll') {
    await p.evaluate((y) => window.scrollTo(0, Number(y)), a!);
    await p.waitForTimeout(200);
  } else if (op === 'into') {
    await p.locator(a!).first().scrollIntoViewIfNeeded();
    await p.waitForTimeout(200);
  } else if (op === 'eval') console.log(await p.evaluate(a!));
  else if (op === 'shot') {
    await p.waitForTimeout(150);
    await p.screenshot({ path: join(out, `${a}.png`), fullPage: c === 'full' });
  }
}
await b.close();
