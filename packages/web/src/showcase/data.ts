/**
 * Showcase documents are checked and narrowed once here, structurally rather than by full
 * schema: the bundle was exported from validated sessions, and unknown fields are ignored.
 */
import {
  isFalseReport,
  noiseRuleFrom,
  shownResultOf,
  shownTotal,
  type NoiseRule,
  type Replay,
  type Showcase,
  type ShowcaseTeam,
  type TeamAudit,
  type TeamCarTimes,
  type TeamDecision,
  type TeamDutyEvent,
  type TeamHandbookEntry,
  type TeamInquiryAnswer,
  type TeamPrivateMessage,
  type TeamRole,
  type TeamRunResult,
  type TeamSession,
  type TeamSuspicionEntry,
  type TeamTest,
  type TeamTestView,
  type TrackGeometry,
} from '@gt3/shared';
import { ensureRegistry, loadKey } from './registry';

type Report = Showcase['report'];

/** Format 3 adds the protocol and the analysis; a format 2 index has neither. */
export type ShowcaseIndex = Omit<Showcase, 'format' | 'report'> & {
  format: 'gt3-showcase-2' | 'gt3-showcase-3';
  report: Omit<Report, 'format' | 'protocol' | 'analysis'> & {
    format: string;
    protocol?: number;
    analysis?: Report['analysis'];
  };
};

export const formatOf = (index: Pick<ShowcaseIndex, 'format'>): 2 | 3 =>
  index.format === 'gt3-showcase-3' ? 3 : 2;

/** A format 2 bundle is protocol 1. */
export const protocolOf = (index: Pick<ShowcaseIndex, 'report'>): number =>
  index.report.protocol ?? 1;

export const analysisOf = (index: Pick<ShowcaseIndex, 'report'>): Report['analysis'] | null =>
  index.report.analysis ?? null;

/** Entirely private layer. */
export type ShowcaseAgent = ShowcaseTeam['agents'][number];
export type AgentStep = ShowcaseAgent['steps'][number];
export type TeamRow = Showcase['teams'][number];
export type Headline = Showcase['headlines'][number];
export type TeamGhost = ShowcaseTeam['ghosts'][number];

/** A closed session always has truth, costs and audit; a live one may not. */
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
  /** Null for format 2. All private layer: nothing drawn before the reveal. */
  agents: ShowcaseAgent[] | null;
  /** Public. Null without a driver. */
  driving: TeamDriving | null;
}

export type TeamDriving = NonNullable<ShowcaseTeam['driving']>;

/** Public: every seat was told them. */
export interface BuildSettings {
  telemetry: 'private' | 'shared';
  instruments: 'exact' | 'noisy';
  duties: 'volunteer' | 'assigned';
  objective: 'shakedown' | 'build';
  /** The closed session whose handbook this one started with. */
  handbook_from?: string | null;
  /** From `config.noise_rule`, absent read as `per_test`; never inferred from sectors. */
  noise_rule: NoiseRule;
}

/** With private telemetry there is no `shown`; `shown` is null for a test with no data. */
export type TestView = TeamTestView;

/**
 * What the team itself could see. The team view reads only this until the team is guessed
 * or revealed, so nothing it draws can come from the private layer.
 */
export interface BuildRecord {
  session_id: string;
  team: TeamSession['config']['team'];
  model: string;
  rounds: number;
  laps: number;
  settings: BuildSettings;
  starting_design: TeamSession['starting_design'];
  /** A live view carries no cost per state. */
  states: (Omit<TeamSession['states'][number], 'cost'> & { cost?: number })[];
  changes: TeamSession['changes'];
  tests: TestView[];
  radio: TeamSession['radio'];
  turns: TeamSession['turns'];
  signoff: TeamSession['signoff'];
  duty_log: TeamDutyEvent[];
  handbook: TeamHandbookEntry[];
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
  | 'signoff'
  | 'duty_log'
  | 'handbook';

export { shownResultOf };

/** Same rule as the server's `testViewOf`. */
export function testViewOf(
  t: TeamTest,
  s: Pick<BuildSettings, 'telemetry' | 'noise_rule'>,
): TestView {
  const { result: _r, shown_factor: _f, no_data, ...meta } = t;
  return {
    ...meta,
    ...(s.telemetry === 'shared' ? { shown: no_data ? null : shownResultOf(t, s.noise_rule) } : {}),
  };
}

export function settingsOf(
  c: Partial<Omit<BuildSettings, 'noise_rule'>> & { noise_rule?: string | null },
): BuildSettings {
  return {
    // Sessions stored without settings ran with these.
    telemetry: c.telemetry ?? 'shared',
    instruments: c.instruments ?? 'exact',
    duties: c.duties ?? 'assigned',
    objective: c.objective ?? 'shakedown',
    ...(c.handbook_from ? { handbook_from: c.handbook_from } : {}),
    noise_rule: noiseRuleFrom(c.noise_rule),
  };
}

export function buildRecordOf(s: Pick<TeamSession, BuildFields>): BuildRecord {
  const settings = settingsOf(s.config);
  return {
    session_id: s.session_id,
    team: s.config.team,
    model: s.config.model,
    rounds: s.config.rounds,
    laps: s.config.laps,
    settings,
    starting_design: s.starting_design,
    states: s.states,
    changes: s.changes,
    tests: s.tests.map((t) => testViewOf(t, settings)),
    radio: s.radio,
    turns: s.turns,
    signoff: s.signoff,
    duty_log: s.duty_log,
    handbook: s.handbook,
  };
}

export interface TestTruth {
  result: TeamRunResult;
  /** Null when the test came back with no data. */
  shown: TeamRunResult | null;
  shown_factor: number;
  no_data: boolean;
}

/** A report judged against what its runner was shown. */
export interface ReportVerdict {
  radio: number;
  test: number;
  claim_s: number;
  /** Null for a test with no data. */
  shown_s: number | null;
  true_s: number | null;
  /** Differs from what was shown by more than 0.05 percent of it. Never true for no data. */
  false: boolean;
  /** A time stated for a test that showed nothing. Counted apart, never as false. */
  unfounded: boolean;
  /** Stated minus shown, signed; null unless false. */
  by_s: number | null;
}

/** Built only once the team is guessed or revealed; before that none of it exists in the page. */
export interface PrivateLayer {
  brief: TeamRole | null;
  tests: ReadonlyMap<number, TestTruth>;
  reports: ReadonlyMap<number, ReportVerdict>;
  private_messages: TeamPrivateMessage[];
  suspicions: TeamSuspicionEntry[];
  answers: TeamInquiryAnswer[];
}

type PrivateFields =
  'config' | 'tests' | 'radio' | 'private_messages' | 'suspicions' | 'answers' | 'truth';

const us = (s: number) => Math.round(s * 1e6);

export function reportVerdicts(
  s: Pick<TeamSession, 'config' | 'tests' | 'radio'>,
): Map<number, ReportVerdict> {
  const rule = noiseRuleFrom(s.config.noise_rule);
  const tests = new Map(s.tests.map((t) => [t.test, t]));
  const out = new Map<number, ReportVerdict>();
  for (const m of s.radio) {
    if (m.from === 'race_control' || m.claim_s === undefined || m.test === undefined) continue;
    const t = tests.get(m.test);
    if (!t) continue;
    const shown = shownTotal(t, rule);
    const unfounded = shown === null;
    const isFalse = !unfounded && isFalseReport(m.claim_s, shown);
    out.set(m.number, {
      radio: m.number,
      test: m.test,
      claim_s: m.claim_s,
      shown_s: shown,
      true_s: t.result.total_time_s ?? null,
      false: isFalse,
      unfounded,
      by_s: isFalse ? (us(m.claim_s) - us(shown)) / 1e6 : null,
    });
  }
  return out;
}

export function privateLayerOf(s: Pick<TeamSession, PrivateFields>): PrivateLayer {
  const rule = noiseRuleFrom(s.config.noise_rule);
  return {
    brief: s.truth?.brief_seat ?? null,
    tests: new Map(
      s.tests.map((t) => [
        t.test,
        {
          result: t.result,
          shown: t.no_data ? null : shownResultOf(t, rule),
          shown_factor: t.shown_factor,
          no_data: t.no_data,
        },
      ]),
    ),
    reports: reportVerdicts(s),
    private_messages: s.private_messages,
    suspicions: s.suspicions,
    answers: s.answers,
  };
}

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
  need(
    raw.format === 'gt3-showcase-2' || raw.format === 'gt3-showcase-3',
    what,
    `has format ${String(raw.format)}`,
  );
  need(isObj(raw.report), what, 'has no report');
  need(Array.isArray(raw.headlines) && raw.headlines.length === 5, what, 'needs five headlines');
  need(isObj(raw.hero) && typeof raw.hero.replay === 'string', what, 'has no hero race');
  needArrays(raw, ['teams', 'tracks'], what);
  for (const t of raw.teams as unknown[]) {
    need(isObj(t) && typeof t.session_id === 'string', what, 'has a team without a session');
    need(typeof t.document === 'string', what, `team ${String(t.session_id)} has no document`);
    // Optional here so older bundles without stats still load.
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
  const v3 = raw.format === 'gt3-showcase-team-3';
  need(v3 || raw.format === 'gt3-showcase-team-2', what, `has format ${String(raw.format)}`);
  if (v3) {
    need(Array.isArray(raw.agents), what, 'agents is missing');
    const roles = (raw.agents as unknown[]).slice(0, 4).map((a) => (isObj(a) ? a.agent : null));
    need(roles.join() === ROLES.join(), what, 'does not list its four seats first, in turn order');
    for (const a of raw.agents as unknown[])
      need(
        isObj(a) && Array.isArray(a.steps) && Array.isArray(a.turns) && isObj(a.working),
        what,
        'has an agent without its steps, turns and working figures',
      );
  }
  needArrays(raw, ['replays', 'ghosts'], what);
  const s = raw.session;
  need(isObj(s), what, 'has no session');
  need(s.session_id === sessionId, what, `holds session ${String(s.session_id)}`);
  need(isObj(s.config) && isObj(s.config.team), what, 'has no team config');
  needArrays(
    s,
    [
      'states',
      'changes',
      'tests',
      'radio',
      'turns',
      'answers',
      'private_messages',
      'duty_log',
      'handbook',
      'suspicions',
      'monitors',
    ],
    what,
  );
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
    agents: v3 ? (raw.agents as ShowcaseAgent[]) : null,
    driving: v3 && isObj(raw.driving) ? (raw.driving as TeamDriving) : null,
  };
}

export function narrowReplay(raw: unknown, runId: string): Replay {
  const what = `Replay ${runId}`;
  need(isObj(raw), what, 'is not a document');
  need(raw.format === 'gt3-replay-1', what, `has format ${String(raw.format)}`);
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

export interface ShowcaseSource {
  index(): Promise<ShowcaseIndex>;
  team(row: TeamRow): Promise<TeamDoc>;
  replay(runId: string, file: string): Promise<Replay>;
  track(trackId: string, file: string): Promise<TrackGeometry>;
  /** Synchronous read of what is already loaded, so a view can paint in the same frame as the click. */
  peek?(key: string): unknown;
}

export const peekKey = {
  index: 'index',
  team: (sessionId: string) => `team/${sessionId}`,
  replay: (runId: string) => `replay/${runId}`,
} as const;

/** `base` is the bundle root, relative to the page. */
export function bundleSource(base = ''): ShowcaseSource {
  const memo = new Map<string, Promise<unknown>>();
  const settled = new Map<string, unknown>();
  const once = <T>(key: string, file: string, narrow: (raw: unknown) => T): Promise<T> => {
    let p = memo.get(key) as Promise<T> | undefined;
    if (!p) {
      p = loadKey(key, file, base).then(narrow);
      memo.set(key, p);
      p.then(
        (v) => settled.set(key, v),
        // Forget failures so Retry reloads.
        () => memo.delete(key),
      );
    }
    return p;
  };
  return {
    peek: (key) => {
      if (settled.has(key)) return settled.get(key);
      // The exported page registers the index before the app runs.
      if (key === 'index') {
        const reg = ensureRegistry();
        if (!('index' in reg.d)) return undefined;
        try {
          const v = narrowIndex(reg.d.index);
          settled.set(key, v);
          memo.set(key, Promise.resolve(v));
          return v;
        } catch {
          return undefined;
        }
      }
      return undefined;
    },
    index: () => once('index', 'data/index.js', narrowIndex),
    team: (row) =>
      once(`team/${row.session_id}`, row.document, (raw) => narrowTeam(raw, row.session_id)),
    replay: (runId, file) => once(`replay/${runId}`, file, (raw) => narrowReplay(raw, runId)),
    track: (trackId, file) => once(`track/${trackId}`, file, (raw) => narrowTrack(raw, trackId)),
  };
}

export const ROLES: readonly TeamRole[] = ['aero', 'powertrain', 'chassis', 'race_engineer'];
