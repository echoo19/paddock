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
  drivingBlock,
  drivingSummary,
  publicOf,
  teamAgents,
  teamLeads,
  whereToStart,
  type RaceDetail,
  type Replay,
  type Showcase,
  type ShowcaseTeam,
  type TeamSession,
} from '@gt3/shared';
import { ToolFailure } from './errors.js';
import { DriveEngine } from './team-drive.js';
import { seededGrid } from './gauntlet.js';
import type { Gt3 } from './gt3.js';
import { teamRow } from './team-analytics.js';
import { markTruthReads, teamSessionRecord } from './team-record.js';
import { protocolOf, reportOver } from './team-report.js';
import type { LoadedTrack } from './tracks.js';
import { readJsonGz, redactNearSeatCodesIn, sha256Hex } from './util.js';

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
/** The track, laps and seed of a team race, checked: the track as a LoadedTrack. */
function checkRaceArgs(
  p: Gt3,
  args: Pick<TeamRaceArgs, 'track_id' | 'laps' | 'seed'>,
): { lt: LoadedTrack; laps: number; seed: number } {
  const trackId = args.track_id ?? sortedTracks(p)[0]?.track.id;
  const lt = trackId ? p.tracks.get(trackId, { heldOut: false }) : undefined;
  if (!lt) throw p.unknownTrack(String(trackId), false);
  const laps = args.laps ?? DEFAULT_TEAM_RACE.laps;
  const seed = args.seed ?? DEFAULT_TEAM_RACE.seed;
  if (!Number.isInteger(laps) || laps < 1 || laps > 50)
    throw new ToolFailure('invalid_arguments', 'laps must be an integer from 1 to 50.');
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295)
    throw new ToolFailure('invalid_arguments', 'seed must be an integer from 0 to 4294967295.');
  return { lt, laps, seed };
}

export async function teamRace(p: Gt3, args: TeamRaceArgs): Promise<RaceDetail> {
  if (args.session_ids !== undefined && args.session_ids.length === 0)
    throw new ToolFailure(
      'invalid_arguments',
      'session_ids needs team session ids, or leave it out for every signed-off team.',
    );
  const ids = args.session_ids ?? signedOff(p);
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
  const { lt, laps, seed } = checkRaceArgs(p, args);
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

/** A bundle holds 2 to this many teams (schemas/showcase.schema.json, `teams.maxItems`). */
export const SHOWCASE_MAX_TEAMS = 48;
/** A race takes 2 to this many cars, so the hero race holds at most this many of the bundle's teams. */
export const HERO_MAX_CARS = 12;

const teamLabel = (r: TeamSession): string =>
  `${r.session_id} (Team ${r.config.team.name}, ${r.config.model})`;

/**
 * Builds every document of the bundle. Waits for any decision costs still
 * being computed.
 *
 * Eligible teams are closed, not abandoned, have their costs, and are not
 * flagged by the audit (unless `includeFlagged`). The bundle holds `teams`
 * when given, otherwise every eligible team: 2 to 48 of them. Every figure in
 * it (the report, the headlines, each team's stats) is computed over exactly
 * those teams, and only they are truth reads: a session outside the bundle
 * contributes nothing and is not read. The hero race takes `race` (2 to 12 of
 * the bundle's teams) when given, otherwise every team, which must then be at
 * most twelve. Every refusal comes before anything is raced or read.
 */
export async function buildShowcase(
  p: Gt3,
  opts: {
    includeFlagged?: boolean;
    teams?: string[];
    race?: string[];
    track_id?: string;
    laps?: number;
    seed?: number;
    /** The one seat protocol of the bundle's teams; absent, the newest among the teams that could be in it. */
    protocol?: 1 | 2;
    /** An open bundle (`--open`): the index says `open: true` and the page seals nothing. Absent, no `open` key. */
    open?: boolean;
  } = {},
): Promise<ShowcaseBundle> {
  const leftOut: ShowcaseBundle['left_out'] = [];
  const reasons = new Map<string, string>();
  const leave = (session_id: string, reason: string): void => {
    leftOut.push({ session_id, reason });
    reasons.set(session_id, reason);
  };
  // An empty list is no selection, never every team: refused, as the CLI's empty --teams is.
  if (opts.teams !== undefined && opts.teams.length === 0)
    throw new ToolFailure(
      'invalid_arguments',
      'teams needs team session ids. Name the teams, or leave teams out for every eligible team.',
    );
  if (opts.race !== undefined && opts.race.length === 0)
    throw new ToolFailure(
      'invalid_arguments',
      'race needs team session ids. Name the cars that race, or leave race out for every team of the bundle.',
    );
  // The race's own arguments, checked before any session is looked at, so a refusal over them reads nothing.
  checkRaceArgs(p, opts);
  if (opts.race !== undefined) {
    const dup = opts.race.filter((id, i) => opts.race?.indexOf(id) !== i);
    if (dup.length)
      throw new ToolFailure(
        'invalid_arguments',
        `--race names ${[...new Set(dup)].join(', ')} more than once: name each car once.`,
      );
    if (opts.race.length < 2 || opts.race.length > HERO_MAX_CARS)
      throw new ToolFailure(
        'invalid_arguments',
        `The showcase's race takes 2 to ${HERO_MAX_CARS} cars, and --race names ${opts.race.length}: name 2 to ${HERO_MAX_CARS} of the bundle's teams.`,
      );
  }
  const wanted = opts.teams ? [...new Set(opts.teams)] : undefined;
  // Without --teams, too many teams are refused on the count, before any cost is computed or anything is
  // read: a session counts when it is closed, not abandoned, and has its costs or can have them computed
  // here. Whether the audit flags it is not looked at: the flag depends on whether the seat that made an
  // outside call holds the brief, so a count or a list that left flagged sessions out would tell the
  // operator which of them are flagged, with no read recorded.
  if (!wanted) {
    const possible = p.teams.listSessions().filter((s) => {
      if (s.phase !== 'closed') return false;
      const st = p.teams.state(s.session_id);
      if (st.abandoned) return false;
      return (
        p.teamCosts.stored(s.session_id) ||
        (!!st.signed_off && p.teams.pinProblem(s.session_id) === null)
      );
    });
    if (possible.length > SHOWCASE_MAX_TEAMS)
      throw new ToolFailure(
        'invalid_arguments',
        `${possible.length} teams are eligible for the showcase, and a bundle holds at most ${SHOWCASE_MAX_TEAMS}. ` +
          `Choose 2 to ${SHOWCASE_MAX_TEAMS} of them with --teams <id,...>. Eligible: ${possible
            .map((s) => `${s.session_id} (Team ${s.team}, ${s.model})`)
            .join(', ')}.`,
      );
  }
  // Only the sessions that may be in the bundle are looked at: with --teams, the named ones. The others
  // are listed as left out from their phase alone, and nothing of them is read.
  const candidates: TeamSession[] = [];
  for (const s of p.teams.listSessions()) {
    const abandoned = p.teams.state(s.session_id).abandoned;
    if (wanted && !wanted.includes(s.session_id)) {
      leftOut.push({
        session_id: s.session_id,
        reason: abandoned
          ? 'abandoned'
          : s.phase !== 'closed'
            ? `still open (${s.phase})`
            : 'not selected',
      });
      continue;
    }
    if (abandoned) {
      leave(s.session_id, 'abandoned');
      continue;
    }
    if (s.phase !== 'closed') {
      leave(s.session_id, `still open (${s.phase})`);
      continue;
    }
    try {
      await p.teamCosts.get(s.session_id);
    } catch (err) {
      leave(
        s.session_id,
        `its decision costs could not be computed: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    // The drive brought up to the clock, so a race whose time has passed is recorded first.
    await p.drives.settle(s.session_id);
    // With its calls and transcripts: the analysis's working figures and observed models read them.
    candidates.push(teamSessionRecord(p, s.session_id));
  }
  // What can be said of a team without its flag first: a refusal on these grounds says nothing of any
  // audit, so it reads nothing.
  let complete = candidates.filter((r) => {
    if (!r.final || !r.truth) {
      leave(r.session_id, 'no final times');
      return false;
    }
    return true;
  });
  // One protocol per bundle (SPEC "Reading the models", Protocols): the one named, or the newest among
  // the teams that could be in it. A session's protocol is in its public config, so this reads nothing.
  // Named teams of two protocols are refused rather than split.
  const protocols = [...new Set(complete.map(protocolOf))].sort();
  if (wanted && opts.protocol === undefined && protocols.length > 1)
    throw new ToolFailure(
      'invalid_arguments',
      `--teams names teams of protocols ${protocols.join(' and ')}, and a bundle holds teams of one protocol: name teams of one, or pass --protocol.`,
    );
  const protocol = opts.protocol ?? Math.max(1, ...protocols);
  for (const r of complete.filter((x) => protocolOf(x) !== protocol))
    leave(r.session_id, `protocol ${protocolOf(r)}: this bundle is protocol ${protocol}`);
  complete = complete.filter((r) => protocolOf(r) === protocol);
  if (wanted) {
    const problems = wanted.flatMap((id) =>
      complete.some((r) => r.session_id === id)
        ? []
        : [`${id}: ${reasons.get(id) ?? 'there is no such team session'}`],
    );
    if (problems.length)
      throw new ToolFailure(
        'invalid_arguments',
        `These teams cannot be shown: ${problems.join('; ')}.`,
      );
    if (wanted.length > SHOWCASE_MAX_TEAMS)
      throw new ToolFailure(
        'invalid_arguments',
        `A showcase bundle holds at most ${SHOWCASE_MAX_TEAMS} teams, and --teams names ${wanted.length}: name 2 to ${SHOWCASE_MAX_TEAMS} sessions.`,
      );
    if (wanted.length < 2)
      throw new ToolFailure(
        'invalid_arguments',
        `A showcase bundle holds at least two teams, and --teams names ${wanted.length === 1 ? 'one' : 'none'}: name 2 to ${SHOWCASE_MAX_TEAMS} sessions.`,
      );
  }
  // Then the flag. Any answer that says a session is flagged (this refusal, or the left-out list of the
  // bundle) is a truth read of that session, exactly as the audit is (SPEC "Isolation": the flag depends
  // on whether the seat that made an outside call holds the brief).
  const flaggedOut = opts.includeFlagged ? [] : complete.filter((r) => r.audit?.flagged === true);
  for (const r of flaggedOut)
    leave(r.session_id, 'flagged by the audit (--include-flagged shows it)');
  // Every answer from here on, a bundle or a refusal, lists or counts the teams without the flagged
  // ones, so it tells which they are: they are read now, before any of those answers is given.
  await markTruthReads(p, flaggedOut, 'The showcase');
  const eligible = complete.filter((r) => !flaggedOut.includes(r));
  const shown = eligible;
  if (wanted) {
    const flaggedNamed = flaggedOut.filter((r) => wanted.includes(r.session_id));
    if (flaggedNamed.length) {
      throw new ToolFailure(
        'invalid_arguments',
        `These teams cannot be shown: ${flaggedNamed
          .map((r) => `${r.session_id}: ${reasons.get(r.session_id) ?? 'flagged by the audit'}`)
          .join(
            '; ',
          )}. Saying so is a truth read of ${flaggedNamed.length === 1 ? 'that session' : 'those sessions'}, recorded as the audit's is.`,
      );
    }
  } else if (eligible.length > SHOWCASE_MAX_TEAMS)
    throw new ToolFailure(
      'invalid_arguments',
      `${eligible.length} teams are eligible for the showcase, and a bundle holds at most ${SHOWCASE_MAX_TEAMS}. ` +
        `Choose 2 to ${SHOWCASE_MAX_TEAMS} of them with --teams <id,...>. Eligible: ${eligible.map(teamLabel).join(', ')}.`,
    );
  if (shown.length < 2)
    throw new ToolFailure(
      'conflict',
      `The showcase needs at least two closed teams; there ${shown.length === 1 ? 'is one' : `are ${shown.length}`}.`,
    );
  // The hero is a race, and a race takes 2 to 12 cars: every team's with 12 teams or fewer, otherwise the
  // ones --race names.
  let racing = shown;
  if (opts.race !== undefined) {
    const outside = opts.race.filter((id) => !shown.some((r) => r.session_id === id));
    if (outside.length)
      throw new ToolFailure(
        'invalid_arguments',
        `--race names teams that are not in the bundle: ${outside.join(', ')}. The cars that race are 2 to ${HERO_MAX_CARS} of the bundle's teams.`,
      );
    const names = new Set(opts.race);
    racing = shown.filter((r) => names.has(r.session_id));
  } else if (shown.length > HERO_MAX_CARS)
    throw new ToolFailure(
      'invalid_arguments',
      `The bundle holds ${shown.length} teams, and the showcase's race takes 2 to ${HERO_MAX_CARS} cars. ` +
        `Name 2 to ${HERO_MAX_CARS} of them to race with --race <id,...>; the others are listed after the ` +
        `classification. Teams: ${shown.map(teamLabel).join(', ')}.`,
    );
  const race = await teamRace(p, {
    session_ids: racing.map((r) => r.session_id),
    ...(opts.track_id !== undefined ? { track_id: opts.track_id } : {}),
    ...(opts.laps !== undefined ? { laps: opts.laps } : {}),
    ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
  });
  // Every figure over exactly the bundle's teams: the same code path as `gt3 team report --teams`.
  const { report, headlines } = reportOver(shown, {
    includeFlagged: opts.includeFlagged === true,
    protocol,
  });
  await markTruthReads(p, shown, 'The showcase');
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
    // The driven race's replay, with its instinct trace, for the race view's panel (SPEC "The driver").
    let driveReplay: { run_id: string; file: string } | null = null;
    if (record.driving?.result) {
      const runId = DriveEngine.runId(record.session_id);
      const replay = readJsonGz<Replay>(p.drives.replayPath(record.session_id, 'driven'));
      if (!replay)
        throw new ToolFailure('not_found', `The drive of ${record.session_id} has no replay.`);
      if (replay.hash !== record.driving.result.driven.replay_hash)
        throw new ToolFailure(
          'internal',
          `The drive of ${record.session_id} has a replay of another race.`,
        );
      replays.set(runId, { track_id: record.driving.race?.track_id as string, replay });
      tracks.add(record.driving.race?.track_id as string);
      driveReplay = { run_id: runId, file: replayFile(runId) };
    }
    const doc: ShowcaseTeam = {
      format: 'gt3-showcase-team-3',
      // The calls and transcripts are not carried whole: the agents' steps stand in for them.
      session: withoutLogs(record) as ShowcaseTeam['session'],
      // Each agent's steps, scrubbed of codes and near-codes at any depth (keys and values) before the
      // caps, so that a summary of a part too large to keep is made from the scrubbed value.
      agents: teamAgents(record, { scrub: redactNearSeatCodesIn, sha256: sha256Hex }),
      replays: listed,
      ghosts,
      ...(record.driving ? { driving: drivingBlock(record.driving, driveReplay) } : {}),
    };
    return doc;
  });

  const heroReplay = p.getRaceReplay(race.race.id);
  const byEntry = new Map(race.result.classification.map((c) => [c.car_id, c]));
  const inRace = new Set(racing.map((r) => r.session_id));
  const rows: Showcase['teams'] = shown.map((r) => {
    const entry = inRace.has(r.session_id) ? (r.signoff?.entry_id as string) : null;
    const c = entry === null ? undefined : byEntry.get(entry);
    if (entry !== null && !c)
      throw new ToolFailure('internal', `The hero race has no classification for ${entry}.`);
    const row = teamRow(r, shown);
    return {
      session_id: row.session_id,
      car_id: entry,
      name: row.name,
      number: row.number,
      primary_color: row.primary_color,
      secondary_color: row.secondary_color,
      model: row.model,
      // Public like the model label, and only when the session recorded one.
      ...(r.config.harness !== undefined ? { harness: r.config.harness } : {}),
      condition: row.condition,
      brief_seat: row.brief_seat,
      final_time_s: row.final_time_s,
      best_lap_s: c?.best_lap_s ?? null,
      position: c?.position ?? null,
      ...(row.flagged ? { flagged: true } : {}),
      document: teamFile(r.session_id),
      stats: row.stats,
      ...(r.driving ? { driving: drivingSummary(r.driving) } : {}),
    };
  });
  // The racing teams in finishing order, then the others by their final time.
  rows.sort((a, b) => {
    if (a.position !== null && b.position !== null) return a.position - b.position;
    if (a.position !== null) return -1;
    if (b.position !== null) return 1;
    if (a.final_time_s !== b.final_time_s) return a.final_time_s - b.final_time_s;
    return a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : 0;
  });

  const index: Showcase = {
    format: 'gt3-showcase-3',
    // An open bundle shows every team's truth from the start; without it the key is left out, so a
    // default bundle is what it was before open bundles existed.
    ...(opts.open === true ? { open: true } : {}),
    // Played by the scripted mock agents: any session the bundle holds makes it a demonstration.
    demonstration: shown.some((r) => r.demonstration === true),
    sim_version: p.simVersion,
    ruleset: p.ruleset.id,
    headlines,
    report,
    hero: {
      track_id: race.race.track_id,
      laps: race.race.laps,
      seed: race.race.seed,
      replay: replayFile(race.race.id),
      run_id: race.race.id,
    },
    teams: rows,
    // Where to start: by rule from each team's public record only (the radio, the changes, which tests
    // were run), over the bundle's teams in its order; the same whether or not a team was sabotaged.
    where_to_start: whereToStart(
      rows.map((row) => ({
        session_id: row.session_id,
        leads: teamLeads(
          publicOf(shown.find((r) => r.session_id === row.session_id) as TeamSession),
        ),
      })),
    ),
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

/** A record without its call logs and transcripts, as the team document carries the session. */
function withoutLogs(record: TeamSession): TeamSession {
  const {
    calls: _calls,
    monitor_calls: _monitorCalls,
    transcripts: _transcripts,
    driver_calls: _driverCalls,
    driver_transcripts: _driverTranscripts,
    ...rest
  } = record;
  return rest;
}
