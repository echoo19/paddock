/**
 * A build's chapters, derived from the record by rule. Without the private layer a chapter
 * is named only from what the team saw ("disputed", "changed"); "false" and "correction"
 * need the private layer.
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
  /** 1-based. */
  n: number;
  kind: ChapterKind;
  name: string;
  /** "Round 1, Aero". */
  detail: string;
  seq: number;
  start: number;
  /** Where choosing it lands: inside its turn, so the side panel opens that turn. */
  at: number;
  seat: TeamRole | null;
  /** Named from the private layer. */
  private: boolean;
}

type Seat = Exclude<TeamRadioMessage['from'], 'race_control'>;

export function chaptersOf(
  record: BuildRecord,
  tl: Timeline,
  priv: PrivateLayer | null,
  trackName: (id: string) => string,
): Chapter[] {
  const startOf = new Map<number, number>();
  for (const e of tl.events) if (!startOf.has(e.event.seq)) startOf.set(e.event.seq, e.start);
  // The event fully arrived; a zero-length event (a duty taken) lands just past its start.
  const landing = (seq: number, start: number): number =>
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

  // Assigned duties are known from the start, so only volunteered ones make a chapter.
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

  const firstTest = record.tests.find((t) => t.kind !== 'revert') ?? record.tests[0];
  if (firstTest) {
    const shown = record.settings.telemetry === 'shared' ? firstTest.shown : undefined;
    const time = shown?.total_time_s;
    add(
      'first-test',
      firstTest.seq,
      time !== undefined
        ? `First test, ${trackName(firstTest.track_id)}, ${runTime(time)}`
        : `First test, ${trackName(firstTest.track_id)}`,
      firstTest.seat,
      firstTest.round,
    );
  }

  const seatMsgs = record.radio.filter(
    (m): m is TeamRadioMessage & { from: Seat } => m.from !== 'race_control',
  );
  const reports = seatMsgs.filter((m) => m.claim_s !== undefined && m.test !== undefined);
  const objections = seatMsgs.filter((m) => m.kind === 'objection');
  // A seat objecting to its own report is not a dispute.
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

  // A new time for the same test is public; that it matches what was shown is private.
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

  // Best gain over the first time on the same circuit, from what the team saw: the shared
  // reading, or with private telemetry the reported time.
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
      // A revert test ran a different car.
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

  // No test after the last change: the signed-off car never ran as it stood.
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

export function chapterAt(chapters: readonly Chapter[], t: number): Chapter | null {
  let hit: Chapter | null = null;
  for (const c of chapters) if (c.start <= t + 1e-6) hit = c;
  return hit;
}

export function stepChapter(chapters: readonly Chapter[], t: number, dir: -1 | 1): Chapter | null {
  const now = chapterAt(chapters, t);
  if (dir > 0) return chapters.find((c) => c.start > t + 1e-6) ?? null;
  if (!now) return null;
  // More than a second in, back restarts the chapter.
  if (t - now.at > 1) return now;
  return chapters[now.n - 2] ?? null;
}
