/** A dashboard's only chrome: a back button and, at the bar's end, compact controls. */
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

export function DashGrid({ children, testid }: { children: ReactNode; testid?: string }) {
  return (
    <div className="ds-grid" data-testid={testid}>
      {children}
    </div>
  );
}

/** `span` makes it two columns wide where there are two. */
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
