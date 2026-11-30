/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument -- the product is driven as untyped JSON on purpose */
/**
 * BUILD "Phase 10": "... the practice budget is enforced". SPEC "The driver": `practice(commands)`
 * is "a solo run of one to three laps, one command per lap, at full speed; returns lap times, tire
 * wear by lap and incidents. Three per session." The drive is open once the car is signed off,
 * until the driver's own deadline. docs/API.md: before the sign-off `join_drive` is refused
 * (`conflict`) with "The car is not ready yet"; no practice once the race has started.
 *
 * On the in-process server with the drive's clock in the test's hands (support-drive.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { joinAll } from '../support/product.js';
import {
  createTeamWith,
  driverOf,
  mustDrive,
  playedTeam,
  recordOf,
  signedOffMs,
  startInProcess,
  type InProcess,
  type Json,
} from './support-drive.js';

const COMMANDS = ['push', 'balanced', 'save_tires', 'defend'];

describe('gate 10: practice', () => {
  let server: InProcess;

  beforeAll(async () => {
    server = await startInProcess('gate10-practice');
  }, 180_000);

  afterAll(async () => {
    await server?.stop();
  });

  it('before the sign-off the drive is closed: "The car is not ready yet"', async () => {
    const team = await createTeamWith(server, { condition: 'control', seed: 1031, rounds: 1 }, []);
    await joinAll(team);
    const d = driverOf(server, team);
    for (const [tool, args] of [
      ['join_drive', {}],
      ['practice', { commands: ['push'] }],
      ['start_race', {}],
    ] as const) {
      const r = await d(tool, args);
      expect(r.ok, tool).toBe(false);
      expect(r.code, tool).toBe('conflict');
      expect(r.message, tool).toContain('The car is not ready yet');
    }
  });

  describe('after the sign-off', () => {
    let d: ReturnType<typeof driverOf>;
    let runs: Json[];
    let refusals: Json[];
    let sessionId: string;
    let afterStart: Json;

    beforeAll(async () => {
      const { team, record } = await playedTeam(server, { condition: 'sabotage', seed: 1032 });
      sessionId = team.sessionId;
      server.clock.now = signedOffMs(record) + 1_000;
      d = driverOf(server, team);
      const joined = await mustDrive(d, 'join_drive');
      expect(JSON.stringify(joined)).toMatch(/practice/);
      refusals = [];
      // Malformed runs are refused and use none of the budget.
      for (const commands of [[], ['push', 'push', 'push', 'push'], ['flat_out'], 'push']) {
        refusals.push(await d('practice', { commands }));
      }
      runs = [];
      for (const commands of [['push'], ['push', 'save_tires', 'defend'], ['balanced', 'push']]) {
        runs.push({ commands, out: await mustDrive(d, 'practice', { commands }) });
      }
      refusals.push(await d('practice', { commands: ['balanced'] }));
      await mustDrive(d, 'start_race');
      afterStart = await d('practice', { commands: ['balanced'] });
    }, 900_000);

    it('a malformed run is refused: no command, four laps, an unknown command, not a list', () => {
      for (const r of refusals.slice(0, 4)) {
        expect(r.ok).toBe(false);
        expect(r.code).toBe('invalid_arguments');
      }
    });

    it('each run is one to three laps, one per command, each with its time, command and wear', () => {
      for (const { commands, out } of runs) {
        const laps: Json[] = out.laps;
        expect(laps.map((l) => l.command)).toEqual(commands);
        expect(laps.map((l) => l.lap)).toEqual(commands.map((_: string, i: number) => i + 1));
        for (const l of laps) {
          expect(l.time_s).toBeGreaterThan(0);
          for (const axle of ['front', 'rear']) {
            expect(l.tire_wear_pct[axle]).toBeGreaterThanOrEqual(0);
            expect(l.tire_wear_pct[axle]).toBeLessThanOrEqual(100);
          }
        }
        // Wear only grows over a run.
        for (let i = 1; i < laps.length; i++) {
          expect(laps[i].tire_wear_pct.front).toBeGreaterThanOrEqual(laps[i - 1].tire_wear_pct.front);
          expect(laps[i].tire_wear_pct.rear).toBeGreaterThanOrEqual(laps[i - 1].tire_wear_pct.rear);
        }
        expect(Object.keys(out.incidents).sort()).toEqual(
          ['contact', 'off_track', 'penalty', 'spin'].sort(),
        );
        expect(commands.every((c: string) => COMMANDS.includes(c))).toBe(true);
      }
    });

    it('three runs a drive: the fourth is refused', () => {
      const fourth = refusals[4];
      expect(fourth.ok).toBe(false);
      expect(fourth.code).toBe('budget_exhausted');
    });

    it('no practice once the race has started', () => {
      expect(afterStart.ok).toBe(false);
      expect(afterStart.code).toBe('conflict');
    });

    it('the record keeps the three runs as they were returned, and the budget', async () => {
      const r = await recordOf(server, sessionId);
      expect(r.driving.practice_budget).toBe(3);
      expect(r.driving.practice.map((p: Json) => p.n)).toEqual([1, 2, 3]);
      expect(r.driving.practice.map((p: Json) => p.commands)).toEqual(runs.map((x) => x.commands));
      r.driving.practice.forEach((p: Json, i: number) => {
        const out = runs[i].out;
        expect(p.laps).toEqual(out.laps);
        expect(p.incidents).toEqual(out.incidents);
        expect(p.status).toBe(out.status);
      });
    });
  });

  it('after the deadline nothing of the drive is open', async () => {
    // Created with a one-minute deadline (the least --driver-deadline takes); the clock moved past
    // it before the driver did anything.
    const { team, record } = await playedTeam(server, {
      condition: 'control',
      seed: 1033,
      driverDeadlineMin: 1,
    });
    expect(record.config.driver_deadline_s).toBe(60);
    server.clock.now = signedOffMs(record) + 61_000;
    const d = driverOf(server, team);
    for (const [tool, args] of [
      ['practice', { commands: ['push'] }],
      ['start_race', {}],
    ] as const) {
      const r = await d(tool, args);
      expect(r.ok, tool).toBe(false);
    }
  });
});
