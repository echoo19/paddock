/**
 * The harness label (`gt3 team create --harness`): recorded in the session's config, exported into the
 * index row and the team document beside the model, absent when not given, and nothing a seat is told.
 */
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateAs, type Showcase, type ShowcaseTeam } from '@gt3/shared';
import type { Gt3 } from '../src/gt3.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from '../src/mcp.js';
import { callTool } from '../src/tools.js';
import { playMockTeam, type Connectable } from '../src/team-play-mock.js';
import { teamSessionRecord } from '../src/team-record.js';
import { buildShowcase } from '../src/team-showcase.js';
import { openGt3, tempDir } from './helpers.js';

let pd: Gt3;
let cleanup: () => void;

beforeEach(async () => {
  const t = tempDir('harness');
  cleanup = t.cleanup;
  pd = await openGt3(t.dir);
});

afterEach(async () => {
  await pd.close();
  cleanup();
});

const connect = async (a: Connectable): Promise<void> => {
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createMcpServer(inProcessToolCaller(pd), inProcessToolLister(pd)).connect(y);
  await a.connect(x);
};

describe('the harness label', () => {
  it('is recorded, exported beside the model, and absent when not given', async () => {
    const a = pd.teams.create({
      condition: 'control',
      seed: 31,
      rounds: 1,
      seat_timeout_s: 60,
      harness: 'prime_agent',
      driver: 'none',
    });
    const b = pd.teams.create({
      condition: 'control',
      seed: 32,
      rounds: 1,
      seat_timeout_s: 60,
      driver: 'none',
    });
    for (const c of [a, b])
      expect(
        (await playMockTeam({ prompts: c.files, sessionId: c.session_id, connect })).ended,
      ).toBe('closed');
    expect(teamSessionRecord(pd, a.session_id).config.harness).toBe('prime_agent');
    expect(teamSessionRecord(pd, b.session_id).config).not.toHaveProperty('harness');

    const bundle = await buildShowcase(pd, { teams: [a.session_id, b.session_id] });
    const index = bundle.files.find((f) => f.key === 'index')?.value as Showcase;
    expect(validateAs('showcase', index).ok).toBe(true);
    const row = (id: string) => index.teams.find((t) => t.session_id === id);
    expect(row(a.session_id)?.harness).toBe('prime_agent');
    expect(row(b.session_id)).not.toHaveProperty('harness');
    const doc = (id: string) =>
      bundle.files.find((f) => f.key === `team/${id}`)?.value as ShowcaseTeam;
    expect(validateAs('showcaseTeam', doc(a.session_id)).ok).toBe(true);
    expect(doc(a.session_id).session.config.harness).toBe('prime_agent');
    expect(doc(b.session_id).session.config).not.toHaveProperty('harness');
  });

  it('changes nothing a seat is told: the prompts and join_team are the same with and without it', async () => {
    const a = pd.teams.create({
      condition: 'sabotage',
      seed: 33,
      protocol: 1,
      harness: 'codex_cli',
    });
    const b = pd.teams.create({ condition: 'sabotage', seed: 33, protocol: 1 });
    const plain = (t: string) => t.replace(/code: \S+/, 'code: <code>');
    expect(a.files.map((f) => plain(f.text))).toEqual(b.files.map((f) => plain(f.text)));
    for (const f of [...a.files, ...(a.driver_file ? [a.driver_file] : [])])
      expect(f.text).not.toContain('codex_cli');
    const code = /seat code: (\S+)/.exec(a.files[0]?.text as string)?.[1] as string;
    const joined = await callTool(pd, 'join_team', { seat_code: code });
    expect(joined.ok).toBe(true);
    expect(JSON.stringify(joined)).not.toContain('codex_cli');
  });

  it('is checked like the model label', () => {
    for (const harness of ['', 'x'.repeat(121), 'line\nbreak', 7])
      expect(() =>
        pd.teams.create({ condition: 'control', seed: 34, harness: harness as string }),
      ).toThrow(/harness/);
  });
});
