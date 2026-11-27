import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { Evaluator } from '../src/harness.js';
import { loadPublicTracks, loadRuleset, repoRoot } from '../src/protocol.js';
import { randomDesigns } from '../src/sampler.js';

const rs = loadRuleset();
const tracks = loadPublicTracks();
const designs = randomDesigns(11, 6, rs);
const tmpRoot = join(repoRoot(), '.tmp');
const dirs: string[] = [];

afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function scores(workers: number, cacheDir: string | null = null): Promise<unknown> {
  const ev = await Evaluator.create({ ruleset: rs, tracks, workers, cacheDir });
  try {
    return await ev.score(designs, tracks.slice(0, 2), 1, 5);
  } finally {
    await ev.close();
  }
}

describe('evaluation harness', () => {
  it('gives the same results with any worker count', async () => {
    const inline = await scores(0);
    expect(await scores(1)).toEqual(inline);
    expect(await scores(3)).toEqual(inline);
  });

  it('matches a direct simulator call and scores a DNF as the full limit', async () => {
    const sim = loadWasmSim();
    const d = designs[0];
    const t = tracks[0];
    if (!d || !t) throw new Error('setup');
    const direct = sim.runTimeTrial({
      design: d,
      ruleset: rs,
      track: t.track,
      laps: 1,
      seed: 5,
      record_replay: false,
    }).telemetry;
    const ev = await Evaluator.create({ ruleset: rs, tracks, workers: 0 });
    const [s] = await ev.score([d], [t], 1, 5);
    await ev.close();
    expect(s?.tracks[0]?.run.total_time_s).toBe(direct.total_time_s);
    expect(s?.total_s).toBe(direct.status === 'finished' ? direct.total_time_s : 300);
  });

  it('caches by design, track, laps, seed, simulator, and ruleset', async () => {
    const dir = mkdtempSync(join(tmpRoot, 'cache-test-'));
    dirs.push(dir);
    const first = await scores(2, dir);
    const ev = await Evaluator.create({ ruleset: rs, tracks, workers: 0, cacheDir: dir });
    const again = await ev.score(designs, tracks.slice(0, 2), 1, 5);
    expect(again).toEqual(first);
    expect(ev.runs).toBe(0);
    expect(ev.hits).toBe(designs.length * 2);
    // A different seed, lap count, or ruleset is a different key.
    const k = ev.key(designs[0] as never, tracks[0] as never, 1, 5);
    expect(ev.key(designs[0] as never, tracks[0] as never, 1, 6)).not.toBe(k);
    expect(ev.key(designs[0] as never, tracks[0] as never, 2, 5)).not.toBe(k);
    await ev.close();
    const changed = structuredClone(rs);
    changed.budget_cap = 101;
    const ev2 = await Evaluator.create({ ruleset: changed, tracks, workers: 0, cacheDir: dir });
    expect(ev2.key(designs[0] as never, tracks[0] as never, 1, 5)).not.toBe(k);
    await ev2.close();
  });
});
