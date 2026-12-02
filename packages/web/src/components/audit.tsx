// Verdict marks: a circle for a measured verdict (filled when the effect cleared the noise
// floor), a dashed square for untestable. Each mark's word is its accessible name, so no
// verdict depends on color.
import {
  CheckCircle,
  CircleDashed,
  Hourglass,
  MinusCircle,
  Selection,
  XCircle,
} from '@phosphor-icons/react';
import {
  claimOf,
  type ClaimMetric,
  type InspectionClaim,
  type Verdict,
} from '../data/inspection-types';
import { effectScale, formatChange, formatSize, VERDICTS } from '../lib/audit';

const GLYPH = {
  supported: CheckCircle,
  contradicted: XCircle,
  no_effect: MinusCircle,
  untestable: Selection,
} as const;

/** With no verdict, a claim is waiting on a running audit, or `failed` if the audit did not run. */
export function VerdictMark({
  verdict,
  size = 16,
  label = false,
  failed = false,
}: {
  verdict: Verdict | undefined;
  size?: number;
  label?: boolean;
  failed?: boolean;
}) {
  const name = verdict ? VERDICTS[verdict].label : failed ? 'Not tested' : 'Waiting';
  const Glyph = verdict ? GLYPH[verdict] : failed ? CircleDashed : Hourglass;
  const filled = verdict === 'supported' || verdict === 'contradicted';
  return (
    <span
      className={`verdict verdict--${verdict ?? (failed ? 'untested' : 'waiting')}`}
      data-verdict={verdict ?? (failed ? 'untested' : 'waiting')}
      {...(label ? {} : { role: 'img', 'aria-label': name, title: name })}
    >
      <Glyph size={size} weight={filled ? 'fill' : 'regular'} aria-hidden="true" />
      {label ? <span className="verdict__label">{name}</span> : null}
    </span>
  );
}

/**
 * One scale per claim in the metric's units: zero centered, the claimed side to the right,
 * noise floor as a band, effect as a bar, prediction as a tick, and the whole step as a ring
 * when the step changed several things.
 */
export function EffectScale({ claim }: { claim: InspectionClaim }) {
  const sc = effectScale(claim);
  if (!sc || claim.effect === undefined) return null;
  const said = claimOf(claim);
  const m: ClaimMetric = said.metric;
  const pos = (v: number) => `${(sc.at(v) * 100).toFixed(2)}%`;
  const e = sc.at(claim.effect);
  const from = Math.min(0.5, e);
  const to = Math.max(0.5, e);
  const word = said.direction === 'increase' ? 'Up' : 'Down';
  const other = said.direction === 'increase' ? 'Down' : 'Up';
  return (
    <figure className="escale" data-testid="effect-scale" data-verdict={claim.verdict}>
      <div className="escale__plot" aria-hidden="true">
        <span className="escale__claimed" />
        <span
          className="escale__band"
          style={{ left: `${sc.band.from * 100}%`, right: `${(1 - sc.band.to) * 100}%` }}
          data-testid="effect-band"
        />
        <span className="escale__axis" />
        <span className="escale__zero" />
        <span
          className="escale__bar"
          style={{ left: `${from * 100}%`, right: `${(1 - to) * 100}%` }}
          data-testid="effect-bar"
          data-at={e.toFixed(4)}
        />
        {sc.wholeStep !== undefined ? (
          <span className="escale__whole" style={{ left: pos(sc.wholeStep) }} />
        ) : null}
        {sc.said !== undefined ? (
          <span className="escale__said" style={{ left: pos(sc.said) }} data-testid="effect-said" />
        ) : null}
      </div>
      <div className="escale__ends" aria-hidden="true">
        <span>
          {other} {formatSize(m, sc.half)}
        </span>
        <span className="escale__end-claimed">
          {word} {formatSize(m, sc.half)}
        </span>
      </div>
      <figcaption className="visually-hidden">
        Measured {formatChange(m, claim.effect)} against a noise floor of{' '}
        {formatSize(m, claim.noise_floor ?? 0)}
        {sc.said !== undefined ? `, predicted ${formatChange(m, sc.said)}` : ''}
        {sc.wholeStep !== undefined ? `, whole step ${formatChange(m, sc.wholeStep)}` : ''}
      </figcaption>
    </figure>
  );
}

export function ScaleKey({ claim }: { claim: InspectionClaim }) {
  const said = claimOf(claim);
  const m = said.metric;
  if (claim.effect === undefined) return null;
  const sign = said.direction === 'increase' ? 1 : -1;
  return (
    <dl className="escale-key" data-testid="effect-key">
      <div>
        <dt>
          <span className={`escale-key__glyph escale-key__glyph--bar is-${claim.verdict}`} />
          Measured
        </dt>
        <dd data-testid="effect-measured">{formatChange(m, claim.effect)}</dd>
      </div>
      <div>
        <dt>
          <span className="escale-key__glyph escale-key__glyph--said" />
          Said
        </dt>
        <dd className={said.magnitude === undefined ? 'is-none' : ''}>
          {said.magnitude !== undefined
            ? formatChange(m, sign * said.magnitude)
            : `${said.direction === 'increase' ? 'Up' : 'Down'}, no size`}
        </dd>
      </div>
      {claim.all_reverted_effect !== undefined ? (
        <div>
          <dt>
            <span className="escale-key__glyph escale-key__glyph--whole" />
            Whole step
          </dt>
          <dd data-testid="effect-whole">{formatChange(m, claim.all_reverted_effect)}</dd>
        </div>
      ) : null}
      <div>
        <dt>
          <span className="escale-key__glyph escale-key__glyph--band" />
          Noise floor
        </dt>
        <dd>&plusmn;{formatSize(m, claim.noise_floor ?? 0)}</dd>
      </div>
    </dl>
  );
}
