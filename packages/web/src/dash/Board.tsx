// Rows share the board's height; a long board scrolls inside itself, never the page.
import { CaretRight } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { tip } from '../interact/Tooltip';
import { Label } from './Term';

export interface BoardColumn {
  id: string;
  /** Empty for the position column. */
  label: string;
  def?: string;
  /** A grid track: `2.5rem`, `minmax(0, 1fr)`. */
  width: string;
  align?: 'start' | 'end';
  /** Dropped below 520px of board (container query). */
  wide?: boolean;
  /** Dropped below 340px of board. */
  mid?: boolean;
  srLabel?: string;
  /** Widest cell text; with an `auto` width every cell carries it as a sizer (`[data-fit]`). */
  fit?: string;
}

const fitAttrs = (c: BoardColumn) =>
  c.fit === undefined ? {} : { 'data-fit': c.fit, 'data-fit-head': c.label };

export interface BoardRowData {
  id: string;
  href: string;
  cells: Readonly<Record<string, ReactNode>>;
  tip?: string;
  /** Glyphs after the name, each with its own tooltip, which wins over the row's. */
  marks?: ReactNode;
  /** Shown on keyboard focus (the marks' reasons). */
  focusTip?: string;
  attrs?: Readonly<Record<string, string | undefined>>;
  /** Not an entry (the reference). */
  quiet?: boolean;
}

export function Board({
  columns,
  rows,
  label,
  tipText = 'Open dashboard',
  nameColumn,
  rowTestid = 'board-row',
  testid,
  after,
  memory,
  roomy = false,
  active = null,
  onHover,
  corner,
  cornerWidth = '1.25rem',
}: {
  columns: readonly BoardColumn[];
  rows: readonly BoardRowData[];
  label: string;
  tipText?: string;
  /** The column the marks follow. */
  nameColumn: string;
  rowTestid?: string;
  testid?: string;
  after?: ReactNode;
  /** History-state key for the board's scroll, so back from a row's dashboard restores it. */
  memory?: string;
  /** Few rows on a tall board: rows grow (up to 120px) and show their `.db-room` content. */
  roomy?: boolean;
  /** Highlighted as if hovered, from elsewhere (its car on the track). */
  active?: string | null;
  onHover?: (id: string | null) => void;
  /** Icon controls over the chevrons' column, never words. */
  corner?: ReactNode;
  cornerWidth?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !memory || typeof history === 'undefined') return;
    const st: unknown = history.state;
    const top = st && typeof st === 'object' ? (st as Record<string, unknown>)[memory] : undefined;
    if (typeof top === 'number') el.scrollTop = top;
  }, [memory]);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !memory) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const st: unknown = history.state;
        const base = st && typeof st === 'object' ? (st as Record<string, unknown>) : {};
        history.replaceState({ ...base, [memory]: el.scrollTop }, '');
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', onScroll);
    };
  }, [memory]);
  // Narrow boards keep every cell in its track so nothing shifts column; dropped ones get 0px.
  const style = {
    ['--db-cols' as string]: `${columns.map((c) => c.width).join(' ')} ${cornerWidth}`,
    ['--db-cols-narrow' as string]: `${columns.map((c) => (c.wide ? '0px' : c.width)).join(' ')} ${cornerWidth}`,
    ['--db-cols-mid' as string]: `${columns.map((c) => (c.wide || c.mid ? '0px' : c.width)).join(' ')} ${cornerWidth}`,
    // A phone's embed: no chevron either, as touch has no hover.
    ['--db-cols-tiny' as string]: `${columns.map((c) => (c.wide || c.mid ? '0px' : c.width)).join(' ')} 0px`,
  };
  return (
    <div
      className="db"
      style={style}
      data-testid={testid}
      data-density={roomy ? 'roomy' : undefined}
    >
      <div className="db-head">
        {columns.map((c) => (
          <span
            key={c.id}
            aria-hidden="true"
            className={`db-cell db-cell--${c.align ?? 'start'}${c.wide ? ' db-wide' : ''}${c.mid ? ' db-mid' : ''}`}
            {...fitAttrs(c)}
          >
            {c.label ? <Label def={c.def}>{c.label}</Label> : null}
          </span>
        ))}
        <span className="db-corner">{corner}</span>
      </div>
      <div className="db-scroll" ref={scroller}>
        <ol className="db-rows" aria-label={label} style={{ ['--rows' as string]: rows.length }}>
          {rows.map((r) => (
            <li key={r.id} className="db-li">
              <a
                className={`db-row${r.quiet ? ' db-row--quiet' : ''}${active === r.id ? ' is-active' : ''}`}
                href={r.href}
                {...(onHover
                  ? {
                      onPointerEnter: () => onHover(r.id),
                      onPointerLeave: () => onHover(null),
                      onFocus: () => onHover(r.id),
                      onBlur: () => onHover(null),
                    }
                  : {})}
                data-testid={rowTestid}
                {...r.attrs}
                {...tip(r.tip ?? tipText, { delay: 'quick' })}
                {...(r.focusTip ? { 'data-tip-focus': r.focusTip } : {})}
              >
                {columns.map((c) => (
                  <span
                    key={c.id}
                    className={`db-cell db-cell--${c.align ?? 'start'}${c.wide ? ' db-wide' : ''}${c.mid ? ' db-mid' : ''}`}
                    data-col={c.id}
                    {...fitAttrs(c)}
                    {...(c.id === nameColumn ? { 'data-name': '' } : {})}
                  >
                    {c.srLabel ? <span className="visually-hidden">{c.srLabel} </span> : null}
                    {r.cells[c.id]}
                    {c.id === nameColumn && r.marks ? (
                      <span className="db-marks">{r.marks}</span>
                    ) : null}
                  </span>
                ))}
                <CaretRight className="db-go" aria-hidden="true" />
              </a>
            </li>
          ))}
        </ol>
        {after}
      </div>
    </div>
  );
}
