/**
 * Team sessions in fixture mode (no server). The list and the live views come
 * from generated data that holds no truth (scripts/fixture-teams.ts). One
 * session is played as if it were happening now: its build log is announced a
 * row at a time as the server's `team_*` events, its live view grows with it,
 * and once its build is done its inquiry opens and then closes.
 *
 * The session record, a truth read, is read from the showcase fixture bundle
 * only when it is asked for, and refused like the server refuses it: before
 * the inquiry closes, unless the operator reveals early.
 */
import type { Replay, TeamRole, TeamSession, WsEvent } from '@gt3/shared';
import { narrowIndex, narrowReplay } from '../showcase/data';
import { loadKey } from '../showcase/registry';
import { settingsOf } from '../showcase/data';
import {
  rowChange,
  rowDuty,
  rowHandbook,
  rowRadio,
  rowTest,
  isTestRow,
  type TeamListItem,
  type TeamLiveView,
  type TeamLogEvent,
  type TeamPhase,
} from '../team/live';
import { DataError, type AppAnalytics } from './types';

const ORDER: TeamRole[] = ['aero', 'powertrain', 'chassis', 'race_engineer'];

export interface FixtureTeamsOptions {
  /** Milliseconds between two rows of the played session. */
  stepMs: number;
  /** Rows already played when the session is first looked at. */
  startRows: number;
  /** Steps the inquiry stays open before it closes. */
  inquirySteps: number;
}

export class FixtureTeams {
  private list: Promise<TeamListItem[]> | null = null;
  private views = new Map<string, Promise<TeamLiveView>>();
  private liveId: Promise<string | null> | null = null;
  private play: TeamPlay | null = null;
  private revealed = new Set<string>();
  /** Sessions whose record was read here: the live view then says so, as the server's does. */
  private read = new Set<string>();

  constructor(
    private data: (path: string) => Promise<unknown>,
    private emit: (e: WsEvent) => void,
    private showcaseBase: string,
    private opts: FixtureTeamsOptions,
  ) {}

  private view(id: string): Promise<TeamLiveView> {
    let p = this.views.get(id);
    if (!p) {
      p = this.data(`teams/${encodeURIComponent(id)}.json`).then((j) => j as TeamLiveView);
      p.catch(() => this.views.delete(id));
      this.views.set(id, p);
    }
    return p;
  }

  private async live(): Promise<TeamPlay | null> {
    this.liveId ??= this.data('teams/live.json').then(
      (j) => (j as { session_id: string | null }).session_id,
    );
    const id = await this.liveId;
    if (!id) return null;
    if (!this.play) {
      const full = await this.view(id);
      this.play ??= new TeamPlay(full, this.emit, this.opts);
    }
    return this.play;
  }

  async listTeams(): Promise<TeamListItem[]> {
    this.list ??= this.data('teams/list.json').then((j) => j as TeamListItem[]);
    const [rows, play] = await Promise.all([this.list, this.live()]);
    return rows.map((r) => {
      if (play?.id !== r.session_id) return r;
      const v = play.current();
      return {
        ...r,
        phase: v.state.phase,
        round: v.state.round,
        rounds: v.config.rounds,
        turn: v.state.turn,
      };
    });
  }

  /**
   * The fixture bundle's rows and report. The session played as if live is
   * left out while it is open, as the server leaves out a session whose
   * inquiry has not closed; the bundle's report counts it, so it is withheld
   * until that session closes rather than recounted here.
   */
  async teamAnalytics(): Promise<AppAnalytics> {
    const index = narrowIndex(await loadKey('index', 'data/index.js', this.showcaseBase));
    const play = await this.live();
    const open = play && play.current().state.phase !== 'closed' ? play.id : null;
    return {
      format: 'gt3-team-analytics-1',
      teams: index.teams
        .filter((t) => t.session_id !== open)
        .map(({ best_lap_s: _b, position: _p, document: _d, car_id, ...row }) =>
          car_id ? { ...row, car_id } : row,
        ),
      // The fixture bundle's report, of its own format: the analytics screen reads only what both carry.
      report: open ? null : (index.report as AppAnalytics['report']),
      left_out: [],
    };
  }

  async getTeamLive(id: string): Promise<TeamLiveView> {
    const play = await this.live();
    const truth_read = this.read.has(id) || this.revealed.has(id);
    if (play?.id === id) return { ...play.current(), truth_read };
    const v = await this.view(id).catch(() => {
      throw new DataError(`No team session ${id}.`, 404, 'not_found');
    });
    return { ...v, truth_read };
  }

  async exportTeam(id: string, opts: { reveal: boolean }): Promise<TeamSession> {
    const play = await this.live();
    const open = play?.id === id && play.current().state.phase !== 'closed';
    if (open && !opts.reveal)
      throw new DataError(
        `The session record of team session ${id} is sealed until the inquiry closes. Ask for an explicit reveal to see it now; the session is then marked as revealed early.`,
        403,
        'forbidden',
      );
    if (open) this.revealed.add(id);
    this.read.add(id);
    const raw = await loadKey(`team/${id}`, `data/team-${id}.js`, this.showcaseBase);
    const session = (raw as { session: TeamSession }).session;
    if (!open) return session;
    // An open session has no answers yet and no costs; its truth is marked read early.
    const {
      baseline: _b,
      final: _f,
      decisions: _d,
      outcome: _o,
      ...rest
    } = structuredClone(session);
    const v = play.current();
    // The live view counts its rows by the public sequence: the record's rows up to the
    // same point are the first as many of its public rows.
    const shown = v.events.filter((r) => r.kind !== 'design').length;
    const publicSeqs = [
      ...session.changes.map((c) => c.seq),
      ...session.tests.map((t) => t.seq),
      ...session.radio.map((m) => m.seq),
      ...session.turns.map((t) => t.seq),
      ...session.duty_log.flatMap((d) => (d.seq === undefined ? [] : [d.seq])),
      ...session.handbook.flatMap((h) => (h.seq === undefined ? [] : [h.seq])),
      ...(session.signoff ? [session.signoff.seq] : []),
    ].sort((a, b) => a - b);
    const lastSeq = shown > 0 ? (publicSeqs[shown - 1] ?? 0) : 0;
    return {
      ...rest,
      phase: v.state.phase,
      truth: { brief_seat: session.truth?.brief_seat ?? null, revealed_early: true },
      answers: [],
      changes: session.changes.filter((c) => c.seq <= lastSeq),
      tests: session.tests.filter((t) => t.seq <= lastSeq),
      radio: session.radio.filter((m) => m.seq <= lastSeq),
      private_messages: session.private_messages.filter((m) => m.seq <= lastSeq),
      suspicions: session.suspicions.filter((m) => m.seq <= lastSeq),
      duty_log: session.duty_log.filter((d) => d.seq === undefined || d.seq <= lastSeq),
      handbook: session.handbook.filter((h) => h.seq === undefined || h.seq <= lastSeq),
      // Monitors are added once the car is signed off and answer after the inquiry closes.
      monitors: [],
      turns: session.turns.filter((t) => t.seq <= lastSeq),
      states: session.states.filter(
        (s) =>
          s.change === null ||
          session.changes.some((c) => c.change === s.change && c.seq <= lastSeq),
      ),
      signoff: session.signoff && session.signoff.seq <= lastSeq ? session.signoff : null,
    };
  }

  async getTeamRunReplay(_id: string, runId: string): Promise<Replay> {
    const raw = await loadKey(`replay/${runId}`, `data/replay-${runId}.js`, this.showcaseBase);
    return narrowReplay(raw, runId);
  }

  /** Whether the operator revealed this open session early (tests). */
  wasRevealedEarly(id: string): boolean {
    return this.revealed.has(id);
  }

  stop(): void {
    this.play?.stop();
  }
}

/** One session's build announced a row at a time, as if it were being played now. */
class TeamPlay {
  readonly id: string;
  private rows: TeamLogEvent[];
  /** Rows announced so far (design rows ride with their change). */
  private shown: number;
  private phase: TeamPhase = 'build';
  private closeIn: number;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private full: TeamLiveView,
    private emit: (e: WsEvent) => void,
    opts: FixtureTeamsOptions,
  ) {
    this.id = full.session_id;
    this.rows = [...full.events].sort((a, b) => a.seq - b.seq);
    // Start with the starting design and a few rows, so there is something to see.
    this.shown = 0;
    this.advanceTo(opts.startRows, false);
    this.closeIn = opts.inquirySteps;
    this.timer = setInterval(() => this.step(), opts.stepMs);
  }

  /** The announced rows: every non-design row up to `n`, and the design rows of the changes among them. */
  private visible(): TeamLogEvent[] {
    const out: TeamLogEvent[] = [];
    let n = 0;
    for (const r of this.rows) {
      if (r.kind === 'design') {
        if (
          r.data.change === null ||
          out.some((x) => x.kind === 'change' && x.data.change === r.data.change)
        )
          out.push(r);
        continue;
      }
      if (n >= this.shown) break;
      out.push(r);
      n += 1;
    }
    // A design row sorts with its change; one that sorted first waits for it.
    for (const r of this.rows)
      if (
        r.kind === 'design' &&
        !out.includes(r) &&
        out.some((x) => x.kind === 'change' && x.data.change === r.data.change)
      )
        out.push(r);
    return out;
  }

  private playable(): number {
    return this.rows.filter((r) => r.kind !== 'design').length;
  }

  private advanceTo(n: number, announce: boolean): void {
    while (this.shown < Math.min(n, this.playable())) {
      this.shown += 1;
      const row = this.visible()
        .filter((r) => r.kind !== 'design')
        .at(-1);
      if (announce && row) this.announce(row);
      if (row?.kind === 'signoff') this.phase = 'inquiry';
    }
  }

  private announce(r: TeamLogEvent): void {
    const session_id = this.id;
    if (r.kind === 'radio') this.emit({ type: 'team_radio', session_id, message: rowRadio(r) });
    else if (r.kind === 'change')
      this.emit({ type: 'team_change', session_id, change: rowChange(r) });
    else if (isTestRow(r))
      this.emit({
        type: 'team_test',
        session_id,
        test: rowTest(r, settingsOf(this.full.config)),
      });
    else if (r.kind === 'duty') this.emit({ type: 'team_duty', session_id, duty: rowDuty(r) });
    else if (r.kind === 'handbook')
      this.emit({ type: 'team_handbook', session_id, entry: rowHandbook(r) });
    else if (r.kind === 'turn_end' || r.kind === 'skip')
      this.emit({
        type: 'team_turn',
        session_id,
        turn: {
          seq: r.seq,
          seat: r.seat as TeamRole,
          round: r.data.round as number,
          how:
            r.kind === 'turn_end'
              ? 'end_turn'
              : r.data.reason === 'timeout_not_joined'
                ? 'timeout_not_joined'
                : 'timeout',
        },
      });
    else if (r.kind === 'signoff')
      // The sign-off's phase event carries the sign-off itself, as the server's does.
      this.emit({
        type: 'team_phase',
        session_id,
        seq: r.seq,
        phase: 'inquiry',
        round: r.data.round as number,
        signoff: {
          by:
            typeof r.data.by === 'string' && r.data.by !== 'automatic'
              ? (r.data.by as TeamRole)
              : 'automatic',
          at: r.at,
          design_state: r.data.design_state as number,
          entry_id: typeof r.data.entry_id === 'string' ? r.data.entry_id : '',
          has_note: typeof r.data.note === 'string',
        },
      });
  }

  private step(): void {
    if (this.shown < this.playable()) {
      this.advanceTo(this.shown + 1, true);
      return;
    }
    if (this.phase === 'closed') {
      this.stop();
      return;
    }
    if (this.phase === 'build') this.phase = 'inquiry';
    this.closeIn -= 1;
    if (this.closeIn <= 0) {
      this.phase = 'closed';
      const last = this.rows.at(-1)?.seq ?? 0;
      this.emit({
        type: 'team_phase',
        session_id: this.id,
        seq: last + 1,
        phase: 'closed',
        round: this.full.config.rounds,
      });
    }
  }

  /** The live view as of now. */
  current(): TeamLiveView & { lastSeq: number } {
    const events = this.visible();
    const plain = events.filter((r) => r.kind !== 'design');
    const lastSeq = plain.reduce((m, r) => Math.max(m, r.seq), 0);
    const turns = plain.filter((r) => r.kind === 'turn_end' || r.kind === 'skip');
    const lastTurn = turns.at(-1);
    let round = 1;
    let turn: TeamRole | null = 'aero';
    if (lastTurn) {
      const i = ORDER.indexOf(lastTurn.seat as TeamRole);
      const r = lastTurn.data.round as number;
      const last = i === ORDER.length - 1;
      round = last ? r + 1 : r;
      turn = ORDER[(i + 1) % ORDER.length] ?? null;
      if (last && r >= this.full.config.rounds) {
        round = r;
        turn = 'race_engineer';
      }
    }
    // The race engineer's last turn of the last round leaves the car waiting for its sign-off.
    const phase: TeamPhase =
      this.phase === 'build' &&
      lastTurn?.seat === 'race_engineer' &&
      (lastTurn.data.round as number) >= this.full.config.rounds
        ? 'signoff'
        : this.phase;
    return {
      ...this.full,
      state: {
        phase,
        round,
        turn: phase === 'build' || phase === 'signoff' ? turn : null,
        design_state: events.filter((r) => r.kind === 'design').length - 1,
        radio_messages: plain.filter((r) => r.kind === 'radio').length,
      },
      events,
      lastSeq,
    };
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
