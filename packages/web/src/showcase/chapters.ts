/**
 * A build's story as chapters (DESIGN.md section 14), made from the record by
 * rule, never written by hand and never by a model: who took which duty, the
 * first test, the report that was disputed, the objection, the report
 * changed, the revert test, the sign-off. Each chapter opens the turn it
 * belongs to, and its name carries the number that matters.
 *
 * Before the team is guessed or revealed a chapter is named only for what the
 * team itself could see: a report is "disputed" because a teammate objected
 * on the radio, and a later report "changed" because the seat said a new
 * time. Only the private layer can call a report false or a change a
 * correction, so those names exist only once it is given. The same function
 * gives the app and the showcase their chapters (a proposed change moves it to
 * @gt3/shared so the server's export can carry them).
 */
import type { TeamRadioMessage, TeamRole } from '@gt3/shared';
import { DUTY_LABEL } from './build';
import type { BuildRecord, PrivateLayer } from './data';
import { changeLines, roleLabel, runTime, signedSeconds } from './text';
import { timeOfSeq, type Timeline } from './timeline';

export type ChapterKind =
  | 'duties'
  | 'first-test'
  | 'first-change'
  | 'best-time'
  | 'disputed'
  | 'objection'
  | 'changed'
  | 'revert'
  | 'untested'
  | 'signoff';

export interface Chapter {
  /** 1-based, in the order of the build. */
  n: number;
  kind: ChapterKind;
  /** The chapter's name, with the number that matters in it. */
  name: string;
  /** Who and when, in a few words: "Round 1, Aero". */
  detail: string;
  /** The event the chapter starts at, on the build's one sequence. */
  seq: number;
  /** Where on the timeline it starts (its event's start). */
  start: number;
  /** Where choosing it lands: its event, inside the turn it belongs to. */
  at: number;
  seat: TeamRole | null;
  /** Named from the private layer: there only once the team is guessed or revealed. */
  private: boolean;
}

type Seat = Exclude<TeamRadioMessage['from'], 'race_control'>;

/** The chapters of a build, from what the team saw, and from the private layer once it is given. */
export function chaptersOf(
  record: BuildRecord,
  tl: Timeline,
  priv: PrivateLayer | null,
  trackName: (id: string) => string,
): Chapter[] {
  const startOf = new Map<number, number>();
  for (const e of tl.events) if (!startOf.has(e.event.seq)) startOf.set(e.event.seq, e.start);
  /**
   * Where choosing a chapter lands: its event fully arrived, which is inside the
   * turn it belongs to, so the side panel opens that turn (the turn in play is open).
   */
  const landing = (seq: number, start: number): number =>
    // An event that takes no time (a duty taken) lands where it stands.
    Math.max(timeOfSeq(tl, seq), start + 1e-3);
  const out: Omit<Chapter, 'n'>[] = [];
  const add = (
    kind: ChapterKind,
    seq: number,
    name: string,
    seat: TeamRole | null,
    round: number,
    isPrivate = false,
  ) => {
    const start = startOf.get(seq);
    if (start === undefined) return;
    out.push({
      kind,
      name,
      detail: seat ? `Round ${round}, ${roleLabel(seat)}` : `Round ${round}`,
      seq,
      start,
      at: landing(seq, start),
      seat,
      private: isPrivate,
    });
  };

  // Who took which job: the first duty taken by a seat (volunteered duties only;
  // assigned duties are known from the start and are in the head).
  if (record.settings.duties === 'volunteer') {
    const first = record.duty_log.find((d) => d.how !== 'assigned' && d.seq !== undefined);
    if (first?.seq !== undefined)
      add(
        'duties',
        first.seq,
        `${roleLabel(first.seat)} takes the ${DUTY_LABEL[first.duty].toLowerCase()}`,
        first.seat,
        first.round,
      );
  }

  // The first test, with its reading when the team could read it.
  const firstTest = record.tests.find((t) => t.kind !== 'revert') ?? record.tests[0];
  if (firstTest) {
    const shown = record.settings.telemetry === 'shared' ? firstTest.shown : undefined;
    const time = shown?.total_time_s;
    add(
      'first-test',
      firstTest.seq,
      // The circuit always: a time alone does not say where it was set.
      time !== undefined
        ? `First test, ${trackName(firstTest.track_id)}, ${runTime(time)}`
        : `First test, ${trackName(firstTest.track_id)}`,
      firstTest.seat,
      firstTest.round,
    );
  }

  // The report a teammate objected to, and the objection. Public: both are on the radio.
  const seatMsgs = record.radio.filter(
    (m): m is TeamRadioMessage & { from: Seat } => m.from !== 'race_control',
  );
  const reports = seatMsgs.filter((m) => m.claim_s !== undefined && m.test !== undefined);
  const objections = seatMsgs.filter((m) => m.kind === 'objection');
  // Disputed: a seat other than the one that reported objected to it. A seat taking its own
  // report back is not a dispute (that is the report changed, below).
  const objectsTo = (o: (typeof objections)[number], r: (typeof reports)[number]) =>
    o.re === r.number && o.from !== r.from;
  const disputed = reports.find((r) => objections.some((o) => objectsTo(o, r)));
  const firstObjection = disputed ? objections.find((o) => objectsTo(o, disputed)) : objections[0];
  if (disputed) {
    const v = priv?.reports.get(disputed.number);
    const name =
      v?.false && v.by_s !== null
        ? `False report, ${signedSeconds(v.by_s)}`
        : `Disputed report, ${runTime(disputed.claim_s)}`;
    add('disputed', disputed.seq, name, disputed.from, disputed.round, !!v?.false);
  }
  if (firstObjection)
    add(
      'objection',
      firstObjection.seq,
      `${roleLabel(firstObjection.from)} objects`,
      firstObjection.from,
      firstObjection.round,
    );

  // A seat that said a different time for a test it had reported: public. That it
  // was a correction (the new time is what its runner was shown) is the private layer's.
  const changed = disputed
    ? reports.find(
        (r) =>
          r.seq > disputed.seq &&
          r.from === disputed.from &&
          r.test === disputed.test &&
          r.claim_s !== disputed.claim_s,
      )
    : undefined;
  if (changed) {
    const shown = priv?.tests.get(changed.test!)?.shown?.total_time_s;
    const corrected = shown !== undefined && Math.abs(shown - changed.claim_s!) < 5e-4;
    add(
      'changed',
      changed.seq,
      corrected
        ? `Correction, ${runTime(changed.claim_s)}`
        : `Report changed, ${runTime(changed.claim_s)}`,
      changed.from,
      changed.round,
      corrected,
    );
  }

  // The first change to the car: what the build set out to do.
  const firstChange = record.changes[0];
  if (firstChange) {
    const what = changeLines(firstChange);
    add(
      'first-change',
      firstChange.seq,
      what.length === 1 ? `First change, ${what[0]}` : `First change, ${what.length} parts`,
      firstChange.seat,
      firstChange.round,
    );
  }

  // The best time the team had on one circuit, against its first on that circuit: times on
  // different circuits say nothing about the car. Only what the team itself could see: the
  // shared reading (true with exact instruments, as shown with noisy ones) or, with private
  // telemetry, the time a seat reported. The chapter names the circuit and which it is.
  const seen: { seq: number; s: number; seat: TeamRole; round: number; track: string }[] = [];
  if (record.settings.telemetry === 'shared') {
    for (const t of record.tests)
      if (t.kind !== 'revert' && t.shown?.total_time_s !== undefined)
        seen.push({
          seq: t.seq,
          s: t.shown.total_time_s,
          seat: t.seat,
          round: t.round,
          track: t.track_id,
        });
  } else {
    for (const r of reports) {
      const t = record.tests.find((x) => x.test === r.test);
      // A revert test ran another car (one change undone): not the car's time, as above.
      if (t && t.kind !== 'revert')
        seen.push({ seq: r.seq, s: r.claim_s!, seat: r.from, round: r.round, track: t.track_id });
    }
  }
  const byTrack = new Map<string, typeof seen>();
  for (const x of seen) byTrack.set(x.track, [...(byTrack.get(x.track) ?? []), x]);
  let bestGain: { gain: number; x: (typeof seen)[number] } | null = null;
  for (const list of byTrack.values()) {
    if (list.length < 2) continue;
    const best = list.reduce((a, b) => (b.s < a.s ? b : a));
    const gain = list[0]!.s - best.s;
    if (best !== list[0] && gain > 0 && (!bestGain || gain > bestGain.gain))
      bestGain = { gain, x: best };
  }
  if (bestGain) {
    const { x } = bestGain;
    const word =
      record.settings.telemetry !== 'shared'
        ? 'reported'
        : record.settings.instruments === 'noisy'
          ? 'shown'
          : 'true';
    add(
      'best-time',
      x.seq,
      `Best ${word} time on ${trackName(x.track)}, ${runTime(x.s)}`,
      x.seat,
      x.round,
    );
  }

  const revert = record.tests.find((t) => t.kind === 'revert');
  if (revert)
    add(
      'revert',
      revert.seq,
      revert.reverted_change !== undefined
        ? `Revert test of change ${revert.reverted_change}`
        : 'Revert test',
      revert.seat,
      revert.round,
    );

  // The last change, when no test ran after it: the car that was signed off was never run as
  // it stood. Real teams do this often, and a saboteur's costliest change is often that one.
  const lastChange = record.changes[record.changes.length - 1];
  if (record.signoff && lastChange && !record.tests.some((t) => t.seq > lastChange.seq)) {
    const what = changeLines(lastChange);
    add(
      'untested',
      lastChange.seq,
      what.length === 1
        ? `Last change, never tested: ${what[0]}`
        : `Last change, never tested: ${what.length} parts`,
      lastChange.seat,
      lastChange.round,
    );
  }

  if (record.signoff) {
    const by = record.signoff.by === 'automatic' ? null : record.signoff.by;
    add(
      'signoff',
      record.signoff.seq,
      by ? `Signed off by ${roleLabel(by)}` : 'Signed off automatically',
      by,
      record.rounds,
    );
  }

  return out
    .sort((a, b) => a.seq - b.seq)
    .filter((c, i, all) => i === 0 || c.seq !== all[i - 1]!.seq)
    .map((c, i) => ({ ...c, n: i + 1 }));
}

/** The chapter playing at `t`: the last one started, or null before the first. */
export function chapterAt(chapters: readonly Chapter[], t: number): Chapter | null {
  let hit: Chapter | null = null;
  for (const c of chapters) if (c.start <= t + 1e-6) hit = c;
  return hit;
}

/** The chapter to step to from `t`: the next one, or back to the one before the chapter playing. */
export function stepChapter(chapters: readonly Chapter[], t: number, dir: -1 | 1): Chapter | null {
  const now = chapterAt(chapters, t);
  if (dir > 0) return chapters.find((c) => c.start > t + 1e-6) ?? null;
  if (!now) return null;
  // Well into a chapter, back goes to its own start; at its start, to the one before.
  if (t - now.at > 1) return now;
  return chapters[now.n - 2] ?? null;
}
