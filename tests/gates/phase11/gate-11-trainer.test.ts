/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- trainer output is read as untyped JSON on purpose */
/**
 * BUILD "Phase 11", the trainer (`gt3-train`, run as the server runs it):
 *
 * - item 1: "any legal configuration gives the same weights on one thread and on several, and twice
 *   in fresh processes". Five configurations that between them put every numeric setting of SPEC's
 *   table at both ends of its range are each trained three times, each in a fresh process: on one
 *   thread, on four, and on three. The weights files must be equal byte for byte, and so must every
 *   progress line but the wall time it reports (SPEC: "The trainer is deterministic").
 * - item 2, on the trainer's side: "Every limit of SPEC's table is enforced, at both ends, with the
 *   setting named". A configuration one step outside any limit is refused with exit status 2 and one
 *   JSON line naming the setting, and the trainer writes nothing.
 *
 * Also held here, from SPEC and SIM_API.md: what the trainer writes (a `gt3-instinct-2` file with the
 * input groups in the schema's order and the widths in its header; a `done` line with the parameter
 * count worked out here from the groups' widths and the layer widths, the laps used, which are the
 * job's cost, and the SHA-256 of the weights file).
 *
 * The committed configuration's retrain (about ten minutes) is in
 * tests/sim-gates/tests/gate11_trainer_retrain.rs, which runs in the full pass only.
 */
import { describe, expect, it } from 'vitest';
import { AT_LIMITS, OUTSIDE } from './limits.js';
import { laps, smallConfig } from './support-lab.js';
import {
  GROUPS,
  contents,
  parameterCount,
  parseWeights,
  scratch,
  sha256,
  train,
} from './support-trainer.js';

describe('gate 11, gt3-train refuses every configuration outside the limits', () => {
  const dir = scratch('gate11-trainer-refusals');

  it('the base configuration of the refusals is legal and trains', async () => {
    const r = await train(dir, 'base', smallConfig(), 2);
    expect(r.code, r.stdout + r.stderr).toBe(0);
    expect(r.weights).not.toBeNull();
  });

  it.each(OUTSIDE.map((o) => [o.name, o] as const))('%s', async (_name, o) => {
    const label = o.name.replace(/[^a-z0-9]+/gi, '-').slice(0, 60);
    const r = await train(dir, label, o.config, 1);
    expect(r.code, `${o.name}: exit status\n${r.stdout}\n${r.stderr}`).toBe(2);
    const lines = r.stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
    expect(lines, o.name).toHaveLength(1);
    const line = JSON.parse(lines[0]!);
    expect(line.kind).toBe('refused');
    expect(o.at, `${o.name}: named ${JSON.stringify(line.setting)}`).toContain(line.setting);
    expect(typeof line.message).toBe('string');
    expect(line.message.length).toBeGreaterThan(0);
    // A refused configuration writes nothing.
    expect(contents(r.out), o.name).toEqual([]);
  });

  it('a configuration that is not JSON is refused too, and writes nothing', async () => {
    const r = await train(dir, 'not-json', '{"seed": 1,', 1);
    expect(r.code).not.toBe(0);
    expect(r.weights).toBeNull();
  });
});

describe('gate 11, any legal configuration trains to the same weights on any thread count', () => {
  const dir = scratch('gate11-trainer-threads');

  it.each(AT_LIMITS.map((c) => [c.name, c.config] as const))(
    '%s',
    async (name, config) => {
      const label = name.replace(/[^a-z0-9]+/gi, '-').slice(0, 40);
      const runs = [];
      for (const threads of [1, 4, 3]) {
        const r = await train(dir, `${label}-t${threads}`, config, threads);
        expect(r.code, `${name} on ${threads} threads\n${r.stdout}\n${r.stderr}`).toBe(0);
        expect(r.weights, `${name}: no weights.txt`).not.toBeNull();
        runs.push({ threads, ...r });
      }
      const [one, ...others] = runs;
      for (const o of others) {
        expect(
          o.weights!.equals(one!.weights!),
          `${name}: the weights on ${o.threads} threads differ from those on 1`,
        ).toBe(true);
        const strip = (p: { kind: string }[]) =>
          p.map((l) => (l.kind === 'done' ? { ...l, seconds: null } : l));
        expect(strip(o.progress), `${name}: progress on ${o.threads} threads`).toEqual(
          strip(one!.progress),
        );
      }

      // What the run wrote, by SPEC and SIM_API.md.
      const w = parseWeights(one!.weights!.toString('utf8'));
      expect(w.format).toBe('gt3-instinct-2');
      expect(w.inputs).toEqual(GROUPS.filter((g) => config.inputs.includes(g)));
      expect(w.hidden).toEqual(config.hidden);
      const parameters = parameterCount(config.inputs, config.hidden);
      expect(parameters).toBeLessThanOrEqual(10_000);
      expect(w.params).toHaveLength(parameters);
      for (const p of w.params) expect(Number.isFinite(Number(p)), p).toBe(true);

      const its = one!.progress.filter((l) => l.kind === 'iteration');
      const done = one!.progress.filter((l) => l.kind === 'done');
      expect(done).toHaveLength(1);
      expect(one!.progress[one!.progress.length - 1]).toBe(done[0]);
      expect(its.map((l) => l.iteration)).toEqual(
        Array.from({ length: config.iterations }, (_, i) => i + 1),
      );
      for (const l of its) {
        expect(l.of).toBe(config.iterations);
        expect(l.laps_used).toBe(l.iteration * config.runs * config.laps);
        expect(l.loss).toBeGreaterThanOrEqual(0);
        expect(l.rollouts.finished).toBeLessThanOrEqual(l.rollouts.runs);
      }
      expect(done[0].parameters).toBe(parameters);
      expect(done[0].laps_used).toBe(laps(config));
      expect(done[0].weights_sha256).toBe(sha256(one!.weights!));
      console.log(
        `${name}: ${parameters} parameters, ${runs.map((r) => `${r.threads} threads ${(r.ms / 1000).toFixed(1)} s`).join(', ')}`,
      );
    },
    1_800_000,
  );

  it('the parameter cap: the largest legal network has fewer than 10,000 parameters', () => {
    // Every group read, two layers of 64: SPEC's cap of 10,000 is never the limit that binds.
    expect(parameterCount(GROUPS, [64, 64])).toBe(9411);
    expect(parameterCount(GROUPS, [64, 64])).toBeLessThanOrEqual(10_000);
  });
});
