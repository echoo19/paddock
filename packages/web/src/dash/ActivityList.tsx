/**
 * The activity list (DESIGN.md section 19): a compact log of what happened, one line each (a radio
 * message, an agent's call, a training job), its time in tabular figures, who in their color, the
 * kind as one word in the grey, and the line itself clamped to one row. The current item (synced
 * to a timeline) is marked and kept in view inside the list, never by scrolling the page; picking
 * an item moves the timeline there. The item's detail (a reasoning summary, a call's result) opens
 * under it only while it is current, so the list stays a list.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import type { Icon } from '@phosphor-icons/react';
import { tip } from '../interact/Tooltip';

/** A compact tag after the kind: what a message answers (`re #4`), whom it is to. */
export interface ActivityTag {
  label: string;
  /** Its tooltip: what the reference points at, in a few words. */
  title?: string;
}

export interface ActivityItem {
  id: string;
  /** Its time as the list prints it: `12:04`, `T14`, `#7`. */
  time: string;
  who: { label: string; color?: string };
  /** One word: `Radio`, `Call`, `Private`, `Job`. */
  kind?: string;
  icon?: Icon;
  /** Compact tags after the kind, each a word or two with its meaning in its tooltip. */
  tags?: readonly ActivityTag[];
  text: string;
  /** Sabotage acts in the sabotage red (by the reveal rule); muted for a pass or a timeout. */
  tone?: 'danger' | 'muted';
  /** Shown under the line while the item is current. */
  detail?: ReactNode;
  /** Data attributes the item carries for tests and the page (`{ 'data-step': '3' }`). */
  attrs?: Readonly<Record<string, string | undefined>>;
}

export function ActivityList({
  items,
  current,
  onPick,
  label,
  empty = 'Nothing yet',
  testid,
  stacked = false,
}: {
  /**
   * Two lines an item: the time, who, the kind and the tags, then the text under them (two lines,
   * all of it on the current item). For a narrow column: a side panel of the popup player.
   */
  stacked?: boolean;
  items: readonly ActivityItem[];
  /** The item the timeline is at. */
  current?: string | null;
  onPick?: (id: string) => void;
  /** The list's accessible name: `Radio`, `Steps`. */
  label: string;
  empty?: string;
  testid?: string;
}) {
  const box = useRef<HTMLOListElement>(null);
  // Keep the current item in view inside the list only: the page itself never moves.
  useEffect(() => {
    const list = box.current;
    if (!list || !current) return;
    const el = [...list.children].find((c) => (c as HTMLElement).dataset.id === current) as
      HTMLElement | undefined;
    if (!el) return;
    const top = el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const bottom = top + el.getBoundingClientRect().height;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [current]);
  if (items.length === 0)
    return (
      <p className="da-empty" data-testid={testid ?? 'activity'}>
        {empty}
      </p>
    );
  return (
    <ol
      ref={box}
      className={`da-list${stacked ? ' da-list--stacked' : ''}`}
      aria-label={label}
      data-testid={testid ?? 'activity'}
    >
      {items.map((it) => {
        const on = it.id === current;
        const G = it.icon;
        const line = (
          <>
            <span className="da-time">{it.time}</span>
            <span
              className="da-who"
              style={it.who.color ? { ['--who' as string]: it.who.color } : undefined}
            >
              {it.who.color ? <span className="da-swatch" aria-hidden="true" /> : null}
              {it.who.label}
            </span>
            {it.kind || G || it.tags?.length ? (
              <span className="da-kind">
                {G ? <G aria-hidden="true" /> : null}
                {it.kind}
                {it.tags?.map((g) => (
                  <span
                    key={g.label}
                    className="da-tag"
                    data-testid="activity-tag"
                    {...(g.title ? tip(g.title, { delay: 'quick' }) : {})}
                  >
                    {g.label}
                  </span>
                ))}
              </span>
            ) : null}
            <span className="da-text">{it.text}</span>
          </>
        );
        return (
          <li
            key={it.id}
            className={`da-item${on ? ' is-current' : ''}${it.tone ? ` da-item--${it.tone}` : ''}`}
            data-id={it.id}
            data-testid="activity-item"
            data-current={on ? 'true' : undefined}
            aria-current={on ? 'step' : undefined}
            {...it.attrs}
          >
            {onPick ? (
              <button type="button" className="da-line" onClick={() => onPick(it.id)}>
                {line}
              </button>
            ) : (
              <div className="da-line">{line}</div>
            )}
            {on && it.detail ? <div className="da-detail">{it.detail}</div> : null}
          </li>
        );
      })}
    </ol>
  );
}
