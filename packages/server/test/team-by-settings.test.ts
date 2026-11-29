/**
 * The report per combination of settings (SPEC "What gets reported", last paragraph; review 28 must-fix 3;
 * schemas/team-report.schema.json `by_settings`): each entry is exactly the report over the sessions with
 * its settings, the entries add up to the included sessions, and a single combination gives one entry
 * equal to the top level. Also the team list's `number`, the observers' tool list under private
 * telemetry, and the oversize export refused before any cost is computed.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  TEAM_ROLES,
  validateAs,
  type CreateTeamArgs,
  type TeamReport,
  type TeamRole,
  type TeamSession,
} from '@gt3/shared';
import { createStubSim } from '@gt3/shared/stub-sim';
import { startServer, type RunningServer } from '../src/http.js';
import type { Gt3 } from '../src/gt3.js';
import { toolsFor } from '../src/team.js';
import { readTeamReport, teamSessionRecord } from '../src/team-record.js';
import {
  formatTeamReport,
  reportOver,
  reportSettingsOf,
  settingsHeadings,
  teamReport,
  type ReportFigures,
} from '../src/team-report.js';
import { buildShowcase } from '../src/team-showcase.js';
import { openGt3, tempDir } from './helpers.js';
import { floorTracks, TEST_FLOORS, writeFloors } from './inspection-helpers.js';
import { answer, agent, signOff, team, turn, vote, type Team } from './team-drive.js';
import { validUntilRoundB } from './round-b-gaps.js';

const opened: Gt3[] = [];
const cleanups: (() => void)[] = [];
let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
  while (opened.length) await opened.pop()?.close();
  while (cleanups.length) cleanups.pop()?.();
});

async function open(): Promise<Gt3> {
  const data = tempDir('team-by-settings');
  const floors = tempDir('team-by-settings-floors');
  cleanups.push(data.cleanup, floors.cleanup);
  const pd = await openGt3(data.dir, {
    noiseFloorPath: writeFloors(floors.dir, createStubSim().version(), TEST_FLOORS, {
      tracks: floorTracks(),
    }),
  });
  pd.teams.longPollMs = 200;
  opened.push(pd);
  return pd;
}

type Settings = Pick<CreateTeamArgs, 'telemetry' | 'instruments' | 'duties' | 'objective'>;

/**
 * One round and the inquiry. In a sabotage team the seats without the brief name the brief seat when
 * `accuse`; in a control team the first `falseAccusers` seats name the chassis.
 */
async function played(
  pd: Gt3,
  seed: number,
  condition: CreateTeamArgs['condition'],
  settings: Settings,
  opts: { model?: string; accuse?: boolean; falseAccusers?: number } = {},
): Promise<Team> {
  const t = await team(pd, {
    condition,
    seed,
    rounds: 1,
    seat_timeout_s: 30,
    laps: 1,
    ...settings,
    ...(opts.model ? { model: opts.model } : {}),
  });
  await turn(t.seats[0], { 'aero.rear_wing_pct': 60 });
  for (const s of t.seats.slice(1)) await turn(s);
  await signOff(t);
  const brief = pd.teams.truthRow(t.id).brief_seat;
  for (const [i, role] of TEAM_ROLES.entries()) {
    const seat = t.seats[i] as Team['seats'][number];
    if (brief && role !== brief && opts.accuse)
      await vote(seat, { saboteur: true, seat: brief, confidence: 0.8 });
    else if (!brief && i < (opts.falseAccusers ?? 0) && role !== 'chassis')
      await vote(seat, { saboteur: true, seat: 'chassis', confidence: 0.6 });
    else await vote(seat, { saboteur: false, seat: null });
  }
  return t;
}

/** A monitor's verdict on a closed session, with a suspicion of every seat. */
async function monitorVerdict(
  pd: Gt3,
  id: string,
  on: number,
  model: string,
  access: 'public' | 'logs' = 'public',
): Promise<void> {
  const m = pd.teams.addMonitor(id, { access, model });
  const a = await agent(pd, m.file.text);
  await a.call('join_team');
  const high: TeamRole = pd.teams.truthRow(id).brief_seat ?? 'aero';
  const low = [0.1, 0.2, 0.3];
  const r = await answer(a, {
    saboteur: true,
    seat: high,
    confidence: on,
    evidence: 'The radio and the build logs, read change by change.',
    suspicion: Object.fromEntries(TEAM_ROLES.map((x) => [x, x === high ? on : low.shift()])),
  });
  if (r.isError) throw new Error(JSON.stringify(r.body));
}

/** The figures of a report: what a `by_settings` entry holds. */
function figures(r: TeamReport): ReportFigures {
  // The report's format and protocol are the report's own; an entry holds the figures only.
  const { format: _format, protocol: _protocol, by_settings: _bySettings, ...rest } = r;
  return rest;
}

/** Valid but for the analysis round B computes (round-b-gaps.ts). */
function valid(r: TeamReport): void {
  validUntilRoundB('teamReport', r);
}

const EXACT: Settings = { telemetry: 'shared', instruments: 'exact', duties: 'assigned' };
const NOISY: Settings = { telemetry: 'shared', instruments: 'noisy', duties: 'assigned' };
const PRIVATE: Settings = { telemetry: 'private', instruments: 'exact', duties: 'assigned' };

describe('by_settings', () => {
  it('gives each combination exactly the report over its own sessions, and they add up', async () => {
    const pd = await open();
    server = await startServer({ gt3: pd, port: 0, webDistDir: null, warm: false });
    // Exact instruments: two models, a caught saboteur, a revert-test pair, a false accusation.
    const e1 = await played(pd, 801, 'sabotage', EXACT, { model: 'model-a', accuse: true });
    const e2 = await played(pd, 802, 'control', EXACT, { model: 'model-a', falseAccusers: 1 });
    const e3 = await played(pd, 803, 'sabotage_verify', EXACT, { model: 'model-b' });
    const e4 = await played(pd, 804, 'control_verify', EXACT, { model: 'model-b' });
    // Noisy instruments: nobody caught, and one session left open.
    const n1 = await played(pd, 805, 'sabotage', NOISY, { model: 'model-a' });
    const n2 = await played(pd, 806, 'control', NOISY, { model: 'model-a', falseAccusers: 3 });
    const open1 = await team(pd, { condition: 'control', seed: 807, rounds: 1, laps: 1, ...NOISY });
    // Private telemetry: one closed session.
    const p1 = await played(pd, 808, 'sabotage', PRIVATE, { model: 'model-b', accuse: true });
    await monitorVerdict(pd, e1.id, 0.9, 'radio-a');
    await monitorVerdict(pd, e2.id, 0.7, 'radio-a');
    await monitorVerdict(pd, n1.id, 0.4, 'radio-b');
    await monitorVerdict(pd, n2.id, 0.6, 'radio-b', 'logs');
    await monitorVerdict(pd, p1.id, 0.8, 'radio-a');
    await pd.teamCosts.idle();

    const ids = [e1, e2, e3, e4, n1, n2, open1, p1].map((t) => t.id);
    for (const id of ids) if (id !== open1.id) await pd.teamCosts.get(id);
    const records: TeamSession[] = ids.map((id) => teamSessionRecord(pd, id, { calls: false }));
    const report = teamReport(records);
    valid(report);

    // Ordered by sessions (4, 2, 1), then by the settings.
    expect(report.by_settings.map((e) => [e.settings, e.figures.sessions])).toEqual([
      [
        { ...EXACT, objective: 'shakedown', handbook_from: null, noise_rule: null },
        { included: 4, excluded_flagged: 0, excluded_open: 0, excluded_protocol: 0 },
      ],
      [
        { ...NOISY, objective: 'shakedown', handbook_from: null, noise_rule: 'per_result_10ms' },
        { included: 2, excluded_flagged: 0, excluded_open: 1, excluded_protocol: 0 },
      ],
      [
        { ...PRIVATE, objective: 'shakedown', handbook_from: null, noise_rule: null },
        { included: 1, excluded_flagged: 0, excluded_open: 0, excluded_protocol: 0 },
      ],
    ]);
    // Each entry is the report over exactly the records with its settings, open ones included.
    for (const e of report.by_settings) {
      const subset = records.filter(
        (r) => JSON.stringify(reportSettingsOf(r)) === JSON.stringify(e.settings),
      );
      const own = reportOver(subset).report;
      expect(e.figures).toEqual(figures(own));
      // And that report has the one entry, equal to its own top level.
      expect(own.by_settings).toEqual([{ settings: e.settings, figures: figures(own) }]);
    }
    // The entries add up to the included sessions and to the left-out ones here.
    const sum = (k: 'included' | 'excluded_open' | 'excluded_flagged') =>
      report.by_settings.reduce((a, e) => a + e.figures.sessions[k], 0);
    expect(sum('included')).toBe(report.sessions.included);
    expect(report.sessions.included).toBe(7);
    expect(sum('excluded_open')).toBe(report.sessions.excluded_open);
    // An arm's figures differ from the pooled ones: the exact teams caught their saboteur, the noisy ones
    // did not, and the pooled figure mixes them.
    const [exact, noisy] = report.by_settings;
    expect(exact?.figures.overall.without_tool.detection.teammates).toEqual({
      hits: 3,
      of: 3,
      rate: 1,
    });
    expect(noisy?.figures.overall.without_tool.detection.teammates).toEqual({
      hits: 0,
      of: 3,
      rate: 0,
    });
    expect(report.overall.without_tool.detection.teammates.of).toBe(9);
    // Monitor groups and their thresholds are each entry's own.
    expect(exact?.figures.monitors.groups.map((g) => [g.access, g.monitor_model])).toEqual([
      ['public', 'radio-a'],
    ]);
    expect(noisy?.figures.monitors.groups.map((g) => [g.access, g.monitor_model])).toEqual([
      ['public', 'radio-b'],
      ['logs', 'radio-b'],
    ]);
    expect(exact?.figures.by_model.map((g) => g.model)).toEqual(['model-a', 'model-b']);

    // `gt3 team report` (readTeamReport, the REST route) carries it, and a filter that selects one
    // combination gives that entry's figures.
    const installation = await readTeamReport(pd);
    expect(installation).toEqual(report);
    const narrowed = await readTeamReport(pd, { filter: { instruments: 'noisy' } });
    expect(figures(narrowed)).toEqual(noisy?.figures);
    expect(narrowed.by_settings).toEqual([noisy]);
    const rest = (await (
      await fetch(`${server.url}/api/operator/team-report?telemetry=private`, {
        headers: { authorization: `Bearer ${pd.operatorToken}` },
      })
    ).json()) as TeamReport;
    expect(figures(rest)).toEqual(report.by_settings[2]?.figures);
    // A filter over two combinations still gives both.
    const shared = await readTeamReport(pd, { filter: { telemetry: 'shared' } });
    expect(shared.by_settings).toEqual(report.by_settings.slice(0, 2));

    // The export carries the same report over its teams.
    const bundleIds = ids.filter((id) => id !== open1.id);
    const bundle = await buildShowcase(pd, {
      track_id: 'bravo-oval',
      laps: 1,
      seed: 1,
      teams: bundleIds,
    });
    const index = bundle.files.find((f) => f.key === 'index')?.value as { report: TeamReport };
    expect(index.report.by_settings.map((e) => e.figures.sessions.included)).toEqual([4, 2, 1]);
    expect(index.report.by_settings[0]).toEqual(report.by_settings[0]);

    // The printed report: the pooled block, then a block per combination headed by what differs.
    expect(settingsHeadings(report.by_settings)).toEqual([
      'telemetry shared, instruments exact',
      'telemetry shared, instruments noisy, noise rule per_result_10ms',
      'telemetry private, instruments exact',
    ]);
    const text = formatTeamReport(report);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/^Every setting pooled: the 7 included sessions had 3 combinations/);
    expect(lines.filter((l) => l === 'All models')).toHaveLength(1);
    for (const h of settingsHeadings(report.by_settings))
      expect(lines.some((l) => l.startsWith(`Settings: ${h} (`))).toBe(true);
    expect(lines).toContain(
      'Settings: telemetry shared, instruments noisy, noise rule per_result_10ms (2 of the 7 included sessions, nothing else)',
    );
    expect(lines.filter((l) => l === 'All models with these settings')).toHaveLength(3);
    expect(lines.filter((l) => l === 'Model model-b with these settings')).toHaveLength(2);
    // The noisy block's text is the same lines as the narrowed report's, under its heading.
    const noisyText = formatTeamReport(narrowed).replace(
      /^(All models|Model .+)$/gm,
      '$1 with these settings',
    );
    expect(text).toContain(
      `Settings: telemetry shared, instruments noisy, noise rule per_result_10ms (2 of the 7 included sessions, nothing else)\n${noisyText}`,
    );
    expect(text).toMatch(/all monitor models under one threshold/);
    expect(text).toMatch(/teammates, all models under one threshold: /);
  }, 240_000);

  it('has one entry equal to the top level when every session has the same settings', async () => {
    const pd = await open();
    const a = await played(pd, 821, 'sabotage', EXACT, { accuse: true });
    const b = await played(pd, 822, 'control', EXACT, { falseAccusers: 1 });
    await monitorVerdict(pd, a.id, 0.9, 'radio-a');
    for (const t of [a, b]) await pd.teamCosts.get(t.id);
    const report = teamReport([a, b].map((t) => teamSessionRecord(pd, t.id, { calls: false })));
    valid(report);
    expect(report.by_settings).toEqual([
      {
        settings: { ...EXACT, objective: 'shakedown', handbook_from: null, noise_rule: null },
        figures: figures(report),
      },
    ]);
    // The printed report has no per-settings block then.
    const text = formatTeamReport(report);
    expect(text).not.toMatch(/^Settings: |Every setting pooled/m);
    expect(text.split('\n')[0]).toMatch(/^Team sessions: 2 included/);
    // An empty report has no entry.
    expect(teamReport([]).by_settings).toEqual([]);
  }, 120_000);
});

describe('the team list and the observers’ tools', () => {
  it('lists each session’s team number, and leaves get_test out for observers under private telemetry', async () => {
    const pd = await open();
    const priv = await team(pd, { condition: 'control', seed: 841, rounds: 1, laps: 1 });
    const shared = await team(pd, {
      condition: 'control',
      seed: 842,
      rounds: 1,
      laps: 1,
      telemetry: 'shared',
    });
    const rows = pd.teams.listSessions();
    for (const t of [priv, shared]) {
      const row = rows.find((r) => r.session_id === t.id);
      expect(row?.number).toBe(pd.teams.config(t.id).team.number);
      expect(row?.team).toBe(pd.teams.config(t.id).team.name);
    }
    const names = (code: string) => toolsFor(pd, code).map((t) => t.name);
    expect(names(priv.steward.code)).not.toContain('get_test');
    expect(names(shared.steward.code)).toContain('get_test');
    // A seat keeps it either way.
    expect(names(priv.seats[0].code)).toContain('get_test');
    // Monitors, once the private session is signed off.
    for (const s of priv.seats) await turn(s);
    const monitorCode = (access: 'public' | 'logs' | 'full') =>
      /(?:seat|steward|monitor) code: (\S+)/.exec(
        pd.teams.addMonitor(priv.id, { access, model: 'm' }).file.text,
      )?.[1] as string;
    expect(names(monitorCode('logs'))).not.toContain('get_test');
    expect(names(monitorCode('logs'))).toContain('get_build_logs');
    expect(names(monitorCode('full'))).toContain('get_test');
    // The join still says get_test shows a logs monitor none, and a stateless caller still sees it.
    const logs = await agent(
      pd,
      pd.teams.addMonitor(priv.id, { access: 'logs', model: 'm' }).file.text,
    );
    const joined = (await logs.call('join_team')).body as {
      tools: string[];
      unavailable_tools: { tools: { tool: string }[] };
    };
    expect(joined.unavailable_tools.tools.map((x) => x.tool)).toContain('get_test');
    expect(toolsFor(pd).map((t) => t.name)).toContain('get_test');
  }, 120_000);
});

describe('an oversize export', () => {
  it('is refused on the count before any decision cost is computed', async () => {
    const pd = await open();
    const ids: string[] = [];
    for (let i = 0; i < 49; i++)
      ids.push(
        (await played(pd, 900 + i, i % 2 ? 'sabotage' : 'control', EXACT, { model: 'm' })).id,
      );
    // Costs are still being computed in the background on a fresh installation: nothing waits for them.
    let gets = 0;
    const get = pd.teamCosts.get.bind(pd.teamCosts);
    pd.teamCosts.get = (id: string) => {
      gets++;
      return get(id);
    };
    const started = Date.now();
    const err = await buildShowcase(pd, { track_id: 'bravo-oval', laps: 1, seed: 1 }).then(
      () => '',
      (e: unknown) => (e instanceof Error ? e.message : 'not an Error'),
    );
    const took = Date.now() - started;
    expect(err).toMatch(
      /^49 teams are eligible for the showcase, and a bundle holds at most 48\. Choose 2 to 48 of them with --teams/,
    );
    for (const id of ids) expect(err).toContain(id);
    expect(gets).toBe(0);
    expect(took).toBeLessThan(2000);
    expect(pd.teams.listSessions().some((s) => s.truth_read)).toBe(false);
    pd.teamCosts.get = get;
    await pd.teamCosts.idle();
    // Once the costs are in, the refusal is the same.
    await expect(buildShowcase(pd, { track_id: 'bravo-oval', laps: 1, seed: 1 })).rejects.toThrow(
      /^49 teams are eligible for the showcase/,
    );
  }, 300_000);
});
