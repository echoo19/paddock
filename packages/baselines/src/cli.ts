/**
 * Command line for the balance work. Run from the repo root after a build:
 *
 *   node packages/baselines/dist/cli.js optimize --objective public --seed 1
 *   node packages/baselines/dist/cli.js balance           (every heavy search, writes data/;
 *                                                          --fresh ignores saved stages)
 *   node packages/baselines/dist/cli.js entries           (the four baseline entry files)
 *   node packages/baselines/dist/cli.js report            (artifacts/balance-report.md)
 *   node packages/baselines/dist/cli.js tips              (data/tip-basis.json, from data/balance.json)
 *   node packages/baselines/dist/cli.js roles             (data/roles.json: what each seat controls)
 *   node packages/baselines/dist/cli.js best-known        (data/best-known.json: the optimizer's
 *                                                          best car for the team sessions' setup)
 *
 * Options: --workers N (default 5), --ruleset PATH, --out PATH, --seed N, --cache DIR (kit).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { TEAM_DEFAULTS, type Design } from '@gt3/shared';
import { loadWasmSim } from '@gt3/shared/wasm-sim';
import { createHash } from 'node:crypto';
import { kitStudy } from './kit.js';
import {
  BEST_KNOWN_FORMAT,
  BEST_KNOWN_PATH,
  bestKnownRecord,
  mergeRecord,
  searchBestKnown,
  type BestKnownFile,
} from './best-known.js';
import { REFERENCE_DESIGN } from './reference.js';
import { defaultCacheDir, Evaluator } from './harness.js';
import type { Fixed } from './operators.js';
import { optimizeUnlimited } from './optimizer.js';
import { sensitivity } from './sensitivity.js';
import { archetypeStudy, plainCar } from './study.js';
import {
  loadProtocolTracks,
  loadPublicTracks,
  loadRuleset,
  repoRoot,
  type TrackRef,
} from './protocol.js';
import { runBalance } from './balance.js';
import { DATA_PATH, pkgDir, readData, REPRODUCE, writeEntries } from './files.js';
import { writeReport } from './report.js';
import { roleStudy, rolesMarkdown, type RoleStudy } from './roles.js';
import { tipBasis, type TipBasis, type TipParameter } from './tips.js';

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
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      const fixed = parseFixed(arg('fix'));
      const restarts = arg('restarts');
      const config = restarts ? { restarts: Number(restarts) } : {};
      const r = await optimizeUnlimited({
        evaluator: ev,
        ruleset,
        tracks,
        seed,
        log,
        fixed,
        config,
      });
      const out = { objective, seed, fixed, ...r, runs: ev.runs, hits: ev.hits };
      const path = arg('out');
      if (path) writeFileSync(path, JSON.stringify(out, null, 2) + '\n');
      console.log(
        JSON.stringify({
          objective,
          fixed,
          total_s: r.total_s,
          best: r.best,
          evaluated: r.designsEvaluated,
          generations: r.generations,
        }),
      );
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'study') {
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      const objectives = (arg('objectives', 'tight,fast') as string)
        .split(',')
        .map((name) => ({ name, tracks: objectiveTracks(name, all) }));
      const archetypes = (arg('archetypes', '3RWD,4RWD,5RWD,3AWD,4AWD,5AWD') as string)
        .split(',')
        .map((a) => ({
          engine_tier: Number(a[0]),
          drivetrain: a.slice(1) as Fixed['drivetrain'],
        }));
      const rows = await archetypeStudy(ev, ruleset, objectives, archetypes, undefined, log);
      for (const r of rows) {
        const d = r.design;
        console.log(
          [
            r.objective.padEnd(7),
            `${r.fixed.engine_tier}${r.fixed.drivetrain}`,
            r.total_s.toFixed(3),
            d.tires.compound,
            d.tires.width,
            `b${d.brakes.size_tier}/${d.brakes.bias_front_pct}`,
            `w${d.aero.splitter_pct}/${d.aero.rear_wing_pct}`,
            `wb${d.chassis.wheelbase_m} tw${d.chassis.track_width_m} wd${d.chassis.weight_dist_front_pct} rs${d.chassis.roll_stiffness_front_pct}`,
            `g${d.powertrain.gear_ratios.length}:${d.powertrain.gear_ratios.map((g) => (g * d.powertrain.final_drive).toFixed(2)).join('/')}`,
          ].join('  '),
        );
      }
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'sweep') {
    const pub = all.filter((t) => !t.heldOut);
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      const basePath = arg('base');
      const base = basePath
        ? (JSON.parse(readFileSync(basePath, 'utf8')) as Design)
        : plainCar(ruleset);
      const rows = await sensitivity(ev, base, ruleset, pub);
      for (const r of rows) {
        console.log(
          r.name.padEnd(21),
          r.change.map((c) => c.pct.toFixed(2).padStart(6)).join(' '),
          ' | ',
          r.times
            .map((t) => t.scored_s.map((x) => (x === null ? '-' : x.toFixed(1))).join(','))
            .join(' | '),
          r.illegal.length ? ` illegal ${r.illegal.join(',')}` : '',
        );
      }
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'balance') {
    const smoke = process.argv.includes('--smoke');
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      const schemaReference = JSON.parse(
        readFileSync(join(repoRoot(), 'schemas', 'examples', 'design.reference.json'), 'utf8'),
      ) as Design;
      const data = await runBalance(
        ev,
        ruleset,
        sim,
        all,
        log,
        { schemaReference },
        {
          checkpointDir: join(repoRoot(), '.tmp', 'balance-stages'),
          fresh: process.argv.includes('--fresh'),
          // --smoke: a tiny run of the whole pipeline, written to .tmp, to check it end to end.
          ...(smoke
            ? {
                smoke: {
                  search: {
                    restarts: 2,
                    initial: 8,
                    mu: 4,
                    lambda: 6,
                    minGenerations: 2,
                    maxGenerations: 3,
                    stallGenerations: 2,
                    polishSteps: [0.08],
                  },
                  choice: { restarts: 1 },
                  randomSample: 40,
                  archetypes: 2,
                },
              }
            : {}),
        },
      );
      const out = smoke ? join(repoRoot(), '.tmp', 'balance-smoke.json') : DATA_PATH();
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, JSON.stringify(data, null, 1) + '\n');
      log(`wrote ${out} (${ev.runs} simulator runs, ${ev.hits} cache hits)`);
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'best-known') {
    // The team sessions' setup: the public tracks at TEAM_DEFAULTS.laps.
    const pub = all.filter((t) => !t.heldOut);
    const laps = Number(arg('laps', String(TEAM_DEFAULTS.laps)));
    const seed = Number(arg('seed', '104'));
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      // Earlier optimizer winners and the reference join the search as designs only; the
      // search re-scores them under this simulator.
      const inject: { label: string; design: Design }[] = [
        { label: 'reference', design: REFERENCE_DESIGN },
      ];
      if (existsSync(DATA_PATH())) {
        const data = readData();
        for (const [o, w] of Object.entries(data.winners))
          inject.push({ label: `balance.json ${data.sim_version} ${o} winner`, design: w.design });
      }
      const rec = await searchBestKnown({
        evaluator: ev,
        ruleset,
        tracks: pub,
        laps,
        seed,
        inject,
        log,
      });
      const path = arg('out') ?? BEST_KNOWN_PATH();
      const file: BestKnownFile = existsSync(path)
        ? (JSON.parse(readFileSync(path, 'utf8')) as BestKnownFile)
        : { format: BEST_KNOWN_FORMAT, records: [] };
      const merged = mergeRecord(file, rec);
      const prettier = (await import('prettier')) as {
        format(text: string, opts: Record<string, unknown>): Promise<string>;
        resolveConfig(path: string): Promise<Record<string, unknown> | null>;
      };
      const config = (await prettier.resolveConfig(path)) ?? {};
      writeFileSync(
        path,
        await prettier.format(JSON.stringify(merged), { ...config, filepath: path }),
      );
      log(
        `${merged === file ? 'kept the faster record already in' : 'wrote'} ${path}: ` +
          `search found ${rec.total_s.toFixed(3)} s (${ev.runs} simulator runs, ${ev.hits} cache hits)`,
      );
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'kit') {
    // The kit car study on the team sessions' setup, for artifacts/balance/kit-car.md.
    const pub = all.filter((t) => !t.heldOut);
    const laps = TEAM_DEFAULTS.laps;
    // A team session's test seed is derived from its seed; time trials do not depend on it,
    // which the study checks. This is the test seed of a session created with --seed 1 (the
    // label keeps the working title, as in packages/server/src/team.ts).
    const seed = createHash('sha256').update('paddock-team-tests:1').digest().readUInt32BE(0);
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: arg('cache') ?? defaultCacheDir(),
    });
    try {
      const best = bestKnownRecord({
        trackIds: pub.map((t) => t.id),
        laps,
        rulesetHash: ev.rulesetHash,
        simVersion: ev.simVersion,
      });
      if (!best) log('no best known record for this setup: the study runs without it');
      const study = await kitStudy({
        ev,
        rs: ruleset,
        tracks: pub,
        laps,
        seed,
        reference: REFERENCE_DESIGN,
        bestKnown: best?.design ?? null,
        // --design PATH studies another candidate in place of the kit car.
        ...(arg('design')
          ? { kit: JSON.parse(readFileSync(arg('design') as string, 'utf8')) as Design }
          : {}),
        log,
      });
      const path = arg('out') ?? join(repoRoot(), 'artifacts', 'balance', 'kit-car.json');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(study, null, 2) + '\n');
      log(`wrote ${path} (${ev.runs} simulator runs, ${ev.hits} cache hits)`);
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'entries') {
    await writeEntries(readData());
    return;
  }
  if (cmd === 'tips') {
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      const from = arg('data');
      const only = arg('track');
      const tracks = only ? all.filter((t) => t.id === only || t.kind === only) : all;
      const params = arg('params');
      const basis = await tipBasis(
        ev,
        ruleset,
        from ? readData(from) : readData(),
        tracks,
        log,
        params ? (params.split(',') as TipParameter[]) : undefined,
      );
      const path = arg('out') ?? join(pkgDir(), 'data', 'tip-basis.json');
      const prettier = (await import('prettier')) as {
        format(text: string, opts: Record<string, unknown>): Promise<string>;
        resolveConfig(path: string): Promise<Record<string, unknown> | null>;
      };
      const config = (await prettier.resolveConfig(path)) ?? {};
      writeFileSync(
        path,
        await prettier.format(JSON.stringify(basis), { ...config, filepath: path }),
      );
      log(`wrote ${path} (${ev.runs} simulator runs, ${ev.hits} cache hits)`);
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'roles') {
    const ev = await Evaluator.create({
      ruleset,
      tracks: all,
      workers,
      cacheDir: defaultCacheDir(),
    });
    try {
      const from = arg('data');
      const study = await roleStudy(
        ev,
        ruleset,
        from ? readData(from) : readData(),
        all.filter((t) => !t.heldOut),
      );
      const path = arg('out') ?? join(pkgDir(), 'data', 'roles.json');
      writeFileSync(path, `${JSON.stringify(study, null, 2)}\n`);
      log(`wrote ${path} (${ev.runs} simulator runs, ${ev.hits} cache hits)`);
    } finally {
      await ev.close();
    }
    return;
  }
  if (cmd === 'report') {
    const start = loadRuleset(join(pkgDir(), 'data', 'gt3-v1.start.json'));
    const from = arg('data');
    const tipsPath = join(pkgDir(), 'data', 'tip-basis.json');
    const tips = existsSync(tipsPath)
      ? (JSON.parse(readFileSync(tipsPath, 'utf8')) as TipBasis)
      : undefined;
    const rolesPath = join(pkgDir(), 'data', 'roles.json');
    const roles = existsSync(rolesPath)
      ? rolesMarkdown(
          JSON.parse(readFileSync(rolesPath, 'utf8')) as RoleStudy,
          all.filter((t) => !t.heldOut),
          ruleset,
        )
      : '';
    const text =
      writeReport(from ? readData(from) : readData(), ruleset, start, REPRODUCE, tips) +
      (roles ? `\n${roles}` : '');
    const path = arg('out') ?? join(repoRoot(), 'artifacts', 'balance-report.md');
    writeFileSync(path, text);
    log(`wrote ${path}`);
    return;
  }
  void loadPublicTracks;
  throw new Error(`unknown command ${cmd ?? '(none)'}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exit(1);
});
