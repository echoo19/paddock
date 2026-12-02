/**
 * A label whose definition shows in the tooltip and is its `aria-description`, so it stays out of
 * the text of whatever holds the label.
 */
import type { ReactNode } from 'react';
import { tip } from '../interact/Tooltip';

export function Term({
  def,
  children,
  className = '',
  testid,
}: {
  def: string;
  children: ReactNode;
  className?: string;
  testid?: string;
}) {
  return (
    <span
      className={`term ${className}`}
      tabIndex={0}
      aria-description={def}
      data-testid={testid}
      {...tip(def, { delay: 'quick' })}
    >
      {children}
    </span>
  );
}

export function Label({
  def,
  children,
  className = '',
}: {
  def?: string | undefined;
  children: ReactNode;
  className?: string;
}) {
  return def ? (
    <Term def={def} className={className}>
      {children}
    </Term>
  ) : (
    <span className={className}>{children}</span>
  );
}
