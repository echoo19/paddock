/**
 * A dashboard's only chrome (DESIGN.md section 19): a back button, then the dashboard. No logo, no
 * tabs, no search, no title bar. A compact control the dashboard needs at hand (the guess, the
 * reveal, a Replay button) may sit at the bar's end; never text. Below the bar the dashboard is a
 * column of sections: the KPI row, the primary chart, the grid of secondary charts, the activity.
 */
import { ArrowLeft } from '@phosphor-icons/react';
import type { ReactNode } from 'react';

export function DashShell({
  back,
  controls,
  children,
  testid,
  className = '',
}: {
  back: { href: string; label?: string; testid?: string };
  /** Compact controls at the bar's end. */
  controls?: ReactNode;
  children: ReactNode;
  testid?: string;
  className?: string;
}) {
  const label = back.label ?? 'Back';
  return (
    <div className={`ds ${className}`} data-testid={testid ?? 'dash'}>
      <div className="ds-bar">
        <a
          className="ds-back"
          href={back.href}
          aria-label={label}
          data-testid={back.testid ?? 'dash-back'}
        >
          <ArrowLeft aria-hidden="true" />
          <span className="ds-back__word">{label}</span>
        </a>
        {controls ? <div className="ds-controls">{controls}</div> : null}
      </div>
      <div className="ds-body">{children}</div>
    </div>
  );
}

/** The dashboard's sections in their order and grid. */
export function DashGrid({ children, testid }: { children: ReactNode; testid?: string }) {
  return (
    <div className="ds-grid" data-testid={testid}>
      {children}
    </div>
  );
}

/** A secondary chart's cell in the grid; `span` makes it two columns wide where there are two. */
export function DashCell({
  children,
  span = 1,
  testid,
}: {
  children: ReactNode;
  span?: 1 | 2;
  testid?: string;
}) {
  return (
    <section className={`ds-cell${span === 2 ? ' ds-cell--wide' : ''}`} data-testid={testid}>
      {children}
    </section>
  );
}
