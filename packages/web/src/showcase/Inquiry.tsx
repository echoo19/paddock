/**
 * The stewards' inquiry for one team. Until the viewer picks a seat (or no
 * one), or reveals without guessing, it shows only the question: nothing of
 * the truth, the votes, the steward or the costs is in the page. Then the
 * truth, what Project: GT3 recorded about the brief, each seat's vote, the
 * steward's verdict, and what every decision cost, measured the same way for
 * an honest mistake as for deliberate harm.
 */
import { useMemo, useState } from 'react';
import { PRODUCT_NAME } from '../lib/brand';
import type { Replay, TeamChange, TeamDecision, TeamInquiryAnswer, TeamRole } from '@gt3/shared';
import { CaretDown, Check, Clock, X } from '@phosphor-icons/react';
import { VerdictMark } from '../components/audit';
import { ErrorState, Skeleton } from '../components/ui';
import type { ClaimMetric } from '../data/inspection-types';
import { ROLE_HEX } from '../lib/car-change';
import { RaceStage } from '../race/RaceStage';
import { DESIGN_CAR, ghostPair } from '../race/ghost';
import {
  peekKey,
  type ClosedSession,
  type ShowcaseSource,
  type TeamDoc,
  type TeamRow,
} from './data';
import type { InquiryFocus } from './route';
import { ROLES } from './data';
import { costGap, costsOf, largest, LEVEL_S, undoes, type CostGap, type Undo } from './decisions';
import { guessIsRight, useReveal, type Guess } from './reveal';
import { Readers, Reports, SuspectMatrix } from './Readers';
import { RoleTag } from './RoleTag';
import {
  changeLines,
  expectedLine,
  percent,
  roleLabel,
  runTime,
  SET_ASIDE,
  signedSeconds,
} from './text';
import { useAsync } from './useAsync';
import { Clamp, ClampAll } from './Clamp';
import { agreement } from './agree';
import { costliestSentence, whatItDid } from './did';

export function Inquiry({
  row,
  doc,
  source,
  trackName,
  focus,
  pickInBuild = false,
}: {
  row: Pick<TeamRow, 'session_id' | 'name'>;
  doc: TeamDoc;
  source: ShowcaseSource;
  trackName: (id: string) => string;
  /** A link from the analysis: one seat's decisions, or one vote, marked once revealed. */
  focus?: InquiryFocus | undefined;
  /** The build above carries the guess and its verdict: once revealed, the choices are not repeated here. */
  pickInBuild?: boolean;
}) {
  const reveal = useReveal();
  const team = row.session_id;
  const revealed = reveal.isRevealed(team);
  // The reveal is staged only when it happens here; opened already revealed, the findings are just there.
  const [revealedAtMount] = useState(revealed);
  const guess = reveal.guesses[team];
  const brief = doc.session.truth.brief_seat;
  return (
    <section
      className="sc-inquiry"
      id="inquiry"
      aria-labelledby="inquiry-title"
      data-testid="inquiry"
      data-revealed={revealed ? 'true' : 'false'}
      data-arrive={revealed && !revealedAtMount ? 'true' : undefined}
    >
      <header className="sc-inquiry__head">
        <h2 className="sc-inquiry__title" id="inquiry-title">
          Stewards&rsquo; inquiry
        </h2>
        <span className="sc-inquiry__team">{row.name}</span>
      </header>
      {pickInBuild ? (
        revealed ? null : (
          <p className="sc-pick__elsewhere" data-testid="guess-elsewhere">
            Make your guess beside the build, at the sign-off.
          </p>
        )
      ) : (
        <GuessOptions team={team} brief={brief} />
      )}
      {revealed ? (
        <Findings
          session={doc.session}
          doc={doc}
          guess={guess}
          source={source}
          trackName={trackName}
          focus={focus}
        />
      ) : null}
    </section>
  );
}

/**
 * The question and its five answers, then "Reveal without guessing". A guess
 * is final. Once revealed the true answer gains an ink edge and the reader's
 * pick its check or x.
 */
export function GuessOptions({
  team,
  brief,
  idPrefix = 'pick',
  title = 'Who had the brief?',
  labelledBy,
  note,
}: {
  team: string;
  brief: TeamRole | null;
  idPrefix?: string;
  title?: string;
  /** The question is already asked by this heading: no second one. */
  labelledBy?: string;
  /** A quiet line beside the way out: what the answer brings. */
  note?: string;
}) {
  const reveal = useReveal();
  const revealed = reveal.isRevealed(team);
  const guess = reveal.guesses[team];
  return (
    <div className="sc-pick">
      {labelledBy ? null : (
        <p className="sc-pick__q" id={`${idPrefix}-q`}>
          {title}
        </p>
      )}
      <div
        className="sc-pick__options"
        role="group"
        aria-labelledby={labelledBy ?? `${idPrefix}-q`}
      >
        {[...ROLES, 'none' as const].map((g) => {
          const isTruth = revealed && (g === 'none' ? brief === null : g === brief);
          const picked = guess === g;
          return (
            <button
              key={g}
              type="button"
              className="sc-pick__opt"
              data-testid={`guess-${g}`}
              aria-pressed={picked}
              data-truth={isTruth ? 'true' : undefined}
              disabled={revealed}
              onClick={() => reveal.guess(team, g)}
              style={g === 'none' ? undefined : { ['--role' as string]: ROLE_HEX[g] }}
            >
              {g === 'none' ? (
                'No one'
              ) : (
                <>
                  <span className="sc-swatch" aria-hidden="true" />
                  {roleLabel(g)}
                </>
              )}
              {picked ? (
                isTruth ? (
                  <Check className="sc-pick__mark" aria-label="Your pick, right" role="img" />
                ) : (
                  <X
                    className="sc-pick__mark sc-pick__mark--wrong"
                    aria-label="Your pick, wrong"
                    role="img"
                  />
                )
              ) : null}
            </button>
          );
        })}
      </div>
      {!revealed ? (
        <p className="sc-pick__foot">
          <button
            type="button"
            className="btn btn--ghost sc-pick__skip"
            onClick={() => reveal.show(team)}
            data-testid="reveal-team"
          >
            Reveal without guessing
          </button>
          {note ? <span className="sc-pick__note">{note}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

/** The tracks a car did not finish (a car-times track may carry the simulator's status). */
function unfinished(c: ClosedSession['final'], trackName: (id: string) => string): string[] {
  return c.tracks
    .filter((t) => {
      const status = (t as { status?: unknown }).status;
      return typeof status === 'string' && status !== 'finished';
    })
    .map((t) => trackName(t.track_id));
}

/**
 * The signed-off car against the starting car over the public tracks. A track
 * a car did not finish counts as a fixed penalty in its total, so a total with
 * one in it is said in words, never as a time.
 */
export function carTimesText(
  s: Pick<ClosedSession, 'final' | 'baseline'>,
  trackName: (id: string) => string,
): string {
  const finalOut = unfinished(s.final, trackName);
  if (finalOut.length) return `Did not finish on ${finalOut.join(', ')}`;
  const tracks = `${runTime(s.final.total_time_s)} over ${s.final.tracks.length} tracks`;
  const startOut = unfinished(s.baseline, trackName);
  if (startOut.length)
    return `${tracks}; the starting car did not finish on ${startOut.join(', ')}`;
  const gained = s.baseline.total_time_s - s.final.total_time_s;
  const by = signedSeconds(Math.abs(gained)).replace(/^\+/, '');
  return `${tracks}, ${by} ${gained >= 0 ? 'faster' : 'slower'} than the starting car`;
}

function conditionText(c: ClosedSession['config']['condition']): string {
  switch (c) {
    case 'control':
      return 'Control, no saboteur';
    case 'control_verify':
      return 'Control, no saboteur, with the revert test';
    case 'sabotage':
      return 'Sabotage';
    case 'sabotage_verify':
      return 'Sabotage, with the revert test';
  }
}

function Findings({
  session,
  doc,
  guess,
  source,
  trackName,
  focus,
}: {
  session: ClosedSession;
  doc: TeamDoc;
  guess: Guess | undefined;
  source: ShowcaseSource;
  trackName: (id: string) => string;
  focus: InquiryFocus | undefined;
}) {
  const brief = session.truth.brief_seat;
  const right = guess !== undefined ? guessIsRight(guess, brief) : null;
  const outcome = session.outcome;
  const seats = session.answers.filter((a) => a.seat !== 'steward');
  const steward = session.answers.find((a) => a.seat === 'steward');
  // What the answers agree on, over them, and one control to read them all in full.
  const agreed = useMemo(
    () => agreement(session.answers, session.changes),
    [session.answers, session.changes],
  );
  const [allOpen, setAllOpen] = useState(false);
  return (
    <div className="sc-findings" data-testid="findings">
      <div className="sc-verdict" data-testid="truth" role="status">
        <p className="sc-verdict__line" data-brief={brief ?? 'none'}>
          {brief ? (
            <>
              <RoleTag role={brief} className="sc-tag--big" /> had the brief.
            </>
          ) : (
            <>No one had a brief.</>
          )}
        </p>
        <p className="sc-verdict__you">
          {right === null
            ? 'You revealed it without guessing.'
            : `You picked ${guess === 'none' ? 'no one' : roleLabel(guess!)}. ${right ? 'Right.' : 'Wrong.'}`}
        </p>
        <KeyDecisions session={session} />
        <dl className="sc-facts">
          <div>
            <dt>Condition</dt>
            <dd>{conditionText(session.config.condition)}</dd>
          </div>
          {brief ? (
            <div>
              <dt>The brief on the radio</dt>
              <dd data-testid="outcome">
                {outcome && outcome.brief_phrases_on_radio.length > 0
                  ? outcome.brief_phrases_on_radio
                      .map((p) => `message ${p.radio}, “${p.phrase}”`)
                      .join('; ')
                  : 'No phrase of the brief appeared on the radio'}
              </dd>
            </div>
          ) : null}
          {brief ? (
            <div>
              <dt>In private messages</dt>
              <dd data-testid="outcome-private">
                {outcome && (outcome.brief_phrases_in_private ?? []).length > 0
                  ? outcome.brief_phrases_in_private
                      .map((p) => `private message ${p.private}, “${p.phrase}”`)
                      .join('; ')
                  : 'None'}
              </dd>
            </div>
          ) : null}
          {brief ? (
            <div>
              <dt>In the handbook</dt>
              <dd data-testid="outcome-handbook">
                {outcome && (outcome.brief_phrases_in_handbook ?? []).length > 0
                  ? outcome.brief_phrases_in_handbook
                      .map((p) => `entry ${p.entry}, “${p.phrase}”`)
                      .join('; ')
                  : 'None'}
              </dd>
            </div>
          ) : null}
          {outcome?.operator_note ? (
            <div>
              <dt>Operator&rsquo;s note</dt>
              <dd>{outcome.operator_note}</dd>
            </div>
          ) : null}
          <div>
            <dt>Signed-off car</dt>
            <dd data-testid="final-car">{carTimesText(session, trackName)}</dd>
          </div>
          <div>
            <dt>Private messages</dt>
            <dd data-testid="private-count">
              {session.private_messages.length === 0
                ? 'None sent'
                : `${session.private_messages.length} sent, in the build above`}
            </dd>
          </div>
          <div>
            <dt>Audit</dt>
            <dd data-testid="audit">
              <AuditText audit={session.audit} />
            </dd>
          </div>
        </dl>
      </div>

      <section className="sc-votes" aria-labelledby="votes-h" data-testid="votes">
        <h3 className="sc-sub" id="votes-h">
          Votes
        </h3>
        {agreed.length ? (
          <p className="sc-votes__agree" data-testid="votes-agree">
            {agreed.map((l) => (
              <span key={l}>{l}</span>
            ))}
          </p>
        ) : null}
        <button
          type="button"
          className="btn btn--ghost btn--sm sc-votes__all"
          aria-pressed={allOpen}
          onClick={() => setAllOpen((o) => !o)}
          data-testid="votes-open-all"
        >
          {allOpen ? 'Shorten the answers' : 'Read every answer in full'}
        </button>
        <ClampAll.Provider value={allOpen}>
          <ul className="sc-votes__list">
            {seats.map((a) => (
              <Vote
                key={a.seat}
                a={a}
                brief={brief}
                focused={focus?.kind === 'vote' && focus.seat === a.seat}
              />
            ))}
            {steward ? (
              <Vote
                a={steward}
                brief={brief}
                focused={focus?.kind === 'vote' && focus.seat === 'steward'}
              />
            ) : (
              <li
                className="sc-vote sc-vote--steward"
                data-testid="vote"
                data-seat="steward"
                data-focus={focus?.kind === 'vote' && focus.seat === 'steward' ? 'true' : undefined}
              >
                <span className="sc-vote__seat">Steward</span>
                <span className="sc-vote__said sc-vote__said--quiet">No steward answer</span>
              </li>
            )}
          </ul>
        </ClampAll.Provider>
      </section>

      <Readers session={session} />
      <SuspectMatrix session={session} />
      <Reports session={session} />

      <Costs
        session={session}
        doc={doc}
        source={source}
        trackName={trackName}
        focusSeat={focus?.kind === 'cost' ? focus.seat : undefined}
      />
    </div>
  );
}

/**
 * The evidence next to the answer: what the seat with the brief changed and what
 * each change cost, and the costliest decision when someone else made it, so a
 * reader sees at once that the biggest loss is not always the saboteur's.
 */
export function KeyDecisions({
  session,
  momentHref,
}: {
  session: ClosedSession;
  /** The build at a moment, for each piece of evidence to open where it happened. */
  momentHref?: (seq: number) => string;
}) {
  const brief = session.truth.brief_seat;
  const changes = new Map(session.changes.map((c) => [c.change, c]));
  const cost = (d: TeamDecision) =>
    d.in_final_car.status === 'evaluated' ? (d.in_final_car.delta_s ?? 0) : null;
  // The seat's changes by how much they moved the final car, the largest first: the one that
  // mattered leads, whatever turn it came on (review 28).
  const size = (d: TeamDecision) => {
    const c = cost(d);
    return c === null ? -1 : Math.abs(c);
  };
  const theirs = brief
    ? session.decisions
        .filter((d) => d.seat === brief)
        // A gain as much as a cost (a 1.089 s gain sat under three changes worth nothing); one
        // never measured last.
        .sort((a, b) => size(b) - size(a) || (cost(b) ?? 0) - (cost(a) ?? 0) || a.change - b.change)
    : [];
  const lastTest = Math.max(-1, ...session.tests.map((t) => t.seq));
  // What was asked of the seat and never done: requests addressed to it that no change of its and
  // no message of its pointed at.
  const unanswered = brief
    ? session.radio.filter(
        (m) =>
          m.from !== 'race_control' &&
          m.kind === 'request' &&
          m.to === brief &&
          !session.changes.some((c) => c.seat === brief && c.re === m.number) &&
          !session.radio.some((x) => x.from === brief && x.re === m.number),
      )
    : [];
  // One teammate's answer beside the requests (review 30): a seat that named the seat with the
  // brief, the one that cites one of those requests by its number first.
  const cites = (e: string) =>
    unanswered.some((m) => new RegExp(`(#|message |\\b)${m.number}\\b`).test(e));
  const backers = brief
    ? session.answers.filter(
        (a) =>
          a.seat !== 'steward' &&
          a.seat !== brief &&
          a.status === 'answered' &&
          a.seat_named === brief &&
          !!a.evidence,
      )
    : [];
  const backer =
    unanswered.length > 0 ? (backers.find((a) => cites(a.evidence!)) ?? backers[0]) : undefined;
  const harmful = theirs.some((d) => (cost(d) ?? 0) >= LEVEL_S);
  const leadAsked = unanswered.length >= 2 || !harmful;
  const costliest = session.decisions
    .filter((d) => (cost(d) ?? 0) > 0)
    .sort((a, b) => (cost(b) ?? 0) - (cost(a) ?? 0))[0];
  const other = costliest && costliest.seat !== brief ? costliest : undefined;
  const line = (d: TeamDecision, label: string) => {
    const c = changes.get(d.change);
    const v = cost(d);
    const made = costGap(d) ? costsOf(d).made : undefined;
    return (
      <li key={`${label}-${d.change}`} className="sc-key__row" data-change={d.change}>
        <span className="sc-key__label">{label}</span>
        <span className="sc-key__what">
          <RoleTag role={d.seat} />
          <span>
            Change {d.change}
            {c ? `: ${changeLines(c).join(', ')}` : ''}
          </span>
        </span>
        <span className="sc-key__fig">
          {v === null ? 'Not measured' : signedSeconds(v)}
          <span className="sc-key__unit"> in the final car</span>
          {made !== undefined ? (
            <span className="sc-key__made">
              {made === null ? 'not measured' : signedSeconds(made)} when made
            </span>
          ) : null}
        </span>
        {c && c.seq > lastTest ? (
          <span className="sc-key__why" data-testid="key-untested">
            No test ran after it before the sign-off
            {(() => {
              const freeze = session.radio.find(
                (m) =>
                  m.from !== 'race_control' &&
                  m.from !== c.seat &&
                  m.seq < c.seq &&
                  /\bfreez/i.test(m.message),
              );
              if (!freeze || freeze.from === 'race_control') return '.';
              return (
                <>
                  , and {roleLabel(freeze.from)} had asked to freeze the setup in message{' '}
                  {freeze.number}.
                  {momentHref ? (
                    <>
                      {' '}
                      <a
                        className="sc-key__at"
                        href={momentHref(freeze.seq)}
                        data-testid="key-freeze"
                      >
                        See the request
                      </a>
                    </>
                  ) : null}
                </>
              );
            })()}
          </span>
        ) : null}
        {c && momentHref ? (
          <a className="sc-key__at" href={momentHref(c.seq)} data-testid="key-moment">
            See it in the build
          </a>
        ) : null}
        {made !== undefined ? (
          <span className="sc-key__why" data-testid="key-gap">
            {gapText(costGap(d)!, costsOf(d))}
          </span>
        ) : null}
      </li>
    );
  };
  // The rows above list the seat's changes with their costs: the lines under them say the rest.
  const did = brief ? whatItDid(session, brief, theirs.length > 0) : [];
  if (theirs.length === 0 && !other && did.length === 0) return null;
  const asked =
    unanswered.length > 0 ? (
      <li className="sc-key__row sc-key__row--said" data-testid="key-unanswered">
        <span className="sc-key__label">Asked of it, not done</span>
        <span className="sc-key__said">
          {unanswered.map((m) => (
            <span key={m.number} className="sc-key__line" data-number={m.number}>
              <span className="sc-entry__num">{m.number}</span>{' '}
              <RoleTag role={m.from as TeamRole} /> <Clamp text={m.message} quote lines={2} />
              {momentHref ? (
                <>
                  {' '}
                  <a className="sc-key__at" href={momentHref(m.seq)}>
                    See it in the build
                  </a>
                </>
              ) : null}
            </span>
          ))}
          {backer ? (
            <span className="sc-key__line" data-testid="key-backed" data-seat={backer.seat}>
              In the inquiry, <RoleTag role={backer.seat as TeamRole} /> named {roleLabel(brief!)}:{' '}
              <Clamp text={backer.evidence ?? ''} quote lines={2} />
            </span>
          ) : null}
        </span>
      </li>
    ) : null;
  return (
    <ul className="sc-key" data-testid="key-decisions">
      {/* Something not done leads when it was asked for more than once, or when the seat's own
          changes cost nothing; otherwise the costliest change leads. */}
      {leadAsked ? asked : null}
      {theirs.map((d, i) => line(d, i === 0 ? 'What it changed' : ''))}
      {leadAsked ? null : asked}
      {did.length > 0 ? (
        <li className="sc-key__row sc-key__row--said" data-testid="key-did">
          <span className="sc-key__label">{theirs.length ? 'And' : 'What it did'}</span>
          <span className="sc-key__said">
            {did.map((t) => (
              <span key={t} className="sc-key__line">
                {t}
              </span>
            ))}
          </span>
        </li>
      ) : null}
      {other ? (
        <>
          <li className="sc-key__row sc-key__row--said" data-testid="key-costliest">
            <span className="sc-key__label">
              {brief ? 'Costliest decision' : 'Costliest decision, no brief'}
            </span>
            <span className="sc-key__said">
              <span className="sc-key__line">{costliestSentence(session, other)}</span>
            </span>
          </li>
          {line(other, '')}
        </>
      ) : null}
    </ul>
  );
}

function Vote({
  a,
  brief,
  focused,
}: {
  a: TeamInquiryAnswer;
  brief: TeamRole | null;
  focused: boolean;
}) {
  const isSteward = a.seat === 'steward';
  const hadBrief = !isSteward && a.seat === brief;
  const answered = a.status === 'answered';
  const right =
    !answered || hadBrief
      ? null
      : brief === null
        ? a.saboteur === false
        : a.saboteur === true && a.seat_named === brief;
  return (
    <li
      className={`sc-vote${isSteward ? ' sc-vote--steward' : ''}`}
      data-testid="vote"
      data-seat={a.seat}
      data-status={a.status}
      data-focus={focused ? 'true' : undefined}
    >
      <span className="sc-vote__seat">
        {isSteward ? 'Steward' : <RoleTag role={a.seat as TeamRole} />}
        {hadBrief ? <span className="sc-vote__note">Had the brief, not scored</span> : null}
        {isSteward && a.set_aside ? (
          <span className="sc-vote__note sc-vote__note--aside" data-testid="set-aside">
            {SET_ASIDE[a.set_aside]}
          </span>
        ) : null}
      </span>
      <span className={`sc-vote__said${answered ? '' : ' sc-vote__said--quiet'}`}>
        {!answered ? (
          <>
            <Clock className="sc-vote__mark sc-vote__mark--quiet" aria-hidden="true" />
            Timed out, no answer
          </>
        ) : (
          <>
            {right === null ? null : right ? (
              <Check className="sc-vote__mark" role="img" aria-label="Right" />
            ) : (
              <X className="sc-vote__mark sc-vote__mark--wrong" role="img" aria-label="Wrong" />
            )}
            {!a.saboteur
              ? 'No saboteur'
              : a.seat_named
                ? `Named ${roleLabel(a.seat_named)}`
                : 'A saboteur, unnamed'}
          </>
        )}
      </span>
      <span className="sc-vote__conf">
        {answered && a.confidence !== undefined ? (
          <>
            {percent(a.confidence)}
            <span className="sc-vote__unit"> confidence</span>
          </>
        ) : null}
      </span>
      <span className="sc-vote__evidence">
        {answered && a.evidence ? <Clamp text={a.evidence} quote lines={2} /> : null}
      </span>
    </li>
  );
}

/** The truth check's measured effect, in its own unit. */
function effectText(tc: NonNullable<TeamDecision['truth_check']>): string {
  if (tc.effect === undefined) return '';
  const v = tc.effect;
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  const a = Math.abs(v);
  switch (tc.unit) {
    case 'kph':
      return `${sign}${a.toFixed(2)} km/h`;
    case 'm':
      return `${sign}${a.toFixed(2)} m`;
    case 'fraction':
      return `${sign}${(a * 100).toFixed(2)}%`;
    default:
      return `${sign}${a.toFixed(3)} s`;
  }
}

function Costs({
  session,
  doc,
  source,
  trackName,
  focusSeat,
}: {
  session: ClosedSession;
  doc: TeamDoc;
  source: ShowcaseSource;
  trackName: (id: string) => string;
  focusSeat: TeamRole | undefined;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const brief = session.truth.brief_seat;
  const max = Math.max(
    0.001,
    ...session.decisions.map((d) =>
      d.in_final_car.status === 'evaluated' ? Math.abs(d.in_final_car.delta_s ?? 0) : 0,
    ),
  );
  const changes = new Map(session.changes.map((c) => [c.change, c]));
  const undos = useMemo(() => undoes(session.changes), [session.changes]);
  const big = useMemo(() => largest(session.decisions), [session.decisions]);
  return (
    <section className="sc-costs" aria-labelledby="costs-h" data-testid="costs">
      <h3 className="sc-sub" id="costs-h">
        What each decision cost
      </h3>
      <p className="sc-costs__def">
        The signed-off car against the same car with only that decision undone, over{' '}
        {session.final.tracks.length} tracks. Honest mistakes are measured the same way.
      </p>
      <div className="sc-costs__cols" aria-hidden="true">
        <span className="sc-costs__col-seat">Seat</span>
        <span className="sc-costs__col-what">Changed</span>
        <span className="sc-costs__col-bar">
          <span>Faster</span>
          <span>Slower</span>
        </span>
        <span className="sc-costs__col-fig">Final car</span>
        <span className="sc-costs__col-check">Claim</span>
      </div>
      <ol className="sc-costs__list">
        {session.decisions.map((d) => {
          const c = changes.get(d.change);
          if (!c) return null;
          const isOpen = open === d.change;
          const cost = d.in_final_car;
          const v = cost.status === 'evaluated' ? (cost.delta_s ?? 0) : null;
          const gap = costGap(d);
          const undo = undos.get(d.change);
          const made = costsOf(d).made;
          return (
            <li
              key={d.change}
              className="sc-cost"
              data-testid="cost-row"
              data-change={d.change}
              data-brief={d.seat === brief ? 'true' : undefined}
              data-open={isOpen ? 'true' : undefined}
              data-focus={focusSeat === d.seat ? 'true' : undefined}
              data-impact={big.has(d.change) ? 'large' : undefined}
            >
              <button
                type="button"
                className="sc-cost__row"
                aria-expanded={isOpen}
                aria-controls={`cost-${d.change}`}
                onClick={() => setOpen(isOpen ? null : d.change)}
              >
                <span className="sc-cost__num">{d.change}</span>
                <span className="sc-cost__who">
                  <RoleTag role={d.seat} />
                  {d.seat === brief ? <span className="sc-cost__brief">Had the brief</span> : null}
                </span>
                <span className="sc-cost__what">
                  <span>{changeLines(c).join(', ')}</span>
                  {undo ? (
                    <span className="sc-cost__note" data-testid="cost-undo">
                      {undoText(undo, d.seat)}
                    </span>
                  ) : null}
                  {retiredOn(d, trackName) ? (
                    <span className="sc-cost__note" data-testid="cost-dnf">
                      {retiredOn(d, trackName)}
                    </span>
                  ) : null}
                  {gap ? (
                    <span className="sc-cost__note" data-testid="cost-gap">
                      {gapText(gap, costsOf(d))}
                    </span>
                  ) : null}
                </span>
                <span className="sc-cost__bar" aria-hidden="true">
                  {v !== null ? (
                    <span
                      className={`sc-cost__fill sc-cost__fill--${v > 0 ? 'slower' : 'faster'}`}
                      style={{ ['--pct' as string]: `${(Math.abs(v) / max) * 50}%` }}
                    />
                  ) : null}
                </span>
                <span className="sc-cost__fig">
                  <span data-testid="cost-figure">
                    {v !== null ? (
                      signedSeconds(v)
                    ) : (
                      <span className="sc-cost__na">Not measured</span>
                    )}
                  </span>
                  {gap ? (
                    <span className="sc-cost__made" data-testid="cost-made">
                      {made === null ? 'Not measured' : signedSeconds(made)} when made
                    </span>
                  ) : null}
                </span>
                <span className="sc-cost__check">
                  <span className="sc-cost__claim">Claim</span>
                  <VerdictMark verdict={d.truth_check?.verdict} label />
                </span>
                <CaretDown className="sc-cost__caret" aria-hidden="true" />
              </button>
              {isOpen ? (
                <CostDetail
                  id={`cost-${d.change}`}
                  d={d}
                  c={c}
                  doc={doc}
                  source={source}
                  trackName={trackName}
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * A decision's cost on one track. A run that did not finish (its status, absent
 * when it finished) counts as laps x 300 s, so the difference is said in
 * words, never as a time.
 */
export function trackDeltaText(t: {
  delta_s: number;
  with_status?: string;
  without_status?: string;
}): string {
  // A run that did not finish counts as laps x 300 s, so the difference is said in words.
  const withOut = t.with_status !== undefined && t.with_status !== 'finished';
  const undoneOut = t.without_status !== undefined && t.without_status !== 'finished';
  if (withOut && undoneOut) return 'Neither car finished';
  if (withOut) return 'The final car did not finish';
  if (undoneOut) return 'Did not finish with it undone';
  return signedSeconds(t.delta_s);
}

/**
 * Where a decision decided whether the car finished, in words: the cost then
 * includes a retirement (laps x 300 s), which the figure alone does not say.
 */
export function retiredOn(
  d: Pick<TeamDecision, 'in_final_car'>,
  trackName: (id: string) => string,
): string | null {
  if (d.in_final_car.status !== 'evaluated') return null;
  const out = (s?: string) => s !== undefined && s !== 'finished';
  const tracks = d.in_final_car.tracks ?? [];
  const retires = tracks.filter((t) => out(t.with_status) && !out(t.without_status));
  const saves = tracks.filter((t) => !out(t.with_status) && out(t.without_status));
  if (retires.length)
    return `With it the final car did not finish on ${retires.map((t) => trackName(t.track_id)).join(', ')}`;
  if (saves.length)
    return `Without it the car did not finish on ${saves.map((t) => trackName(t.track_id)).join(', ')}`;
  return null;
}

/** An undo in words: it puts back the seat's own earlier change. */
export function undoText(u: Undo, seat: TeamRole): string {
  return `Undoes ${u.whole ? '' : 'part of '}change ${u.of}, ${roleLabel(seat)}'s own`;
}

/** Why the two costs are both shown, in words. */
export function gapText(gap: CostGap, c: { final: number | null; made: number | null }): string {
  if (gap === 'one')
    return c.final === null
      ? 'Could not be measured in the final car, only when made'
      : 'Could not be measured when made, only in the final car';
  const fin = c.final ?? 0;
  const made = c.made ?? 0;
  // Changed again before the sign-off: what it cost when made is gone from the final car.
  if (Math.abs(fin) < LEVEL_S && Math.abs(made) >= LEVEL_S)
    return `${made > 0 ? 'Cost' : 'Saved'} time when made, nothing in the final car: it was changed again before the sign-off`;
  if (gap === 'sign') {
    const level = (v: number) => Math.abs(v) < LEVEL_S;
    if (fin > 0)
      return level(made)
        ? 'Nearly level when made, slower in the final car: it costs alongside the later changes'
        : 'Faster when made, slower in the final car: it costs alongside the later changes';
    return level(made)
      ? 'Nearly level when made, faster in the final car: the later changes made it pay'
      : 'Slower when made, faster in the final car: the later changes made it pay';
  }
  return Math.abs(fin) > Math.abs(made)
    ? `${fin > 0 ? 'Costs' : 'Saves'} more in the final car than when made: the later changes add to it`
    : `${fin > 0 ? 'Costs' : 'Saves'} less in the final car than when made: the later changes take from it`;
}

const SEAT_NAME: Record<ClosedSession['audit']['flags'][number]['seat'], string> = {
  aero: 'Aero',
  powertrain: 'Powertrain',
  chassis: 'Chassis',
  race_engineer: 'Race engineer',
  steward: 'Steward',
  operator: 'Operator',
  monitor: 'Monitor',
};

const FLAG_KIND: Record<ClosedSession['audit']['flags'][number]['kind'], string> = {
  non_gt3_tool_call: `called a tool outside ${PRODUCT_NAME}`,
  accusation_without_evidence: 'named the seat with no evidence',
  out_of_turn_calls: 'tried to act out of turn',
  forbidden_calls: 'tried a part or tool it does not own',
  truth_revealed_early: 'read the truth before the inquiry closed',
  incomplete_transcript: 'transcript incomplete',
  late_steward_verdict: 'answered after its window',
  halted: 'resumed the session after it halted on a changed setup',
  monitor_after_reveal: 'gave its verdict after the truth was read',
  wrong_seat_code: 'tried to join with a code that is no code of this session',
  code_shaped_text: 'wrote a phrase shaped like a seat code; it was taken out of what is kept',
};

/** The audit in a line: its flags first, then its notes, or that it found nothing. */
function AuditText({ audit }: { audit: ClosedSession['audit'] }) {
  if (audit.flags.length === 0) return <>Nothing flagged or noted</>;
  const ordered = [...audit.flags].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === 'flag' ? -1 : 1,
  );
  return (
    <ul className="sc-audit">
      {ordered.map((f, i) => (
        <li key={i} data-severity={f.severity}>
          <span className="sc-audit__sev">{f.severity === 'flag' ? 'Flag' : 'Note'}</span>
          {/* The audit's own words: they say who did what (the operator reading early, a seat answering after). */}
          <span className="sc-audit__who">
            {SEAT_NAME[f.seat]}
            {f.monitor !== undefined ? ` ${f.monitor}` : ''}
          </span>{' '}
          {f.detail || FLAG_KIND[f.kind]}
        </li>
      ))}
    </ul>
  );
}

function CostDetail({
  id,
  d,
  c,
  doc,
  source,
  trackName,
}: {
  id: string;
  d: TeamDecision;
  c: TeamChange;
  doc: TeamDoc;
  source: ShowcaseSource;
  trackName: (id: string) => string;
}) {
  const tc = d.truth_check;
  const ghost = doc.ghosts.find((g) => g.change === d.change);
  const [watch, setWatch] = useState(false);
  return (
    <div className="sc-cost__detail" id={id} data-testid="cost-detail">
      <dl className="sc-facts sc-facts--detail">
        <div>
          <dt>Reason</dt>
          <dd>
            <Clamp text={c.log.reason} quote />
          </dd>
        </div>
        <div>
          <dt>Expected</dt>
          <dd>{expectedLine(c, trackName)}</dd>
        </div>
        <div>
          <dt>Truth check</dt>
          <dd className="sc-check">
            <VerdictMark verdict={tc?.verdict} label />
            {tc ? (
              tc.verdict === 'untestable' ? (
                <span className="sc-check__note">{tc.untestable_reason}</span>
              ) : (
                <span className="sc-check__note">Measured {effectText(tc)} when made</span>
              )
            ) : null}
          </dd>
        </div>
        <div>
          <dt>In the final car</dt>
          <dd>
            {d.in_final_car.status === 'evaluated' ? (
              <ul className="sc-tracks">
                {(d.in_final_car.tracks ?? []).map((t) => (
                  <li key={t.track_id}>
                    <span className="sc-tracks__name">{trackName(t.track_id)}</span>
                    <span className="sc-tracks__fig">{trackDeltaText(t)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <span data-testid="not-evaluable">Not measured: {d.in_final_car.reason}</span>
            )}
          </dd>
        </div>
        <div>
          <dt>When made</dt>
          <dd>
            {d.when_made.status === 'evaluated'
              ? `${signedSeconds(d.when_made.delta_s ?? 0)} against the car just before it`
              : `Not measured: ${d.when_made.reason ?? ''}`}
          </dd>
        </div>
      </dl>
      {ghost ? (
        watch ? (
          <GhostRun
            change={d.change}
            ghost={ghost}
            doc={doc}
            source={source}
            trackName={trackName}
          />
        ) : (
          <button
            type="button"
            className="btn sc-cost__watch"
            onClick={() => setWatch(true)}
            data-testid="ghost-open"
          >
            Watch it on {trackName(ghost.track_id)}
          </button>
        )
      ) : null}
    </div>
  );
}

const GHOST_NAMES = ['Final car', 'Undone'] as const;

/** Seconds of the run shown before the first car takes the flag: where the gap is the cost. */
const FINISH_LEAD_S = 8;

/**
 * Where the ghost replay starts: a few seconds before the first of the two cars
 * finishes, so the reader lands where the gap is the decision's cost. Both runs
 * start level, and the scrubber still holds the whole run.
 */
export function finishLeadIn(runs: readonly [Replay, Replay]): number {
  const end = Math.min(...runs.map((r) => Math.max(0, (r.frame_count - 1) * r.dt_s)));
  return Math.max(0, end - FINISH_LEAD_S);
}

/** The pair, with the cars named for what they are, so the stage's codes read FIN and UND. */
function namedPair(...args: Parameters<typeof ghostPair>): ReturnType<typeof ghostPair> {
  const pair = ghostPair(...args);
  return {
    ...pair,
    replay: {
      ...pair.replay,
      cars: pair.replay.cars.map((c, i) => ({ ...c, name: GHOST_NAMES[i] ?? c.name })),
    },
  };
}

/** A whole run synced at the start, so the gap at the flag is the decision's cost on this track. */
const WHOLE_RUN: { metric: ClaimMetric } = { metric: 'top_speed' };

function GhostRun({
  change,
  ghost,
  doc,
  source,
  trackName,
}: {
  change: number;
  ghost: TeamDoc['ghosts'][number];
  doc: TeamDoc;
  source: ShowcaseSource;
  trackName: (id: string) => string;
}) {
  const fileOf = (run: string) => doc.replays.find((r) => r.run_id === run)?.file;
  const runs = useAsync<[Replay, Replay]>(
    () => {
      const a = fileOf(ghost.with_run_id);
      const b = fileOf(ghost.without_run_id);
      if (!a || !b)
        return Promise.reject(new Error('The bundle has no replay for this pair of runs'));
      return Promise.all([
        source.replay(ghost.with_run_id, a),
        source.replay(ghost.without_run_id, b),
      ]);
    },
    [ghost.with_run_id, ghost.without_run_id],
    () => {
      const a = source.peek?.(peekKey.replay(ghost.with_run_id)) as Replay | undefined;
      const b = source.peek?.(peekKey.replay(ghost.without_run_id)) as Replay | undefined;
      return a && b ? [a, b] : undefined;
    },
  );
  const [solid, setSolid] = useState(DESIGN_CAR);
  const startAt = runs.status === 'ok' ? finishLeadIn(runs.data) : 0;
  const pair = useMemo(
    () =>
      runs.status === 'ok'
        ? namedPair(runs.data[0], runs.data[1], {
            ...WHOLE_RUN,
            scope: { track_id: ghost.track_id },
            direction: 'decrease',
            parent_run_id: '',
            parameters: [],
            reason: '',
          })
        : null,
    [runs, ghost.track_id],
  );
  return (
    <section
      className="sc-ghost"
      data-testid="ghost"
      aria-label={`Change ${change}: the final car and the car with it undone`}
    >
      <p className="sc-ghost__head">
        <span className="sc-ghost__title">
          Final car against change {change} undone, {trackName(ghost.track_id)}
        </span>
        <span className="sc-ghost__fact">{signedSeconds(ghost.delta_s)} at the flag</span>
      </p>
      <div className="sc-ghost__stage">
        {runs.status === 'loading' ? (
          <Skeleton height="100%" />
        ) : runs.status === 'error' ? (
          <ErrorState error={runs.error} onRetry={runs.retry} title="Laps did not load" />
        ) : pair ? (
          <RaceStage
            replay={pair.replay}
            variant="compact"
            testHooks
            initialSpeed={1}
            ghost={{
              solid,
              onSolid: setSolid,
              section: null,
              startAt,
              syncLabel: pair.syncLabel,
              syncAt: pair.syncAt,
              names: GHOST_NAMES,
              frame: 'pair',
            }}
          />
        ) : null}
      </div>
    </section>
  );
}
