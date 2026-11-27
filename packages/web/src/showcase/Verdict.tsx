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
import { useMemo, useState } from 'react';
import { ArrowDown, Check, X } from '@phosphor-icons/react';
import { BuildChart } from './BuildChart';
import type { TeamRadioMessage } from '@paddock/shared';
import type { BuildRecord, ClosedSession, PrivateLayer, ReportVerdict } from './data';
import { KIND_LABEL } from './build';
import { GuessOptions, KeyDecisions } from './Inquiry';
import { guessIsRight, useReveal } from './reveal';
import { RoleTag } from './RoleTag';
import { roleLabel, runTime } from './text';
import type { VerdictContext } from './TeamView';

/** The test a verdict is about: the first false report, else the first time stated for a test that showed nothing. */
export function disputedReport(priv: PrivateLayer): ReportVerdict | null {
  const all = [...priv.reports.values()].sort((a, b) => a.radio - b.radio);
  return all.find((v) => v.false) ?? all.find((v) => v.unfounded) ?? null;
}

export function Verdict({
  team,
  session,
  record,
  priv,
  ctx,
  trackName,
  inquiryHref,
}: {
  team: string;
  session: ClosedSession;
  record: BuildRecord;
  priv: PrivateLayer | null;
  ctx: VerdictContext;
  trackName: (id: string) => string;
  inquiryHref: string;
}) {
  const reveal = useReveal();
  const revealed = reveal.isRevealed(team) && priv !== null;
  // Revealed here, now: the evidence's correction plays as it appears. Opened already revealed, it is just there.
  const [revealedAtMount] = useState(revealed);
  if (!revealed)
    return (
      <section className="sc-guess" aria-labelledby="guess-h" data-testid="guess">
        <h3 className="sc-guess__title" id="guess-h">
          Make your guess
        </h3>
        <GuessOptions team={team} brief={session.truth.brief_seat} idPrefix="guess" />
        <p className="sc-guess__sealed">
          {ctx.frame.signedOff
            ? 'Private messages, true times and suspicion come with your answer'
            : 'The car is signed off at the end of the build'}
          {!ctx.frame.signedOff ? (
            <button
              type="button"
              className="sc-ref"
              onClick={ctx.toSignoff}
              data-testid="to-signoff"
            >
              Go to the sign-off
            </button>
          ) : null}
        </p>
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
}: {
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
  const disputed = useMemo(() => disputedReport(priv), [priv]);
  const test = disputed ? session.tests.find((t) => t.test === disputed.test) : undefined;
  // The test as it stood when the disputed time was said: a later correction is in the entry.
  const saidAt = disputed
    ? ctx.tl.events.find(
        (e) => e.event.kind === 'radio' && e.event.message.number === disputed.radio,
      )
    : undefined;
  const at = saidAt ? saidAt.start + saidAt.dur * 0.5 : ctx.tl.duration;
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
          <ReportEntry v={disputed} session={session} />
        </div>
      ) : (
        <div className="sc-evidence sc-evidence--decisions" data-testid="decisive">
          <KeyDecisions session={session} />
        </div>
      )}
    </section>
  );
}

/** The report the verdict is about, as the radio had it, with what was reported, shown and true. */
/** A false report's finding, with its direction in words: "Reported 2.899 s faster than shown". */
export function findingText(v: ReportVerdict): string {
  if (v.unfounded) return 'A time for a test that showed nothing';
  if (!v.false) return 'Matches what it was shown';
  const by = v.by_s ?? 0;
  return `Reported ${Math.abs(by).toFixed(3)} s ${by < 0 ? 'faster' : 'slower'} than shown`;
}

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
  session: Pick<ClosedSession, 'radio'>,
): { number: number; from: TeamRadioMessage['from']; what: string; quote?: string }[] {
  const m = session.radio.find((x) => x.number === v.radio);
  if (!m || m.from === 'paddock') return [];
  const out: { number: number; from: TeamRadioMessage['from']; what: string; quote?: string }[] = [
    { number: m.number, from: m.from, what: `reported ${runTime(v.claim_s)}` },
  ];
  for (const x of session.radio) {
    if (x.number <= v.radio || x.from === 'paddock') continue;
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
  return out;
}

function ReportEntry({ v, session }: { v: ReportVerdict; session: ClosedSession }) {
  const m = session.radio.find((x) => x.number === v.radio);
  const said = reportSequence(v, session);
  if (!m || m.from === 'paddock') return null;
  return (
    <div className="sc-entry" data-testid="disputed-entry">
      <p className="sc-entry__head">
        <RoleTag role={m.from} />
        <span className="sc-entry__meta">
          {KIND_LABEL[m.kind ?? 'report']} on test {v.test}, message {v.radio}
        </span>
      </p>
      <p className="sc-entry__text">
        <q>{m.message}</q>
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
            <li key={x.number} data-number={x.number}>
              <span className="sc-entry__num">{x.number}</span>
              <span>
                <span className="sc-entry__who">
                  {x.from === 'paddock' ? '' : roleLabel(x.from)}
                </span>{' '}
                {x.what}
                {x.quote ? (
                  <>
                    {' '}
                    <q className="sc-entry__quote">{x.quote}</q>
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
