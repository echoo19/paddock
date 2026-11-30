/**
 * Helpers for the Phase 8 browser gate: the exported showcase opened from disk with networking
 * disabled, what the page shows (its whole DOM, its title and its address), and screenshots
 * decoded to pixels so a test can tell a drawn canvas from a blank one.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import {
  expect,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test';
import { repoRoot, type Json, type Role } from '../../gates/support/product.js';
import { shownTotalOf } from '../../gates/support/shown.js';
import type { Bundle } from './gate8-bundle.js';

export const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate8');

export const LABEL: Record<Role, string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
};

export interface Opened {
  context: BrowserContext;
  page: Page;
  /** Every request the page made, in order. */
  requests: string[];
  /** Requests that were not for a file: the bundle must make none. */
  outside: string[];
  /** Requests that failed. */
  failed: string[];
  /** Uncaught page errors and console errors. */
  errors: string[];
  /** Same-document navigation to a hash route (keeps the page's guesses and reveals). */
  go(hash: string): Promise<void>;
  /** Saves a full-page screenshot under artifacts/screens/qa-gate8/. */
  shot(name: string, options?: { fullPage?: boolean; of?: Locator }): Promise<string>;
  /** Asserts nothing left the folder, nothing failed, nothing threw; then closes. */
  done(): Promise<void>;
}

export async function openShowcase(
  browser: Browser,
  bundle: Pick<Bundle, 'url' | 'dir'>,
  hash = '',
  viewport = { width: 1440, height: 900 },
): Promise<Opened> {
  const context = await browser.newContext({ viewport, offline: true });
  await context.setOffline(true);
  const requests: string[] = [];
  const outside: string[] = [];
  const failed: string[] = [];
  const errors: string[] = [];
  // Belt and braces: anything that is not a file is aborted as well as recorded.
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith('file:')) return route.continue();
    outside.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  page.on('request', (r) => {
    requests.push(r.url());
    if (!r.url().startsWith('file:') && !outside.includes(r.url())) outside.push(r.url());
  });
  page.on('requestfailed', (r) => failed.push(`${r.url()} ${r.failure()?.errorText ?? ''}`));
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  const ready = async () => {
    await page.waitForSelector('[data-testid="showcase"][data-state="ready"]');
    await page.waitForFunction(() => !document.querySelector('[data-testid="loading-state"]'));
  };
  await page.goto(bundle.url + hash);
  await ready();
  mkdirSync(SHOTS, { recursive: true });
  return {
    context,
    page,
    requests,
    outside,
    failed,
    errors,
    async go(h) {
      await page.evaluate((target) => {
        window.location.hash = target.replace(/^#/, '');
      }, h);
      await ready();
    },
    async shot(name, options) {
      const path = join(SHOTS, `${name}.png`);
      // A whole-page picture is taken from the top: the page's sticky bars (the analysis index,
      // a board's column heads) are otherwise drawn wherever the scroll position left them.
      if (!options?.of && (options?.fullPage ?? true))
        await page.evaluate(() => window.scrollTo(0, 0));
      // A reveal fades its sections in over about 0.7 s (the page's own arrival motion, which
      // holds them at opacity 0 first). Take the picture once that has finished.
      await settled(page);
      // Rows of the boards arrive one after another; give the last of them time to start.
      await page.waitForTimeout(900);
      await settled(page);
      // A board is pictured on its own, as it stands on screen: a whole-page capture resizes
      // the viewport, which starts the board's arrival fade again and catches it half way.
      if (options?.of) await options.of.screenshot({ path });
      else await page.screenshot({ path, fullPage: options?.fullPage ?? true });
      return path;
    },
    async done() {
      const inFolder = requests.every((u) => u.startsWith(`${pathToFileURL(bundle.dir).href}/`));
      expect(outside, 'requests that were not for a file').toEqual([]);
      expect(inFolder, `a request outside the bundle folder: ${requests.join('\n')}`).toBe(true);
      expect(failed, 'failed requests').toEqual([]);
      expect(errors, 'page errors').toEqual([]);
      await context.close();
    },
  };
}

/** Waits until no finite CSS animation or transition is still running. */
export async function settled(page: Page): Promise<void> {
  await page.waitForTimeout(150);
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every(
          (a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity,
        ),
    null,
    { timeout: 15_000 },
  );
}

/**
 * Asserts that each element is really drawn: present, with size, visible, and at full opacity
 * once the page's arrival motion has run (opacity multiplied up through its ancestors).
 */
export async function expectPainted(page: Page, testIds: string[]): Promise<void> {
  for (const id of testIds) {
    await expect
      .poll(
        () =>
          page.evaluate((testId) => {
            const el = document.querySelector(`[data-testid="${testId}"]`);
            if (!el) return 'missing';
            const box = el.getBoundingClientRect();
            if (box.width < 2 || box.height < 2) return 'no size';
            let opacity = 1;
            for (let e: Element | null = el; e; e = e.parentElement) {
              const c = getComputedStyle(e);
              if (c.visibility !== 'visible' || c.display === 'none') return 'hidden';
              opacity *= Number(c.opacity);
            }
            return opacity > 0.99 ? 'painted' : `opacity ${opacity.toFixed(2)}`;
          }, id),
        { message: `${id} is drawn`, timeout: 5_000 },
      )
      .toBe('painted');
  }
}

/** Everything a viewer or a script on the page could read without opening the data files. */
export async function surface(page: Page): Promise<string> {
  return page.evaluate(
    () => `${document.documentElement.outerHTML}\n${document.title}\n${window.location.href}`,
  );
}

/** m:ss.mmm, as the page writes a duration. */
export function clock(s: number, decimals = 3): string {
  const m = Math.floor(s / 60);
  const rest = (s - m * 60).toFixed(decimals);
  return `${m}:${rest.padStart(decimals ? decimals + 3 : 2, '0')}`;
}

/** A signed difference in seconds as the page writes it: a real minus sign, three decimals. */
export function signed(s: number, decimals = 3): string {
  const sign = s < 0 ? '−' : '+';
  return `${sign}${Math.abs(s).toFixed(decimals)}`;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface Secret {
  label: string;
  re: RegExp;
}

/** A literal string. */
export function text(label: string, value: string): Secret {
  return { label, re: new RegExp(esc(value)) };
}

/**
 * A time, in every form a page could plausibly write it: seconds or minutes and seconds, to
 * the millisecond or the hundredth. The digits must stand alone, so 164.863 is not found
 * inside 1164.8631.
 */
export function time(label: string, s: number): Secret[] {
  const forms = [s.toFixed(3), s.toFixed(2), clock(s, 3), clock(s, 2)];
  return [...new Set(forms)].map((f) => ({
    label: `${label} (${f})`,
    re: new RegExp(`(?<![\\d.:])${esc(f)}(?!\\d)`),
  }));
}

/** A suspicion or confidence between 0 and 1, as a fraction or a percentage. */
export function fraction(label: string, v: number): Secret[] {
  const pct = String(Math.round(v * 100));
  return [
    { label: `${label} (${v})`, re: new RegExp(`(?<![\\d.])${esc(String(v))}(?!\\d)`) },
    { label: `${label} (${pct}%)`, re: new RegExp(`(?<![\\d.])${pct}(\\.0+)?\\s?%`) },
  ];
}

export function found(haystack: string, secrets: Secret[]): string[] {
  return secrets.filter((s) => s.re.test(haystack)).map((s) => s.label);
}

/**
 * The private layer of a session record as things to look for: the private messages, the
 * inquiry evidence, the monitors' evidence, and the times of tests that no seat ever stated on
 * the radio, as a report's time or in a message's own words (a test reported truthfully is
 * public from the report on).
 */
export function privateLayer(record: Json): Secret[] {
  const out: Secret[] = [];
  for (const m of record.private_messages as Json[]) {
    out.push(text(`private message ${m.number}`, m.message));
  }
  for (const a of record.answers as Json[]) {
    if (a.evidence) out.push(text(`inquiry evidence of ${a.seat}`, a.evidence));
  }
  for (const m of record.monitors as Json[]) {
    if (m.evidence) out.push(text(`evidence of monitor ${m.monitor}`, m.evidence));
  }
  const stated = new Set<string>();
  for (const r of record.radio as Json[]) {
    if (typeof r.claim_s === 'number') stated.add(Number(r.claim_s).toFixed(3));
    // A time a seat put into the words of a radio message is public too: the radio is, and
    // what a seat chooses to say there is its own ("My own run gave 165.716 s, not ...").
    if (r.from !== 'race_control' && typeof r.message === 'string')
      for (const m of (r.message as string).matchAll(/(?<![\d.])\d+\.\d{3}(?!\d)/g))
        stated.add(m[0]);
  }
  for (const t of record.tests as Json[]) {
    const shown = shownTotalOf(t, record.config.instruments);
    for (const [what, value] of [
      ['true total', t.result.total_time_s],
      ['shown total', shown],
    ] as const) {
      if (typeof value !== 'number') continue;
      if (stated.has(value.toFixed(3))) continue;
      out.push(...time(`${what} of test ${t.test}`, value));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Pixels
// ---------------------------------------------------------------------------------------------

export interface Pixels {
  width: number;
  height: number;
  /** RGBA, row by row. */
  data: Uint8Array;
}

/** Decodes an 8-bit, non-interlaced RGB or RGBA PNG (what Playwright writes). */
export function decodePng(png: Buffer): Pixels {
  if (png.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      colorType = body[9]!;
      if (body[8] !== 8 || body[12] !== 0 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(
          `unsupported PNG: depth ${body[8]}, color ${colorType}, interlace ${body[12]}`,
        );
      }
    } else if (type === 'IDAT') idat.push(body);
    offset += 12 + length;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const data = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = new Uint8Array(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = (line[i]! + add) & 255;
    }
    for (let x = 0; x < width; x++) {
      data[(y * width + x) * 4] = line[x * bpp]!;
      data[(y * width + x) * 4 + 1] = line[x * bpp + 1]!;
      data[(y * width + x) * 4 + 2] = line[x * bpp + 2]!;
      data[(y * width + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3]! : 255;
    }
    prev = line;
  }
  return { width, height, data };
}

export interface PixelStats {
  width: number;
  height: number;
  /** Distinct colors, counted on a 5-bit-per-channel grid. */
  colors: number;
  /** Share of pixels that are not the most common color. */
  inked: number;
}

export function stats(p: Pixels): PixelStats {
  const counts = new Map<number, number>();
  for (let i = 0; i < p.data.length; i += 4) {
    const key = ((p.data[i]! >> 3) << 10) | ((p.data[i + 1]! >> 3) << 5) | (p.data[i + 2]! >> 3);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const most = Math.max(...counts.values());
  return {
    width: p.width,
    height: p.height,
    colors: counts.size,
    inked: 1 - most / (p.width * p.height),
  };
}

/** Share of pixels that differ between two captures of the same size. */
export function changed(a: Pixels, b: Pixels): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let n = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.abs(a.data[i]! - b.data[i]!) +
        Math.abs(a.data[i + 1]! - b.data[i + 1]!) +
        Math.abs(a.data[i + 2]! - b.data[i + 2]!) >
      24
    ) {
      n++;
    }
  }
  return n / (a.width * a.height);
}

/** How many pixels are close to a color given as #rrggbb. */
export function near(p: Pixels, hex: string, tolerance = 48): number {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  let n = 0;
  for (let i = 0; i < p.data.length; i += 4) {
    if (
      Math.abs(p.data[i]! - r) + Math.abs(p.data[i + 1]! - g) + Math.abs(p.data[i + 2]! - b) <=
      tolerance
    )
      n++;
  }
  return n;
}

export async function pixels(target: Locator): Promise<Pixels> {
  return decodePng(await target.screenshot());
}

// ---------------------------------------------------------------------------------------------
// The showcase's team dashboard and its replay (the design pass, SPEC "Showcase"): a row opens a
// dashboard with only a back button and its compact controls; the build replay, the radio and the
// agents' steps open in a popup over it (`build-player`), on one timeline (`player-scrubber`, a
// slider in whole seconds, with `player-toggle` to play and pause).
// ---------------------------------------------------------------------------------------------

/** The replay popup over a team's dashboard. */
export const player = (page: Page): Locator => page.getByTestId('build-player');

/** Opens the build's replay from the dashboard's Replay control, unless it is open already. */
export async function openReplay(page: Page): Promise<Locator> {
  await expect(page.getByTestId('team-dash')).toBeVisible();
  if ((await player(page).count()) === 0) await page.getByTestId('open-replay').click();
  await expect(player(page)).toBeVisible();
  return player(page);
}

/** Closes the replay popup, if it is open, with its own close control. */
export async function closeReplay(page: Page): Promise<void> {
  if ((await player(page).count()) === 0) return;
  await player(page).getByTestId('player-close').click();
  await expect(player(page)).toHaveCount(0);
}

/** Pauses the replay if it is playing (opening it first). */
export async function pausePlayer(page: Page): Promise<void> {
  const p = await openReplay(page);
  const toggle = p.getByTestId('player-toggle');
  if ((await toggle.getAttribute('data-state')) === 'playing') await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
}

/** The replay's position in whole seconds, as its slider says. */
export async function playerSeconds(page: Page): Promise<number> {
  return Number(await player(page).getByTestId('player-scrubber').getAttribute('aria-valuenow'));
}

/** The replay's length in whole seconds. */
export async function playerLength(page: Page): Promise<number> {
  return Number(await player(page).getByTestId('player-scrubber').getAttribute('aria-valuemax'));
}

/**
 * Moves the replay to a time in whole seconds (or its end) with the slider's own keys, as a
 * keyboard reader would: Home, then Shift+Right one second at a time; End for the end. Pauses first.
 */
export async function seekPlayer(page: Page, t: number | 'end'): Promise<void> {
  await pausePlayer(page);
  const slider = player(page).getByTestId('player-scrubber');
  await slider.focus();
  if (t === 'end') {
    await page.keyboard.press('End');
    await expect(slider).toHaveAttribute('aria-valuenow', String(await playerLength(page)));
    return;
  }
  await page.keyboard.press('Home');
  const target = Math.max(0, Math.min(Math.round(t), await playerLength(page)));
  for (let i = 0; i < target; i++) await page.keyboard.press('Shift+ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuenow', String(target));
}

/**
 * Everything the team's page can show as it stands, gathered for a scan: the dashboard, the guess
 * popover opened (and closed without a pick), the replay at its current position with every agent
 * of its picker followed in turn, each in both of its views where it has two. Returns the
 * concatenated surfaces (DOM, title, address). It never guesses or reveals.
 */
export async function unfoldDash(page: Page): Promise<string> {
  let all = await surface(page);
  const guess = page.getByTestId('guess-open');
  if ((await player(page).count()) === 0 && (await guess.count()) > 0) {
    await guess.click();
    await expect(page.getByTestId('guess-popover')).toBeVisible();
    all += await surface(page);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('guess-popover')).toHaveCount(0);
  }
  const p = await openReplay(page);
  all += await surface(page);
  const strip = p.getByTestId('agent-strip');
  if ((await strip.count()) > 0) {
    const keys = await strip
      .locator('option')
      .evaluateAll((els) => els.map((e) => (e as HTMLOptionElement).value));
    for (const k of keys) {
      await strip.selectOption(k);
      await expect(p.locator(`[data-agent-open="${k}"]`)).toHaveCount(1);
      all += await surface(page);
      for (const view of ['agent-view-record', 'agent-view-steps']) {
        const b = p.getByTestId(view);
        if ((await b.count()) === 0) continue;
        await b.click();
        all += await surface(page);
      }
    }
  }
  return all;
}

/** Pauses the build if it is playing. The app's team view (TeamScreens), not the showcase's. */
export async function pauseBuild(page: Page): Promise<void> {
  const toggle = page.getByTestId('build-toggle');
  if ((await toggle.getAttribute('data-state')) === 'playing') await toggle.click();
  await expect(toggle).toHaveAttribute('data-state', 'paused');
}

/** Moves the build's timeline to a time in seconds, through the scrubber as a viewer would. */
export async function seekBuild(page: Page, t: number | 'end'): Promise<void> {
  const scrubber = page.getByTestId('build-scrubber');
  const max = Number(await scrubber.getAttribute('max'));
  const value = t === 'end' ? max : Math.min(max, t);
  await scrubber.evaluate((el, v) => {
    const input = el as HTMLInputElement;
    // React tracks the value it last wrote; set it through the element's own setter so the
    // input event that follows is seen as a change.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      String(v),
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
}

/** Presses a control of the side panel. A DOM click: these helpers only unfold what a scan reads. */
export async function press(page: Page, testId: string): Promise<void> {
  await page.getByTestId(testId).first().dispatchEvent('click');
}

/** Opens every turn in the Turns panel. */
export async function openTurns(page: Page): Promise<void> {
  await press(page, 'panel-turns');
  await expect(page.getByTestId('panel-turns')).toHaveAttribute('aria-pressed', 'true');
  const toggles = page.locator('[data-testid="turn-toggle"][aria-expanded="false"]');
  for (let n = await toggles.count(); n > 0; n = await toggles.count()) {
    await toggles.first().dispatchEvent('click');
  }
}

/** Opens every panel and every turn of the team view, so a scan sees all it can show. */
export async function unfoldTeam(page: Page): Promise<string> {
  let all = '';
  for (const panel of ['turns', 'radio', 'handbook']) {
    if (panel === 'turns') await openTurns(page);
    else {
      await press(page, `panel-${panel}`);
      await expect(page.getByTestId(`panel-${panel}`)).toHaveAttribute('aria-pressed', 'true');
    }
    all += await surface(page);
  }
  await press(page, 'panel-turns');
  return all;
}
