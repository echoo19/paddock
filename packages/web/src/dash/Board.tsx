/**
 * The leaderboard (DESIGN.md section 19): a list of rows that each open a dashboard. A row is the
 * entry and its figures, nothing else: no car, no code, no number. It shows it opens by its hover
 * highlight, a chevron that comes forward, and a short tooltip ("Open dashboard"); no instruction
 * is written. Column heads are a word or two, their definitions in their tooltips. The rows share
 * the board's height (each between the row minimum and the rest height), so a short board sits
 * still and a long one scrolls inside itself; the page never scrolls for it.
 *
 * A row's marks (where to start, a flag) sit after its name, each a glyph with its reason in its
 * own tooltip, which wins over the row's while pointed at.
 */
import { CaretRight } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { tip } from '../interact/Tooltip';
import { Label } from './Term';

export interface BoardColumn {
  id: string;
  /** A word or two; empty for the position column. */
  label: string;
  def?: string;
  /** The grid track: `2.5rem`, `minmax(0, 1fr)`, `5.5rem`. */
  width: string;
  align?: 'start' | 'end';
  /** Dropped below 520px of board (container query), for the secondary figures. */
  wide?: boolean;
  /** Dropped below 340px of board: a figure the narrowest boards cannot hold. */
  mid?: boolean;
  /** Said before the cell's value to a screen reader: `Best lap`. */
  srLabel?: string;
  /**
   * The widest text the column's cells hold. With an `auto` width the track is then as wide as
   * that text and the head's label, in the head and in every row alike (each cell carries both as
   * invisible sizers, `.db-cell[data-fit]`), so a figure is never cut and the columns stay in line
   * while the name column takes what is left.
   */
  fit?: string;
}

/** A column's sizers, on its head cell and on each of its cells. */
const fitAttrs = (c: BoardColumn) =>
  c.fit === undefined ? {} : { 'data-fit': c.fit, 'data-fit-head': c.label };

export interface BoardRowData {
  id: string;
  href: string;
  cells: Readonly<Record<string, ReactNode>>;
  /** The row's own tooltip; the board's when absent. */
  tip?: string;
  /** Glyphs after the name cell, each with its own tooltip. */
  marks?: ReactNode;
  /** Words the row says on keyboard focus (its marks' reasons). */
  focusTip?: string;
  /** Data attributes the row carries for tests and the page: `{ 'data-team': id }`. */
  attrs?: Readonly<Record<string, string | undefined>>;
  /** A row that is not an entry (the reference): quieter. */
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
  /** The board's accessible name. */
  label: string;
  /** What every row's tooltip says. */
  tipText?: string;
  /** The column the marks follow. */
  nameColumn: string;
  rowTestid?: string;
  testid?: string;
  /** Under the last row, inside the scroll: a fold of more rows. */
  after?: ReactNode;
  /**
   * A key under which the board keeps how far it is scrolled in the current history entry, so
   * back from a row's dashboard finds the board where it was left (the page's own scroll is put
   * back by the browser; this one is the board's).
   */
  memory?: string;
  /**
   * Few rows on a tall board: the rows grow to fill it (up to 120px) and show what `cells` holds
   * for the room (`.db-room`), so the board does not end half way down an empty stage.
   */
  roomy?: boolean;
  /** The row pointed at from elsewhere (its car on the track): highlighted as if hovered. */
  active?: string | null;
  /** The row the pointer or the focus is on, or null as it leaves. */
  onHover?: (id: string | null) => void;
  /**
   * One or two icon controls in the head's end corner, over the chevrons' column (the first
   * screen's Analysis): never words. The head grows that column to hold them.
   */
  corner?: ReactNode;
  /** The end column's width when the corner holds more than one control. */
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
  // The narrow board keeps every cell in its track (so nothing shifts column) and gives the wide
  // ones no width; its stylesheet hides their content.
  const style = {
    ['--db-cols' as string]: `${columns.map((c) => c.width).join(' ')} ${cornerWidth}`,
    ['--db-cols-narrow' as string]: `${columns.map((c) => (c.wide ? '0px' : c.width)).join(' ')} ${cornerWidth}`,
    ['--db-cols-mid' as string]: `${columns.map((c) => (c.wide || c.mid ? '0px' : c.width)).join(' ')} ${cornerWidth}`,
    // The smallest stage (a phone's embed): no chevron either; a touch has no hover to show.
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
