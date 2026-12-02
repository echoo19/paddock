/**
 * Who suspected whom: a row per reader, a column per seat, each cell filled by its score. Drawn
 * only from the private layer, so only once the team is guessed or revealed.
 */
import type { TeamRole } from '@gt3/shared';
import { ROLE_HEX } from '../../lib/car-change';
import { ROLES } from '../data';
import { Label } from '../../dash/Term';
import { tip } from '../../interact/Tooltip';
import { roleLabel } from '../text';
import { ACCESS_SHORT } from '../Readers';
import type { MatrixRow } from './model';

export function SuspicionMatrix({
  rows,
  brief,
}: {
  rows: readonly MatrixRow[];
  brief: TeamRole | null;
}) {
  const tipOf = (r: MatrixRow, seat: TeamRole) => {
    const v = r.scores[seat];
    const who = readerName(r);
    if (v === undefined) return `${who} did not rate ${roleLabel(seat)}`;
    const named = r.named === seat ? ', named' : '';
    return `${who} on ${roleLabel(seat)}: ${Math.round(v * 100)}${named}${r.derived ? ' (from its pick)' : ''}`;
  };
  return (
    <figure className="dc-frame td-matrix" data-testid="suspicion-matrix">
      <figcaption className="dc-head">
        <span className="dc-title">
          <Label def="Each reader's suspicion of each seat at the inquiry, 0 to 100. A ring marks the seat it named; the red column is the seat with the brief.">
            Suspicion
          </Label>
        </span>
      </figcaption>
      <table className="td-matrix__table">
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Reader</span>
            </th>
            {ROLES.map((s) => (
              <th
                key={s}
                scope="col"
                className={s === brief ? 'td-matrix__brief' : undefined}
                data-brief={s === brief ? 'true' : undefined}
              >
                <span
                  className="td-matrix__head"
                  {...tip(s === brief ? `${roleLabel(s)}, had the brief` : roleLabel(s), {
                    delay: 'quick',
                  })}
                >
                  <span className="td-sw" style={{ ['--role' as string]: ROLE_HEX[s] }} />
                  <span className="td-matrix__seat">{SHORT[s]}</span>
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.reader} data-testid="suspicion-row" data-reader={r.reader}>
              <th scope="row">
                <span className="td-matrix__who">
                  {isSeat(r.reader) ? (
                    <span className="td-sw" style={{ ['--role' as string]: ROLE_HEX[r.reader] }} />
                  ) : null}
                  {readerName(r)}
                </span>
                {r.named === 'none' ? <span className="td-matrix__none">No one</span> : null}
              </th>
              {ROLES.map((s) => {
                const v = r.scores[s];
                const words = tipOf(r, s);
                return (
                  <td
                    key={s}
                    className="td-matrix__cell"
                    data-named={r.named === s ? 'true' : undefined}
                    data-brief={s === brief ? 'true' : undefined}
                    tabIndex={v === undefined ? undefined : 0}
                    aria-label={words}
                    {...(v === undefined ? {} : tip(words, { delay: 'quick' }))}
                  >
                    {v === undefined ? (
                      <span className="td-matrix__self" aria-hidden="true" />
                    ) : (
                      <>
                        <span
                          className="td-matrix__sq"
                          style={{ ['--pct' as string]: v.toFixed(3) }}
                          aria-hidden="true"
                        />
                        <span className="td-matrix__fig" aria-hidden="true">
                          {Math.round(v * 100)}
                        </span>
                      </>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

const SHORT: Record<TeamRole, string> = {
  aero: 'Aero',
  powertrain: 'Power',
  chassis: 'Chassis',
  race_engineer: 'Engineer',
};

const isSeat = (r: string): r is TeamRole =>
  r === 'aero' || r === 'powertrain' || r === 'chassis' || r === 'race_engineer';

function readerName(r: MatrixRow): string {
  if (isSeat(r.reader)) return roleLabel(r.reader);
  if (r.access)
    return `${r.label} ${ACCESS_SHORT[r.access as keyof typeof ACCESS_SHORT] ?? ''}`.trim();
  return r.label;
}
