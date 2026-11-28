/**
 * Each test starts on a fresh page as far as the history goes: a choice a view keeps in the
 * history entry (src/lib/history-state.ts) does not carry from one test into the next.
 */
import { beforeEach } from 'vitest';

beforeEach(() => {
  if (typeof history !== 'undefined') history.replaceState(null, '');
});
