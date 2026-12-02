// A race with no network is byte for byte what it was before the driver lab: the golden replays,
// the simulator version and the WASM smoke test's pinned hashes all match the commit BASE.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from './support-lab.js';

// The commit that introduced the driver lab, before any of its code.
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
