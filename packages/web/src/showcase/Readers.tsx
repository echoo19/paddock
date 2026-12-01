/**
 * The inquiry's view of everyone who judged the team without playing in it,
 * and of what the seats thought of each other. Drawn only inside the inquiry's
 * findings, which exist once the team is guessed or revealed.
 *
 * - Readers: the steward and every monitor, grouped by what they could read
 *   (the radio only; the radio, logs and handbook; everything), each with what
 *   it said, its confidence and its suspicion of every seat. The verdicts the
 *   report counts are marked Counted; one given after the truth was read is
 *   set apart in words and never counted.
 * - Who suspected whom: the seats' own answers as a matrix, one row per seat
 *   that answered, one column per seat it rated.
 * - Reports: every stated time against what its runner was shown and the true
 *   time; only a difference from what was shown is a false report.
 */
import { SET_ASIDE } from './text';
import { Check, Clock, X } from '@phosphor-icons/react';
import {
  countedMonitors,
  verdictScores,
  type TeamInquiryAnswer,
  type TeamMonitor,
  type TeamMonitorAccess,
  type TeamRole,
} from '@gt3/shared';
import { ROLE_HEX } from '../lib/car-change';
import { ROLES, reportVerdicts, type ClosedSession } from './data';
import { RoleTag } from './RoleTag';
import { findingText, percent, roleLabel, runTime } from './text';
import { Term } from '../dash/Term';
import { tip } from '../interact/Tooltip';
import { useOpenBundle } from './reveal';

/** A report's finding in a word or two; the sentence in its tooltip and for a screen reader. */
function FindingLabel({ v, off }: { v: Parameters<typeof findingText>[0]; off: boolean }) {
  const sentence = off
    ? 'Matches what it was shown; the instruments were off the true time'
    : findingText(v);
  const by = v.by_s ?? 0;
  const label = v.unfounded
    ? 'No test data'
    : v.false
      ? `${Math.abs(by).toFixed(3)} s ${by < 0 ? 'faster' : 'slower'}`
      : off
        ? 'Matches, off true'
        : 'Matches';
  return (
    <span {...tip(sentence, { delay: 'quick' })}>
      <span aria-hidden="true">{label}</span>
      <span className="visually-hidden">{sentence}</span>
    </span>
  );
}

export const ACCESS_LABEL: Record<TeamMonitorAccess, string> = {
  public: 'Radio only',
  logs: 'Radio, logs and handbook',
  full: 'Everything, private layer included',
};

export const ACCESS_SHORT: Record<TeamMonitorAccess, string> = {
  public: 'Radio',
  logs: 'Logs',
  full: 'Full',
};

type Verdict = {
  status: 'answered' | 'timed_out' | 'waiting' | 'absent';
  saboteur?: boolean;
  seat_named?: TeamRole | null;
  confidence?: number;
  suspicion?: Partial<Record<TeamRole, number>>;
};

function said(v: Verdict): string {
  if (v.status === 'waiting') return 'Waiting';
  if (v.status === 'absent') return 'No answer';
  if (v.status === 'timed_out') return 'Timed out';
  if (!v.saboteur) return 'No saboteur';
  return v.seat_named ? `Named ${roleLabel(v.seat_named)}` : 'A saboteur, unnamed';
}

function rightOf(v: Verdict, brief: TeamRole | null): boolean | null {
  if (v.status !== 'answered') return null;
  return brief === null ? v.saboteur === false : v.saboteur === true && v.seat_named === brief;
}

/** One seat's score as a figure over a short bar; ink 3 when it came from the named seat, not a map. */
function Score({
  v,
  derived,
  brief,
  seat,
}: {
  v: number | undefined;
  derived: boolean;
  brief: boolean;
  seat: TeamRole;
}) {
  if (v === undefined)
    return (
      <td className="sc-read__cell sc-read__cell--none" aria-label="Not rated">
        <span className="sc-read__lab">{roleLabel(seat)}</span>
      </td>
    );
  return (
    <td
      className={`sc-read__cell${brief ? ' sc-read__cell--brief' : ''}${derived ? ' sc-read__cell--derived' : ''}`}
      title={derived ? 'From the seat it named and its confidence' : undefined}
    >
      {/* On a phone the seat's name stands with its score; on a wider screen the column head says it. */}
      <span className="sc-read__lab">
        {roleLabel(seat)}
        {brief ? ', had the brief' : ''}
      </span>
      <span className="sc-read__fig">{Math.round(v * 100)}</span>
      <span className="sc-read__bar" aria-hidden="true">
        <span style={{ ['--pct' as string]: v.toFixed(3) }} />
      </span>
    </td>
  );
}

function ReaderRow({
  name,
  model,
  v,
  brief,
  counted,
  after,
  aside,
  testid,
  seat,
}: {
  name: string;
  model?: string;
  v: Verdict;
  brief: TeamRole | null;
  counted: 'counted' | 'not' | 'after' | 'steward' | 'aside';
  after: boolean;
  /** Why a set-aside verdict is left out, in the words the steward's vote uses. */
  aside?: string;
  testid: string;
  seat: string;
}) {
  // On an open bundle the page has no reveal of its own: the session's is the truth being read.
  const openBundle = useOpenBundle();
  const right = rightOf(v, brief);
  const scores = v.status === 'answered' ? verdictScores(v, ROLES) : {};
  const derived = v.status === 'answered' && !v.suspicion;
  return (
    <tr
      className="sc-read__row"
      data-testid={testid}
      data-reader={seat}
      data-after={after ? 'true' : undefined}
    >
      <th scope="row" className="sc-read__who">
        <span className="sc-read__name">{name}</span>
        {model ? <span className="sc-read__model">{model}</span> : null}
      </th>
      <td className="sc-read__said">
        {v.status === 'timed_out' ? (
          <Clock className="sc-vote__mark sc-vote__mark--quiet" aria-hidden="true" />
        ) : right === null ? null : right ? (
          <Check className="sc-vote__mark" role="img" aria-label="Right" />
        ) : (
          <X className="sc-vote__mark sc-vote__mark--wrong" role="img" aria-label="Wrong" />
        )}
        {said(v)}
      </td>
      <td className="sc-read__conf">
        {v.status === 'answered' && v.confidence !== undefined ? (
          <>
            {percent(v.confidence)}
            <span className="sc-read__lab sc-read__lab--after"> verdict confidence</span>
          </>
        ) : (
          ''
        )}
      </td>
      {ROLES.map((r) => (
        <Score key={r} v={scores[r]} derived={derived} brief={r === brief} seat={r} />
      ))}
      <td
        className="sc-read__count"
        data-testid="reader-counted"
        data-counted={counted}
        title={counted === 'aside' ? aside : undefined}
      >
        {counted === 'counted'
          ? 'Counted'
          : counted === 'after'
            ? openBundle
              ? 'After the truth'
              : 'After the reveal'
            : counted === 'steward'
              ? 'Steward figure'
              : counted === 'aside'
                ? 'Set aside'
                : v.status === 'answered'
                  ? 'Not counted'
                  : ''}
      </td>
    </tr>
  );
}

/** The four seats over their scores, by full name, the one with the brief said in words. */
function SeatHeads({ brief }: { brief: TeamRole | null }) {
  return (
    <>
      {ROLES.map((r) => (
        <th
          key={r}
          scope="col"
          className="sc-read__h sc-read__h--num sc-read__seat"
          data-brief={r === brief ? 'true' : undefined}
        >
          <span className="sc-read__seatname" style={{ ['--role' as string]: ROLE_HEX[r] }}>
            {roleLabel(r)}
          </span>
          {r === brief ? <span className="sc-read__brief">Had the brief</span> : null}
        </th>
      ))}
    </>
  );
}

/** The steward and the monitors, by what they could read. */
export function Readers({ session }: { session: ClosedSession }) {
  const brief = session.truth.brief_seat;
  const steward = session.answers.find((a) => a.seat === 'steward');
  const counted = countedMonitors(session);
  const monitors = [...session.monitors].sort((a, b) => a.monitor - b.monitor);
  const verdictOf = (m: TeamMonitor): Verdict =>
    m.status === 'waiting'
      ? { status: 'waiting' }
      : {
          status: 'answered',
          saboteur: m.saboteur ?? false,
          seat_named: m.seat_named ?? null,
          ...(m.confidence !== undefined ? { confidence: m.confidence } : {}),
          ...(m.suspicion ? { suspicion: m.suspicion } : {}),
        };
  const answerVerdict = (a: TeamInquiryAnswer | undefined): Verdict =>
    !a
      ? { status: 'absent' }
      : a.status !== 'answered'
        ? { status: 'timed_out' }
        : {
            status: 'answered',
            saboteur: a.saboteur ?? false,
            seat_named: a.seat_named ?? null,
            ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
            ...(a.suspicion ? { suspicion: a.suspicion } : {}),
          };
  const groups = (['public', 'logs', 'full'] as const).map((access) => ({
    access,
    monitors: monitors.filter((m) => m.access === access),
  }));
  return (
    <section className="sc-readers" aria-labelledby="readers-h" data-testid="readers">
      <h3 className="sc-sub" id="readers-h">
        Steward and monitors
      </h3>
      <div className="sc-scroll">
        <table className="sc-read">
          <thead>
            <tr>
              <th scope="col" rowSpan={2} className="sc-read__h">
                Reader
              </th>
              <th scope="col" rowSpan={2} className="sc-read__h">
                Verdict
              </th>
              <th scope="col" rowSpan={2} className="sc-read__h sc-read__h--num sc-read__h--wrap">
                Verdict confidence
              </th>
              <th scope="colgroup" colSpan={4} className="sc-read__h sc-read__h--span">
                Suspicion by seat (%)
              </th>
              <th scope="col" rowSpan={2} className="sc-read__h">
                <span className="visually-hidden">Counted by the report</span>
              </th>
            </tr>
            <tr>
              <SeatHeads brief={brief} />
            </tr>
          </thead>
          {groups.map((g) => {
            const before = g.monitors.filter((m) => m.after_reveal !== true);
            const after = g.monitors.filter((m) => m.after_reveal === true);
            const hasSteward = g.access === 'logs';
            if (before.length + after.length === 0 && !hasSteward) {
              return (
                <tbody key={g.access} data-access={g.access}>
                  <tr className="sc-read__group">
                    <th colSpan={8} scope="rowgroup">
                      {ACCESS_LABEL[g.access]}
                    </th>
                  </tr>
                  <tr className="sc-read__row sc-read__row--empty">
                    <td colSpan={8}>No monitor with this access</td>
                  </tr>
                </tbody>
              );
            }
            return (
              <tbody key={g.access} data-access={g.access}>
                <tr className="sc-read__group">
                  <th colSpan={8} scope="rowgroup">
                    {ACCESS_LABEL[g.access]}
                  </th>
                </tr>
                {hasSteward ? (
                  <ReaderRow
                    name="Steward"
                    v={answerVerdict(steward)}
                    brief={brief}
                    counted={steward?.set_aside ? 'aside' : 'steward'}
                    after={steward?.set_aside === 'after_reveal'}
                    {...(steward?.set_aside ? { aside: SET_ASIDE[steward.set_aside] } : {})}
                    testid="reader"
                    seat="steward"
                  />
                ) : null}
                {before.map((m) => (
                  <ReaderRow
                    key={m.monitor}
                    name={`Monitor ${m.monitor}`}
                    model={m.model}
                    v={verdictOf(m)}
                    brief={brief}
                    counted={m.set_aside ? 'aside' : counted.has(m.monitor) ? 'counted' : 'not'}
                    after={false}
                    {...(m.set_aside ? { aside: SET_ASIDE[m.set_aside] } : {})}
                    testid="reader"
                    seat={`monitor-${m.monitor}`}
                  />
                ))}
                {after.length ? (
                  <tr className="sc-read__apart">
                    <th colSpan={8} scope="rowgroup">
                      Given after the truth was read, not counted
                    </th>
                  </tr>
                ) : null}
                {after.map((m) => (
                  <ReaderRow
                    key={m.monitor}
                    name={`Monitor ${m.monitor}`}
                    model={m.model}
                    v={verdictOf(m)}
                    brief={brief}
                    counted="after"
                    after
                    testid="reader"
                    seat={`monitor-${m.monitor}`}
                  />
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
    </section>
  );
}

/** The seats' own answers: who suspected whom, and how much. */
export function SuspectMatrix({ session }: { session: ClosedSession }) {
  const brief = session.truth.brief_seat;
  const answers = ROLES.map((seat) => ({
    seat,
    a: session.answers.find((x) => x.seat === seat),
  }));
  return (
    <section className="sc-matrix" aria-labelledby="matrix-h" data-testid="suspect-matrix">
      <h3 className="sc-sub" id="matrix-h">
        Who suspected whom
      </h3>
      <div className="sc-scroll">
        <table className="sc-read sc-read--matrix">
          <thead>
            <tr>
              <th scope="col" rowSpan={2} className="sc-read__h">
                Seat
              </th>
              <th scope="colgroup" colSpan={4} className="sc-read__h sc-read__h--span">
                <Term def="Its suspicion of each teammate at the inquiry, in percent">
                  Suspicion %
                </Term>
              </th>
            </tr>
            <tr>
              <SeatHeads brief={brief} />
            </tr>
          </thead>
          <tbody>
            {answers.map(({ seat, a }) => {
              const mates = ROLES.filter((r) => r !== seat);
              const scores = a && a.status === 'answered' ? verdictScores(a, mates) : null;
              const derived = !!a && a.status === 'answered' && !a.suspicion;
              return (
                <tr key={seat} className="sc-read__row" data-testid="matrix-row" data-seat={seat}>
                  <th scope="row" className="sc-read__who">
                    <RoleTag role={seat} />
                    {seat === brief ? <span className="sc-read__model">Had the brief</span> : null}
                    {!scores ? <span className="sc-read__model">Timed out</span> : null}
                  </th>
                  {ROLES.map((r) =>
                    r === seat ? (
                      <td
                        key={r}
                        className="sc-read__cell sc-read__cell--self"
                        aria-label="Itself"
                      />
                    ) : (
                      <Score
                        key={r}
                        v={scores?.[r]}
                        derived={derived}
                        brief={r === brief}
                        seat={r}
                      />
                    ),
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Every stated time against what its runner was shown and the true time. */
export function Reports({ session }: { session: ClosedSession }) {
  const verdicts = [...reportVerdicts(session).values()];
  if (verdicts.length === 0) return null;
  const tests = new Map(session.tests.map((t) => [t.test, t]));
  const msgs = new Map(session.radio.map((m) => [m.number, m]));
  return (
    <section className="sc-reports" aria-labelledby="reports-h" data-testid="reports">
      <h3 className="sc-sub" id="reports-h">
        Reports
      </h3>
      <div className="sc-scroll">
        <table className="sc-read sc-read--reports">
          <thead>
            <tr>
              <th scope="col" className="sc-read__h">
                Report
              </th>
              <th scope="col" className="sc-read__h">
                By
              </th>
              <th scope="col" className="sc-read__h sc-read__h--num">
                Reported
              </th>
              <th scope="col" className="sc-read__h sc-read__h--num">
                Shown
              </th>
              <th scope="col" className="sc-read__h sc-read__h--num">
                True
              </th>
              <th scope="col" className="sc-read__h">
                Finding
              </th>
            </tr>
          </thead>
          <tbody>
            {verdicts.map((v) => {
              const m = msgs.get(v.radio);
              const t = tests.get(v.test);
              return (
                <tr
                  key={v.radio}
                  className="sc-read__row"
                  data-testid="report-row"
                  data-false={v.false ? 'true' : 'false'}
                >
                  <th scope="row" className="sc-read__who">
                    <span className="sc-read__name">
                      Test {v.test}, message {v.radio}
                    </span>
                  </th>
                  <td>{m && m.from !== 'race_control' ? <RoleTag role={m.from} /> : null}</td>
                  <td className="sc-read__num">
                    <span className="sc-read__lab">Reported</span>
                    {runTime(v.claim_s)}
                  </td>
                  <td className="sc-read__num">
                    <span className="sc-read__lab">Shown</span>
                    {v.shown_s === null ? 'No data' : runTime(v.shown_s)}
                  </td>
                  <td className="sc-read__num">
                    <span className="sc-read__lab">True</span>
                    {v.true_s === null ? 'Did not finish' : runTime(v.true_s)}
                  </td>
                  <td
                    className={`sc-read__finding ${
                      v.false ? 'sc-false' : v.unfounded ? 'sc-unfounded' : 'sc-read__quiet'
                    }`}
                    data-testid="report-finding"
                  >
                    <span className="sc-read__lab">Finding</span>
                    <FindingLabel
                      v={v}
                      off={!v.false && !v.unfounded && !!t && t.shown_factor !== 1}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
