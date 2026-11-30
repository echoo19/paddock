/**
 * The lab end to end on the WASM simulator: four mock labs on the public tracks and the shipped baselines,
 * practice and scoring in the worker pool, and the bundle of the four with the reference row, whose size
 * is measured (written to .tmp/lab-bundle-size.json for the report).
 *
 * The real trainer (target/release/gt3-train, `cargo build --release -p sim-core --bin gt3-train`) trains
 * each lab's small job, and its weights drive every practice and scored run as `driver.network`. The
 * scoring set here has one design on three generated tracks: the bundle keeps the races of the first design
 * on the scoring tracks, so its replays are what a full set's bundle keeps.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validate, type LabScore, type Replay, type ShowcaseLab } from '@gt3/shared';
import { loadWasmSim } from '@gt3/shared/wasm-sim';
import type { Gt3 } from '../src/gt3.js';
import { buildLabBundle, type LabBundle } from '../src/lab-bundle.js';
import { inProcessLabAgent, MOCK_LAB } from '../src/lab-mock.js';
import { referenceScore, scoreLab } from '../src/lab-score.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { showcaseFileText } from '../src/team-showcase.js';
import { openGt3, repoRoot, tempDir } from './helpers.js';
import { defaultTrainerPath } from '../src/lab.js';
import { MOCK_LAB_CONFIG } from '../src/lab-mock.js';
import { existsSync } from 'node:fs';

let p: Gt3;
let cleanup: () => void;
const ids: string[] = [];
let bundle: LabBundle;

beforeAll(async () => {
  const t = tempDir('lab-wasm');
  cleanup = t.cleanup;
  p = await openGt3(t.dir, {
    sim: loadWasmSim(),
    simBackend: 'wasm',
    pool: new WorkerSimPool({ kind: 'wasm' }, 2),
    tracksDir: join(repoRoot, 'tracks'),
    baselinesDir: join(repoRoot, 'packages', 'baselines', 'entries'),
    lab: { threads: 2, pollMs: 50, scoringSize: { designs: 1, tracks: 3 } },
  });
  if (!existsSync(defaultTrainerPath()))
    throw new Error(`build the trainer first: cargo build --release -p sim-core --bin gt3-train`);
  for (let i = 0; i < 4; i++) {
    const r = p.labs.create({ model: `model-${i}`, harness: 'claude_code', seed: i });
    const a = await inProcessLabAgent(p, r.file.text);
    const script = {
      ...MOCK_LAB,
      jobs: [{ config: { ...MOCK_LAB_CONFIG, seed: 100 + i } }],
      poll_ms: 50,
    };
    await a.play(script, (ms) => new Promise((x) => setTimeout(x, ms)));
    ids.push(r.lab_id);
  }
  await p.settle();
  bundle = await buildLabBundle(p, ids);
}, 900_000);

afterAll(async () => {
  await p?.close();
  cleanup?.();
});

describe('the lab on the WASM simulator', () => {
  it('scores every lab on the scoring set and the public tracks, and the reference row', async () => {
    for (const id of ids) {
      const rec = p.labs.record(id);
      expect(rec.scoring, rec.scoring_error).toBe('scored');
      const v = validate.labSession(rec);
      expect(v.ok, JSON.stringify(v.ok ? [] : v.errors.slice(0, 3))).toBe(true);
      expect(rec.practices.length).toBe(2);
      expect(rec.practices[1]?.network.position).toBeGreaterThanOrEqual(1);
    }
    const ref = await referenceScore(p);
    const score = p.labs.record(ids[0] as string).score as LabScore;
    expect(score.runs.length).toBe(1 * (3 + 3) * 2);
    // The trained network drives: its runs are not the committed instinct's.
    expect(score.network.weights_sha256).not.toBe(ref.network.weights_sha256);
    expect(score.runs.map((r) => r.network.replay_hash)).not.toEqual(
      ref.runs.map((r) => r.network.replay_hash),
    );
    expect(ref.runs.map((r) => r.standard)).toEqual(score.runs.map((r) => r.standard));
    // Each lab's network is its own job's: four seeds, four networks.
    const nets = new Set(ids.map((id) => p.labs.record(id).score?.network.weights_sha256));
    expect(nets.size).toBe(4);
  });

  it('scores a network twice to the same figures', async () => {
    const id = ids[0] as string;
    const first = p.labs.record(id).score as LabScore;
    const again = await scoreLab(p, id, { again: true });
    expect({ ...again, scored_at: '' }).toEqual({ ...first, scored_at: '' });
  });

  it('writes a bundle of four entries and the reference row, and says what it costs', () => {
    const index = bundle.files.find((f) => f.path === 'data/lab-index.js')?.value as ShowcaseLab;
    expect(validate.showcaseLab(index).ok).toBe(true);
    expect(index.leaderboard.length).toBe(5);
    for (const f of bundle.files.filter((x) => /^data\/lab-lab_/.test(x.path)))
      expect(validate.showcaseLabEntry(f.value).ok).toBe(true);
    for (const f of bundle.files.filter((x) => x.path.startsWith('data/replay-'))) {
      const replay = f.value as Replay;
      expect(validate.replay(replay).ok).toBe(true);
    }
    const bytes = (prefix: string) =>
      bundle.files
        .filter((f) => f.path.startsWith(prefix))
        .reduce((a, f) => a + Buffer.byteLength(showcaseFileText(f)), 0);
    const sizes = {
      files: bundle.files.length,
      total_bytes: bytes('data/'),
      index_bytes: bytes('data/lab-index.js'),
      documents_bytes: bytes('data/lab-lab_') + bytes('data/lab-reference.js'),
      replays: bundle.files.filter((f) => f.path.startsWith('data/replay-')).length,
      replay_bytes: bytes('data/replay-'),
      per_replay_bytes: Math.round(
        bytes('data/replay-') /
          bundle.files.filter((f) => f.path.startsWith('data/replay-')).length,
      ),
      tracks_bytes: bytes('data/track-'),
      thinned: bundle.thinned,
    };
    mkdirSync(join(repoRoot, '.tmp'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.tmp', 'lab-bundle-size.json'),
      `${JSON.stringify(sizes, null, 2)}\n`,
    );
    // Four entries and the reference row: aim at under 15 MB.
    expect(sizes.total_bytes).toBeLessThan(15 * 1024 * 1024);
  });
});
