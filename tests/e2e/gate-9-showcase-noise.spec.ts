/* eslint-disable @typescript-eslint/no-unsafe-call -- sessions are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * The page takes the noise rule from `config.noise_rule` (absent means per_test), never from
 * whether a result has sectors. Expected shown times come from tests/gates/support/shown.ts:
 *   per_result_10ms  times on a 10 ms grid, a lap the sum of its shown sectors when it has them
 *   per_result       the same, to the millisecond
 *   per_test         each lap scaled on its own, to the millisecond
 * Totals are the sum of the shown laps plus the true remainder.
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

function shownUnder(t: Json, rule: Rule): number | null {
  if (t.no_data) return null;
  const f = t.shown_factor as number;
  if (rule === 'per_result_10ms') return shownTotal(t.result, f, 10);
  if (rule === 'per_result') return shownTotal(t.result, f, 1);
  const { sectors_s: _sectors, ...laps } = t.result as Record<string, Json>;
  return shownTotal(laps, f, 1);
}

/** The reading a page would show if it guessed the rule from the presence of sectors. */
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
