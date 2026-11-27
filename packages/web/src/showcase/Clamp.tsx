/**
 * Long radio text (DESIGN.md section 14): a real agent's report runs to five
 * or six lines with several numbers in it. Everywhere a message is quoted (the
 * radio, a turn's record, the verdict's evidence) it shows its first lines and
 * a More control that opens the rest in place; a message that fits shows no
 * control. The whole text is always in the page, for find and for a screen
 * reader; only its height is held.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export function Clamp({
  text,
  lines = 3,
  quote = false,
  className = '',
  lead,
}: {
  text: string;
  /** Set before the text on its first line (a message's number). */
  lead?: ReactNode;
  /** How many lines show before More. */
  lines?: number;
  /** Set in quotation marks, as a reason or a reply is. */
  quote?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  // Measured when the text or the width changes, never per frame.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (el.dataset.open) return;
      setOver(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, lines]);
  return (
    <>
      <span
        ref={ref}
        className={`clamp ${className}`}
        style={{ ['--lines' as string]: String(lines) }}
        data-open={open || undefined}
        data-testid="clamp"
      >
        {lead}
        {quote ? <q>{text}</q> : text}
      </span>
      {over || open ? (
        <button
          type="button"
          className="clamp__more"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          data-testid="clamp-more"
        >
          {open ? 'Less' : 'More'}
        </button>
      ) : null}
    </>
  );
}
