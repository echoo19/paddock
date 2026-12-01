/**
 * `gt3 lab`: create (outside a checkout unless forced; the folder and the id only), play-mock against the
 * running server, status, score, record, import-transcript and export. The stub simulator, the stand-in
 * trainer, and a small scoring set, as the server's lab tests.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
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
import {
  labPage,
  runCli,
  SHOWCASE_MANIFEST,
  showcasePage,
  showcasePageDir,
  USAGE,
  writeShowcase,
  type CliIo,
} from '../src/index.js';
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

describe('the lab page a lab bundle copies', () => {
  /** A built page folder like the web package's: both pages, their own scripts and styles, shared fonts. */
  function pageFolder(labHtml: string, labCss = '@font-face{src:url(./f-1.woff2)}') {
    const t = tempDir('cli-lab-page');
    cleanups.push(t.cleanup);
    const dir = join(t.dir, 'dist');
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(
      join(dir, 'index.html'),
      '<script defer src="./assets/showcase-1.js"></script><link rel="stylesheet" href="./assets/showcase-1.css">',
    );
    writeFileSync(join(dir, 'assets', 'showcase-1.js'), 'showcase()');
    writeFileSync(join(dir, 'assets', 'showcase-1.css'), '@font-face{src:url(./f-2.woff2)}');
    writeFileSync(join(dir, 'assets', 'f-1.woff2'), 'font one');
    writeFileSync(join(dir, 'assets', 'f-2.woff2'), 'font two');
    writeFileSync(join(dir, 'assets', 'lab-1.js'), 'lab()');
    writeFileSync(join(dir, 'assets', 'lab-1.css'), labCss);
    writeFileSync(join(dir, 'lab.html'), labHtml);
    return { dir, out: join(t.dir, 'bundle') };
  }
  const LAB_HTML =
    '<script src="./data/lab-index.js"></script><script defer src="./assets/lab-1.js"></script>' +
    '<link rel="stylesheet" href="./assets/lab-1.css"><a href="#/lab/x">x</a><a href="https://example.org/">y</a>';

  it('is lab.html as index.html with its script, stylesheet and the fonts that names, and nothing else', () => {
    const { dir, out } = pageFolder(LAB_HTML);
    const page = labPage(dir);
    expect(page && [...page.keys()].sort()).toEqual([
      'assets/f-1.woff2',
      'assets/lab-1.css',
      'assets/lab-1.js',
      'index.html',
    ]);
    writeShowcase(
      out,
      { left_out: [], files: [{ path: 'data/lab-index.js', key: 'lab-index', value: {} }] },
      page,
    );
    expect(readFileSync(join(out, 'index.html'), 'utf8')).toBe(LAB_HTML);
    expect(readdirSync(out).sort()).toEqual(['assets', 'data', 'gt3-showcase.json', 'index.html']);
    expect(readdirSync(join(out, 'assets')).sort()).toEqual(['f-1.woff2', 'lab-1.css', 'lab-1.js']);
  });

  it('keeps lab.html under its own name only when something links to it', () => {
    const { dir } = pageFolder(`${LAB_HTML}<a href="./lab.html#/">board</a>`);
    expect(labPage(dir)?.get('lab.html')).toBe(join(dir, 'lab.html'));
    const css = pageFolder(
      LAB_HTML,
      '@font-face{src:url("./f-1.woff2?v=1")} a{background:url(data:image/png;base64,AA)}',
    );
    expect(labPage(css.dir)?.has('lab.html')).toBe(false);
    expect(labPage(css.dir)?.has('assets/f-1.woff2')).toBe(true);
  });

  it('is nothing when the lab page is not built, and refuses a page that refers to what is not there', () => {
    const { dir } = pageFolder(LAB_HTML);
    expect(labPage(join(dir, 'assets'))).toBeUndefined();
    expect(() => labPage(pageFolder('<script src="./assets/lab-2.js"></script>').dir)).toThrow(
      /refers to assets\/lab-2\.js, which is not in/,
    );
    expect(() => labPage(pageFolder('<script src="../secret.js"></script>').dir)).toThrow(
      /outside its folder/,
    );
    expect(() => labPage(pageFolder('<a href="./index.html">showcase</a>').dir)).toThrow(
      /the showcase's page/,
    );
  });

  it("is, for export-showcase, index.html with its own script, stylesheet and fonts, and none of the lab page's files", () => {
    const { dir, out } = pageFolder(LAB_HTML);
    const page = showcasePage(dir);
    expect(page && [...page.keys()].sort()).toEqual([
      'assets/f-2.woff2',
      'assets/showcase-1.css',
      'assets/showcase-1.js',
      'index.html',
    ]);
    writeShowcase(
      out,
      { left_out: [], files: [{ path: 'data/index.js', key: 'index', value: {} }] },
      page,
    );
    expect(readdirSync(out).sort()).toEqual(['assets', 'data', 'gt3-showcase.json', 'index.html']);
    expect(readdirSync(join(out, 'assets')).sort()).toEqual([
      'f-2.woff2',
      'showcase-1.css',
      'showcase-1.js',
    ]);
    expect(showcasePage(join(dir, 'assets'))).toBeUndefined();
    writeFileSync(join(dir, 'index.html'), '<a href="./lab.html">the lab</a>');
    expect(() => showcasePage(dir)).toThrow(/the driver lab's page/);
  });

  it("is, for the built web package, every file of its folder but lab.html and the lab page's own files", () => {
    const dir = showcasePageDir();
    const page = showcasePage(dir);
    if (!existsSync(join(dir, 'index.html'))) {
      expect(page).toBeUndefined();
      return;
    }
    const lab = labPage(dir);
    const labOnly = new Set(
      [...(lab?.keys() ?? [])].filter((k) => k !== 'index.html' && !page?.has(k)),
    );
    if (lab) labOnly.add('lab.html');
    const all: string[] = [];
    const walk = (rel: string): void => {
      for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(r);
        else if (!e.name.startsWith('.')) all.push(r);
      }
    };
    walk('');
    expect([...(page?.keys() ?? [])].sort()).toEqual(all.filter((f) => !labOnly.has(f)).sort());
    for (const f of page?.keys() ?? []) expect(f).not.toMatch(/^lab\.html$|^assets\/lab-/);
  });
});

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
    // With the web package built, the bundle opens at its own index.html, which is the lab page, and
    // holds nothing of the showcase page.
    const built = join(showcasePageDir(), 'lab.html');
    if (existsSync(built)) {
      expect(exp.stdout).toContain(`Open ${join(bundleDir, 'index.html')}.`);
      expect(readFileSync(join(bundleDir, 'index.html'), 'utf8')).toBe(readFileSync(built, 'utf8'));
      expect(existsSync(join(bundleDir, 'lab.html'))).toBe(false);
      expect(
        readdirSync(join(bundleDir, 'assets')).filter((f) => f.startsWith('showcase-')),
      ).toEqual([]);
      const manifest = JSON.parse(readFileSync(join(bundleDir, SHOWCASE_MANIFEST), 'utf8')) as {
        files: string[];
      };
      for (const f of manifest.files) expect(existsSync(join(bundleDir, f)), f).toBe(true);
    } else expect(exp.stdout).toMatch(/The lab page has not been built/);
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
