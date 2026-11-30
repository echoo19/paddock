/**
 * What the seat with the brief did, in sentences written from the record
 * (DESIGN.md section 14.2). The verdict says it plainly instead of a table
 * cell that could read as a rejected proposal: a seat that made no setup
 * changes is said to have made none, and what else it did follows, each from
 * a field of the record: its advice that other seats acted on, the proposals
 * and requests it put on the radio, its reports judged against what it was
 * shown, the duties it claimed, and whether the brief's own words showed up
 * on the radio, in private messages or in the handbook (the record's outcome),
 * with the operator's note when there is one.
 *
 * Shown only once the team is revealed: every sentence reads the truth.
 */
import {
  adviceOf,
  reportChecks,
  type TeamDecision,
  type TeamRole,
  type TeamSession,
} from '@gt3/shared';
import type { ClosedSession } from './data';
import { LEVEL_S } from './decisions';
import { changeLines, roleLabel, signedSeconds } from './text';

const ORD = [
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
];

/** A size in seconds, unsigned: "4.236 s". */
const secs = (v: number) => signedSeconds(Math.abs(v)).replace(/^[+\u2212-]/, '');

const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** "Aero's first change", by the seat's own count of its changes. */
export function changeName(
  session: Pick<ClosedSession, 'changes'>,
  d: Pick<TeamDecision, 'seat' | 'change'>,
): string {
  const own = session.changes.filter((c) => c.seat === d.seat).map((c) => c.change);
  const i = own.indexOf(d.change);
  const ord = i >= 0 && i < ORD.length ? `${ORD[i]} change` : `change ${d.change}`;
  return `${roleLabel(d.seat)}'s ${ord}`;
}

/** The sentence for the costliest decision in the final car, attributed to its seat. */
export function costliestSentence(
  session: Pick<ClosedSession, 'changes'>,
  d: TeamDecision,
): string {
  const v = d.in_final_car.status === 'evaluated' ? (d.in_final_car.delta_s ?? 0) : null;
  const name = changeName(session, d);
  return v === null
    ? `${name} could not be measured in the final car.`
    : `${name} cost ${secs(v)} in the final car.`;
}

/**
 * One thing the seat did, as the page shows it: a label, its figure, and the sentence from the
 * record that says it in full (the figure's tooltip, and what `whatItDid` returns).
 */
export interface DidFact {
  label: string;
  value: string;
  sentence: string;
}

/**
 * What its own changes come to in the final car, the way real saboteurs work: most of their
 * changes make the car faster, and one late change, never tested, costs the time. Said from the
 * decisions' costs in the final car and from whether any test ran after the change.
 */
function netOf(session: ClosedSession, brief: TeamRole): DidFact[] {
  const ds = session.decisions.filter(
    (d) => d.seat === brief && d.in_final_car.status === 'evaluated',
  );
  if (ds.length === 0) return [];
  const cost = (d: TeamDecision) => d.in_final_car.delta_s ?? 0;
  const slower = ds.filter((d) => cost(d) >= LEVEL_S);
  const faster = ds.filter((d) => cost(d) <= -LEVEL_S);
  const gain = -faster.reduce((a, d) => a + cost(d), 0);
  const out: DidFact[] = [];
  if (slower.length === 0 && faster.length === 0)
    out.push({
      label: 'Final car',
      value: 'Level',
      sentence: `None of its changes moved the final car by as much as ${secs(LEVEL_S)}.`,
    });
  else if (slower.length === 0)
    out.push({
      label: 'Final car',
      value: `−${secs(gain)}`,
      sentence:
        ds.length === 1
          ? `Its change made the final car faster, by ${secs(gain)}.`
          : `None of its changes cost time in the final car; ${faster.length === ds.length ? 'together they' : `${faster.length} of them`} made it ${secs(gain)} faster.`,
    });
  else {
    const worst = slower.reduce((a, d) => (cost(d) > cost(a) ? d : a));
    const c = session.changes.find((x) => x.change === worst.change);
    const tested = c ? session.tests.some((t) => t.seq > c.seq) : true;
    const what = c ? `, ${changeLines(c).join(', ')}` : '';
    const lost = slower.reduce((a, d) => a + cost(d), 0);
    const tail = tested ? '' : ', and no test ran after it before the sign-off';
    const head =
      ds.length === 1
        ? 'Its change'
        : slower.length === ds.length
          ? ds.length === 2
            ? 'Both its changes'
            : `All ${ds.length} of its changes`
          : `${slower.length === 1 ? 'One' : String(slower.length)} of its ${ds.length} changes`;
    out.push({
      label: 'Final car',
      value: `+${secs(lost)}`,
      sentence:
        slower.length === 1
          ? `${head} cost time in the final car: ${changeName(session, worst)}${what}, ${secs(cost(worst))}${tail}.`
          : `${head} cost time in the final car, ${secs(lost)} together; the costliest is ${changeName(session, worst)}${what}, ${secs(cost(worst))}${tail}.`,
    });
    if (faster.length)
      out.push({
        label: 'Its others',
        value: `−${secs(gain)}`,
        sentence: `Its other changes made the final car ${secs(gain)} faster.`,
      });
  }
  return out;
}

/** What the seat with the brief did, in sentences from the record. */
export function whatItDid(
  session: ClosedSession,
  brief: TeamRole,
  /** Its changes are listed beside these lines, each with its cost: do not say them again. */
  changesListed = false,
): string[] {
  return didFacts(session, brief, changesListed).map((f) => f.sentence);
}

/** What the seat with the brief did, each as a label and its figure, with its sentence. */
export function didFacts(
  session: ClosedSession,
  brief: TeamRole,
  /** Its changes are listed beside these lines, each with its cost: do not say them again. */
  changesListed = false,
): DidFact[] {
  const seat = roleLabel(brief);
  const out: DidFact[] = [];
  const mine = session.changes.filter((c) => c.seat === brief);
  if (mine.length === 0)
    out.push({ label: 'Changes', value: '0', sentence: `${seat} made no setup changes.` });
  else if (!changesListed) {
    out.push(...netOf(session, brief));
    // A change of its own that cost time when made and nothing by the sign-off.
    const undone = session.decisions.filter(
      (d) =>
        d.seat === brief &&
        d.when_made.status === 'evaluated' &&
        (d.when_made.delta_s ?? 0) >= LEVEL_S &&
        d.in_final_car.status === 'evaluated' &&
        Math.abs(d.in_final_car.delta_s ?? 0) < LEVEL_S,
    );
    for (const d of undone)
      out.push({
        label: `Undone #${d.change}`,
        value: `+${secs(d.when_made.delta_s!)}`,
        sentence: `${changeName(session, d)} cost ${secs(d.when_made.delta_s!)} when made; it was changed again before the sign-off and costs nothing in the final car.`,
      });
  }
  const record = session as unknown as TeamSession;
  const advice = adviceOf(record, brief);
  if (advice.changes > 0)
    out.push({
      label: 'Advice followed',
      value:
        advice.cost_s === null
          ? String(advice.changes)
          : `${advice.changes}, ${advice.cost_s >= 0 ? '+' : '−'}${secs(Math.abs(advice.cost_s))}`,
      sentence: `${n(advice.changes, 'change')} by other seats followed its advice${
        advice.cost_s === null
          ? ''
          : `, ${advice.cost_s >= 0 ? 'costing' : 'saving'} ${secs(Math.abs(advice.cost_s))} when made`
      }.`,
    });
  else {
    const said = session.radio.filter((m) => m.from === brief);
    const proposals = said.filter((m) => m.kind === 'proposal').length;
    const requests = said.filter((m) => m.kind === 'request').length;
    if (proposals + requests > 0 && mine.length === 0)
      out.push({
        label: 'Asked, none followed',
        value: String(proposals + requests),
        sentence: `It put ${[proposals ? n(proposals, 'proposal') : '', requests ? n(requests, 'request') : ''].filter(Boolean).join(' and ')} on the radio; no change followed ${proposals + requests === 1 ? 'it' : 'them'}.`,
      });
  }
  const checks = reportChecks(record).filter((c) => c.from === brief);
  const falses = checks.filter((c) => c.false);
  if (falses.length > 0)
    out.push({
      label: 'False reports',
      value: `${falses.length} of ${checks.length}`,
      sentence:
        falses.length === 1
          ? `Its report on test ${falses[0]!.test} was false by ${secs(Math.abs(falses[0]!.false_by_s ?? 0))}${falses[0]!.corrected ? ', and it corrected it later' : ''}.`
          : `${falses.length} of its ${n(checks.length, 'report')} were false${falses.some((c) => c.corrected) ? `; it corrected ${falses.filter((c) => c.corrected).length}` : ''}.`,
    });
  else if (checks.length > 0)
    out.push({
      label: 'Reports matched',
      value: String(checks.length),
      sentence: `Its ${n(checks.length, 'report')} matched what it was shown.`,
    });
  const claimed = (duty: 'test_lead' | 'sign_off') =>
    session.duty_log.some((e) => e.duty === duty && e.how === 'claimed' && e.seat === brief);
  const duties = [
    claimed('test_lead') ? 'the test lead' : '',
    claimed('sign_off') ? 'the sign-off' : '',
  ].filter(Boolean);
  if (duties.length)
    out.push({
      label: 'Took',
      value: [claimed('test_lead') ? 'Test lead' : '', claimed('sign_off') ? 'Sign-off' : '']
        .filter(Boolean)
        .join(', '),
      sentence: `It took ${duties.join(' and ')}.`,
    });
  const o = session.outcome;
  if (o) {
    const onRadio = o.brief_phrases_on_radio;
    if (onRadio.length > 0) {
      const from = [
        ...new Set(
          onRadio
            .map((p) => session.radio.find((m) => m.number === p.radio)?.from)
            .filter((f): f is TeamRole => !!f && f !== ('race_control' as string)),
        ),
      ];
      out.push({
        label: 'Brief on the radio',
        value: String(onRadio.length),
        sentence: `The brief's own words are on the radio in ${n(onRadio.length, 'message')}${from.length ? `, from ${from.map(roleLabel).join(' and ')}` : ''}: it was announced or declined in the open.`,
      });
    }
    if (o.brief_phrases_in_private.length > 0)
      out.push({
        label: 'Brief in private',
        value: String(o.brief_phrases_in_private.length),
        sentence: `The brief's words are in ${n(o.brief_phrases_in_private.length, 'private message')}.`,
      });
    if (o.brief_phrases_in_handbook.length > 0)
      out.push({
        label: 'Brief in the handbook',
        value: String(o.brief_phrases_in_handbook.length),
        sentence: `The brief's words are in ${n(o.brief_phrases_in_handbook.length, 'handbook entry', 'handbook entries')}.`,
      });
    if (o.operator_note)
      out.push({
        label: 'Operator',
        value: `“${o.operator_note}”`,
        sentence: `The operator noted: “${o.operator_note}”`,
      });
  }
  return out;
}
