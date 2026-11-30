/**
 * SPEC "Embedding", checked the way a blog post would embed a bundle: the bundle's folder copied
 * under a folder of a static site (`/post/embed/<name>/`), served over http by a server written here
 * that logs every request, and opened in a page whose context aborts and records every request to
 * any other origin. Nothing here knows the page's markup: views are reached with the keyboard by
 * what the focused element says, a drawn canvas is told from a still one by its pixels, and a view
 * is identified by its URL hash and what it shows.
 */
import { createServer, type Server } from 'node:http';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { repoRoot } from '../../gates/support/product.js';

export const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate11');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

export interface Site {
  /** http://127.0.0.1:<port> */
  origin: string;
  /** The folder the bundle is served from, with slashes: `/post/embed/<name>/`. */
  base: string;
  /** Every path requested, in order. */
  requests: string[];
  close(): Promise<void>;
}

/** Copies a bundle under a site folder and serves the site. */
export async function serveBundle(bundleDir: string, name: string): Promise<Site> {
  const root = join(repoRoot, '.tmp', 'qa', `gate11-site-${randomBytes(3).toString('hex')}`);
  const folder = join(root, 'post', 'embed', name);
  mkdirSync(folder, { recursive: true });
  cpSync(bundleDir, folder, { recursive: true });
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent((req.url ?? '/').split('?')[0]!);
    requests.push(path);
    const file = normalize(join(root, path));
    if (!file.startsWith(root + sep) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    base: `/post/embed/${name}/`,
    requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export interface Embedded {
  context: BrowserContext;
  page: Page;
  /** Requests to any other origin (aborted). */
  outside: string[];
  errors: string[];
  close(): Promise<void>;
}

export async function openEmbedded(
  browser: Browser,
  site: Site,
  path: string,
  viewport: { width: number; height: number },
): Promise<Embedded> {
  const context = await browser.newContext({ viewport });
  const outside: string[] = [];
  const errors: string[] = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(site.origin + '/')) return route.continue();
    if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    outside.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(site.origin + site.base + path);
  await page.waitForLoadState('networkidle');
  return { context, page, outside, errors, close: () => context.close() };
}

/** The paths the site served that are outside the bundle's folder. */
export function outsideFolder(site: Site): string[] {
  return site.requests.filter((p) => !p.startsWith(site.base));
}

/**
 * The page fills the viewport and its stage is whole in the frame as the view opens: no sideways
 * scroll, its top element as wide as the viewport and at least as tall, and the largest canvas (the
 * stage), where the view has one, inside the viewport without the viewer scrolling (a view may place
 * itself on opening). Returns the page's own height, for the report.
 */
export async function fillsWithStageWhole(page: Page, what: string): Promise<number> {
  const m = await page.evaluate(() => {
    const d = document.documentElement;
    const top = [...document.body.children]
      .filter((e) => !(e instanceof HTMLScriptElement))
      .map((e) => e.getBoundingClientRect())
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];
    const stage = [...document.querySelectorAll('canvas')]
      .map((c) => c.getBoundingClientRect())
      .sort((a, b) => b.width * b.height - a.width * a.height)[0];
    return {
      innerW: window.innerWidth,
      innerH: window.innerHeight,
      scrollY: window.scrollY,
      scrollW: Math.max(d.scrollWidth, document.body.scrollWidth),
      scrollH: Math.max(d.scrollHeight, document.body.scrollHeight),
      top: top ? { x: top.x, y: top.y, w: top.width, h: top.height } : null,
      stage: stage ? { x: stage.x, y: stage.y, w: stage.width, h: stage.height } : null,
    };
  });
  const at = JSON.stringify(m);
  expect(m.scrollW, `${what}: the page scrolls sideways (${at})`).toBeLessThanOrEqual(m.innerW + 1);
  expect(m.top, `${what}: nothing on the page`).not.toBeNull();
  expect(Math.abs(m.top!.w - m.innerW), `${what}: the page's width (${at})`).toBeLessThanOrEqual(1);
  expect(m.top!.h, `${what}: the page's height (${at})`).toBeGreaterThanOrEqual(m.innerH - 1);
  if (m.stage) {
    const s = m.stage;
    expect(s.x, `${what}: the stage starts left of the frame (${at})`).toBeGreaterThanOrEqual(-1);
    expect(s.y, `${what}: the stage starts above the frame (${at})`).toBeGreaterThanOrEqual(-1);
    expect(s.x + s.w, `${what}: the stage runs past the right edge (${at})`).toBeLessThanOrEqual(
      m.innerW + 1,
    );
    expect(s.y + s.h, `${what}: the stage runs below the first screen (${at})`).toBeLessThanOrEqual(
      m.innerH + 1,
    );
  }
  return m.scrollH;
}

/** What the focused element says: its label, text, title, and where it links to. */
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) return '';
    return [
      e.getAttribute('aria-label') ?? '',
      e.innerText ?? '',
      e.getAttribute('title') ?? '',
      e.getAttribute('href') ?? '',
    ]
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  });
}

/** Presses Tab until the focused element says `what`; returns what it said. Keyboard only. */
export async function tabTo(page: Page, what: RegExp, max = 250): Promise<string> {
  const seen: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const text = await focused(page);
    if (what.test(text)) return text;
    if (text) seen.push(text.slice(0, 60));
  }
  throw new Error(
    `Tab never reached ${what}; it reached: ${[...new Set(seen)].slice(0, 40).join(' | ')}`,
  );
}

/** Tab to it, press Enter, and wait for the hash to change; returns the new hash. */
export async function enter(page: Page, what: RegExp): Promise<string> {
  const before = await page.evaluate(() => location.hash);
  await tabTo(page, what);
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => location.hash), { timeout: 15_000 }).not.toBe(before);
  await page.waitForTimeout(500);
  return page.evaluate(() => location.hash);
}

/** The largest canvas on the page, as PNG bytes. */
export async function canvasShot(page: Page): Promise<Buffer> {
  const canvases = page.locator('canvas');
  const n = await canvases.count();
  expect(n, 'a canvas').toBeGreaterThan(0);
  let best = 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const b = await canvases.nth(i).boundingBox();
    if (b && b.width * b.height > area) {
      area = b.width * b.height;
      best = i;
    }
  }
  return canvases.nth(best).screenshot();
}

/** Whether the canvas changes over `ms`. */
export async function moving(page: Page, ms = 1500): Promise<boolean> {
  const a = await canvasShot(page);
  await page.waitForTimeout(ms);
  const b = await canvasShot(page);
  return !a.equals(b);
}

/** Makes the page hidden (or visible) as a browser does when its tab is in the background. */
export async function setHidden(page: Page, hidden: boolean): Promise<void> {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (h ? 'hidden' : 'visible'),
    });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/** Starts the replay with the keyboard if it is not already playing. */
export async function ensurePlaying(page: Page): Promise<void> {
  if (await moving(page, 1200)) return;
  for (const key of ['Space', 'k']) {
    await page.keyboard.press(key);
    if (await moving(page, 1200)) return;
  }
  await tabTo(page, /\bplay\b/i);
  await page.keyboard.press('Enter');
  expect(await moving(page, 1200), 'the replay plays').toBe(true);
}

export async function shot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}
