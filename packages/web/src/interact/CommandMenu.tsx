/**
 * The command menu (Command or Control K, or the masthead's button): the
 * page's actions from the registry and the places the screen offers to jump
 * to (a team, a turn, a message by its number, a board), filtered as the
 * reader types and run with Enter. It reads only what the screen registered,
 * and a screen registers only what the reader may already see, so the menu
 * can never list a hidden team's truth (DESIGN.md section 14).
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { usePresence } from '../lib/presence';
import { keyLabel, useRegistrySnapshot, type Action, type CommandItem } from './actions';
import { matches } from './Picker';

export interface MenuRow {
  id: string;
  label: string;
  detail?: string;
  group: string;
  keys?: readonly string[];
  run: () => void;
}

/** Items that only show once the reader types: there are too many to list (the radio). */
export const SEARCH_ONLY = 'search-only';

/**
 * The rows for a query: every action and item whose words hold every word of
 * the query, a label that starts with the query first, the screen's order
 * otherwise; with no query, the actions and the items that are not search-only.
 * A query of a number (`12`, `#12`) finds that message number.
 */
export function menuRows(
  actions: readonly Action[],
  items: readonly CommandItem[],
  query: string,
  limit = 60,
): MenuRow[] {
  const raw = query.trim();
  // `#12` is message 12 and nothing else: a wrong number must not send Enter somewhere near.
  const number = /^#(\d+)$/.exec(raw);
  if (number) {
    const want = `item:message:${Number(number[1])}`;
    return items
      .map((i) => ({ i, id: `item:${i.id}` }))
      .filter((x) => x.id === want)
      .map(({ i, id }) => ({
        id,
        label: i.label,
        ...(i.detail ? { detail: i.detail } : {}),
        group: i.group,
        run: i.run,
      }));
  }
  const q = raw.replace(/^#/, '');
  const rows: (MenuRow & { keywords?: string | undefined; searchOnly: boolean })[] = [
    ...actions
      .filter((a) => a.menu !== false && a.enabled !== false)
      .map((a) => ({
        id: `action:${a.id}`,
        label: a.label,
        group: a.group,
        keys: a.keys,
        run: a.run,
        keywords: a.keywords,
        searchOnly: false,
      })),
    ...items.map((i) => ({
      id: `item:${i.id}`,
      label: i.label,
      ...(i.detail ? { detail: i.detail } : {}),
      group: i.group,
      run: i.run,
      keywords: (i.keywords ?? '').replace(SEARCH_ONLY, ''),
      searchOnly: (i.keywords ?? '').includes(SEARCH_ONLY),
    })),
  ];
  // What cannot be undone goes last, so Enter on a fresh menu never runs it.
  const lastIds = new Set(actions.filter((a) => a.last).map((a) => `action:${a.id}`));
  const tail = <T extends { id: string }>(list: T[]) => [
    ...list.filter((r) => !lastIds.has(r.id)),
    ...list.filter((r) => lastIds.has(r.id)),
  ];
  if (!q)
    return tail(rows.filter((r) => !r.searchOnly))
      .slice(0, limit)
      .map(strip);
  const hit = rows.filter((r) => matches(r, q));
  const starts = (r: MenuRow) => r.label.toLowerCase().startsWith(q.toLowerCase());
  return tail([...hit.filter(starts), ...hit.filter((r) => !starts(r))])
    .slice(0, limit)
    .map(strip);
}

function strip(r: MenuRow & { keywords?: string | undefined; searchOnly?: boolean }): MenuRow {
  return {
    id: r.id,
    label: r.label,
    ...(r.detail ? { detail: r.detail } : {}),
    group: r.group,
    ...(r.keys ? { keys: r.keys } : {}),
    run: r.run,
  };
}

export function CommandMenu({
  open,
  onClose,
  instant,
}: {
  open: boolean;
  onClose: () => void;
  /** Opened from the keyboard: no motion. */
  instant: boolean;
}) {
  const presence = usePresence<HTMLDivElement>(open);
  const { actions, items } = useRegistrySnapshot();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const rows = useMemo(() => menuRows(actions, items, query), [actions, items, query]);
  const groups = useMemo(() => {
    const out: { group: string; rows: MenuRow[] }[] = [];
    for (const r of rows) {
      const g = out.find((x) => x.group === r.group);
      if (g) g.rows.push(r);
      else out.push({ group: r.group, rows: [r] });
    }
    return out;
  }, [rows]);
  const flat = groups.flatMap((g) => g.rows);
  const current = flat[Math.min(active, flat.length - 1)];

  // Every close goes through the layer, which gives the focus back.
  const close = onClose;
  const runRow = (r: MenuRow | undefined) => {
    if (!r) return;
    close();
    // After the focus is back where it was, so an action that moves it (Guess) keeps its move.
    requestAnimationFrame(() => r.run());
  };

  // Opening remembers where the focus was, and closing puts it back.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }
  useLayoutEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !current) return;
    const el = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-row-id]') ?? [])].find(
      (x) => x.dataset.rowId === current.id,
    );
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, current]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const box = presence.props.ref.current;
      if (box && !box.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  });

  if (!presence.mounted || typeof document === 'undefined') return null;
  const optId = (r: MenuRow) => `${id}-${r.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  return createPortal(
    <div className="cmdk-scrim" data-leaving={presence.leaving || undefined}>
      <div
        {...presence.props}
        className="cmdk"
        role="dialog"
        aria-modal="true"
        aria-label="Command menu"
        data-testid="command-menu"
        data-instant={instant || undefined}
        data-layer={open ? 'top' : undefined}
        onKeyDown={(e) => {
          // Escape, Tab and the menu's own shortcut belong to the layer (Interact.tsx).
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => (flat.length ? (Math.min(a, flat.length - 1) + 1) % flat.length : 0));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) =>
              flat.length ? (Math.min(a, flat.length - 1) - 1 + flat.length) % flat.length : 0,
            );
          } else if (e.key === 'Enter') {
            e.preventDefault();
            runRow(current);
          }
        }}
      >
        <div className="cmdk__filter">
          <MagnifyingGlass className="cmdk__glass" aria-hidden="true" />
          <input
            ref={inputRef}
            className="cmdk__input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={current ? optId(current) : undefined}
            aria-label="Search actions, teams, turns and messages"
            placeholder="Search actions, teams, turns, messages"
            autoComplete="off"
            spellCheck={false}
            value={query}
            data-testid="command-input"
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setActive(0);
            }}
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div
          ref={listRef}
          id={`${id}-list`}
          className="cmdk__list"
          role="listbox"
          aria-label="Results"
        >
          {flat.length === 0 ? (
            <p className="cmdk__empty" data-testid="command-empty">
              {/^#\d+$/.test(query.trim()) ? `No message ${query.trim().slice(1)}` : 'No match'}
            </p>
          ) : null}
          {groups.map((g) => (
            <div key={g.group} role="group" aria-label={g.group} className="cmdk__group">
              <p className="cmdk__heading" aria-hidden="true">
                {g.group}
              </p>
              {g.rows.map((r) => (
                <div
                  key={r.id}
                  id={optId(r)}
                  role="option"
                  aria-selected={current?.id === r.id}
                  className="cmdk__row"
                  data-active={current?.id === r.id || undefined}
                  data-row-id={r.id}
                  data-testid="command-row"
                  onPointerMove={() => {
                    const at = flat.indexOf(r);
                    if (at >= 0 && at !== active) setActive(at);
                  }}
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => runRow(r)}
                >
                  <span className="cmdk__label">{r.label}</span>
                  {r.detail ? <span className="cmdk__detail">{r.detail}</span> : null}
                  {r.keys?.length ? (
                    <span className="cmdk__keys">
                      {r.keys.slice(0, 1).map((k) => (
                        <kbd key={k} className="kbd">
                          {keyLabel(k)}
                        </kbd>
                      ))}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
