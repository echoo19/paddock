// @vitest-environment jsdom
/**
 * A recorded race or replay is fetched once (DESIGN.md section 14): over HTTP
 * each fetch makes new objects, and a race stage that got new objects would
 * make a new clock and send a reader who had scrubbed or paused back to the
 * start. A screen that mounts on a replay already in memory (loaded ahead, or
 * seen before) keeps the very objects it was loaded with.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DataProvider, useResource } from '../src/data/hooks';
import type { DataSource } from '../src/data/types';

afterEach(cleanup);

/** A source that answers every fetch with fresh objects, as one over HTTP does. */
function httpLike() {
  let calls = 0;
  const ds = {
    getThing: () => {
      calls += 1;
      return Promise.resolve({ n: calls });
    },
  };
  return { ds: ds as unknown as DataSource & typeof ds, calls: () => calls };
}

const seen: object[] = [];
function Thing({ immutable }: { immutable: boolean }) {
  const res = useResource(
    (d) => (d as unknown as { getThing: () => Promise<{ n: number }> }).getThing(),
    [],
    'thing',
    { immutable },
  );
  if (res.status !== 'ok') return <p>loading</p>;
  seen.push(res.data);
  return <p data-testid="thing">{res.data.n}</p>;
}

async function mountTwice(immutable: boolean) {
  const src = httpLike();
  seen.length = 0;
  const one = render(
    <DataProvider source={src.ds}>
      <Thing immutable={immutable} />
    </DataProvider>,
  );
  await screen.findByTestId('thing');
  const first = seen[seen.length - 1]!;
  one.unmount();
  render(
    <DataProvider source={src.ds}>
      <Thing immutable={immutable} />
    </DataProvider>,
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return { first, last: seen[seen.length - 1]!, calls: src.calls() };
}

describe('a recorded race is fetched once', () => {
  it('an immutable resource mounts on the objects it was loaded with, and is not fetched again', async () => {
    const r = await mountTwice(true);
    expect(r.calls).toBe(1);
    expect(r.last).toBe(r.first);
  });

  it('a live resource is drawn from memory and refreshed behind it', async () => {
    const r = await mountTwice(false);
    expect(r.calls).toBe(2);
    expect(r.last).not.toBe(r.first);
  });
});
