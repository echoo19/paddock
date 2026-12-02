/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- records and bundle documents are untyped JSON on purpose */
/**
 * The exported showcase plays the driven race offline: the network panel follows the instinct
 * trace (per frame: last hidden layer, then steer, throttle, brake, each -127..127), each radio
 * call appears at the first 1/240 s step at or after its arrival, and the driver is in the agent
 * view without a reveal.
 */
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { type Json } from '../gates/support/product.js';
import { readBundle } from '../gates/support/bundle.js';
import { clock as lapClock, openShowcase, settled, type Opened } from './support/gate8-page.js';
import { agentView, player } from './support/f4-dash.js';
import {
  SCRIPT,
  SENT_MESSAGE,
  SENT_REASONING,
  buildBundle10,
  type Bundle10,
} from './support/gate10-bundle.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot } from '../gates/support/product.js';

const SHOTS = join(repoRoot, 'artifacts', 'screens', 'qa-gate10');
const STEP_HZ = 240;
const LABEL: Record<string, string> = {
  push: 'Push',
  balanced: 'Balanced',
  save_tires: 'Save the tires',
  defend: 'Defend',
};

let bundle: Bundle10;
let doc: Json;
let replay: Json;

test.beforeAll(async () => {
  test.setTimeout(1_800_000);
  bundle = await buildBundle10();
  const b = readBundle(bundle.dir);
  doc = b.team(bundle.driven);
  replay = b.byKey(`replay/${doc.driving.replay.run_id}`);
  mkdirSync(SHOTS, { recursive: true });
});

function effectOf(arrived_s: number): number {
  const ms = Math.round(arrived_s * 1000);
  const k = Math.ceil((ms * STEP_HZ) / 1000 - 1e-9);
  // ms * 240 / 1000 = ms * 6 / 25 exactly, so check the float ceil against integer math.
  const exact = Math.floor((ms * 6 + 24) / 25);
  expect(k).toBe(exact);
  return exact / STEP_HZ;
}

/** Race clock to the tenth, e.g. "1:03.2". */
function clock(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

async function seek(page: Page, t: number): Promise<void> {
  await page.evaluate((x) => {
    const g = (window as unknown as { __gt3: { pause(): void; seek(t: number): void } }).__gt3;
    g.pause();
    g.seek(x);
  }, t);
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __gt3: { time(): number } }).__gt3.time()),
    )
    .toBeCloseTo(t, 3);
  await page.waitForTimeout(120);
}

function sample(f: number): { hidden: number[]; steer: number; throttle: number; brake: number } {
  const ins = replay.instinct;
  const w = ins.layer_size + 3;
  const at = f * w;
  const hidden = ins.trace.slice(at, at + ins.layer_size) as number[];
  return {
    hidden,
    steer: ins.trace[at + ins.layer_size],
    throttle: ins.trace[at + ins.layer_size + 1],
    brake: ins.trace[at + ins.layer_size + 2],
  };
}

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  if (fullPage) await page.evaluate(() => window.scrollTo(0, 0));
  await settled(page);
  await page.waitForTimeout(600);
  await settled(page);
  await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage });
}

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;

/** The panel heading reads e.g. "Radio 2 of 4". */
async function expectArrived(panel: Locator, n: number, of: number): Promise<void> {
  await expect
    .poll(() => panel.innerText().then((t) => t.replace(/\s+/g, ' ')), {
      message: `the panel says ${n} of ${of} radio calls have arrived`,
    })
    .toMatch(new RegExp(`Radio ${n} of ${of}(?!\\d)`));
}

async function openDrive(browser: Browser): Promise<Opened> {
  const s = await openShowcase(browser, bundle, `#/team/${bundle.driven}/drive`);
  await expect(s.page.getByTestId('drive-view')).toBeVisible();
  await expect(s.page.getByTestId('drive-panel')).toBeVisible();
  await expect
    .poll(() =>
      s.page.evaluate(
        () => (window as unknown as { __gt3?: { ready: boolean } }).__gt3?.ready === true,
      ),
    )
    .toBe(true);
  return s;
}

test.describe('Phase 10 gate: the exported showcase plays the drive', () => {
  test('the record and the bundle hold the drive the script played', () => {
    const d = bundle.record.driving;
    expect(d.state).toBe('finished');
    expect(d.radio.map((c: Json) => [c.command, c.note])).toEqual(
      SCRIPT.map((x) => [x.command, x.note]),
    );
    // The first call came before any race_status, so it has no latency.
    expect(d.radio[0].after_status).toBeNull();
    expect(d.radio[0].latency_s).toBeNull();
    for (const c of d.radio) {
      expect(c.effect_t_s, `call ${c.n}`).toBeCloseTo(effectOf(c.arrived_s), 9);
      if (c.after_status) {
        // Stored to the ms while status t_s is a step time, so allow half a millisecond.
        expect(
          Math.abs(c.latency_s - (c.arrived_s - c.after_status.returned_s)),
        ).toBeLessThanOrEqual(0.0005);
        expect(Math.abs(c.lag_s - (c.arrived_s - c.after_status.t_s))).toBeLessThanOrEqual(0.0005);
        expect(c.latency_s).toBeGreaterThan(1.5);
      }
    }
    expect(doc.driving.state).toBe('finished');
    expect(
      doc.driving.radio.calls.map((c: Json) => [c.n, c.command, c.note, c.effect_t_s, c.latency_s]),
    ).toEqual(d.radio.map((c: Json) => [c.n, c.command, c.note, c.effect_t_s, c.latency_s]));
    expect(replay.instinct, 'the driven replay carries the trace').toBeTruthy();
    const ins = replay.instinct;
    const frames = ins.trace.length / (ins.layer_size + 3);
    expect(Number.isInteger(frames)).toBe(true);
    expect(frames).toBe(replay.frame_count);
    // The trace's commands are the calls that changed the command, at their effect steps.
    let inForce = 'balanced';
    const changes: [number, string][] = [];
    for (const c of d.radio) {
      if (c.command !== inForce) changes.push([c.effect_t_s, c.command]);
      inForce = c.command;
    }
    expect(
      ins.commands.filter((x: Json) => x.t_s > 0).map((x: Json) => [x.t_s, x.command]),
    ).toEqual(changes);
    expect(ins.commands[0]).toEqual({ t_s: 0, command: 'balanced' });
    const last = doc.agents[doc.agents.length - 1];
    expect(last.agent).toBe('driver');
  });

  test('each radio call appears at the moment it took effect, with its note and latency, and not before', async ({
    browser,
  }) => {
    const s = await openDrive(browser);
    const page = s.page;
    const calls = doc.driving.radio.calls as Json[];
    const panel = page.getByTestId('drive-panel');
    await seek(page, Math.max(0, calls[0].effect_t_s - 0.5));
    await expect(page.getByTestId('drive-call')).toHaveCount(0);
    await expectArrived(panel, 0, calls.length);
    await expect(page.getByTestId('drive-command')).toContainText('Balanced');
    await shot(page, '01-drive-before-the-first-call');
    for (const [i, c] of calls.entries()) {
      await seek(page, Math.max(0, c.effect_t_s - 0.25));
      await expect(page.getByTestId('drive-call'), `before call ${c.n}`).toHaveCount(i);
      await seek(page, c.effect_t_s + 0.25);
      await expect(page.getByTestId('drive-call'), `after call ${c.n}`).toHaveCount(i + 1);
      const latest = page.locator('[data-testid="drive-call"][data-latest="true"]');
      await expect(latest).toContainText(clock(c.effect_t_s));
      await expect(latest).toContainText(LABEL[c.command]!);
      await expect(latest).toContainText(c.note);
      await expect(latest).toContainText(
        c.latency_s === null ? 'before any status' : `${c.latency_s.toFixed(1)} s after its read`,
      );
      await expectArrived(panel, i + 1, calls.length);
      await expect(page.getByTestId('drive-command')).toContainText(LABEL[c.command]!);
      if (i === 1) await shot(page, '02-drive-second-call-arrived');
    }
    await shot(page, '03-drive-all-calls');
    await s.done();
  });

  test('the network panel shows the trace of the frame drawn, and it changes as the car drives', async ({
    browser,
  }) => {
    const s = await openDrive(browser);
    const page = s.page;
    const ins = replay.instinct;
    const dt = replay.dt_s;
    await expect(page.locator('[data-testid="drive-layer"] > *')).toHaveCount(ins.layer_size);
    const read = () =>
      page.evaluate(() => ({
        cells: [...document.querySelectorAll('[data-testid="drive-layer"] > *')].map((e) =>
          Number(getComputedStyle(e).opacity),
        ),
        outs: [...document.querySelectorAll('[data-testid="drive-outputs"] .dv-out__v')].map(
          (e) => e.textContent ?? '',
        ),
      }));
    const frames = ins.trace.length / (ins.layer_size + 3);
    const picks = [Math.floor(frames * 0.05), Math.floor(frames * 0.55)];
    const seen: Json[] = [];
    for (const f of picks) {
      await seek(page, (f + 0.5) * dt);
      const got = await read();
      const x = sample(f);
      // A unit's opacity is 0.12 + 0.88 * |v| / 127. Outputs: steer -1..1, throttle and brake 0..100%.
      got.cells.forEach((o, i) =>
        expect(o, `frame ${f} unit ${i}`).toBeCloseTo(
          0.12 + 0.88 * Math.abs(x.hidden[i]! / 127),
          2,
        ),
      );
      expect(got.outs).toEqual([
        signed(x.steer / 127),
        `${Math.round(Math.max(0, x.throttle / 127) * 100)}%`,
        `${Math.round(Math.max(0, x.brake / 127) * 100)}%`,
      ]);
      seen.push(got);
      if (seen.length === 1) await shot(page, '04-network-panel-early');
      else await shot(page, '05-network-panel-mid-race');
    }
    expect(sample(picks[0]!)).not.toEqual(sample(picks[1]!));
    expect(seen[0]).not.toEqual(seen[1]);
    await expect(page.locator('[data-drawn="true"]').first()).toBeVisible();
    await s.done();
  });

  test('the drive plays: the panel follows the race clock while it runs', async ({ browser }) => {
    const s = await openDrive(browser);
    const page = s.page;
    const calls = doc.driving.radio.calls as Json[];
    await seek(page, Math.max(0, calls[1].effect_t_s - 1.0));
    const before = await page.getByTestId('drive-call').count();
    await page.evaluate(() => {
      const g = (window as unknown as { __gt3: { setSpeed(n: number): void; play(): void } }).__gt3;
      g.setSpeed(1);
      g.play();
    });
    await expect(page.getByTestId('drive-call')).toHaveCount(before + 1, { timeout: 10_000 });
    const t = await page.evaluate(() =>
      (window as unknown as { __gt3: { time(): number } }).__gt3.time(),
    );
    expect(t).toBeGreaterThanOrEqual(calls[1].effect_t_s);
    await page.evaluate(() => (window as unknown as { __gt3: { pause(): void } }).__gt3.pause());
    await s.done();
  });

  test('the figures of the three runs are the record’s', async ({ browser }) => {
    const s = await openDrive(browser);
    const page = s.page;
    const r = doc.driving.runs;
    expect(r).toBeTruthy();
    // One column per run: driven, network alone, standard driver.
    const table = s.page.getByTestId('drive-runs');
    const cells = await table.locator('tbody tr').evaluateAll((trs) =>
      Object.fromEntries(
        trs.map((tr) => {
          const c = Array.from(tr.querySelectorAll('th, td')).map((x) =>
            (x.textContent ?? '').replace(/\s+/g, ' ').trim(),
          );
          return [c[0], c.slice(1)];
        }),
      ),
    );
    const runs = ['driven', 'network', 'standard'] as const;
    runs.forEach((k, col) => {
      const run = r[k];
      expect(cells.Total?.[col], `${k} total`).toBe(lapClock(run.total_time_s));
      expect(cells.Place?.[col], `${k} place`).toBe(
        run.status === 'finished' ? `P${run.position}` : 'Retired',
      );
      expect(cells.Laps?.[col], `${k} laps`).toBe(
        `best ${lapClock(run.best_lap_s)} of ${run.laps_s.length}`,
      );
      expect(cells['Tire wear']?.[col], `${k} tire wear`).toBe(
        `${run.tire_wear_pct.front.toFixed(1)}% front, ${run.tire_wear_pct.rear.toFixed(1)}% rear`,
      );
    });
    const diff = (a: number, b: number) => {
      const d = Math.round((a - b) * 1000) / 1000;
      return `${d > 0 ? '+' : d < 0 ? '−' : ''}${Math.abs(d).toFixed(3)}`;
    };
    await expect(s.page.getByTestId('drive-vs-network').getByTestId('kpi-value')).toHaveText(
      diff(r.driven.total_time_s, r.network.total_time_s),
    );
    await expect(s.page.getByTestId('drive-vs-standard').getByTestId('kpi-value')).toHaveText(
      diff(r.driven.total_time_s, r.standard.total_time_s),
    );
    const fig = doc.driving.radio.figures;
    expect(fig.calls).toBe(SCRIPT.length);
    const radio = s.page.getByTestId('drive-radio');
    await expect(radio.getByTestId('kpi-value')).toHaveText(String(fig.calls));
    await expect
      .poll(() => radio.innerText().then((t) => t.replace(/\s+/g, ' ')))
      .toMatch(new RegExp(`(?<![\\d.])${fig.calls} ${fig.calls === 1 ? 'call' : 'calls'}\\b`));
    if (fig.calls_per_lap !== null)
      await expect(radio).toContainText(`${fig.calls_per_lap.toFixed(1)} a lap`);
    await expect(radio).toContainText(`median ${fig.latency_s.median_s.toFixed(1)} s`);
    await s.page.getByTestId('drive-figures').scrollIntoViewIfNeeded();
    await settled(s.page);
    await shot(page, '06-drive-figures', true);
    await s.done();
  });

  test('the driver is in the agent view with its calls, its message and its reasoning, without a reveal', async ({
    browser,
  }) => {
    const driver = doc.agents.find((a: Json) => a.agent === 'driver');
    expect(driver).toBeTruthy();
    const s = await openShowcase(browser, bundle, `#/team/${bundle.driven}`);
    await expect(s.page.getByTestId('drive-link')).toHaveAttribute(
      'href',
      new RegExp(`#/team/${bundle.driven}/drive$`),
    );
    await s.page.getByTestId('open-replay').click();
    await expect(player(s.page).getByTestId('agent-link-driver')).toHaveCount(1);
    await s.page.keyboard.press('Escape');
    await expect(player(s.page)).toHaveCount(0);
    const page = s.page;
    // The driver's record is public: no reveal needed.
    await s.go(`#/team/${bundle.driven}/agent/driver`);
    await expect(player(page).getByTestId('agent-strip')).toHaveValue('driver');
    await expect(s.page.getByTestId('team-view')).toHaveAttribute('data-layer', 'public');
    await expect(s.page.getByTestId('agent-sealed')).toHaveCount(0);
    await agentView(page, 'steps');
    await expect(s.page.getByTestId('agent-step')).toHaveCount(driver.steps.length);
    const list = s.page.getByTestId('agent-step-list');
    for (const tool of ['join_drive', 'practice', 'start_race', 'race_status', 'radio']) {
      await expect(list, tool).toContainText(tool);
    }
    for (const x of SCRIPT) await expect(list).toContainText(x.note);
    await expect(list).toContainText(SENT_MESSAGE);
    await expect(list).toContainText(SENT_REASONING);
    await expect(list).toContainText(/reasoning summary from the provider/i);
    const logged = (bundle.record.driver_calls as Json[]).length;
    expect(driver.steps.filter((x: Json) => x.seq !== null).length).toBe(logged);
    await shot(page, '07-agent-view-driver');
    await s.done();
  });

  test('a drive that was not driven says so, and the page asked nothing outside its folder', async ({
    browser,
  }) => {
    const s = await openShowcase(browser, bundle, `#/team/${bundle.waiting}`);
    const other = readBundle(bundle.dir).team(bundle.waiting);
    expect(other.driving.state).toBe('waiting');
    await s.go(`#/team/${bundle.waiting}/drive`);
    await expect(s.page.getByTestId('drive-state')).toContainText('The driver has not joined.');
    await expect(s.page.getByTestId('drive-panel')).toHaveCount(0);
    await s.done();
  });
});
