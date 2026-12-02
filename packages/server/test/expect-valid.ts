import { validateAs } from '@gt3/shared';
import { expect } from 'vitest';

type Name = Parameters<typeof validateAs>[0];

/** Fails with the schema's first complaints in the message. */
export function expectValid(name: Name, v: unknown): void {
  const r = validateAs(name, v);
  expect(r.ok, r.ok ? '' : JSON.stringify(r.errors.slice(0, 5))).toBe(true);
}
