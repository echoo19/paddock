// Each test starts with a fresh history: a choice a view keeps in the history entry
// (src/lib/history-state.ts) does not carry into the next test.
import { beforeEach } from 'vitest';

beforeEach(() => {
  if (typeof history !== 'undefined') history.replaceState(null, '');
});
