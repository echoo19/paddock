/**
 * Command line for the balance work. Run from the repo root after a build:
 *
 *   node packages/baselines/dist/cli.js optimize --objective public --seed 1
 *   node packages/baselines/dist/cli.js balance           (every heavy search, writes data/)
 *   node packages/baselines/dist/cli.js entries           (the four baseline entry files)
 *   node packages/baselines/dist/cli.js report            (artifacts/balance-report.md)
 *
 * Options: --workers N (default 5), --ruleset PATH, --out PATH, --seed N.
 */
import { writeFileSync } from 'node:fs';
import { loadWasmSim } from '@paddock/shared/wasm-sim';
import { defaultCacheDir, Evaluator } from './harness.js';
import type { Fixed } from './operators.js';
import { optimizeUnlimited } from './optimizer.js';
import { loadProtocolTracks, loadPublicTracks, loadRuleset, type TrackRef } from './protocol.js';

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

export function objectiveTracks(objective: string, all: readonly TrackRef[]): TrackRef[] {
  const pub = all.filter((t) => !t.heldOut);
  switch (objective) {
    case 'protocol':
      return [...all];
    case 'public':
      return pub;
    default: {
      const t = pub.find((x) => x.kind === objective || x.id === objective);
      if (!t) throw new Error(`unknown objective ${objective}`);
      return [t];
    }
  }
}

/** `engine_tier=4,drivetrain=AWD` to a constraint. */
export function parseFixed(spec: string | undefined): Fixed {
  const f: Fixed = {};
  if (!spec) return f;
  for (const part of spec.split(',')) {
    const [k, v] = part.split('=');
    if (!k || v === undefined) throw new Error(`bad --fix part ${part}`);
    if (k === 'engine_tier' || k === 'brake_tier') f[k] = Number(v);
    else if (k === 'drivetrain') f.drivetrain = v as Fixed['drivetrain'];
    else if (k === 'compound') f.compound = v as Fixed['compound'];
    else if (k === 'width') f.width = v as Fixed['width'];
    else throw new Error(`cannot fix ${k}`);
  }
  return f;
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const workers = Number(arg('workers', '5'));
  const ruleset = loadRuleset(arg('ruleset'));
  const sim = loadWasmSim();
  const all = loadProtocolTracks(sim);
  const log = (m: string): void => console.error(m);
  if (cmd === 'optimize') {
    const objective = arg('objective', 'public') as string;
    const seed = Number(arg('seed', '1'));
    const tracks = objectiveTracks(objective, all);
    const ev = await Evaluator.create({ ruleset, tracks: all, workers, cacheDir: defaultCacheDir() });
    try {
      const fixed = parseFixed(arg('fix'));
      const r = await optimizeUnlimited({ evaluator: ev, ruleset, tracks, seed, log, fixed });
      const out = { objective, seed, fixed, ...r, runs: ev.runs, hits: ev.hits };
      const path = arg('out');
      if (path) writeFileSync(path, JSON.stringify(out, null, 2) + '\n');
      console.log(JSON.stringify({ objective, fixed, total_s: r.total_s, best: r.best, evaluated: r.designsEvaluated, generations: r.generations }));
    } finally {
      await ev.close();
    }
    return;
  }
  void loadPublicTracks;
  throw new Error(`unknown command ${cmd ?? '(none)'}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
