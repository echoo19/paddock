/**
 * A compact log synced to a timeline. The current item is kept in view inside the list, never by
 * scrolling the page, and only it shows its detail.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import type { Icon } from '@phosphor-icons/react';
import { tip } from '../interact/Tooltip';

/** `re #4`, a recipient. */
export interface ActivityTag {
  label: string;
  title?: string;
}

export interface ActivityItem {
  id: string;
  /** As printed: `12:04`, `T14`, `#7`. */
  time: string;
  who: { label: string; color?: string };
  /** One word: `Radio`, `Call`, `Private`, `Job`. */
  kind?: string;
  icon?: Icon;
  tags?: readonly ActivityTag[];
  text: string;
  /** `danger` for sabotage once revealed; `muted` for a pass or a timeout. */
  tone?: 'danger' | 'muted';
  /** Shown only while current. */
  detail?: ReactNode;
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
  /** Meta line above the text, for a narrow column such as the popup player's side panel. */
  stacked?: boolean;
  items: readonly ActivityItem[];
  current?: string | null;
  onPick?: (id: string) => void;
  /** Accessible name. */
  label: string;
  empty?: string;
  testid?: string;
}) {
  const box = useRef<HTMLOListElement>(null);
  // Scroll the list only; the page never moves.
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
