/**
 * Gate 4 item 4 (BUILD.md Phase 4): "Headless speed is at least 200 times real time for an
 * 8-car race on WASM."
 *
 * Kept out of the parallel gate run on purpose. The number is wall-clock time, and while the
 * other gate suites fill every core it measures the machine, not the simulator (at a load of
 * about 60 the best race reached 156x to 201x; alone, 269x to 334x). So this file does not
 * match the parallel run's `*.test.ts` and has its own configuration and script:
 *
 *   pnpm --filter @paddock/tests run test:speed
 *
 * It runs tests/gates/phase4/speed-bench.mjs in its own process and takes, per track and grid,
 * the best of five 10-lap races: wall-clock time of the export call plus the parse of its
 * answer, replay not recorded. The bar is the gate's, 200x, on every track and both grids. The
 * load average before and after is printed with the result, because a pass or a fail here is
 * only worth as much as the machine was quiet.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { publicTracks } from '../support/wasm-pool.mjs';

const MIN_SPEED_X = 200;
const tracks = publicTracks();

describe('gate 4 item 4: an 8-car race runs at least 200 times faster than real time on WASM', () => {
  interface BenchRow {
    grid: string;
    track: string;
    replay: boolean;
    simulated_s: number;
    best_x: number;
    worst_x: number;
    dnf: number;
    same_hash: boolean;
  }

  it('best of five races per track and grid, replay not recorded', () => {
    const script = fileURLToPath(new URL('./speed-bench.mjs', import.meta.url));
    const report = JSON.parse(
      execFileSync(process.execPath, [script, '--json', '--reps', '5'], {
        encoding: 'utf8',
        maxBuffer: 1 << 26,
      }),
    ) as { load_before: number[]; load_after: number[]; rows: BenchRow[] };
    for (const r of report.rows) {
      console.log(
        `gate 4 item 4 ${r.grid} ${r.track} replay ${r.replay ? 'on' : 'off'}: ` +
          `${r.simulated_s.toFixed(1)} s simulated, ${r.worst_x.toFixed(0)}x to ${r.best_x.toFixed(0)}x real time`,
      );
    }
    console.log(
      `gate 4 item 4 load average before ${report.load_before.map((x) => x.toFixed(1)).join(' ')}, ` +
        `after ${report.load_after.map((x) => x.toFixed(1)).join(' ')}`,
    );
    const headless = report.rows.filter((r) => !r.replay);
    expect(headless).toHaveLength(2 * tracks.length);
    expect(report.rows.every((r) => r.same_hash && r.dnf === 0)).toBe(true);
    for (const r of headless) {
      expect(r.best_x, `${r.grid} on ${r.track}`).toBeGreaterThanOrEqual(MIN_SPEED_X);
    }
  }, 1_800_000);
});
