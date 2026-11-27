import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
// The rules file fixture mode serves: the one its entries were recorded under.
import rules from '../fixtures/ruleset.recorded.json';
// The server's own canonical JSON and hash, so the fixture hash is checked against the real thing.
import { canonicalJson as serverCanonical, sha256Hex as serverSha } from '../../server/src/util';
import { canonicalJson, sha256Hex } from '../src/lib/sha256';
import { FIXTURE_RULESET_HASH } from '../src/data/fixture-source';
import { health, integrity } from '../src/data/schema';

describe('sha256Hex', () => {
  it('matches node:crypto on edge lengths and non-ASCII text', () => {
    const cases = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000)];
    cases.push('Grip Monster · 34.520 s — Δ ✓', JSON.stringify(rules));
    for (const text of cases) {
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });
});

describe('ruleset hash', () => {
  it('fixture mode reports the hash a server computes for the same rules file', () => {
    expect(canonicalJson(rules)).toBe(serverCanonical(rules));
    expect(FIXTURE_RULESET_HASH).toBe(serverSha(serverCanonical(rules)));
  });

  const base = {
    ok: true,
    app: 'paddock',
    version: '0.1.0',
    sim_version: '0.3.0',
    sim_backend: 'wasm',
    ruleset: 'paddock-gt-v1',
    ruleset_hash: FIXTURE_RULESET_HASH,
    protocol: 'paddock-standard-v1',
    benchmark_locked: false,
    operator: true,
    integrity_problems: 1,
  };

  it('health carries it, and a missing or malformed one is refused', () => {
    expect(health(base, '').ruleset_hash).toBe(FIXTURE_RULESET_HASH);
    const { ruleset_hash: _h, ...without } = base;
    expect(() => health(without, '')).toThrow(/ruleset_hash/);
    expect(() => health({ ...base, ruleset_hash: 'abc' }, '')).toThrow(/ruleset_hash/);
  });

  it('integrity reports accept ruleset problems next to entry problems', () => {
    const report = integrity(
      {
        ok: false,
        problems: [
          {
            kind: 'ruleset',
            id: 'paddock-gt-v1',
            message:
              'rules/paddock-gt-v1.json differs from the ruleset this data directory was created with.',
            detected_at: '2026-11-24T08:00:00.000Z',
          },
          {
            kind: 'entry',
            id: 'ent_x',
            message: 'content hash mismatch',
            detected_at: '2026-11-24T08:00:00.000Z',
          },
        ],
      },
      '',
    );
    expect(report.problems.map((p) => p.kind)).toEqual(['ruleset', 'entry']);
    expect(() =>
      integrity(
        { ok: false, problems: [{ kind: 'disk', id: 'x', message: 'm', detected_at: 'd' }] },
        '',
      ),
    ).toThrow(/kind/);
  });
});
