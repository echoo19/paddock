/**
 * `gt3 lab`: create (outside a checkout unless forced; the folder and the id only), play-mock against the
 * running server, status, score, record, import-transcript and export. The stub simulator, the stand-in
 * trainer, and a small scoring set, as the server's lab tests.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validate, type LabSession } from '@gt3/shared';
import {
  defaultNoiseFloorPath,
  defaultTipCatalogPath,
  labCodeFrom,
  startOwner,
  type Owner,
} from '@gt3/server';
import { runCli, SHOWCASE_MANIFEST, USAGE, type CliIo } from '../src/index.js';
import { baselinesDir, rulesetPath, tempDir } from '../../server/test/helpers.js';
import { repoTracksDir, SMALL_SET, standInTrainer } from '../../server/test/lab-helpers.js';
import { labTranscript } from '../../server/test/lab-transcript.js';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function cli(argv: string[], extra: Partial<CliIo> = {}) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    ...extra,
  });
  return { code, stdout, stderr };
}

async function owner(dir: string): Promise<Owner> {
  const o = await startOwner({
    paths: {
      dataDir: dir,
      tracksDir: repoTracksDir,
      rulesetPath,
      baselinesDir,
      webDistDir: null,
      noiseFloorPath: defaultNoiseFloorPath(),
      tipCatalogPath: defaultTipCatalogPath(),
    },
    sim: { kind: 'stub' },
    simBackend: 'stub',
    port: 0,
    poolSize: 1,
    log: () => {},
    lab: { trainer: standInTrainer(), threads: 1, pollMs: 25, scoringSize: SMALL_SET },
  });
  cleanups.push(() => o.close());
  return o;
}

describe('gt3 lab', () => {
  it('creates a lab, plays it with the mock agent, reports, scores, records and exports it', async () => {
    const t = tempDir('cli-lab');
    cleanups.push(t.cleanup);
    const common = [
      '--data-dir',
      t.dir,
      '--tracks-dir',
      repoTracksDir,
      '--baselines-dir',
      baselinesDir,
      '--sim',
      'stub',
    ];
    const o = await owner(t.dir);
    const out = join(t.dir, 'prompts');
    // Inside a checkout without the flag: refused, and nothing is created.
    const inside = await cli([
      'lab',
      'create',
      '--model',
      'm',
      '--harness',
      'h',
      '--seed',
      '1',
      '--out',
      out,
      ...common,
    ]);
    expect(inside.code).toBe(1);
    expect(inside.stderr).toMatch(/inside the git checkout/);
    expect(o.gt3.labs.ids()).toEqual([]);
    expect(
      (await cli(['lab', 'create', '--harness', 'h', '--seed', '1', ...common])).stderr,
    ).toMatch(/needs --model/);
    const made = await cli([
      'lab',
      'create',
      '--model',
      'mock-model',
      '--harness',
      'claude_code',
      '--seed',
      '5',
      '--deadline',
      '30',
      '--budget',
      '500',
      '--out',
      out,
      '--allow-inside-checkout',
      ...common,
    ]);
    expect(made.code, made.stderr).toBe(0);
    const [folder, id] = made.stdout.trim().split('\n') as [string, string];
    expect(made.stdout.trim().split('\n').length).toBe(2);
    expect(id).toMatch(/^lab_[0-9a-f]{12}$/);
    const prompt = readFileSync(join(folder, 'lab.txt'), 'utf8');
    expect(prompt).toContain('500 training laps');
    expect(prompt).toContain('30 minutes');
    if (process.platform !== 'win32')
      expect(statSync(join(folder, 'lab.txt')).mode & 0o777).toBe(0o600);

    const played = await cli(['lab', 'play-mock', id, '--from', folder, ...common]);
    expect(played.code, played.stderr).toBe(0);
    expect(played.stderr).toMatch(/no model/);
    expect(played.stdout).toMatch(/submitted/);
    await o.gt3.settle();

    const status = await cli(['lab', 'status', id, '--json', ...common]);
    expect(status.code, status.stderr).toBe(0);
    const s = JSON.parse(status.stdout) as {
      state: string;
      scoring: string;
      budget: { used: number };
    };
    expect(s).toMatchObject({ state: 'closed', scoring: 'scored', budget: { used: 8 } });
    const text = await cli(['lab', 'status', id, ...common]);
    expect(text.stdout).toMatch(/Scoring set: \d+ of \d+ races finished/);

    const again = await cli(['lab', 'score', id, '--again', '--json', ...common]);
    expect(again.code, again.stderr).toBe(0);
    expect(JSON.parse(again.stdout).score).toEqual(
      (JSON.parse(status.stdout) as { score: unknown }).score,
    );

    const recPath = join(t.dir, 'record.json');
    const rec = await cli(['lab', 'record', id, '--out', recPath, ...common]);
    expect(rec.code, rec.stderr).toBe(0);
    const record = JSON.parse(readFileSync(recPath, 'utf8')) as LabSession;
    expect(validate.labSession(record).ok).toBe(true);
    const code = labCodeFrom(prompt);
    expect(readFileSync(recPath, 'utf8')).not.toContain(code);

    const tr = join(t.dir, 'lab.jsonl');
    writeFileSync(
      tr,
      labTranscript(
        code,
        record.calls.map((c) => ({
          tool: c.tool,
          args: { ...c.args, lab_code: code },
          call_id: c.call_id,
        })),
      ),
    );
    const imp = await cli(['lab', 'import-transcript', id, tr, ...common]);
    expect(imp.code, imp.stderr).toBe(0);
    expect(imp.stdout).toMatch(/Attached a claude_code transcript to lab/);

    const bundleDir = join(t.dir, 'bundle');
    const exp = await cli(['lab', 'export', '--labs', id, '--out', bundleDir, ...common]);
    expect(exp.code, exp.stderr).toBe(0);
    expect(exp.stdout).toMatch(/replays \d+\.\d+ MiB/);
    expect(existsSync(join(bundleDir, 'data', 'lab-index.js'))).toBe(true);
    expect(existsSync(join(bundleDir, 'data', `lab-${id}.js`))).toBe(true);
    expect(existsSync(join(bundleDir, SHOWCASE_MANIFEST))).toBe(true);
    // Exporting again over the previous export works; an open lab is refused.
    expect((await cli(['lab', 'export', '--labs', id, '--out', bundleDir, ...common])).code).toBe(
      0,
    );
    const open = await cli([
      'lab',
      'create',
      '--model',
      'x',
      '--harness',
      'y',
      '--seed',
      '1',
      '--out',
      out,
      '--allow-inside-checkout',
      ...common,
    ]);
    const openId = open.stdout.trim().split('\n')[1] as string;
    const refused = await cli([
      'lab',
      'export',
      '--labs',
      `${id},${openId}`,
      '--out',
      bundleDir,
      ...common,
    ]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(/still open/);
    const closed = await cli(['lab', 'close', openId, '--json', ...common]);
    expect(JSON.parse(closed.stdout)).toMatchObject({
      state: 'closed',
      closed_by: 'operator',
      scoring: 'not_submitted',
    });
    expect(USAGE).toMatch(/lab play-mock <lab> --from <folder>[\s\S]*no model is involved/);
  }, 240_000);
});
