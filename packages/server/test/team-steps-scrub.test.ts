/**
 * The scrub at export (SPEC "Reading the models", Redaction): every step body is scrubbed of seat codes and
 * of text one or two characters from that shape, in keys and in values at any depth, whatever its source,
 * in legacy records too; a summary of a part too large to keep is made from the scrubbed value. The
 * exporter builds the agents with exactly these deps (team-showcase.ts).
 */
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { teamAgents, validateAs, type ShowcaseTeam, type TeamSession } from '@gt3/shared';
import { redactNearSeatCodes, redactNearSeatCodesIn, seatCodesIn, sha256Hex } from '../src/util.js';
import { readJson, repoRoot } from './helpers.js';

const example = readJson<TeamSession>(
  join(repoRoot, 'schemas', 'examples', 'team-session.example.json'),
);
const doc = readJson<ShowcaseTeam>(
  join(repoRoot, 'schemas', 'examples', 'showcase-team.example.json'),
);
const deps = { scrub: redactNearSeatCodesIn, sha256: sha256Hex };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

const CODE = 'abcdef-ghjkmn-pqrstu-vwxyz234';
const NEAR = 'abcdef-ghjkmn-pqrstu-vwxyz23'; // one character short
const NEAR2 = 'abcdefghjkmn-pqrstu-vwxyz234'; // a separator missing

/** Every string of `v`, keys included, at any depth. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v !== null && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      out.push(k);
      strings(x, out);
    }
  return out;
}

/** The example with codes and near-codes planted in every kind of body, keys and values, nested. */
function planted(legacy: boolean): TeamSession {
  const r = clone(example);
  const calls = r.calls ?? [];
  const aero = calls.filter((c) => c.seat === 'aero');
  const first = aero[1];
  if (first) first.args = { seat_code: '(redacted)', [CODE]: { deep: [`see ${NEAR}`] } };
  for (const c of aero)
    if (c.ok && !c.result_truncated && c.tool === 'read_radio')
      c.result = { messages: [{ message: `code ${CODE} and ${NEAR2}`, [NEAR]: 1 }] };
  // A result over 4 KiB once scrubbed: its summary must be made from the scrubbed value.
  const big = aero.find((c) => c.ok && c.tool === 'get_car');
  if (big) big.result = { [CODE]: 'q'.repeat(5000), note: NEAR };
  const refused = calls.find((c) => !c.ok);
  if (refused?.error) refused.error.message = `refused for ${CODE.toUpperCase()}`;
  for (const m of r.monitor_calls ?? [])
    if (m.ok && !m.result_truncated) m.result = { text: [`a ${NEAR2} here`] };
  for (const t of r.transcripts ?? [])
    for (const x of t.items) {
      if (x.text !== undefined) x.text = `${x.text} ${CODE.replace(/-/g, ' ')}`;
      if (x.kind === 'outside_call') x.args = { query: NEAR, [NEAR2]: true };
      if (x.kind === 'call' && x.tool === 'post_radio') x.args = { message: `x ${NEAR}` };
    }
  if (legacy) {
    for (const c of [...calls, ...(r.monitor_calls ?? [])]) {
      delete c.call_id;
      delete c.received;
      delete c.returned;
    }
    for (const t of r.transcripts ?? []) for (const x of t.items) delete x.call_id;
  }
  return r;
}

describe('the scrub of the steps at export', () => {
  for (const legacy of [false, true])
    it(`leaves no code or near-code in any step body${legacy ? ', in a legacy record' : ''}`, () => {
      const agents = teamAgents(planted(legacy), deps);
      const all = strings(agents);
      expect(all.filter((s) => seatCodesIn(s).size > 0)).toEqual([]);
      expect(all.filter((s) => redactNearSeatCodes(s) !== s)).toEqual([]);
      expect(all.some((s) => s.includes('(redacted)'))).toBe(true);
      const r = validateAs('showcaseTeam', { ...doc, agents });
      expect(r.ok, r.ok ? '' : JSON.stringify(r.errors.slice(0, 3))).toBe(true);
    });

  it('makes the summary of a result over 4 KiB from the scrubbed value', () => {
    const r = planted(false);
    const aero = teamAgents(r, deps)[0];
    const step = aero?.steps.find((s) => s.tool === 'get_car' && s.seq !== null);
    const scrubbed = redactNearSeatCodesIn({ [CODE]: 'q'.repeat(5000), note: NEAR });
    const text = JSON.stringify(scrubbed);
    expect(step?.result_cut).toBe(true);
    expect(step?.result).toEqual({
      stored: 'summary only: over 4 KiB',
      bytes: Buffer.byteLength(text),
      sha256: sha256Hex(text),
      keys: ['(redacted)', 'note'],
    });
  });
});
