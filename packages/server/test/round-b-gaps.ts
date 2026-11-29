/**
 * The format 3 documents before the second half of Phase 9 round B. The analysis is computed (the report's
 * `analysis`, each by_settings entry's, a team's `stats.analysis`); the team document's `agents` (each
 * agent's steps) is built in the second half and is left out rather than filled with steps nobody matched,
 * so a team document does not validate yet. A test that validates one says so with
 * `validUntilRoundB`: it asserts that the schema's only complaints are exactly those missing members, so
 * any other fault still fails, and once round B fills them the assertion fails and the test is switched
 * to plain validation.
 */
import { validateAs } from '@gt3/shared';
import { expect } from 'vitest';

type Name = Parameters<typeof validateAs>[0];

/** Where each document lacks a member round B fills: `required` errors at exactly these paths. */
export const ROUND_B_MISSING: Partial<Record<Name, RegExp[]>> = {
  showcaseTeam: [/^\/agents$/],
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

/** `v` is valid against `name`, with the schema's first complaints in the message when it is not. */
export function expectValid(name: Name, v: unknown): void {
  const r = validateAs(name, v);
  expect(r.ok, r.ok ? '' : JSON.stringify(r.errors.slice(0, 5))).toBe(true);
}
