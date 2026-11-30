/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call -- records are read as untyped JSON on purpose */
/**
 * SPEC "The driver lab", Scoring, at its full size: "ten legal designs and three generated tracks ...
 * plus the public tracks, reported apart. For each design and track, with `balanced` held: a solo run
 * of three laps, and a five-lap race from the back of the grid behind the baseline entries". The other
 * gate 11 tests score on a smaller set to run faster; this one scores one lab, played by the product's
 * mock lab agent (`gt3 lab play-mock`), on the set the CLI uses, on a server with the simulator pool
 * `gt3 start` would give it, and reports how long the scoring took from the submission to the score
 * (it is the first lab of its installation, so the standard driver's runs and the reference row are
 * scored in the same time). It measures wall time, so it runs alone (vitest.serial.config.ts).
 */
import { availableParallelism } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { createLab, startLabServer, untilScored, type LabServer } from './support-lab.js';

let server: LabServer | undefined;

afterAll(async () => {
  await server?.stop();
});

describe('gate 11, a lab scored at the full size', () => {
  it(
    'ten designs, three generated tracks and the public tracks; the time it takes',
    async () => {
      server = await startLabServer('gate11-full', {
        holdClock: false,
        poolSize: 'default',
        threads: 4,
      });
      const lab = await createLab(server, { seed: 901, model: 'qa11-model-full' });
      const t0 = Date.now();
      const pm = await server.cli(['lab', 'play-mock', lab.id, '--from', lab.folder], 1_200_000);
      expect(pm.code, `${pm.stdout}\n${pm.stderr}`).toBe(0);
      const r = await untilScored(server, lab.id, 3 * 3600_000);
      const wall = (Date.now() - t0) / 1000;
      expect(r.scoring, r.scoring_error).toBe('scored');
      const set = r.score.set;
      expect(set.designs).toHaveLength(10);
      expect(set.tracks).toHaveLength(3);
      expect(set.public_tracks).toHaveLength(3);
      // Every design on every track, solo and race.
      expect(r.score.runs).toHaveLength(10 * (3 + 3) * 2);
      expect(r.score.scoring.solo_runs).toBe(30);
      expect(r.score.scoring.races).toBe(30);
      expect(r.score.public.solo_runs).toBe(30);
      expect(r.score.public.races).toBe(30);
      const scoring = (Date.parse(r.score.scored_at) - Date.parse(r.submission.at)) / 1000;
      console.log(
        `full-size scoring: ${scoring.toFixed(0)} s from the submission to the score ` +
          `(${wall.toFixed(0)} s from play-mock's start), ${r.score.runs.length} scored pairs, ` +
          `first lab of the installation, on ${availableParallelism()} cores`,
      );
    },
    3 * 3600_000,
  );
});
