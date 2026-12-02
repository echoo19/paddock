// Clamps long text to a few lines with a More toggle. The full text stays in the DOM for
// find-in-page and screen readers; only the height is limited.
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

/** True opens every clamp below it. */
export const ClampAll = createContext(false);

export function Clamp({
  text,
  lines = 3,
  quote = false,
  className = '',
  lead,
}: {
  text: string;
  lead?: ReactNode;
  lines?: number;
  quote?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(false);
  const [own, setOpen] = useState(false);
  const all = useContext(ClampAll);
  const open = own || all;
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
      {(over || open) && !all ? (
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
