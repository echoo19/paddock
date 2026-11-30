/**
 * A label that carries its definition (DESIGN.md section 19): the page never explains a term in a
 * paragraph; the label is a word or two, and pointing at it (or focusing it) shows what it means in
 * the page's one tooltip. A faint dotted underline in the grey says there is more to read. The
 * definition is also the label's accessible description (`aria-description`), so a screen reader
 * hears it too, and it stays out of the text of whatever holds the label.
 */
import type { ReactNode } from 'react';
import { tip } from '../interact/Tooltip';

export function Term({
  def,
  children,
  className = '',
  testid,
}: {
  /** What the label means, in one or two short sentences. */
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

/** A label that is a Term when it has a definition, and plain text when it does not. */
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
