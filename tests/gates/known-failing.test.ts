/**
 * Holds the line on what may be marked as expected to fail. BUILD.md: no skipped tests, no
 * stubbed assertions, no weakened thresholds. The only exception is a gate item recorded as
 * failing in BLOCKERS.md, which is kept as an `it.fails` test with the gate's assertion
 * unchanged (gates/support/known-failing.ts). This file checks, on the sources of the gate and
 * golden suites, that nothing is skipped, focused or left as a todo, that `it.fails` appears
 * only where the five recorded items are, and that BLOCKERS.md still has the section they
 * point at.
 */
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
    // Two in gate 3 (items 2 and 3); one in gate 4, inside the loop over the public tracks; one in
    // gate 10 (item 2, the solo lap of one design on one track).
    expect(marked).toEqual({
      'gates/phase3/gate-3-balance.test.ts': 2,
      'gates/phase4/gate-4-racing.test.ts': 1,
      'gates/phase10/gate-10-instinct-race.test.ts': 1,
    });
    const tracks = publicTracks().map((t) => t.id);
    expect(tracks.sort()).toEqual(Object.keys(KNOWN_FAILING.gate4Item2).sort());
    expect(tracks).toContain(KNOWN_FAILING.gate10.soloTrack);
    expect(2 + tracks.length + 1).toBe(KNOWN_FAILING.count);
    // Every one of them is titled through knownFailing(), so it names its BLOCKERS.md section.
    for (const [file, n] of Object.entries(marked)) {
      expect(count(read(file), /\bit\.fails\(\s*knownFailing\(/g), file).toBe(n);
    }
    expect(knownFailing('gate 3 item 2', 'x')).toContain(KNOWN_FAILING_PREFIX);
    expect(knownFailing('gate 3 item 2', 'x')).toContain(KNOWN_FAILING.blockers);
    // The gate 10 item names its own section.
    expect(read('gates/phase10/gate-10-instinct-race.test.ts')).toMatch(
      /it\.fails\(\s*knownFailing\([\s\S]*?G10\.blockers,\s*\)/,
    );
  });

  it('BLOCKERS.md still records them, under the section the tests point at', () => {
    const blockers = readFileSync(join(testsRoot, '..', 'BLOCKERS.md'), 'utf8');
    expect(blockers).toContain(`## ${KNOWN_FAILING.blockers}`);
    const section = blockers.slice(blockers.indexOf(`## ${KNOWN_FAILING.blockers}`));
    expect(section).toMatch(/Gate 3 fails/);
    expect(section).toMatch(/Gate 4 fails/);
    // Gate 10's item has a section of its own, which names the track and the design.
    const g10 = `## ${KNOWN_FAILING.gate10.blockers}`;
    expect(blockers).toContain(g10);
    const s10 = blockers.slice(blockers.indexOf(g10)).split(/\n## /)[0]!;
    expect(s10).toContain('Copper Quay');
    expect(s10).toContain(KNOWN_FAILING.gate10.soloDesign);
  });

  it('in the browser suites, only the gate 11 lab bundle items are marked as expected to fail', () => {
    const specs = readdirSync(join(testsRoot, 'e2e'))
      .filter((f) => f.endsWith('.spec.ts'))
      .map((f) => `e2e/${f}`);
    expect(specs.length).toBeGreaterThan(5);
    const modifier = /\btest(?:\.\w+)*\.(skip|fixme|only)\b/g;
    expect(
      specs.flatMap((f) => [...read(f).matchAll(modifier)].map((m) => `${f}: ${m[0]}`)),
    ).toEqual([]);
    // `test.fail` as a declaration or as the declaration a loop picks for the lab bundle's half.
    const fails = /\btest\.fail\b/g;
    const marked = Object.fromEntries(
      specs.map((f) => [f, count(read(f), fails)] as const).filter(([, n]) => n > 0),
    );
    expect(marked).toEqual(KNOWN_FAILING.gate11.specs);
    for (const file of Object.keys(marked)) {
      const text = read(file);
      expect(text, file).toContain('KNOWN_FAILING.gate11.blockers');
      expect(count(text, /knownFailing\(/g), file).toBeGreaterThanOrEqual(1);
    }
    expect(knownFailing('gate 11 item 5', 'x', KNOWN_FAILING.gate11.blockers)).toContain(
      KNOWN_FAILING.gate11.blockers,
    );
  });

  it('BLOCKERS.md has the gate 11 section the lab bundle items point at', () => {
    const blockers = readFileSync(join(testsRoot, '..', 'BLOCKERS.md'), 'utf8');
    expect(blockers).toContain(`## ${KNOWN_FAILING.gate11.blockers}`);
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
