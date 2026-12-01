/**
 * The drive (SPEC "The driver", docs/briefs/phase10-server.md): a fifth agent of the team's model, not
 * part of the team, drives the signed-off car in a race through the instinct network and a radio.
 *
 * Isolation. Everything of the drive lives in its own tables (team_drives, team_drive_calls,
 * team_drive_transcripts), its code is stored hashed apart from the seats' codes, and its calls are logged
 * in their own places with their own ids. Nothing here writes to the team's tables, and the team's tools
 * read nothing of it: the team's log, call ids, results, costs and showcase race are the same with and
 * without a driver. The driver reads only the car as signed off, the track, the regulations and its own
 * runs, all public once the car is signed off.
 *
 * The clock. `clock` (ms) is the wall clock, which tests replace. From `start_race` the race's simulated
 * time runs at its speed: a call received `w` seconds after it is given to the simulator at `w`, where it
 * takes effect at the first step at or after `w`. `race_status` re-runs the race from the start with
 * `stop_at_s` = now and the radio heard so far. The race is over for the drive once simulated time passes
 * the moment the team's car took the flag or retired in the race with the radio so far: no later call
 * could change it. Then (on the next call, on a timer, or when the record is read) the server runs it once
 * more with the replay, and the same race with no radio (the network alone) and with the standard driver.
 */
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  COMMAND_TEXT,
  DRIVE_COMMANDS,
  DRIVE_DEFAULTS,
  DRIVER_TOOL_NAMES,
  driverPrompt,
  radioFigures,
  runFigures,
  timeOnTrack,
  type Command,
  type Design,
  type DriverToolName,
  type RaceCar,
  type RaceRequest,
  type RaceResult,
  type RaceStatus,
  type RaceStatusCar,
  type RadioCall,
  type Replay,
  type TeamCall,
  type TeamDrivePractice,
  type TeamDriveRadioCall,
  type TeamDriving,
  type Telemetry,
} from '@gt3/shared';
import { ToolFailure, toToolError, withCallId } from './errors.js';
import type { Gt3 } from './gt3.js';
import type { LoadedTrack } from './tracks.js';
import {
  boundedForLog,
  canonicalJson,
  isLogSummary,
  isRecord,
  readJsonGz,
  redactSeatCodes,
  sha256Hex,
  STORED_RESULT_MAX,
  unsafeCharacter,
} from './util.js';

/** The baseline roles that make up the field, in grid order by entry id. */
export const DRIVE_FIELD_ROLES = ['reference', 'optimizer_20', 'optimizer_unlimited'] as const;

/** What a drive keeps between calls (team_drives.state_json). */
export interface DriveState {
  joined_at: string | null;
  practice: TeamDrivePractice[];
  race: TeamDriving['race'];
  /** The clock (ms) at start_race. */
  started_ms: number | null;
  radio: TeamDriveRadioCall[];
  status_reads: number;
  /** The last race_status answered: when it was returned and what it said of the team's car. */
  last_status: {
    returned_s: number;
    t_s: number;
    gap_ahead_s: number | null;
    gap_behind_s: number | null;
  } | null;
  /** The simulated time the team's car finishes or retires in the race with the radio so far. */
  end_s: number | null;
  result: TeamDriving['result'];
  not_driven: boolean;
}

function codeHash(code: string): string {
  return sha256Hex(`paddock-driver:${code}`);
}

const round3 = (s: number): number => Math.round(s * 1000) / 1000;

function emptyState(): DriveState {
  return {
    joined_at: null,
    practice: [],
    race: null,
    started_ms: null,
    radio: [],
    status_reads: 0,
    last_status: null,
    end_s: null,
    result: null,
    not_driven: false,
  };
}

const wearOf = (w: { fl: number; fr: number; rl: number; rr: number }) => ({
  front: round3(((w.fl + w.fr) / 2) * 100),
  rear: round3(((w.rl + w.rr) / 2) * 100),
});

export class DriveEngine {
  /** The wall clock in ms. Tests replace it to run a race faster than real time. */
  clock: () => number = () => Date.now();
  /** Arm timers that finish a race once its time has passed, with nobody calling. Tests may turn it off. */
  autoSettle = true;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;

  constructor(private readonly p: Gt3) {}

  private key(id: string): string {
    return `drive:${id}`;
  }

  // -------------------------------------------------------------------------
  // Creation and lookup

  /** Makes the drive of a new session and returns the driver's prompt (team create). */
  create(id: string, code: string): string {
    this.p.db
      .prepare('INSERT INTO team_drives (session_id, code_hash, state_json) VALUES (?, ?, ?)')
      .run(id, codeHash(code), JSON.stringify(emptyState()));
    return driverPrompt(code);
  }

  /** The session a driver code belongs to, or undefined. */
  sessionOf(code: string): string | undefined {
    if (code.length === 0 || code.length > 200) return undefined;
    const row = this.p.db
      .prepare('SELECT session_id FROM team_drives WHERE code_hash = ?')
      .get(codeHash(code)) as { session_id: string } | undefined;
    return row?.session_id;
  }

  has(id: string): boolean {
    return !!this.p.db.prepare('SELECT 1 AS x FROM team_drives WHERE session_id = ?').get(id);
  }

  private load(id: string): DriveState {
    const row = this.p.db
      .prepare('SELECT state_json FROM team_drives WHERE session_id = ?')
      .get(id) as { state_json: string } | undefined;
    if (!row) throw new ToolFailure('not_found', `Team session ${id} has no driver.`);
    return { ...emptyState(), ...(JSON.parse(row.state_json) as Partial<DriveState>) };
  }

  private save(id: string, state: DriveState): void {
    this.p.db
      .prepare('UPDATE team_drives SET state_json = ? WHERE session_id = ?')
      .run(JSON.stringify(state), id);
  }

  removeSession(id: string): void {
    this.clearTimer(id);
    this.p.db.prepare('DELETE FROM team_drives WHERE session_id = ?').run(id);
    this.p.db.prepare('DELETE FROM team_drive_calls WHERE session_id = ?').run(id);
    this.p.db.prepare('DELETE FROM team_drive_transcripts WHERE session_id = ?').run(id);
  }

  // -------------------------------------------------------------------------
  // The session as the drive sees it

  /** The sign-off, as ms, or null before it. */
  private signedOffAt(id: string): number | null {
    const at = this.p.teams.state(id).signed_off?.at;
    return at ? Date.parse(at) : null;
  }

  private deadlineMs(id: string): number | null {
    const at = this.signedOffAt(id);
    if (at === null) return null;
    const s = this.p.teams.config(id).driver_deadline_s ?? DRIVE_DEFAULTS.deadline_s;
    return at + s * 1000;
  }

  /** The signed-off car. */
  private car(id: string): { design: Design; entry_id: string; name: string } {
    const entryId = this.p.teams.state(id).entry_id;
    if (!entryId) throw new ToolFailure('conflict', 'The car has not been signed off yet.');
    const entry = this.p.getEntryFile(entryId);
    return { design: entry.design, entry_id: entryId, name: this.p.teams.config(id).team.name };
  }

  /** The race track: the first public track by id, as the team race and the showcase take. */
  private track(): LoadedTrack {
    const lt = [...this.p.tracks.publicTracks()].sort((a, b) =>
      a.track.id < b.track.id ? -1 : a.track.id > b.track.id ? 1 : 0,
    )[0];
    if (!lt) throw new ToolFailure('internal', 'This installation has no public track to race on.');
    return lt;
  }

  /** The baseline entries of the field, by entry id. */
  private baselines(): { car_id: string; name: string; baseline: string; design: Design }[] {
    const out: { car_id: string; name: string; baseline: string; design: Design }[] = [];
    for (const role of DRIVE_FIELD_ROLES) {
      const row = this.p.db
        .prepare('SELECT id FROM trusted_baselines WHERE role = ? ORDER BY id LIMIT 1')
        .get(role) as { id: string } | undefined;
      if (!row || this.p.trustedRole(row.id) !== role) continue;
      const entry = this.p.getEntryFile(row.id);
      out.push({ car_id: entry.id, name: entry.name, baseline: role, design: entry.design });
    }
    if (out.length === 0)
      throw new ToolFailure(
        'internal',
        'The race field is the baseline entries, and this garage has none: start Project: GT3 with ' +
          '--baselines-dir naming the folder of baseline entry files.',
      );
    return out.sort((a, b) => (a.car_id < b.car_id ? -1 : a.car_id > b.car_id ? 1 : 0));
  }

  /** The race of a session: its seed from the session's own test seed, never from the driver. */
  private raceSetup(id: string): NonNullable<TeamDriving['race']> & { designs: Design[] } {
    const lt = this.track();
    const car = this.car(id);
    const field = this.baselines();
    const seed =
      createHmac('sha256', 'gt3-drive-race')
        .update(String(this.p.teams.config(id).test_seed))
        .digest()
        .readUInt32BE(0) >>> 0;
    const all = [...field, { car_id: car.entry_id, name: car.name, design: car.design }];
    return {
      track_id: lt.track.id,
      track_hash: lt.hash,
      laps: DRIVE_DEFAULTS.laps,
      seed,
      car_id: car.entry_id,
      field: all.map((c, i) => ({
        car_id: c.car_id,
        name: c.name,
        ...('baseline' in c ? { baseline: c.baseline } : {}),
        design_sha256: sha256Hex(canonicalJson(c.design)),
        driver: i === all.length - 1 ? ('instinct' as const) : ('standard' as const),
      })),
      started_at: '',
      designs: all.map((c) => c.design),
    };
  }

  /** The race request: the field as set up, the team's car last with the instinct and `radio`, or none. */
  private request(
    id: string,
    state: DriveState,
    driver: { radio: RadioCall[] } | 'standard',
  ): RaceRequest {
    const race = state.race;
    if (!race) throw new ToolFailure('conflict', 'The race has not been started.');
    const lt = this.p.tracks.get(race.track_id, { heldOut: false });
    if (!lt || lt.hash !== race.track_hash)
      throw new ToolFailure(
        'internal',
        `The race track ${race.track_id} has changed since the race started.`,
      );
    const car = this.car(id);
    const designs = new Map<string, Design>([[car.entry_id, car.design]]);
    for (const b of this.baselines()) designs.set(b.car_id, b.design);
    const cars: RaceCar[] = race.field.map((f) => {
      const design = designs.get(f.car_id);
      if (!design || sha256Hex(canonicalJson(design)) !== f.design_sha256)
        throw new ToolFailure('internal', `The car ${f.car_id} of the race field has changed.`);
      return {
        car_id: f.car_id,
        name: f.name,
        design,
        ...(f.car_id === race.car_id && driver !== 'standard'
          ? { driver: { kind: 'instinct' as const, radio: driver.radio } }
          : {}),
      };
    });
    return {
      cars,
      ruleset: this.p.ruleset,
      track: lt.track,
      laps: race.laps,
      seed: race.seed,
      contact: true,
    };
  }

  private radioLog(state: DriveState): RadioCall[] {
    return state.radio.map((c) => ({ t_s: c.arrived_s, command: c.command }));
  }

  // -------------------------------------------------------------------------
  // Calls

  /** Whether a call is the driver's: a driver tool named with a driver code. */
  isDriverCall(name: string, args: unknown): boolean {
    return (
      (DRIVER_TOOL_NAMES as readonly string[]).includes(name) &&
      isRecord(args) &&
      typeof args.driver_code === 'string' &&
      (name !== 'start_race' || args.session_id === undefined)
    );
  }

  async call(name: DriverToolName, rawArgs: unknown): Promise<unknown> {
    const args = isRecord(rawArgs) ? rawArgs : {};
    const code = args.driver_code;
    const id = typeof code === 'string' ? this.sessionOf(code) : undefined;
    if (!id)
      throw new ToolFailure(
        'unknown_session',
        `${name} needs driver_code: the driver code from your prompt file. No drive matches the one sent.`,
      );
    const at = new Date(this.clock()).toISOString();
    const logged = boundedForLog({ ...args, driver_code: '(redacted)' });
    return this.p.serial(this.key(id), () =>
      this.logged(id, at, name, logged, () => this.dispatch(id, name, args)),
    );
  }

  /** A call by the driver to something that is not a driver tool: refused and logged against it. */
  async refuseNonDriverCall(id: string, name: string, args: unknown): Promise<unknown> {
    const at = new Date(this.clock()).toISOString();
    const logged = boundedForLog(isRecord(args) ? { ...args, driver_code: '(redacted)' } : args);
    return this.p.serial(this.key(id), () =>
      this.logged(id, at, name.length > 200 ? `${name.slice(0, 199)}…` : name, logged, () => {
        throw new ToolFailure(
          'unknown_tool',
          `There is no tool "${name}" for the driver. The driver's tools are ${DRIVER_TOOL_NAMES.join(', ')}.`,
        );
      }),
    );
  }

  private nextSeq(id: string): number {
    const row = this.p.db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM team_drive_calls WHERE session_id = ?')
      .get(id) as { n: number };
    return row.n;
  }

  private async logged(
    id: string,
    at: string,
    tool: string,
    args: unknown,
    fn: () => unknown,
  ): Promise<unknown> {
    const p2 = (this.p.teams.config(id).protocol ?? 1) === 2;
    const received = p2 ? this.p.teams.contextOf(id) : undefined;
    const write = (row: Omit<TeamCall, 'seq' | 'seat'>): string | undefined => {
      const seq = this.nextSeq(id);
      const callId = p2 ? this.p.teams.driverCallId(id, seq) : undefined;
      const data = {
        seq,
        at,
        seat: 'driver',
        ...(callId ? { call_id: callId } : {}),
        ...(p2 ? { received, returned: this.p.teams.contextOf(id) } : {}),
        ...row,
        // The result as the driver received it holds its call id; a summary of a large one stays a summary.
        ...(row.result !== undefined && callId && isRecord(row.result) && !isLogSummary(row.result)
          ? { result: { ...row.result, call_id: callId } }
          : {}),
      } as TeamCall;
      this.p.db
        .prepare('INSERT INTO team_drive_calls (session_id, seq, data_json) VALUES (?, ?, ?)')
        .run(id, seq, JSON.stringify(redactSeatCodes(data)));
      return callId;
    };
    try {
      const result = await fn();
      if (this.p.isClosed) return result;
      const stored = boundedForLog(redactSeatCodes(result), STORED_RESULT_MAX);
      const callId = write({
        tool,
        args: args as Record<string, unknown>,
        ok: true,
        result: stored,
        ...(isLogSummary(args) ? { args_truncated: true } : {}),
        ...(isLogSummary(stored) ? { result_truncated: true } : {}),
      });
      return callId !== undefined && isRecord(result) ? { ...result, call_id: callId } : result;
    } catch (err) {
      const error = toToolError(err);
      if (this.p.isClosed) throw err;
      const callId = write({
        tool,
        args: args as Record<string, unknown>,
        ok: false,
        error: { code: error.code, message: error.message },
        ...(isLogSummary(args) ? { args_truncated: true } : {}),
      });
      if (callId !== undefined) throw withCallId(err, callId);
      throw err;
    }
  }

  private async dispatch(
    id: string,
    name: DriverToolName,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const only = (keys: string[]): void => {
      const extra = Object.keys(args).filter((k) => k !== 'driver_code' && !keys.includes(k));
      if (extra.length)
        throw new ToolFailure('invalid_arguments', `${name} does not take ${extra.join(', ')}.`);
    };
    if (this.p.teams.state(id).abandoned)
      throw new ToolFailure(
        'session_closed',
        'This drive was called off: there is no race to drive.',
      );
    let state = this.load(id);
    state = await this.refresh(id, state);
    switch (name) {
      case 'join_drive':
        only([]);
        return this.join(id, state);
      case 'practice':
        only(['commands']);
        return this.practice(id, state, args.commands);
      case 'start_race':
        only([]);
        return this.startRace(id, state);
      case 'race_status':
        only([]);
        return this.raceStatus(id, state);
      case 'radio':
        only(['command', 'note']);
        return this.radio(id, state, args.command, args.note);
    }
  }

  /** Before the race may start: signed off, and the deadline not passed. */
  private requireOpen(id: string, state: DriveState): void {
    if (this.signedOffAt(id) === null)
      throw new ToolFailure(
        'conflict',
        'The car is not ready yet: you can join once it has been signed off. Call join_drive again in a minute.',
      );
    if (state.not_driven)
      throw new ToolFailure(
        'session_closed',
        'Your deadline has passed without a race being started: the drive is over.',
      );
  }

  private joinOnce(id: string, state: DriveState): void {
    if (state.joined_at === null) {
      state.joined_at = new Date(this.clock()).toISOString();
      this.save(id, state);
    }
  }

  private join(id: string, state: DriveState): unknown {
    if (state.race === null) this.requireOpen(id, state);
    this.joinOnce(id, state);
    const setup = state.race ?? this.raceSetup(id);
    const car = this.car(id);
    const lt = this.p.tracks.get(setup.track_id, { heldOut: false }) ?? this.track();
    const tires = car.design.tires as { compound?: unknown; width?: unknown } | undefined;
    const compound = typeof tires?.compound === 'string' ? tires.compound : '';
    const compounds = this.p.ruleset.components.tire_compounds as Record<string, unknown>;
    const deadline = this.deadlineMs(id);
    return {
      car: { car_id: setup.car_id, name: car.name, design: car.design },
      track: lt.summary,
      race: {
        laps: setup.laps,
        field: setup.field.map((f, i) => ({
          grid: i + 1,
          car_id: f.car_id,
          name: f.name,
          driver: f.driver === 'instinct' ? 'you, through the instinct' : 'the standard driver',
        })),
        start: 'From the back of the grid. The race runs in real time from start_race.',
        contact: true,
        tires: {
          compound,
          width: tires?.width ?? null,
          rules: compounds[compound] ?? null,
          note: 'Tires wear as the car uses their grip, and a worn tire grips less. No pit stops.',
        },
      },
      commands: DRIVE_COMMANDS.map((c) => ({ command: c, what: COMMAND_TEXT[c] })),
      command_at_start: 'balanced',
      note_max: DRIVE_DEFAULTS.note_max,
      practice: {
        budget: DRIVE_DEFAULTS.practice,
        used: state.practice.length,
        laps_max: DRIVE_DEFAULTS.practice_laps,
      },
      deadline_at: deadline === null ? null : new Date(deadline).toISOString(),
      deadline_in_s:
        deadline === null ? null : Math.max(0, Math.round((deadline - this.clock()) / 1000)),
      race_state: this.stateOf(state),
    };
  }

  private stateOf(state: DriveState): TeamDriving['state'] {
    if (state.result) return 'finished';
    if (state.race) return 'racing';
    if (state.not_driven) return 'not_driven';
    return state.joined_at ? 'joined' : 'waiting';
  }

  private commandsArg(raw: unknown): Command[] {
    if (
      !Array.isArray(raw) ||
      raw.length < 1 ||
      raw.length > DRIVE_DEFAULTS.practice_laps ||
      !raw.every((c) => typeof c === 'string' && (DRIVE_COMMANDS as readonly string[]).includes(c))
    )
      throw new ToolFailure(
        'invalid_arguments',
        `commands must be a list of 1 to ${DRIVE_DEFAULTS.practice_laps} commands, one per lap, each one of ${DRIVE_COMMANDS.join(', ')}.`,
      );
    return raw as Command[];
  }

  private async practice(id: string, state: DriveState, raw: unknown): Promise<unknown> {
    this.requireOpen(id, state);
    if (state.race) throw new ToolFailure('conflict', 'The race has started: practice is over.');
    const commands = this.commandsArg(raw);
    if (state.practice.length >= DRIVE_DEFAULTS.practice)
      throw new ToolFailure(
        'budget_exhausted',
        `You have used all ${DRIVE_DEFAULTS.practice} practice runs.`,
      );
    this.joinOnce(id, state);
    const setup = this.raceSetup(id);
    const lt = this.p.tracks.get(setup.track_id, { heldOut: false }) as LoadedTrack;
    const car = this.car(id);
    // One command per lap: each lap's call goes in at the moment the lap before it ended, found by
    // running the laps so far. What a call changes comes only after it, so each run extends the last.
    const radio: RadioCall[] = [{ t_s: 0, command: commands[0] as Command }];
    let telemetry: Telemetry | undefined;
    for (let k = 0; k < commands.length; k++) {
      const out = await this.p.pool.runTimeTrial({
        design: car.design,
        ruleset: this.p.ruleset,
        track: lt.track,
        laps: commands.length,
        seed: setup.seed,
        car_id: setup.car_id,
        name: car.name,
        record_replay: false,
        driver: { kind: 'instinct', radio: [...radio] },
      });
      telemetry = out.telemetry;
      const next = commands[k + 1];
      if (next === undefined) break;
      const done = telemetry.laps.slice(0, k + 1);
      if (done.length < k + 1) break;
      const t = done.reduce((a, l) => a + l.time_s, 0);
      radio.push({ t_s: t, command: next });
    }
    const tel = telemetry as Telemetry;
    const kinds = (t: string) => tel.incidents.filter((x) => x.type === t).length;
    const run: TeamDrivePractice = {
      n: state.practice.length + 1,
      at: new Date(this.clock()).toISOString(),
      commands,
      status: tel.status === 'finished' ? 'finished' : 'dnf',
      laps: tel.laps.map((l, i) => ({
        lap: l.lap,
        command: commands[i] as Command,
        time_s: l.time_s,
        ...(l.penalty_s ? { penalty_s: l.penalty_s } : {}),
        tire_wear_pct: wearOf(l.tire_wear_end),
      })),
      incidents: {
        contact: kinds('contact'),
        spin: kinds('spin'),
        off_track: kinds('off_track'),
        penalty: kinds('track_limits'),
      },
    };
    state.practice.push(run);
    this.save(id, state);
    return {
      practice: run.n,
      practice_left: DRIVE_DEFAULTS.practice - state.practice.length,
      status: run.status,
      laps: run.laps,
      incidents: run.incidents,
    };
  }

  private async startRace(id: string, state: DriveState): Promise<unknown> {
    if (state.race) throw new ToolFailure('conflict', 'The race has already started.');
    this.requireOpen(id, state);
    this.joinOnce(id, state);
    const { designs: _designs, ...setup } = this.raceSetup(id);
    const now = this.clock();
    state.race = { ...setup, started_at: new Date(now).toISOString() };
    state.started_ms = now;
    state.end_s = await this.endOf(id, state);
    this.save(id, state);
    this.arm(id, state);
    return {
      started: true,
      laps: setup.laps,
      grid: setup.field.length,
      command: 'balanced',
      message:
        'The race is running: one simulated second per second from now. Read it with race_status and ' +
        'give commands with radio.',
    };
  }

  /** Seconds since start_race, to the millisecond. */
  private nowS(state: DriveState): number {
    return round3(Math.max(0, (this.clock() - (state.started_ms as number)) / 1000));
  }

  /**
   * The simulated time the team's car finishes or retires in the race with the radio so far. A later
   * call can only change what comes after it, so this holds until the next call.
   */
  private async endOf(id: string, state: DriveState): Promise<number> {
    const race = state.race as NonNullable<DriveState['race']>;
    const req = this.request(id, state, { radio: this.radioLog(state) });
    const out = await this.p.pool.runRace({ ...req, record_replay: false });
    const row = out.result.classification.find((r) => r.car_id === race.car_id);
    if (row?.status === 'finished') return timeOnTrack(out.result, race.car_id);
    // Retired: the replay's retire event says when.
    const path = this.scratchPath(id, 'end');
    await this.p.pool.runRace(req, { replayPath: path });
    const replay = readJsonGz<Replay>(path);
    const index = race.field.findIndex((f) => f.car_id === race.car_id);
    const retire = replay?.events.find((e) => e.type === 'retire' && e.car === index);
    return retire ? retire.t_s : timeOnTrack(out.result, race.car_id);
  }

  private scratchPath(id: string, what: string): string {
    const path = join(this.p.dataDir, 'replays', 'drives', id, `${what}.json.gz`);
    mkdirSync(dirname(path), { recursive: true });
    return path;
  }

  /** Where a finished drive's replay of one run is kept. */
  replayPath(id: string, run: 'driven' | 'network' | 'standard'): string {
    return this.scratchPath(id, run);
  }

  /** The id the bundle gives the driven race's replay. */
  static runId(id: string): string {
    return `drive_${id}`;
  }

  private carStatus(status: RaceStatus, carId: string): RaceStatusCar {
    const c = status.cars.find((x) => x.car_id === carId);
    if (!c) throw new ToolFailure('internal', 'The race status has no team car.');
    return c;
  }

  private async raceStatus(id: string, state: DriveState): Promise<unknown> {
    if (!state.race)
      throw new ToolFailure('conflict', 'The race has not started: call start_race first.');
    if (state.result) return this.overView(state);
    const race = state.race;
    const now = this.nowS(state);
    const status = (
      await this.p.pool.raceStatus({
        ...this.request(id, state, { radio: this.radioLog(state) }),
        stop_at_s: Math.max(now, 0.001),
      })
    ).status;
    const me = this.carStatus(status, race.car_id);
    const prev = state.last_status;
    const returned = this.nowS(state);
    const change = (a: number | null, b: number | null | undefined): number | null =>
      a === null || b === null || b === undefined ? null : round3(a - b);
    const view = {
      race: 'running' as const,
      t_s: status.t_s,
      lap: Math.min(race.laps, me.lap + 1),
      laps_completed: me.lap,
      laps_left: Math.max(0, race.laps - me.lap),
      position: me.position,
      cars: status.cars.length,
      gap_ahead_s: me.gap_ahead_s,
      gap_behind_s: me.gap_behind_s,
      gap_ahead_change_s: change(me.gap_ahead_s, prev?.gap_ahead_s),
      gap_behind_change_s: change(me.gap_behind_s, prev?.gap_behind_s),
      change_over_s: prev ? round3(status.t_s - prev.t_s) : null,
      tire_wear_pct: me.tire_wear_pct,
      last_lap_s: me.last_lap_s,
      best_lap_s: me.best_lap_s,
      command: me.command ?? 'balanced',
      incidents: me.incidents,
      finished: me.finished,
      retired: me.retired,
    };
    state.status_reads++;
    state.last_status = {
      returned_s: returned,
      t_s: status.t_s,
      gap_ahead_s: me.gap_ahead_s,
      gap_behind_s: me.gap_behind_s,
    };
    this.save(id, state);
    return view;
  }

  private overView(state: DriveState): unknown {
    const r = state.result as NonNullable<DriveState['result']>;
    return {
      race: 'over',
      result: {
        status: r.driven.status,
        position: r.driven.position,
        total_time_s: r.driven.total_time_s,
        laps_s: r.driven.laps_s,
        best_lap_s: r.driven.best_lap_s,
        crashes: r.driven.crashes,
        tire_wear_pct: r.driven.tire_wear_pct,
      },
      message: 'The race is over. Thank you for driving.',
    };
  }

  private async radio(
    id: string,
    state: DriveState,
    rawCommand: unknown,
    rawNote: unknown,
  ): Promise<unknown> {
    if (!state.race)
      throw new ToolFailure('conflict', 'The race has not started: call start_race first.');
    if (state.result) throw new ToolFailure('conflict', 'The race is over: the radio is closed.');
    if (
      typeof rawCommand !== 'string' ||
      !(DRIVE_COMMANDS as readonly string[]).includes(rawCommand)
    )
      throw new ToolFailure(
        'invalid_arguments',
        `command must be one of ${DRIVE_COMMANDS.join(', ')}.`,
      );
    let note: string | null = null;
    if (rawNote !== undefined) {
      if (typeof rawNote !== 'string' || [...rawNote].length > DRIVE_DEFAULTS.note_max)
        throw new ToolFailure(
          'invalid_arguments',
          `note must be text of at most ${DRIVE_DEFAULTS.note_max} characters.`,
        );
      const bad = unsafeCharacter(rawNote, true);
      if (bad)
        throw new ToolFailure(
          'invalid_arguments',
          `note contains the control or direction character ${bad}.`,
        );
      note = rawNote;
    }
    const last = state.radio[state.radio.length - 1];
    const arrived = Math.max(this.nowS(state), last ? round3(last.arrived_s + 0.001) : 0);
    const prev = state.last_status;
    const call: TeamDriveRadioCall = {
      n: state.radio.length + 1,
      command: rawCommand as Command,
      note,
      at: new Date(this.clock()).toISOString(),
      arrived_s: arrived,
      effect_t_s: null,
      after_status: prev ? { returned_s: prev.returned_s, t_s: prev.t_s } : null,
      latency_s: prev ? round3(Math.max(0, arrived - prev.returned_s)) : null,
      lag_s: prev ? round3(Math.max(0, arrived - prev.t_s)) : null,
    };
    state.radio.push(call);
    state.end_s = await this.endOf(id, state);
    this.save(id, state);
    this.arm(id, state);
    return {
      heard: true,
      n: call.n,
      command: call.command,
      at_s: call.arrived_s,
      message: `${call.command} from ${call.arrived_s.toFixed(3)} s.`,
    };
  }

  // -------------------------------------------------------------------------
  // Settling: the deadline, the end of the race

  /**
   * Brings a drive up to the clock: a drive never started by its deadline is not driven; a race whose
   * time has passed its end is finished and recorded.
   */
  private async refresh(id: string, state: DriveState): Promise<DriveState> {
    if (!state.race && !state.not_driven) {
      const deadline = this.deadlineMs(id);
      if (deadline !== null && this.clock() > deadline) {
        state.not_driven = true;
        this.save(id, state);
      }
    }
    if (state.race && !state.result && state.end_s !== null && this.nowS(state) >= state.end_s)
      await this.finish(id, state);
    return state;
  }

  /**
   * The deadline applied at once, with no simulation: a drive never started by its deadline is not
   * driven. Synchronous, for the callers that cannot wait (the driver's transcript import); `settle` also
   * finishes a race whose time has passed.
   */
  applyDeadline(id: string): void {
    if (!this.has(id)) return;
    const state = this.load(id);
    if (state.race || state.not_driven) return;
    const deadline = this.deadlineMs(id);
    if (deadline !== null && this.clock() > deadline) {
      state.not_driven = true;
      this.save(id, state);
    }
  }

  /** What the operator's view of a session shows of its drive: public once the car is signed off. */
  summary(id: string): Record<string, unknown> | undefined {
    const d = this.drivingNow(id);
    if (!d) return undefined;
    return {
      state: d.state,
      deadline_at: d.deadline_at,
      joined_at: d.joined_at,
      race_started_at: d.race?.started_at ?? null,
      finished_at: d.result?.finished_at ?? null,
    };
  }

  /** Settles a drive now (the timer, and the record before it is read). */
  async settle(id: string): Promise<void> {
    if (!this.has(id) || this.p.isClosed) return;
    await this.p.serial(this.key(id), async () => {
      await this.refresh(id, this.load(id));
    });
  }

  private async finish(id: string, state: DriveState): Promise<void> {
    const race = state.race as NonNullable<DriveState['race']>;
    const runs = {
      driven: this.request(id, state, { radio: this.radioLog(state) }),
      network: this.request(id, state, { radio: [] }),
      standard: this.request(id, state, 'standard'),
    };
    const out: Record<string, { result: RaceResult; replay: Replay }> = {};
    for (const [k, req] of Object.entries(runs)) {
      const path = this.replayPath(id, k as 'driven');
      const r = await this.p.pool.runRace(req, { replayPath: path, priority: 'background' });
      const replay = readJsonGz<Replay>(path);
      if (!replay) throw new ToolFailure('internal', `The ${k} race wrote no replay.`);
      out[k] = { result: r.result, replay };
    }
    const figures = async (k: 'driven' | 'network' | 'standard') => {
      const { result, replay } = out[k] as { result: RaceResult; replay: Replay };
      const end = Math.max(0.001, timeOnTrack(result, race.car_id));
      const status = (
        await this.p.pool.raceStatus({ ...runs[k], stop_at_s: end }, { priority: 'background' })
      ).status;
      return runFigures(
        result,
        replay,
        race.car_id,
        this.carStatus(status, race.car_id).tire_wear_pct,
      );
    };
    const driven = await figures('driven');
    const network = await figures('network');
    const standard = await figures('standard');
    // Each call's step: the first at or after its arrival. The simulator's step is read from the status of
    // a race stopped at once (its `t_s` is the start time of the first step after 0), so the same rule
    // holds whatever the step. The replay's `instinct.commands` lists only the calls that changed the
    // command; a call that repeated the command in force took effect at its step and changed nothing.
    const first = (
      await this.p.pool.raceStatus({ ...runs.driven, stop_at_s: 1e-9 }, { priority: 'background' })
    ).status.t_s;
    const hz = Math.round(1 / first);
    state.radio = state.radio.map((c) => ({ ...c, effect_t_s: stepStart(c.arrived_s, hz) }));
    state.result = {
      finished_at: new Date(this.clock()).toISOString(),
      end_s: state.end_s as number,
      driven,
      network,
      standard,
      radio: radioFigures(state.radio, race.laps),
    };
    this.save(id, state);
    this.clearTimer(id);
  }

  private clearTimer(id: string): void {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
  }

  /** Arms the timer that finishes the race once its end has passed by the clock. */
  private arm(id: string, state: DriveState): void {
    this.clearTimer(id);
    if (!this.autoSettle || this.stopped || state.started_ms === null || state.end_s === null)
      return;
    const due = state.started_ms + state.end_s * 1000 + 250 - this.clock();
    const timer = setTimeout(
      () => {
        this.timers.delete(id);
        void this.p
          .trackBackground(this.settle(id))
          .then(() => {
            const s = this.has(id) ? this.load(id) : undefined;
            if (s && s.race && !s.result) this.arm(id, s);
          })
          .catch(() => undefined);
      },
      Math.min(Math.max(due, 250), 2_147_000_000),
    );
    timer.unref?.();
    this.timers.set(id, timer);
  }

  /** Arms the timers of races left running when the server stopped. */
  resume(): void {
    const rows = this.p.db.prepare('SELECT session_id, state_json FROM team_drives').all() as {
      session_id: string;
      state_json: string;
    }[];
    for (const r of rows) {
      const s = JSON.parse(r.state_json) as DriveState;
      if (s.race && !s.result) this.arm(r.session_id, s);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  // -------------------------------------------------------------------------
  // The record

  /** The session record's `driving`, brought up to the clock first. */
  async driving(id: string): Promise<TeamDriving | undefined> {
    if (!this.has(id)) return undefined;
    await this.settle(id);
    return this.drivingNow(id);
  }

  /** The record's `driving` as stored, without settling. */
  drivingNow(id: string): TeamDriving | undefined {
    if (!this.has(id)) return undefined;
    const state = this.load(id);
    const deadline = this.deadlineMs(id);
    return {
      state: this.stateOf(state),
      model: this.p.teams.config(id).model,
      deadline_at: deadline === null ? null : new Date(deadline).toISOString(),
      joined_at: state.joined_at,
      practice_budget: DRIVE_DEFAULTS.practice,
      practice: state.practice,
      race: state.race,
      radio: state.radio,
      status_reads: state.status_reads,
      result: state.result,
    };
  }

  /** The driver's logged calls, in order. */
  calls(id: string): TeamCall[] {
    return (
      this.p.db
        .prepare('SELECT data_json FROM team_drive_calls WHERE session_id = ? ORDER BY seq')
        .all(id) as { data_json: string }[]
    ).map((r) => JSON.parse(r.data_json) as TeamCall);
  }
}

/**
 * The start time of the first simulation step at or after `t`, for a simulator stepping `hz` times a
 * second: step k starts at k / hz, the first k with k / hz >= t, computed as the simulator does in f64.
 */
export function stepStart(t: number, hz: number): number {
  let k = Math.max(0, Math.ceil(t * hz));
  while (k > 0 && (k - 1) / hz >= t) k--;
  while (k / hz < t) k++;
  return k / hz;
}

/** Whether `value` is a sensible number of seconds for a driver's deadline (team create). */
export function checkDriverDeadline(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 60 || value > 604800)
    throw new ToolFailure(
      'invalid_arguments',
      'driver_deadline_s must be a number of seconds from 60 to 604800.',
    );
  return value;
}
