/* eslint-disable @typescript-eslint/no-unsafe-call -- sessions are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate, browser half: "The page reads a session's noise rule from `config.noise_rule`
 * (absent read as `per_test`) and never infers it from whether a result has `sectors_s`: scripted
 * noisy sessions under `per_test`, `per_result` and `per_result_10ms`, including a
 * `per_result_10ms` result whose laps have no sectors, show each seat the times it was shown."
 *
 * What a seat was shown is worked out here from the rule the record names and the true result
 * (tests/gates/support/shown.ts, which shares nothing with the product), by SPEC "Working
 * together", Instruments, and the schema's `noise_rule`:
 *   per_result_10ms  every time on a 10 ms grid; a lap the sum of its shown sectors (its own time
 *                    times the factor when it has none); a total the sum of its shown laps plus
 *                    the true remainder;
 *   per_result       the same, to the millisecond;
 *   per_test         each lap scaled on its own to the millisecond, sectors or not; the total the
 *                    sum of those laps plus the true remainder (the schema's `shown_factor`: "A
 *                    total was shown as the sum of its laps as shown plus the rest").
 * The page is checked after the reveal in the team dashboard's stated times (each test as stated,
 * as shown to its runner and true, side by side) and in each seat's steps, followed in the build's
 * replay (the reading of each of its tests).
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Json } from '../gates/support/product.js';
import { ms, onGrid, shownTotal } from '../gates/support/shown.js';
import { clock, openShowcase, settled } from './support/gate8-page.js';
import { SHOTS9 } from './support/gate9-steps-bundle.js';
import { buildNoiseBundle, type NoiseBundle } from './support/gate9-steps-noise.js';
import { agentView, player, revealTeam } from './support/f4-dash.js';

let bundle: NoiseBundle;

test.beforeAll(async () => {
  test.setTimeout(1_200_000);
  bundle = await buildNoiseBundle();
  mkdirSync(SHOTS9, { recursive: true });
});

type Rule = 'per_test' | 'per_result' | 'per_result_10ms';

/** The rule a record names; a record without the field is per_test. */
const ruleOf = (record: Json): Rule => (record.config.noise_rule ?? 'per_test') as Rule;

/** The total a seat was shown of a test under a rule, or null for no data. */
function shownUnder(t: Json, rule: Rule): number | null {
  if (t.no_data) return null;
  const f = t.shown_factor as number;
  if (rule === 'per_result_10ms') return shownTotal(t.result, f, 10);
  if (rule === 'per_result') return shownTotal(t.result, f, 1);
  const { sectors_s: _sectors, ...laps } = t.result as Record<string, Json>;
  return shownTotal(laps, f, 1);
}

/** What a reader would show that took the rule from whether the result carries sectors. */
function inferred(t: Json): number | null {
  return shownUnder(t, Array.isArray(t.result?.sectors_s) ? 'per_result_10ms' : 'per_test');
}

test('the sessions the page reads are as scripted: the rule each names, and the result without sectors', () => {
  const by = Object.fromEntries(bundle.teams.map((t) => [t.variant, t]));
  expect(by['rule-10ms']!.session.config.noise_rule).toBe('per_result_10ms');
  expect(by['rule-10ms-bare']!.session.config.noise_rule).toBe('per_result_10ms');
  expect(by['rule-per-result']!.session.config.noise_rule).toBe('per_result');
  expect(by['rule-per-test']!.session.config.noise_rule).toBe('per_test');
  expect(by['rule-absent']!.session.config).not.toHaveProperty('noise_rule');
  const bare = by['rule-10ms-bare']!;
  const t = bare.session.tests.find((x: Json) => x.test === bare.bare);
  expect(t.result).not.toHaveProperty('sectors_s');
  for (const v of ['rule-per-result', 'rule-per-test', 'rule-absent'] as const) {
    expect(
      by[v]!.session.tests.some((x: Json) => !x.no_data && Array.isArray(x.result.sectors_s)),
      `${v} keeps its sectors`,
    ).toBe(true);
  }
  for (const nt of bundle.teams) {
    for (const x of nt.session.tests as Json[]) {
      if (x.no_data) continue;
      expect(Math.abs(x.shown_factor - 1), `${nt.variant} test ${x.test}`).toBeLessThanOrEqual(
        0.003,
      );
      expect(x.shown_factor).not.toBe(1);
    }
  }
});

test('the rule matters here: in every session but the plain one some reading differs from what inferring it would show', () => {
  for (const nt of bundle.teams) {
    if (nt.variant === 'rule-10ms') continue;
    const rule = ruleOf(nt.session);
    const differ = (nt.session.tests as Json[]).filter(
      (x) => !x.no_data && ms(shownUnder(x, rule)!) !== ms(inferred(x)!),
    );
    expect(differ.length, `${nt.variant}: readings that inference would get wrong`).toBeGreaterThan(
      0,
    );
  }
  // The result without sectors under the 10 ms rule is shown on the 10 ms grid.
  const bare = bundle.teams.find((t) => t.variant === 'rule-10ms-bare')!;
  const t = bare.session.tests.find((x: Json) => x.test === bare.bare);
  expect(onGrid(shownUnder(t, 'per_result_10ms')!, 10)).toBe(true);
});

for (const variant of [
  'rule-10ms',
  'rule-10ms-bare',
  'rule-per-result',
  'rule-per-test',
  'rule-absent',
] as const) {
  test(`${variant}: after the reveal each seat's tests show the times it was shown, by the record's rule`, async ({
    browser,
  }) => {
    const nt = bundle.teams.find((t) => t.variant === variant)!;
    const rule = ruleOf(nt.session);
    const tests: Json[] = nt.session.tests;
    expect(tests.length).toBe(4);
    const s = await openShowcase(browser, bundle);
    await revealTeam(s, nt.team.sessionId);
    // The dashboard's stated times: each test's row holds, in its Shown column, the time its
    // runner was shown (or that it came back with no data).
    const reports = s.page.getByTestId('reports');
    await expect(reports).toBeVisible();
    for (const t of tests) {
      const shown = shownUnder(t, rule);
      const row = reports.locator('li').filter({
        has: s.page.locator('.td-report__n', {
          hasText: new RegExp(`^(Test|Revert) ${t.test}$`),
        }),
      });
      await expect(row, `${variant} test ${t.test}`).toHaveCount(1);
      await expect(
        row.locator('[data-tip^="Shown"]'),
        `${variant} test ${t.test}: shown to its runner`,
      ).toHaveText(shown === null ? 'No data' : clock(shown));
    }
    await reports.scrollIntoViewIfNeeded();
    await settled(s.page);
    await s.page.screenshot({ path: join(SHOTS9, `noise-${variant}-reports.png`) });
    // Each seat followed in the replay: the reading of each of its tests among its steps.
    for (const t of tests) {
      await s.go(`#/team/${nt.team.sessionId}/agent/${t.seat}`);
      await expect(player(s.page).getByTestId('agent-strip')).toHaveValue(t.seat);
      await agentView(s.page, 'steps');
      const reading = s.page.getByTestId('agent-reading').filter({ hasText: `Test ${t.test} ` });
      await expect(reading, `${variant} test ${t.test} in ${t.seat}'s steps`).toHaveCount(1);
      const shown = shownUnder(t, rule);
      if (shown === null) await expect(reading).toContainText('no data');
      else await expect(reading).toContainText(`shown ${clock(shown)}`);
    }
    await s.done();
  });
}
