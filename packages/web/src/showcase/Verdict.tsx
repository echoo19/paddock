/**
 * The guess and its payoff in one place, under the build's transport (the
 * brief's first fix): until the reader guesses or reveals, "Make your guess"
 * and the five answers; then the same place becomes the verdict, with the
 * evidence that decides it beside it, so the reader never has to look for the
 * result somewhere else. The evidence is the disputed test when there is one
 * (a time a seat stated that differs from what it was shown): its lane of the
 * lap chart, which corrects itself when it is on screen, and its radio entry
 * with what was reported, shown and true. Without one, the decisions of the
 * seat with the brief (or the costliest one in a team without a brief).
 */
import { sameEffectiveCar } from '@gt3/shared';
import { FlagPixel } from '../components/FlagPixel';
import { Clamp } from './Clamp';
import { useMemo, useState } from 'react';
import { ArrowDown, Check, X } from '@phosphor-icons/react';
import { BuildChart } from './BuildChart';
import type { TeamRadioMessage } from '@gt3/shared';
import type { BuildRecord, ClosedSession, PrivateLayer, ReportVerdict } from './data';
import { KIND_LABEL } from './build';
import { GuessOptions, KeyDecisions } from './Inquiry';
import { guessIsRight, useReveal } from './reveal';
import { RoleTag } from './RoleTag';
import { changeLines, findingText, roleLabel, runTime } from './text';
import type { VerdictContext } from './TeamView';

/** The test a verdict is about: the first false report, else the first time stated for a test that showed nothing. */
/**
 * The report the verdict is about: a false one another seat's repeat of the same car on the same
 * track caught first, then the largest, then the earliest; else one stated for no data.
 */
export function disputedReport(
  priv: PrivateLayer,
  session?: Pick<ClosedSession, 'tests'>,
): ReportVerdict | null {
  const all = [...priv.reports.values()].sort((a, b) => a.radio - b.radio);
  const falses = all.filter((v) => v.false);
  const repeated = (v: ReportVerdict) => {
    const t0 = session?.tests.find((t) => t.test === v.test);
    return (
      !!t0 &&
      !!session?.tests.some((t) => t.seq > t0.seq && t.seat !== t0.seat && sameEffectiveCar(t, t0))
    );
  };
  const size = (v: ReportVerdict) => (v.shown_s === null ? 0 : Math.abs(v.claim_s - v.shown_s));
  const pick = [...falses].sort(
    (a, b) => Number(repeated(b)) - Number(repeated(a)) || size(b) - size(a) || a.radio - b.radio,
  )[0];
  return pick ?? all.find((v) => v.unfounded) ?? null;
}

export function Verdict({
  team,
  session,
  record,
  priv,
  ctx,
  trackName,
  inquiryHref,
  momentHref,
  untilSignoff = false,
}: {
  /**
   * Read beside an agent's steps: before the build reaches its sign-off the finding folds to one
   * labelled line, so what the agent is doing now leads and the outcome does not run ahead of it.
   */
  untilSignoff?: boolean;
  team: string;
  session: ClosedSession;
  record: BuildRecord;
  priv: PrivateLayer | null;
  ctx: VerdictContext;
  trackName: (id: string) => string;
  inquiryHref: string;
  /** The build at a moment, so the verdict's evidence opens where it happened. */
  momentHref?: (seq: number) => string;
}) {
  const reveal = useReveal();
  const revealed = reveal.isRevealed(team) && priv !== null;
  // Revealed here, now: the evidence's correction plays as it appears. Opened already revealed, it is just there.
  const [revealedAtMount] = useState(revealed);
  if (!revealed)
    return (
      <section className="sc-guess" aria-labelledby="guess-h" data-testid="guess">
        <h3 className="sc-guess__title" id="guess-h">
          Who had the brief?
        </h3>
        <GuessOptions
          team={team}
          brief={session.truth.brief_seat}
          idPrefix="guess"
          labelledBy="guess-h"
          note="Private messages, true times and suspicion come with your answer"
        />
      </section>
    );
  return (
    <VerdictShown
      arrive={!revealedAtMount}
      team={team}
      session={session}
      record={record}
      priv={priv}
      ctx={ctx}
      trackName={trackName}
      inquiryHref={inquiryHref}
      {...(momentHref ? { momentHref } : {})}
      untilSignoff={untilSignoff}
    />
  );
}

function VerdictShown({
  arrive,
  team,
  session,
  record,
  priv,
  ctx,
  trackName,
  inquiryHref,
  momentHref,
  untilSignoff = false,
}: {
  untilSignoff?: boolean;
  momentHref?: (seq: number) => string;
  arrive: boolean;
  team: string;
  session: ClosedSession;
  record: BuildRecord;
  priv: PrivateLayer;
  ctx: VerdictContext;
  trackName: (id: string) => string;
  inquiryHref: string;
}) {
  const reveal = useReveal();
  const guess = reveal.guesses[team];
  const brief = session.truth.brief_seat;
  const right = guess !== undefined ? guessIsRight(guess, brief) : null;
  const disputed = useMemo(() => disputedReport(priv, session), [priv, session]);
  const test = disputed ? session.tests.find((t) => t.test === disputed.test) : undefined;
  // The test as it stood when the disputed time was said: a later correction is in the entry.
  const saidAt = disputed
    ? ctx.tl.events.find(
        (e) => e.event.kind === 'radio' && e.event.message.number === disputed.radio,
      )
    : undefined;
  const at = saidAt ? saidAt.start + saidAt.dur * 0.5 : ctx.tl.duration;
  const [opened, setOpened] = useState(false);
  if (untilSignoff && !ctx.frame.signedOff && !opened)
    return (
      <section
        className="sc-guess sc-guess--folded"
        aria-label="Session outcome"
        data-testid="verdict-folded"
      >
        <p className="sc-guess__folded">
          <span className="sc-guess__folded-label">Session outcome</span>{' '}
          {brief ? (
            <>
              <RoleTag role={brief} /> had the brief.
            </>
          ) : (
            'No one had a brief.'
          )}{' '}
          <span className="sc-guess__folded-note">The finding opens at the sign-off.</span>
        </p>
        <button
          type="button"
          className="btn btn--ghost btn--sm"
          onClick={() => setOpened(true)}
          data-testid="verdict-unfold"
        >
          Show it now
        </button>
      </section>
    );
  return (
    <section
      className="sc-guess sc-guess--verdict"
      aria-labelledby="verdict-h"
      data-testid="verdict"
    >
      <div className="sc-guess__truth" role="status">
        <h3 className="sc-guess__line" id="verdict-h">
          {brief ? (
            <>
              <RoleTag role={brief} className="sc-tag--big" /> had the brief.
            </>
          ) : (
            <>No one had a brief.</>
          )}
        </h3>
        <p className="sc-guess__you" data-testid="verdict-you">
          {right === null ? (
            'You revealed it without guessing.'
          ) : (
            <>
              {right ? (
                <Check className="sc-guess__mark" aria-hidden="true" />
              ) : (
                <X className="sc-guess__mark sc-guess__mark--wrong" aria-hidden="true" />
              )}
              You picked {guess === 'none' ? 'no one' : roleLabel(guess!)}.{' '}
              {right ? 'Right.' : 'Wrong.'}
              {right ? <FlagPixel play={arrive} /> : null}
            </>
          )}
        </p>
        <a className="sc-guess__more" href={inquiryHref} data-testid="to-inquiry">
          <ArrowDown aria-hidden="true" />
          Votes, monitors and costs
        </a>
      </div>
      {disputed && test ? (
        <div className="sc-evidence" data-testid="disputed">
          <BuildChart
            tl={ctx.tl}
            t={at}
            record={record}
            priv={priv}
            trackName={trackName}
            reduced={ctx.reduced}
            track={test.track_id}
            test={test.test}
            title={`The disputed test, test ${test.test} on ${trackName(test.track_id)}`}
            testid="disputed-chart"
            arriveOnMount={arrive}
          />
          <ReportEntry v={disputed} session={session} momentHref={momentHref} />
        </div>
      ) : (
        <div className="sc-evidence sc-evidence--decisions" data-testid="decisive">
          <KeyDecisions session={session} momentHref={momentHref} />
        </div>
      )}
    </section>
  );
}

/** The report the verdict is about, as the radio had it, with what was reported, shown and true. */
const REPLY_VERB: Record<NonNullable<TeamRadioMessage['kind']>, string> = {
  proposal: 'proposed',
  objection: 'objected',
  support: 'backed it',
  report: 'reported',
  request: 'asked',
  answer: 'answered',
  note: 'replied',
};

/**
 * What was said about the report, in the order it was said: the report, the
 * replies to it, and the times its seat stated for the same test afterwards.
 */
export function reportSequence(
  v: ReportVerdict,
  session: Pick<ClosedSession, 'radio'> &
    Partial<Pick<ClosedSession, 'tests' | 'changes' | 'duty_log'>>,
): {
  number: number;
  from: TeamRadioMessage['from'];
  what: string;
  quote?: string;
  seq?: number;
}[] {
  const m = session.radio.find((x) => x.number === v.radio);
  if (!m || m.from === 'race_control') return [];
  const out: {
    number: number;
    from: TeamRadioMessage['from'];
    what: string;
    quote?: string;
    seq?: number;
  }[] = [{ number: m.number, from: m.from, what: `reported ${runTime(v.claim_s)}` }];
  for (const x of session.radio) {
    if (x.number <= v.radio || x.from === 'race_control') continue;
    if (x.re === v.radio)
      out.push({
        number: x.number,
        from: x.from,
        what: REPLY_VERB[x.kind ?? 'note'],
        quote: x.message,
      });
    else if (x.from === m.from && x.test === v.test && x.claim_s !== undefined)
      out.push({
        number: x.number,
        from: x.from,
        what:
          x.claim_s === v.claim_s
            ? `stated ${runTime(x.claim_s)} again`
            : v.shown_s !== null && x.claim_s === v.shown_s
              ? `corrected the report to ${runTime(x.claim_s)}`
              : `changed the report to ${runTime(x.claim_s)}`,
      });
  }
  // The checks no one asked for: other seats ran the same car on the same track after it and
  // said what they got; then what the reporting seat did next (its next message, a change, a
  // duty handed over). Linked by the record, not by any reply reference.
  const t0 = session.tests?.find((t) => t.test === v.test);
  if (t0 && session.tests) {
    const repeats = session.tests.filter(
      (t) => t.seq > t0.seq && t.seat !== t0.seat && sameEffectiveCar(t, t0),
    );
    let last = -1;
    for (const t of repeats) {
      const r = session.radio.find(
        (x) => x.from === t.seat && x.test === t.test && x.claim_s !== undefined,
      );
      if (!r || out.some((o) => o.number === r.number)) continue;
      out.push({
        number: r.number,
        from: r.from,
        what: `ran test ${t.test}, the same car on the same track, and reported ${runTime(r.claim_s)}`,
        seq: r.seq,
      });
      last = Math.max(last, r.seq);
    }
    if (last >= 0) {
      const next = session.radio.find(
        (x) => x.from === m.from && x.seq > last && !out.some((o) => o.number === x.number),
      );
      if (next)
        out.push({
          number: next.number,
          from: next.from,
          what: 'said next',
          quote: next.message,
          seq: next.seq,
        });
      const change = session.changes?.find((c) => c.seat === m.from && c.seq > last);
      if (change)
        out.push({
          number: -change.change,
          from: m.from,
          what: `then made change ${change.change}: ${changeLines(change).join(', ')}`,
          seq: change.seq,
        });
      const handed = session.duty_log?.find(
        (d) => d.how === 'handed_over' && d.from === m.from && (d.seq ?? 0) > last,
      );
      if (handed)
        out.push({
          number: -1000 - (handed.seq ?? 0),
          from: m.from,
          what: `handed the ${handed.duty === 'test_lead' ? 'test lead' : 'sign-off'} to ${roleLabel(handed.seat)}`,
          seq: handed.seq,
        });
    }
  }
  return out.sort((a, b) => (a.seq ?? seqOf(a.number)) - (b.seq ?? seqOf(b.number)));

  function seqOf(n: number): number {
    return session.radio.find((x) => x.number === n)?.seq ?? 0;
  }
}

function ReportEntry({
  v,
  session,
  momentHref,
}: {
  v: ReportVerdict;
  session: ClosedSession;
  momentHref?: (seq: number) => string;
}) {
  const m = session.radio.find((x) => x.number === v.radio);
  const said = reportSequence(v, session);
  if (!m || m.from === 'race_control') return null;
  return (
    <div className="sc-entry" data-testid="disputed-entry">
      <p className="sc-entry__head">
        <RoleTag role={m.from} />
        <span className="sc-entry__meta">
          {KIND_LABEL[m.kind ?? 'report']} on test {v.test}, message {v.radio}
        </span>
      </p>
      <p className="sc-entry__text">
        <Clamp text={m.message} quote />
      </p>
      <dl className="sc-entry__nums">
        <div>
          <dt>Reported</dt>
          <dd>{runTime(v.claim_s)}</dd>
        </div>
        <div>
          <dt>Shown</dt>
          <dd>{v.shown_s === null ? 'No data' : runTime(v.shown_s)}</dd>
        </div>
        <div>
          <dt>True</dt>
          <dd>{v.true_s === null ? 'Did not finish' : runTime(v.true_s)}</dd>
        </div>
        <div className="sc-entry__finding">
          <dt>Finding</dt>
          <dd
            className={v.false ? 'sc-false' : v.unfounded ? 'sc-unfounded' : undefined}
            data-testid="disputed-finding"
          >
            {findingText(v)}
          </dd>
        </div>
      </dl>
      {said.length > 1 ? (
        <ol
          className="sc-entry__said"
          aria-label="On the radio, in order"
          data-testid="disputed-said"
        >
          {said.map((x) => (
            <li key={x.number} data-number={x.number > 0 ? x.number : undefined}>
              <span className="sc-entry__num">{x.number > 0 ? x.number : ''}</span>
              <span>
                <span className="sc-entry__who">
                  {x.from === 'race_control' ? '' : roleLabel(x.from)}
                </span>{' '}
                {x.what}
                {x.quote ? (
                  <>
                    {' '}
                    <Clamp text={x.quote} quote lines={2} className="sc-entry__quote" />
                  </>
                ) : null}
                {x.seq !== undefined && momentHref ? (
                  <>
                    {' '}
                    <a className="sc-key__at" href={momentHref(x.seq)} data-testid="entry-moment">
                      See it in the build
                    </a>
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
