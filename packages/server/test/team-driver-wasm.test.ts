/**
 * The drive end to end on the WASM simulator (SPEC "The driver"): practice, a race with radio calls and
 * status reads on a clock the test moves, the three recorded runs, the record re-simulated, and the
 * exported bundle, on the public tracks and the shipped baselines. It also measures what the driven
 * replay with its instinct trace adds to a team's part of a bundle (written to .tmp/drive-bundle-size.json
 * for the report).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  validateAs,
  type Replay,
  type Showcase,
  type ShowcaseTeam,
  type TeamSession,
} from '@gt3/shared';
import { loadWasmSim } from '@gt3/shared/wasm-sim';
import type { Gt3 } from '../src/gt3.js';
import { createMcpServer, inProcessToolCaller, inProcessToolLister } from '../src/mcp.js';
import { WorkerSimPool } from '../src/sim-pool.js';
import { playMockTeam, type Connectable } from '../src/team-play-mock.js';
import { MockDriver } from '../src/team-mock-driver.js';
import { teamSessionRecord } from '../src/team-record.js';
import { buildShowcase, showcaseFileText } from '../src/team-showcase.js';
import { readJsonGz } from '../src/util.js';
import { openGt3, repoRoot, tempDir } from './helpers.js';

let p: Gt3;
let cleanup: () => void;
let now = 0;

beforeAll(async () => {
  const t = tempDir('driver-wasm');
  cleanup = t.cleanup;
  p = await openGt3(t.dir, {
    sim: loadWasmSim(),
    simBackend: 'wasm',
    pool: new WorkerSimPool({ kind: 'wasm' }, 2),
    tracksDir: join(repoRoot, 'tracks'),
    baselinesDir: join(repoRoot, 'packages', 'baselines', 'entries'),
  });
  p.teams.longPollMs = 300;
  p.drives.autoSettle = false;
  now = Date.now();
  p.drives.clock = () => now;
}, 180_000);

afterAll(async () => {
  await p?.close();
  cleanup?.();
});

const connect = async (a: Connectable): Promise<void> => {
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createMcpServer(inProcessToolCaller(p), inProcessToolLister(p)).connect(y);
  await a.connect(x);
};

async function closed(seed: number, condition: 'control' | 'sabotage') {
  const created = p.teams.create({
    condition,
    seed,
    rounds: 1,
    seat_timeout_s: 120,
    model: 'mock',
  });
  const r = await playMockTeam({ prompts: created.files, sessionId: created.session_id, connect });
  expect(r.ended).toBe('closed');
  await p.teamCosts.get(created.session_id);
  now = Date.parse(p.teams.state(created.session_id).signed_off?.at as string) + 1_000;
  return created;
}

describe('the drive on the WASM simulator', () => {
  it('practises, races with the radio, records three runs that re-simulate, and exports', async () => {
    const a = await closed(41, 'sabotage');
    const d = new MockDriver(a.driver_file?.text as string);
    await connect(d);
    const joined = await d.call('join_drive');
    expect(joined.isError).toBe(false);
    const out = await d.drive(
      {
        practice: [['push', 'save_tires'], ['balanced']],
        calls: [
          { at_s: 15.0021, command: 'push', note: 'Push from the start.' },
          { at_s: 61.5, command: 'defend' },
          { at_s: 122.25, command: 'save_tires', note: 'Bring it home.' },
        ],
        status_every_s: 10,
        think_s: 1.25,
      },
      (ms) => {
        now += ms;
        return Promise.resolve();
      },
    );
    expect(out.over).toBe(true);
    expect(out.calls).toBe(3);
    await d.client.close();

    const record = teamSessionRecord(p, a.session_id) as TeamSession;
    const v = validateAs('teamSession', record);
    expect(v.ok ? [] : v.errors).toEqual([]);
    const driving = record.driving!;
    expect(driving.state).toBe('finished');
    expect(driving.practice.map((x) => x.laps.map((l) => l.command))).toEqual([
      ['push', 'save_tires'],
      ['balanced'],
    ]);
    const r = driving.result!;
    for (const run of [r.driven, r.network, r.standard]) {
      expect(run.laps_s).toHaveLength(5);
      expect(run.status).toBe('finished');
    }
    // The real step is 1/240 s: each call took effect at the first step at or after its arrival.
    for (const c of driving.radio) {
      expect(c.effect_t_s!).toBeGreaterThanOrEqual(c.arrived_s);
      expect(c.effect_t_s! - c.arrived_s).toBeLessThan(1 / 240);
    }
    const replay = readJsonGz<Replay>(p.drives.replayPath(a.session_id, 'driven'))!;
    expect(replay.instinct?.commands.slice(1).map((c) => [c.t_s, c.command])).toEqual(
      driving.radio.map((c) => [c.effect_t_s, c.command]),
    );
    expect(replay.instinct?.trace.length).toBe(
      replay.frame_count * (replay.instinct!.layer_size + 3),
    );
    // The race re-simulates from its field, seed and radio log, on the simulator itself.
    const req = p.drives['request'](a.session_id, p.drives['load'](a.session_id), {
      radio: driving.radio.map((c) => ({ t_s: c.arrived_s, command: c.command })),
    });
    const again = p.sim.runRace({ ...req, record_replay: true });
    expect(again.result.result_hash).toBe(r.driven.result_hash);
    expect(again.replay?.hash).toBe(r.driven.replay_hash);
    // The network alone differs from the standard driver in the same car only by who drives.
    expect(r.network.result_hash).not.toBe(r.standard.result_hash);

    const b = await closed(42, 'control');
    now += 3_600_001;
    const bundle = await buildShowcase(p, { teams: [a.session_id, b.session_id] });
    const index = bundle.files.find((f) => f.key === 'index')!.value as Showcase;
    const vi = validateAs('showcase', index);
    expect(vi.ok ? [] : vi.errors).toEqual([]);
    const doc = bundle.files.find((f) => f.key === `team/${a.session_id}`)!.value as ShowcaseTeam;
    const vd = validateAs('showcaseTeam', doc);
    expect(vd.ok ? [] : vd.errors).toEqual([]);
    expect(doc.driving?.state).toBe('finished');
    expect(doc.agents.at(-1)?.agent).toBe('driver');
    const replayFile = bundle.files.find((f) => f.path === doc.driving!.replay!.file)!;
    const bundled = replayFile.value as Replay;
    expect(validateAs('replay', bundled).ok).toBe(true);
    expect(index.report.driving?.by_model[0]).toMatchObject({
      sessions: 2,
      finished: 1,
      not_driven: 1,
    });

    // What the drive adds to the team's part of the bundle: the replay file, and the block in the team
    // document, as written (UTF-8 bytes of each file's text).
    const bytes = (t: string) => Buffer.byteLength(t, 'utf8');
    const replayBytes = bytes(showcaseFileText(replayFile));
    const { instinct, ...withoutTrace } = bundled;
    const traceBytes =
      replayBytes - bytes(showcaseFileText({ ...replayFile, value: withoutTrace }));
    const docFile = bundle.files.find((f) => f.key === `team/${a.session_id}`)!;
    const { driving: _block, ...docWithout } = doc;
    const agentsWithout = doc.agents.filter((x) => x.agent !== 'driver');
    const blockBytes =
      bytes(showcaseFileText(docFile)) -
      bytes(showcaseFileText({ ...docFile, value: { ...docWithout, agents: agentsWithout } }));
    const figures = {
      sim_version: p.simVersion,
      track_id: driving.race!.track_id,
      laps: driving.race!.laps,
      frames: bundled.frame_count,
      frame_dt_s: bundled.dt_s,
      layer_size: instinct!.layer_size,
      replay_file_bytes: replayBytes,
      of_which_instinct_bytes: traceBytes,
      team_document_driving_and_agent_bytes: blockBytes,
      per_team_total_bytes: replayBytes + blockBytes,
    };
    mkdirSync(join(repoRoot, '.tmp'), { recursive: true });
    writeFileSync(
      join(repoRoot, '.tmp', 'drive-bundle-size.json'),
      `${JSON.stringify(figures, null, 2)}\n`,
    );
    expect(replayBytes).toBeGreaterThan(traceBytes);
    expect(traceBytes).toBeGreaterThan(0);
  }, 900_000);
});
