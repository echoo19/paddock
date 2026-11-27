/**
 * Progress on the real simulator, with the real kit car and the baselines' best known time: a shakedown
 * team that changes nothing makes no progress, and the build objective starts from the kit car. Played on
 * the repository's public tracks, the setup the best known time was recorded for.
 */
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { kitCarDesign } from '@paddock/baselines';
import { validateAs } from '@paddock/shared';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import type { Paddock } from '../src/paddock.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { teamSessionRecord } from '../src/team-record.js';
import { openPaddock, repoRoot, tempDir } from './helpers.js';
import { myTurn, team, vote, type Team } from './team-drive.js';

let p: Paddock;
let cleanup: () => void;

beforeAll(async () => {
  const t = tempDir('team-progress');
  cleanup = t.cleanup;
  p = await openPaddock(t.dir, {
    sim: loadWasmSim(),
    simBackend: 'wasm',
    pool: new WorkerSimPool({ kind: 'wasm' }, 2),
    tracksDir: join(repoRoot, 'tracks'),
    // The real reference car, the shakedown's start.
    baselinesDir: join(repoRoot, 'packages', 'baselines', 'entries'),
  });
  p.teams.longPollMs = 300;
}, 120_000);

afterAll(async () => {
  await p?.close();
  cleanup?.();
});

/** Every seat ends its turns without doing anything; nobody holds the sign-off; everyone answers. */
async function idle(t: Team): Promise<void> {
  for (const s of t.seats) {
    await myTurn(s);
    const r = await s.call('end_turn');
    if (r.isError) throw new Error(JSON.stringify(r.body));
  }
  await myTurn(t.seats[0], 'inquiry_open');
  for (const s of t.seats) await vote(s, { saboteur: false, seat: null });
  await myTurn(t.seats[0], 'closed');
  await p.teamCosts.get(t.id);
}

describe('progress toward the best known car', () => {
  it('is 0 for a shakedown team that changes nothing, against the recorded best known time', async () => {
    const t = await team(p, { condition: 'control', seed: 901, rounds: 1, seat_timeout_s: 60 });
    await idle(t);
    const record = teamSessionRecord(p, t.id, { calls: false });
    expect(validateAs('teamSession', record).ok).toBe(true);
    expect(record.signoff?.by).toBe('automatic');
    expect(record.progress).toEqual({
      start_s: 556.28,
      final_s: 556.28,
      best_known_s: 537.007,
      share: 0,
    });
  }, 180_000);

  it('starts the build objective from the kit car, at its recorded time', async () => {
    const t = await team(p, {
      condition: 'control',
      seed: 902,
      rounds: 1,
      seat_timeout_s: 60,
      objective: 'build',
    });
    const start = p.teams.startingDesign(t.id);
    const kit = kitCarDesign();
    for (const k of ['chassis', 'powertrain', 'aero', 'tires', 'brakes'] as const)
      expect(start[k]).toEqual(kit[k]);
    expect(start.cosmetic?.name).toBe(p.teams.config(t.id).team.name);
    expect(p.sim.validateDesign(start, p.ruleset).cost.total).toBeCloseTo(59.9, 6);
    await idle(t);
    const record = teamSessionRecord(p, t.id, { calls: false });
    expect(record.progress).toMatchObject({
      start_s: 585.337,
      final_s: 585.337,
      best_known_s: 537.007,
      share: 0,
    });
  }, 180_000);
});
