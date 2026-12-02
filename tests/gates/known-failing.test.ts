// Nothing in the gate and golden suites is skipped, focused or left as a todo, and `it.fails`
// marks only the known-failing items. The browser suites mark nothing.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { KNOWN_FAILING, KNOWN_FAILING_PREFIX, knownFailing } from './support/known-failing.js';
import { publicTracks } from './support/wasm-pool.mjs';

const testsRoot = fileURLToPath(new URL('..', import.meta.url));
const SELF = 'gates/known-failing.test.ts';

function sources(dir: string): string[] {
  return readdirSync(join(testsRoot, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    return /\.(test|serial)\.ts$/.test(entry.name) ? [path] : [];
  });
}
const files = [...sources('gates'), ...sources('golden')].filter((f) => f !== SELF).sort();
const read = (file: string) => readFileSync(join(testsRoot, file), 'utf8');
const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;

describe('known-failing gate items', () => {
  it('no gate or golden test is skipped, focused, conditional or left as a todo', () => {
    expect(files.length).toBeGreaterThan(10);
    const modifier = /\b(?:it|test|describe)(?:\.\w+)*\.(skip|todo|only|skipIf|runIf)\b/g;
    const found = files.flatMap((file) =>
      [...read(file).matchAll(modifier)].map((m) => `${file}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });

  it('only the six recorded items are marked as expected to fail', () => {
    const fails = /\b(?:it|test|describe)(?:\.\w+)*\.fails\s*\(/g;
    const marked = Object.fromEntries(
      files.map((file) => [file, count(read(file), fails)] as const).filter(([, n]) => n > 0),
    );
    // Gate 4's is inside a loop over the public tracks.
    expect(marked).toEqual({
      'gates/phase3/gate-3-balance.test.ts': 2,
      'gates/phase4/gate-4-racing.test.ts': 1,
      'gates/phase10/gate-10-instinct-race.test.ts': 1,
    });
    const tracks = publicTracks().map((t) => t.id);
    expect(tracks.sort()).toEqual(Object.keys(KNOWN_FAILING.gate4Item2).sort());
    expect(tracks).toContain(KNOWN_FAILING.gate10.soloTrack);
    expect(2 + tracks.length + 1).toBe(KNOWN_FAILING.count);
    // Every one is titled through knownFailing(), so its title says what the finding is.
    for (const [file, n] of Object.entries(marked)) {
      expect(count(read(file), /\bit\.fails\(\s*knownFailing\(/g), file).toBe(n);
    }
    expect(knownFailing('gate 3 item 2', 'x')).toContain(KNOWN_FAILING_PREFIX);
    expect(knownFailing('gate 3 item 2', 'x')).toContain(KNOWN_FAILING.finding);
    // The instinct item has a finding of its own.
    expect(read('gates/phase10/gate-10-instinct-race.test.ts')).toMatch(
      /it\.fails\(\s*knownFailing\([\s\S]*?G10\.finding,\s*\)/,
    );
  });

  it('in the browser suites, nothing is skipped, focused or marked as expected to fail', () => {
    const specs = readdirSync(join(testsRoot, 'e2e'))
      .filter((f) => f.endsWith('.spec.ts'))
      .map((f) => `e2e/${f}`);
    expect(specs.length).toBeGreaterThan(5);
    const modifier = /\btest(?:\.\w+)*\.(skip|fixme|only|fail)\b/g;
    expect(
      specs.flatMap((f) => [...read(f).matchAll(modifier)].map((m) => `${f}: ${m[0]}`)),
    ).toEqual([]);
    // Nor is a browser test titled as a known failure.
    expect(specs.filter((f) => /knownFailing\(|KNOWN_FAILING/.test(read(f)))).toEqual([]);
  });

  it('the speed test and the full-size lab scoring are not part of the parallel run', () => {
    expect(files).toContain('gates/phase4/gate-4-speed.serial.ts');
    expect(files.filter((f) => f.endsWith('.serial.ts'))).toEqual([
      'gates/phase11/gate-11-full-scoring.serial.ts',
      'gates/phase4/gate-4-speed.serial.ts',
    ]);
    expect(read('gates/phase4/gate-4-racing.test.ts')).not.toMatch(/speed-bench/);
  });
});
