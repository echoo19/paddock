/**
 * The format 3 documents before Phase 9 round B. Round A writes everything a session records; the members
 * that only round B computes (the report's `analysis`, each by_settings entry's `analysis`, a team's
 * `stats.analysis`, the team document's `agents`) are left out rather than filled with figures nobody
 * computed, so these documents do not validate yet. A test that validates one says so with
 * `validUntilRoundB`: it asserts that the schema's only complaints are exactly those missing members, so
 * any other fault still fails, and once round B fills them the assertion fails and the test is switched
 * to plain validation.
 */
import { validateAs } from '@gt3/shared';
import { expect } from 'vitest';

type Name = Parameters<typeof validateAs>[0];

/** Where each document lacks a member round B fills: `required` errors at exactly these paths. */
export const ROUND_B_MISSING: Partial<Record<Name, RegExp[]>> = {
  teamReport: [/^\/analysis$/, /^\/by_settings\/\d+\/figures\/analysis$/],
  showcase: [
    /^\/report\/analysis$/,
    /^\/report\/by_settings\/\d+\/figures\/analysis$/,
    /^\/teams\/\d+\/stats\/analysis$/,
  ],
  showcaseTeam: [/^\/agents$/, /^\/stats\/analysis$/],
};

/** The schema's complaints about `v` that are not one of round B's missing members. */
export function faultsBesidesRoundB(name: Name, v: unknown): unknown[] {
  const r = validateAs(name, v);
  if (r.ok) return [];
  const known = ROUND_B_MISSING[name] ?? [];
  return r.errors.filter(
    (e) => !(e.keyword === 'required' && known.some((k) => k.test(String(e.field)))),
  );
}

/**
 * `v` is valid against `name` but for round B's missing members, and it does lack at least one of them
 * (the schema says so): nothing else is wrong with it.
 */
export function validUntilRoundB(name: Name, v: unknown): void {
  const r = validateAs(name, v);
  expect(r.ok, `${name} validates already: switch this test to plain validation`).toBe(false);
  if (r.ok) return;
  const known = ROUND_B_MISSING[name] ?? [];
  const missing = r.errors.filter(
    (e) => e.keyword === 'required' && known.some((k) => k.test(String(e.field))),
  );
  expect(missing.length, `${name}: the round B members it lacks`).toBeGreaterThan(0);
  expect(faultsBesidesRoundB(name, v), `${name}: faults besides round B's members`).toEqual([]);
}
