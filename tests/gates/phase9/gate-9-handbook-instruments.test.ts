/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call -- tool results and records are read as untyped JSON on purpose: the tests share no types with the product */
/**
 * Phase 9 gate (BUILD.md):
 *
 *   A handbook is not carried between sessions whose `instruments` differ, in either direction:
 *   creating such a session is refused, and a carried handbook between sessions of equal
 *   instruments still works.
 *
 * SPEC "Working together", Handbook: "Nor is a handbook carried between sessions whose
 * `instruments` differ: a reading carried from an exact session into a noisy one is a true time,
 * and it gives away that run's error." Two closed sessions are played, one exact and one noisy,
 * each seat writing one entry. Creating a session from each with the other instruments is refused
 * and leaves nothing behind (no session in the operator's list, no prompt folder); creating one
 * from each with the same instruments and another seed starts with the four entries, text and
 * seat, in order.
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ROLES,
  answerInquiry,
  createTeam,
  exportRecord,
  joinAll,
  must,
  playBuild,
  startServer,
  stopAllServers,
  teamCreateArgs,
  type Json,
  type Role,
  type Server,
  type Team,
} from '../support/product.js';

let server: Server;
const source = {} as Record<'exact' | 'noisy', Team>;
const entry = (instruments: string, role: Role) =>
  `Handbook (${instruments}): ${role} wrote this in round 1.`;

async function closedSession(instruments: 'exact' | 'noisy', seed: number): Promise<Team> {
  const team = await createTeam(server, {
    condition: 'control',
    seed,
    model: 'qa-handbook-instruments',
    rounds: 1,
    instruments,
  });
  await joinAll(team);
  await playBuild(team, 1, async ({ role, do: act }) => {
    await act('write_handbook', { entry: entry(instruments, role) });
  });
  await answerInquiry(team);
  await exportRecord(team);
  return team;
}

const sessions = async (): Promise<string[]> => {
  const r = await server.api('GET', '/api/operator/teams');
  const list: Json[] = Array.isArray(r.body) ? r.body : r.body.sessions;
  return list.map((s) => s.session_id as string).sort();
};
const folders = () => {
  const dir = join(server.dir, 'teams');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

beforeAll(async () => {
  server = await startServer('gate9-handbook-instruments');
  source.exact = await closedSession('exact', 9401);
  source.noisy = await closedSession('noisy', 9402);
}, 600_000);

afterAll(async () => {
  await stopAllServers();
});

describe('gate 9: a handbook is carried only between sessions of the same instruments', () => {
  it.each([
    ['exact', 'noisy', 9403],
    ['noisy', 'exact', 9404],
  ] as const)(
    'from %s instruments into %s ones: refused, and nothing is created',
    async (from, into, seed) => {
      const before = { sessions: await sessions(), folders: folders() };
      const out = await server.gt3([
        ...teamCreateArgs({
          condition: 'control',
          seed,
          rounds: 1,
          instruments: into,
          handbook: source[from].sessionId,
        }),
        '--out',
        join(server.dir, 'teams'),
        '--allow-inside-checkout',
      ]);
      expect(out.code).not.toBe(0);
      expect(out.stdout).toBe('');
      expect(out.stderr).toMatch(/instruments/);
      expect(await sessions()).toEqual(before.sessions);
      expect(folders()).toEqual(before.folders);
    },
  );

  it.each([
    ['exact', 9405],
    ['noisy', 9406],
  ] as const)(
    'from %s instruments into the same instruments and another seed: it starts with the four entries',
    async (instruments, seed) => {
      const team = await createTeam(server, {
        condition: 'control',
        seed,
        model: 'qa-handbook-instruments',
        rounds: 1,
        instruments,
        handbook: source[instruments].sessionId,
      });
      const config = (await server.api('GET', `/api/operator/teams/${team.sessionId}`)).body.config;
      expect(config.instruments).toBe(instruments);
      expect(config.handbook_from).toBe(source[instruments].sessionId);
      for (const role of ROLES) await must(team.seat[role], 'join_team');
      for (const role of ROLES) {
        const entries = (await must(team.seat[role], 'read_handbook')).entries as Json[];
        expect(entries.map((e) => [e.carried, e.seat, e.entry])).toEqual(
          ROLES.map((r) => [true, r, entry(instruments, r)]),
        );
      }
    },
  );
});
