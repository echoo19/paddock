/**
 * BUILD "Phase 11", item 1: "A race with no network given is byte for byte what it was (every pinned
 * hash unchanged)."
 *
 * "What it was" is the repository before Phase 11's code: the commit that added the driver lab to
 * SPEC and BUILD (BASE below), on which every later Phase 11 change was built. The pinned hashes are
 * the golden replays (`tests/golden/`, re-run on the WASM build by golden-replays.test.ts and natively
 * by tests/sim-gates/tests/golden_native.rs) and the hashes the WASM smoke test asserts
 * (`crates/sim-wasm/smoke.mjs`). This test holds that none of them was moved: the golden files are
 * the same documents as at BASE, the simulator version is the same, every hash the smoke test
 * asserted at BASE it still asserts, and the smoke test passes on the build in the tree. With the
 * golden suite green, every pinned request gives the bytes it gave before Phase 11.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './support-lab.js';

/** "SPEC and BUILD: the driver lab (Phase 11) and embedding". */
const BASE = 'b77886a7';

const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const atBase = (path: string) => git('show', `${BASE}:${path}`);
const hashesIn = (text: string) => new Set(text.match(/\b[0-9a-f]{64}\b/g) ?? []);

describe('gate 11, a race with no network is what it was before Phase 11', () => {
  it('the base commit is in the history', () => {
    expect(git('log', '-1', '--format=%s', BASE).trim()).toMatch(/driver lab/);
    expect(() => git('merge-base', '--is-ancestor', BASE, 'HEAD')).not.toThrow();
  });

  it('the golden replay files are the same documents', () => {
    const now = readdirSync(join(repoRoot, 'tests', 'golden')).filter((f) => f.endsWith('.json'));
    expect(now.length).toBeGreaterThan(0);
    const then = git('ls-tree', '--name-only', `${BASE}:tests/golden`)
      .split(/\r?\n/)
      .filter((f) => f.endsWith('.json'));
    expect(now.sort()).toEqual(then.sort());
    for (const f of now) {
      const a = JSON.parse(readFileSync(join(repoRoot, 'tests', 'golden', f), 'utf8'));
      const b = JSON.parse(atBase(`tests/golden/${f}`));
      expect(a, f).toEqual(b);
    }
  });

  it('the simulator version is the same', () => {
    const version = (text: string) => /pub const SIM_VERSION: &str = "([^"]+)"/.exec(text)?.[1];
    const now = version(
      readFileSync(join(repoRoot, 'crates', 'sim-core', 'src', 'lib.rs'), 'utf8'),
    );
    expect(now).toBeDefined();
    expect(now).toBe(version(atBase('crates/sim-core/src/lib.rs')));
  });

  it('every hash the WASM smoke test pinned before Phase 11 it still pins', () => {
    const then = hashesIn(atBase('crates/sim-wasm/smoke.mjs'));
    const now = hashesIn(readFileSync(join(repoRoot, 'crates', 'sim-wasm', 'smoke.mjs'), 'utf8'));
    expect(then.size).toBeGreaterThan(5);
    expect([...then].filter((h) => !now.has(h))).toEqual([]);
  });

  it('the WASM smoke test passes on the build in the tree', () => {
    const r = spawnSync(process.execPath, [join(repoRoot, 'crates', 'sim-wasm', 'smoke.mjs')], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 600_000,
    });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  }, 600_000);
});
