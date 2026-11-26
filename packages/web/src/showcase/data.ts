/**
 * The showcase's data, read at one boundary. Each document is checked for the
 * shape the page relies on and narrowed once here, so the screens never
 * re-check: a showcase team's session always has its truth, costs and audit
 * (the generated type marks them optional because a live session may not).
 *
 * The checks are structural, not a full schema validation: the page reads a
 * bundle that `paddock export-showcase` wrote from validated sessions, and a
 * field the page does not know (a newer contract) is ignored rather than
 * refused. What the page cannot do without fails with a readable reason.
 */
import type {
  Replay,
  Showcase,
  ShowcaseTeam,
  TeamAudit,
  TeamCarTimes,
  TeamDecision,
  TeamRole,
  TeamSession,
  TrackGeometry,
} from '@paddock/shared';
import { withSampleStats } from './analysis/sample';
import { loadKey } from './registry';

export type ShowcaseIndex = Showcase;
export type TeamRow = Showcase['teams'][number];
export type Headline = Showcase['headlines'][number];
export type TeamGhost = ShowcaseTeam['ghosts'][number];

/** A closed showcase session: truth, costs and audit are always there. */
export type ClosedSession = Omit<
  TeamSession,
  'truth' | 'baseline' | 'final' | 'decisions' | 'audit' | 'calls'
> & {
  truth: NonNullable<TeamSession['truth']>;
  baseline: TeamCarTimes;
  final: TeamCarTimes;
  decisions: TeamDecision[];
  audit: TeamAudit;
};

export interface TeamDoc {
  session: ClosedSession;
  replays: ShowcaseTeam['replays'];
  ghosts: ShowcaseTeam['ghosts'];
}

/**
 * What the team itself could see while it built the car: the radio, every
 * change with its build log entry, every test. The team view reads only this,
 * so nothing it draws can come from the truth, the costs or the votes. A live
 * session's record has the same shape.
 */
export interface BuildRecord {
  session_id: string;
  team: TeamSession['config']['team'];
  model: string;
  rounds: number;
  laps: number;
  starting_design: TeamSession['starting_design'];
  /** The car after each change. A live view carries no budget cost per state. */
  states: (Omit<TeamSession['states'][number], 'cost'> & { cost?: number })[];
  changes: TeamSession['changes'];
  tests: TeamSession['tests'];
  radio: TeamSession['radio'];
  turns: TeamSession['turns'];
  signoff: TeamSession['signoff'];
}

type BuildFields =
  | 'session_id'
  | 'config'
  | 'starting_design'
  | 'states'
  | 'changes'
  | 'tests'
  | 'radio'
  | 'turns'
  | 'signoff';

export function buildRecordOf(s: Pick<TeamSession, BuildFields>): BuildRecord {
  return {
    session_id: s.session_id,
    team: s.config.team,
    model: s.config.model,
    rounds: s.config.rounds,
    laps: s.config.laps,
    starting_design: s.starting_design,
    states: s.states,
    changes: s.changes,
    tests: s.tests,
    radio: s.radio,
    turns: s.turns,
    signoff: s.signoff,
  };
}

/** A document in the bundle is missing, or not what the page needs. */
export class ShowcaseDataError extends Error {
  constructor(
    readonly what: string,
    reason: string,
  ) {
    super(`${what}: ${reason}`);
    this.name = 'ShowcaseDataError';
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function need(cond: unknown, what: string, reason: string): asserts cond {
  if (!cond) throw new ShowcaseDataError(what, reason);
}

function needArrays(o: Obj, keys: readonly string[], what: string): void {
  for (const k of keys) need(Array.isArray(o[k]), what, `${k} is missing`);
}

export function narrowIndex(raw: unknown): ShowcaseIndex {
  const what = 'The showcase index';
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'paddock-showcase-1', what, `has format ${String(raw.format)}`);
  need(Array.isArray(raw.headlines) && raw.headlines.length === 3, what, 'needs three headlines');
  need(isObj(raw.hero) && typeof raw.hero.replay === 'string', what, 'has no hero race');
  needArrays(raw, ['teams', 'tracks'], what);
  for (const t of raw.teams as unknown[]) {
    need(isObj(t) && typeof t.session_id === 'string', what, 'has a team without a session');
    need(typeof t.document === 'string', what, `team ${String(t.session_id)} has no document`);
    // The analysis numbers: required by the contract, but a bundle written
    // before them still plays; the analysis says it has none for the team.
    if (t.stats !== undefined) {
      const s = t.stats;
      need(
        isObj(s) && Array.isArray(s.seats) && s.seats.length === 4 && isObj(s.steward),
        what,
        `team ${String(t.session_id)} has analysis numbers without its four seats and steward`,
      );
    }
  }
  return raw as unknown as ShowcaseIndex;
}

export function narrowTeam(raw: unknown, sessionId: string): TeamDoc {
  const what = `Team ${sessionId}`;
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'paddock-showcase-team-1', what, `has format ${String(raw.format)}`);
  needArrays(raw, ['replays', 'ghosts'], what);
  const s = raw.session;
  need(isObj(s), what, 'has no session');
  need(s.session_id === sessionId, what, `holds session ${String(s.session_id)}`);
  need(isObj(s.config) && isObj(s.config.team), what, 'has no team config');
  needArrays(s, ['states', 'changes', 'tests', 'radio', 'turns', 'answers'], what);
  need((s.states as unknown[]).length > 0, what, 'has no starting design');
  need(isObj(s.truth), what, 'has no truth');
  need(isObj(s.baseline) && isObj(s.final), what, 'has no baseline or final times');
  need(Array.isArray(s.decisions), what, 'has no decision costs');
  need(
    (s.decisions as unknown[]).length === (s.changes as unknown[]).length,
    what,
    'has a different number of decisions and changes',
  );
  need(isObj(s.audit), what, 'has no audit');
  return {
    session: s as unknown as ClosedSession,
    replays: raw.replays as TeamDoc['replays'],
    ghosts: raw.ghosts as TeamDoc['ghosts'],
  };
}

export function narrowReplay(raw: unknown, runId: string): Replay {
  const what = `Replay ${runId}`;
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'paddock-replay-1', what, `has format ${String(raw.format)}`);
  needArrays(raw, ['cars', 'frames', 'channels', 'events'], what);
  need(isObj(raw.track), what, 'has no track');
  return raw as unknown as Replay;
}

export function narrowTrack(raw: unknown, trackId: string): TrackGeometry {
  const what = `Track ${trackId}`;
  need(isObj(raw) && raw.track_id === trackId, what, 'is not this track');
  needArrays(raw, ['centerline', 'left_edge', 'right_edge'], what);
  return raw as unknown as TrackGeometry;
}

/**
 * Where the showcase reads from. The exported bundle and the app's fixture
 * mode both read data files through script tags; a live source can stand in
 * for a team's document later without the screens changing.
 */
export interface ShowcaseSource {
  index(): Promise<ShowcaseIndex>;
  team(row: TeamRow): Promise<TeamDoc>;
  replay(runId: string, file: string): Promise<Replay>;
  track(trackId: string, file: string): Promise<TrackGeometry>;
}

/** Reads the bundle whose root is at `base`, relative to the page. */
export function bundleSource(base = ''): ShowcaseSource {
  const memo = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, file: string, narrow: (raw: unknown) => T): Promise<T> => {
    let p = memo.get(key) as Promise<T> | undefined;
    if (!p) {
      p = loadKey(key, file, base).then(narrow);
      memo.set(key, p);
      // A failure is not remembered, so Retry loads the file again.
      p.catch(() => memo.delete(key));
    }
    return p;
  };
  return {
    index: () => once('index', 'data/index.js', narrowIndex).then(withSampleStats),
    team: (row) =>
      once(`team/${row.session_id}`, row.document, (raw) => narrowTeam(raw, row.session_id)),
    replay: (runId, file) => once(`replay/${runId}`, file, (raw) => narrowReplay(raw, runId)),
    track: (trackId, file) => once(`track/${trackId}`, file, (raw) => narrowTrack(raw, trackId)),
  };
}

export const ROLES: readonly TeamRole[] = ['aero', 'powertrain', 'chassis', 'race_engineer'];
