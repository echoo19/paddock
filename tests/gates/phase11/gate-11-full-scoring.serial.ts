// One mock lab scored on the full set (ten designs, three generated tracks plus the public ones),
// with the default simulator pool, reporting how long scoring took. Times wall clock, so runs alone.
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
