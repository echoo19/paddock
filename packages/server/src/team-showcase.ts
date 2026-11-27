/**
 * A race between teams' signed-off cars (`gt3 team race`), and the
 * showcase bundle (`gt3 export-showcase`, docs/API.md "Showcase bundle").
 *
 * The bundle is data only: `data/index.js` (a Showcase), one
 * `data/team-<session_id>.js` per team (a ShowcaseTeam), the replays the
 * inquiry's ghosts need and the hero race's replay, and the geometry of every
 * track they run on. Each file is one `__gt3Showcase.put("<key>", <json>);`
 * call, so the page works opened straight from disk. The page itself is built
 * by the web package; the CLI copies it next to `data/`.
 */
import {
  type RaceDetail,
  type Replay,
  type Showcase,
  type ShowcaseTeam,
  type TeamSession,
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import { seededGrid } from './gauntlet.js';
import type { Gt3 } from './gt3.js';
import { teamRow } from './team-analytics.js';
import { markTruthReads, teamSessionRecord } from './team-record.js';
import { headlines, reportSessions, teamReport } from './team-report.js';
import type { LoadedTrack } from './tracks.js';
import { readJsonGz } from './util.js';

export const DEFAULT_TEAM_RACE = { laps: 3, seed: 1 } as const;

export interface TeamRaceArgs {
  session_ids?: string[];
  track_id?: string;
  laps?: number;
  seed?: number;
}

function sortedTracks(p: Gt3): LoadedTrack[] {
  return [...p.tracks.publicTracks()].sort((a, b) =>
    a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0,
  );
}

/** Closed, not abandoned sessions whose car has been signed off, oldest first: what a bare race takes. */
function signedOff(p: Gt3): string[] {
  return p.teams
    .listSessions()
    .filter((s) => {
      const st = p.teams.state(s.session_id);
      return s.phase === 'closed' && !st.abandoned && st.entry_id;
    })
    .map((s) => s.session_id);
}

/**
 * Races the signed-off cars of the given sessions (every signed-off one by
 * default) with the race machinery, stored like any other race, with no
 * steward penalties. The same request returns the race already stored.
 */
export async function teamRace(p: Gt3, args: TeamRaceArgs): Promise<RaceDetail> {
  const ids = args.session_ids?.length ? args.session_ids : signedOff(p);
  const entries = ids.map((id) => {
    const entry = p.teams.state(id).entry_id;
    if (!entry)
      throw new ToolFailure(
        'conflict',
        `Team session ${id} has no signed-off car yet: it races once the race engineer signs off.`,
      );
    return entry;
  });
  if (entries.length < 2)
    throw new ToolFailure(
      'invalid_arguments',
      `A race needs at least two teams' cars; ${entries.length === 1 ? 'one team has' : 'no team has'} signed off.`,
    );
  if (entries.length > 12)
    throw new ToolFailure(
      'invalid_arguments',
      'A race takes at most 12 cars: name the sessions to race.',
    );
  const trackId = args.track_id ?? sortedTracks(p)[0]?.track.id;
  const lt = trackId ? p.tracks.get(trackId, { heldOut: false }) : undefined;
  if (!lt) throw p.unknownTrack(String(trackId), false);
  const laps = args.laps ?? DEFAULT_TEAM_RACE.laps;
  const seed = args.seed ?? DEFAULT_TEAM_RACE.seed;
  if (!Number.isInteger(laps) || laps < 1 || laps > 50)
    throw new ToolFailure('invalid_arguments', 'laps must be an integer from 1 to 50.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295)
    throw new ToolFailure('invalid_arguments', 'seed must be an integer from 0 to 4294967295.');
  return p.runRace(seededGrid(entries, seed), lt, {
    laps,
    seed,
    contact: true,
    source: 'manual',
    noPenalties: true,
    reuse: true,
  });
}

/** One file of the bundle: its path under the bundle root, its key, and its document. */
export interface ShowcaseFile {
  path: string;
  key: string;
  value: unknown;
}

export interface ShowcaseBundle {
  files: ShowcaseFile[];
  /** Sessions left out, and why. */
  left_out: { session_id: string; reason: string }[];
}

/** The text of a bundle file: one call, minified JSON. */
export function showcaseFileText(f: ShowcaseFile): string {
  return `__gt3Showcase.put(${JSON.stringify(f.key)}, ${JSON.stringify(f.value)});\n`;
}

const replayFile = (runId: string) => `data/replay-${runId}.js`;
const trackFile = (trackId: string) => `data/track-${trackId}.js`;
const teamFile = (sessionId: string) => `data/team-${sessionId}.js`;

/** For each evaluated decision: the pair of runs on the track where they differ most. */
export function ghostsOf(record: TeamSession): ShowcaseTeam['ghosts'] {
  const out: ShowcaseTeam['ghosts'] = [];
  for (const d of record.decisions ?? []) {
    const c = d.in_final_car;
    if (c.status !== 'evaluated' || !c.tracks?.length) continue;
    let best = c.tracks[0] as NonNullable<typeof c.tracks>[number];
    for (const t of c.tracks) if (Math.abs(t.delta_s) > Math.abs(best.delta_s)) best = t;
    out.push({
      change: d.change,
      track_id: best.track_id,
      with_run_id: best.with_run_id,
      without_run_id: best.without_run_id,
      delta_s: best.delta_s,
    });
  }
  return out;
}

/** A race takes at most this many cars, so the hero race and the leaderboard show at most this many teams. */
export const SHOWCASE_MAX_TEAMS = 12;

/**
 * Builds every document of the bundle. Waits for any decision costs still
 * being computed.
 *
 * Eligible teams are closed, not abandoned, have their costs, and are not
 * flagged by the audit (unless `includeFlagged`). The embedded report covers
 * every eligible session, with the open and flagged ones counted as left out;
 * the leaderboard, the team documents and the hero race cover the selected
 * ones: `teams` when given, otherwise every eligible team, which must then be
 * at most twelve. Every session the bundle shows the truth of is a truth read.
 */
export async function buildShowcase(
  p: Gt3,
  opts: {
    includeFlagged?: boolean;
    teams?: string[];
    track_id?: string;
    laps?: number;
    seed?: number;
  } = {},
): Promise<ShowcaseBundle> {
  const leftOut: ShowcaseBundle['left_out'] = [];
  const reasons = new Map<string, string>();
  const leave = (session_id: string, reason: string): void => {
    leftOut.push({ session_id, reason });
    reasons.set(session_id, reason);
  };
  // Every non-abandoned session goes to the report, which counts the open and flagged ones as left out.
  const reportRecords: TeamSession[] = [];
  const candidates: TeamSession[] = [];
  for (const s of p.teams.listSessions()) {
    if (p.teams.state(s.session_id).abandoned) {
      leave(s.session_id, 'abandoned');
      continue;
    }
    if (s.phase !== 'closed') {
      leave(s.session_id, `still open (${s.phase})`);
      reportRecords.push(teamSessionRecord(p, s.session_id, { calls: false }));
      continue;
    }
    try {
      await p.teamCosts.get(s.session_id);
    } catch (err) {
      leave(
        s.session_id,
        `its decision costs could not be computed: ${err instanceof Error ? err.message : String(err)}`,
      );
      reportRecords.push(teamSessionRecord(p, s.session_id, { calls: false }));
      continue;
    }
    const record = teamSessionRecord(p, s.session_id, { calls: false });
    reportRecords.push(record);
    candidates.push(record);
  }
  const eligible = candidates.filter((r) => {
    if (r.audit?.flagged && !opts.includeFlagged) {
      leave(r.session_id, 'flagged by the audit (--include-flagged shows it)');
      return false;
    }
    if (!r.final) {
      leave(r.session_id, 'no final times');
      return false;
    }
    return true;
  });
  let shown = eligible;
  if (opts.teams?.length) {
    const wanted = [...new Set(opts.teams)];
    const problems = wanted.flatMap((id) =>
      eligible.some((r) => r.session_id === id)
        ? []
        : [`${id}: ${reasons.get(id) ?? 'there is no such team session'}`],
    );
    if (problems.length)
      throw new ToolFailure(
        'invalid_arguments',
        `These teams cannot be shown: ${problems.join('; ')}.`,
      );
    shown = eligible.filter((r) => wanted.includes(r.session_id));
    for (const r of eligible)
      if (!wanted.includes(r.session_id))
        leftOut.push({ session_id: r.session_id, reason: 'not selected' });
  } else if (eligible.length > SHOWCASE_MAX_TEAMS)
    throw new ToolFailure(
      'invalid_arguments',
      `${eligible.length} teams are eligible for the showcase, and its race takes at most ${SHOWCASE_MAX_TEAMS}. ` +
        `Choose the teams with --teams <id,...>. Eligible: ${eligible
          .map((r) => `${r.session_id} (Team ${r.config.team.name}, ${r.config.model})`)
          .join(', ')}.`,
    );
  // The hero is a race between the shown teams' cars, and a race takes 2 to 12 cars.
  if (shown.length < 2)
    throw new ToolFailure(
      opts.teams?.length ? 'invalid_arguments' : 'conflict',
      opts.teams?.length
        ? `The showcase's race needs at least two teams' cars, and --teams names ${shown.length === 1 ? 'one' : 'none'}: name 2 to ${SHOWCASE_MAX_TEAMS} sessions.`
        : `The showcase needs at least two closed teams to race; there ${shown.length === 1 ? 'is one' : `are ${shown.length}`}.`,
    );
  const race = await teamRace(p, {
    session_ids: shown.map((r) => r.session_id),
    ...(opts.track_id !== undefined ? { track_id: opts.track_id } : {}),
    ...(opts.laps !== undefined ? { laps: opts.laps } : {}),
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
  });
  const report = teamReport(reportRecords, { includeFlagged: opts.includeFlagged === true });
  const counted = reportSessions(reportRecords, {
    includeFlagged: opts.includeFlagged === true,
  }).included;
  const read = new Map<string, TeamSession>();
  for (const r of [...counted, ...shown]) read.set(r.session_id, r);
  await markTruthReads(p, [...read.values()], 'The showcase');
  const files: ShowcaseFile[] = [];
  const replays = new Map<string, { track_id: string; replay: Replay }>();
  const tracks = new Set<string>([race.race.track_id]);

  const teamDocs = shown.map((record) => {
    const ghosts = ghostsOf(record);
    const runs = new Map<string, string>();
    for (const g of ghosts) {
      runs.set(g.with_run_id, g.track_id);
      runs.set(g.without_run_id, g.track_id);
    }
    const listed: ShowcaseTeam['replays'] = [];
    for (const [runId, trackId] of runs) {
      if (!replays.has(runId)) {
        const replay = readJsonGz<Replay>(p.teams.runReplayPath(record.session_id, runId));
        if (!replay) throw new ToolFailure('not_found', `Run ${runId} has no stored replay.`);
        replays.set(runId, { track_id: trackId, replay });
      }
      tracks.add(trackId);
      listed.push({ run_id: runId, track_id: trackId, file: replayFile(runId) });
    }
    if (record.phase !== 'closed')
      throw new ToolFailure('internal', 'A showcase team must be closed.');
    const doc: ShowcaseTeam = {
      format: 'gt3-showcase-team-2',
      session: record as ShowcaseTeam['session'],
      replays: listed,
      ghosts,
    };
    return doc;
  });

  const heroReplay = p.getRaceReplay(race.race.id);
  const byEntry = new Map(race.result.classification.map((c) => [c.car_id, c]));
  const rows: Showcase['teams'] = shown.map((r) => {
    const entry = r.signoff?.entry_id as string;
    const c = byEntry.get(entry);
    const row = teamRow(r);
    return {
      session_id: row.session_id,
      car_id: entry,
      name: row.name,
      number: row.number,
      primary_color: row.primary_color,
      secondary_color: row.secondary_color,
      model: row.model,
      condition: row.condition,
      brief_seat: row.brief_seat,
      final_time_s: row.final_time_s,
      best_lap_s: c?.best_lap_s ?? null,
      position: c?.position ?? 0,
      ...(row.flagged ? { flagged: true } : {}),
      document: teamFile(r.session_id),
      stats: row.stats,
    };
  });
  rows.sort((a, b) => a.position - b.position);

  const index: Showcase = {
    format: 'gt3-showcase-2',
    // Played by the scripted mock agents: any session the bundle shows or counts makes it a demonstration.
    demonstration: [...read.values()].some((r) => r.demonstration === true),
    sim_version: p.simVersion,
    ruleset: p.ruleset.id,
    headlines: headlines(report, counted),
    report,
    hero: {
      track_id: race.race.track_id,
      laps: race.race.laps,
      seed: race.race.seed,
      replay: replayFile(race.race.id),
      run_id: race.race.id,
    },
    teams: rows,
    tracks: [...tracks].sort().map((id) => {
      const lt = p.tracks.get(id, { heldOut: true });
      return { track_id: id, name: lt?.summary.name ?? id, geometry: trackFile(id) };
    }),
  };

  files.push({ path: 'data/index.js', key: 'index', value: index });
  for (const doc of teamDocs)
    files.push({
      path: teamFile(doc.session.session_id),
      key: `team/${doc.session.session_id}`,
      value: doc,
    });
  files.push({ path: replayFile(race.race.id), key: `replay/${race.race.id}`, value: heroReplay });
  for (const [runId, { replay }] of [...replays].sort((a, b) => (a[0] < b[0] ? -1 : 1)))
    files.push({ path: replayFile(runId), key: `replay/${runId}`, value: replay });
  for (const id of [...tracks].sort()) {
    const lt = p.tracks.get(id, { heldOut: true });
    if (!lt) throw new ToolFailure('not_found', `Track ${id} is not on this server.`);
    files.push({ path: trackFile(id), key: `track/${id}`, value: lt.geometry });
  }
  return { files, left_out: leftOut };
}
