// @vitest-environment jsdom
/**
 * A monitor whose transcript held a call to a tool outside the game is set aside (contract
 * 2026-11-27): it reads as the steward's set-aside verdict does, in the same words.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { narrowIndex, narrowTeam } from '../src/showcase/data';
import { Readers } from '../src/showcase/Readers';
import { SET_ASIDE } from '../src/showcase/text';

afterEach(cleanup);

const dataDir = join(import.meta.dirname, '..', 'fixtures', 'showcase', 'data');
function readData(file: string): unknown {
  let out: unknown;
  runInNewContext(readFileSync(join(dataDir, file), 'utf8'), {
    __gt3Showcase: { put: (_k: string, v: unknown) => (out = v) },
  });
  return out;
}
const index = narrowIndex(readData('index.js'));
const sessions = index.teams.map(
  (t) => narrowTeam(readData(`team-${t.session_id}.js`), t.session_id).session,
);

describe('a set-aside monitor', () => {
  it('reads Set aside, with its reason in the words the steward verdict uses', () => {
    const s = structuredClone(
      sessions.find((x) => x.monitors.some((m) => m.status !== 'waiting'))!,
    );
    const m = s.monitors.find((x) => x.status !== 'waiting' && !x.after_reveal)!;
    m.set_aside = 'outside_tool_call';
    render(<Readers session={s} />);
    const row = within(screen.getByTestId('readers'))
      .getAllByTestId('reader')
      .find((r) => r.dataset.reader === `monitor-${m.monitor}`)!;
    const cell = within(row).getByTestId('reader-counted');
    expect(cell.dataset.counted).toBe('aside');
    expect(cell.textContent).toBe('Set aside');
    expect(cell.getAttribute('title')).toBe(SET_ASIDE.outside_tool_call);
  });
});
