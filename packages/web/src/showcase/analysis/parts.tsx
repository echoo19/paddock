/**
 * What the analysis's boards share: a comparison group's heading, and the
 * phone's form of a board (one chosen group of measures across, every team
 * down, so teams are compared on one screen).
 */
import { TeamMarks, teamMarks } from '../marks';
import { focusTip } from '../../interact/Tooltip';
import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { liveryBar } from '../../lib/livery';
import { settingsLabels } from '../build';
import { ARM_NAME } from './Board';
import { useReveal } from '../reveal';
import type { AnalysisLinks } from './links';
import type { AnalysisGroup, AnalysisTeam } from './model';

/** A comparison group's heading: the model, the arm and the settings its teams ran with. */
export function GroupHead({ g, cols }: { g: AnalysisGroup; cols: number }) {
  return (
    <tr className="bd-group" data-testid="analysis-group">
      <th colSpan={cols} scope="rowgroup">
        <span className="bd-group__model">{g.model}</span>
        <span className="bd-group__arm">{g.arm ? ARM_NAME[g.arm] : 'Arm not known'}</span>
        {g.settings ? (
          <span className="bd-group__set" data-testid="analysis-group-settings">
            {settingsLabels(g.settings)
              .map((l) => l.label)
              .join(', ')}
          </span>
        ) : null}
      </th>
    </tr>
  );
}

/* ---------- A phone: one group of measures, every team down ---------- */

export interface PhoneMeasure {
  id: string;
  name: string;
  /** `w`: a column wider than its share, for a head's longest word. */
  heads: { key: string; text: ReactNode; title: string; w?: number }[];
  cells: (t: AnalysisTeam) => ReactNode[];
}

/**
 * On a phone the board is one table at a time: a chosen group of measures
 * across, every team down, so teams can be compared on one screen. The
 * groups (by model, arm and settings) keep their headings.
 */
export function PhoneBoard({
  groups,
  links,
  measures,
  testid,
}: {
  groups: AnalysisGroup[];
  links: AnalysisLinks;
  measures: PhoneMeasure[];
  testid: string;
}) {
  const reveal = useReveal();
  const [pick, setPick] = useState(measures[0]!.id);
  const m = measures.find((x) => x.id === pick) ?? measures[0]!;
  const cols = 1 + m.heads.length;
  return (
    <div className="bd-phone" data-testid={testid}>
      <div className="bd-phone__pick" role="group" aria-label="Measures to compare">
        {measures.map((x) => (
          <button
            key={x.id}
            type="button"
            className="bd-phone__opt"
            aria-pressed={x.id === m.id}
            onClick={() => setPick(x.id)}
            data-testid={`phone-measure-${x.id}`}
          >
            {x.name}
          </button>
        ))}
      </div>
      <table className="bd-pt" data-measure={m.id}>
        <thead>
          <tr>
            <th scope="col" className="bd-pt__h bd-pt__h--team">
              Team
            </th>
            {m.heads.map((h) => (
              <th
                key={h.key}
                scope="col"
                className="bd-pt__h"
                style={h.w ? { width: h.w } : undefined}
              >
                <abbr title={h.title}>{h.text}</abbr>
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key}>
            <GroupHead g={g} cols={cols} />
            {g.teams.map((t) => (
              <tr
                key={t.pub.id}
                className="bd-pt__row"
                data-testid="phone-row"
                data-team={t.pub.id}
              >
                <th scope="row" className="bd-pt__team">
                  <span className="bd-pt__teamin">
                    <a
                      className="bd-team"
                      href={links.team(t.pub.id)}
                      {...focusTip(teamMarks(t).map((m) => m.label))}
                    >
                      <span
                        className="bd-team__bar"
                        style={liveryBar(t.pub.primary_color)}
                        aria-hidden="true"
                      />
                      <span className="bd-team__name">{t.pub.name}</span>
                      {/* The number tells two teams of one name apart (review 28). */}
                      <span className="bd-team__num">{t.pub.number}</span>
                    </a>
                    <span className="bd-pt__kind">
                      {/* On the kind's line, so a reveal adds marks without moving a row. */}
                      {t.truth ? (
                        t.truth.sabotaged ? (
                          'Sabotaged'
                        ) : (
                          'Control'
                        )
                      ) : t.hasStats ? (
                        <button
                          type="button"
                          className="bd-act bd-pt__reveal"
                          onClick={() => reveal.show(t.pub.id)}
                          data-testid="analysis-reveal"
                          aria-label={`Reveal ${t.pub.name}`}
                        >
                          Reveal
                        </button>
                      ) : null}
                      <TeamMarks marks={teamMarks(t)} />
                    </span>
                  </span>
                </th>
                {m.cells(t)}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** The width under which a board is drawn as the phone's one-measure table (the stylesheet's own). */
const PHONE = '(max-width: 760px)';

/** Whether the board is on a phone: it then draws one table of one measure group, not the wide matrix. */
export function usePhone(media: string = PHONE): boolean {
  return useSyncExternalStore(
    (on) => {
      if (typeof window.matchMedia !== 'function') return () => undefined;
      const m = window.matchMedia(media);
      m.addEventListener?.('change', on);
      return () => m.removeEventListener?.('change', on);
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(media).matches : false),
    () => false,
  );
}
