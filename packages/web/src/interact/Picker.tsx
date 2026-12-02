/**
 * A filterable listbox picker. In multi-select, the selection is grouped at the top only as of
 * opening: picking does not move an item, so a mistaken pick can be undone where it was.
 */
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Check, MagnifyingGlass } from '@phosphor-icons/react';
import { Popover, type Placement } from './Popover';
import { useLatest } from '../data/hooks';

const EMPTY: ReadonlySet<string> = new Set();

export interface PickItem {
  id: string;
  label: string;
  detail?: string;
  group?: string;
  keywords?: string;
  disabled?: boolean;
}

/** Every word of the query must appear. */
export function matches(
  item: Pick<PickItem, 'label' | 'detail' | 'keywords' | 'group'>,
  q: string,
): boolean {
  const hay =
    `${item.label} ${item.detail ?? ''} ${item.keywords ?? ''} ${item.group ?? ''}`.toLowerCase();
  return q
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/** Items selected at opening first, then the rest in their own order and groups. */
export function pickerRows(
  items: readonly PickItem[],
  selectedAtOpen: ReadonlySet<string>,
  query: string,
  selectedLabel = 'Selected',
): { heading: string | null; items: PickItem[] }[] {
  const hits = items.filter((i) => matches(i, query));
  const first = hits.filter((i) => selectedAtOpen.has(i.id));
  const rest = hits.filter((i) => !selectedAtOpen.has(i.id));
  const out: { heading: string | null; items: PickItem[] }[] = [];
  const grouped = items.some((i) => i.group);
  if (first.length)
    out.push({ heading: grouped || rest.length ? selectedLabel : null, items: first });
  if (!grouped) {
    if (rest.length) out.push({ heading: null, items: rest });
    return out;
  }
  const groups: string[] = [];
  for (const i of rest) if (!groups.includes(i.group ?? '')) groups.push(i.group ?? '');
  for (const g of groups)
    out.push({ heading: g || null, items: rest.filter((i) => (i.group ?? '') === g) });
  return out;
}

export function Picker({
  items,
  selected,
  onPick,
  multiple = false,
  label,
  placeholder,
  trigger,
  triggerClass = '',
  triggerTestId,
  testId,
  placement = 'bottom-start',
  triggerTip,
  triggerLabel,
  emptyText = 'No match',
  footer,
  filter = true,
  onActive,
}: {
  items: readonly PickItem[];
  selected: readonly string[];
  onPick: (id: string) => void;
  /** A pick toggles and the picker stays open. */
  multiple?: boolean;
  /** Accessible name of the picker and its filter. */
  label: string;
  placeholder?: string;
  trigger: ReactNode;
  triggerClass?: string;
  triggerTestId?: string;
  testId?: string;
  placement?: Placement;
  triggerTip?: Record<string, string | undefined>;
  triggerLabel?: string;
  emptyText?: string;
  footer?: ReactNode;
  filter?: boolean;
  /** The highlighted item, so a likely pick can load ahead. */
  onActive?: ((id: string) => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState('');
  const [atOpen, setAtOpen] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const listId = `${id}-list`;
  const sel = useMemo(() => new Set(selected), [selected]);

  // A single choice keeps the list's order.
  const grouping = multiple ? atOpen : EMPTY;
  const rows = useMemo(() => pickerRows(items, grouping, query), [items, grouping, query]);
  const flat = useMemo(() => rows.flatMap((r) => r.items).filter((i) => !i.disabled), [rows]);
  const activeItem = flat[Math.min(active, flat.length - 1)];
  const typed = useRef({ current: '', at: 0 }).current;
  const onActiveRef = useLatest(onActive);
  useLayoutEffect(() => {
    if (open && activeItem) onActiveRef.current?.(activeItem.id);
  }, [open, activeItem, onActiveRef]);

  const openIt = () => {
    setAtOpen(new Set(selected));
    setQuery('');
    // Start on the first selected item, which multi-select has grouped first.
    const enabled = items.filter((i) => !i.disabled);
    const at = multiple ? 0 : enabled.findIndex((i) => selected.includes(i.id));
    setActive(Math.max(0, at));
    setOpen(true);
  };
  const close = () => setOpen(false);

  useLayoutEffect(() => {
    if (!open) return;
    if (filter) inputRef.current?.focus({ preventScroll: true });
    else listRef.current?.focus({ preventScroll: true });
  }, [open, filter]);

  // A scrolling list ends on a hairline, so its cut reads as an edge, not a half row.
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!open || !el) return;
    setScrolls(el.scrollHeight > el.clientHeight + 1);
  }, [open, rows]);

  useLayoutEffect(() => {
    if (!open || !activeItem) return;
    const el = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-pick-id]') ?? [])].find(
      (x) => x.dataset.pickId === activeItem.id,
    );
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeItem]);

  const pick = (item: PickItem | undefined) => {
    if (!item || item.disabled) return;
    onPick(item.id);
    if (!multiple) {
      close();
      anchor?.focus();
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (flat.length ? (Math.min(a, flat.length - 1) + 1) % flat.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) =>
        flat.length ? (Math.min(a, flat.length - 1) - 1 + flat.length) % flat.length : 0,
      );
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(Math.max(0, flat.length - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(activeItem);
    } else if (e.key === 'Tab') {
      // With a footer, Tab moves into it before the picker lets the focus go.
      if (!footer || e.shiftKey) close();
    } else if (!filter && e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Type-ahead when there is no filter.
      const now = Date.now();
      typed.current = now - typed.at > 700 ? e.key : typed.current + e.key;
      typed.at = now;
      const want = typed.current.toLowerCase();
      const at = flat.findIndex((i) => i.label.toLowerCase().startsWith(want));
      if (at >= 0) {
        e.preventDefault();
        setActive(at);
      }
    }
  };

  const optId = (i: PickItem) => `${id}-opt-${i.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

  return (
    <>
      <button
        type="button"
        ref={setAnchor}
        className={triggerClass}
        aria-label={triggerLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        data-testid={triggerTestId}
        data-open={open || undefined}
        onClick={() => (open ? close() : openIt())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            openIt();
          }
        }}
        {...triggerTip}
      >
        {trigger}
      </button>
      <Popover
        open={open}
        anchor={anchor}
        onClose={close}
        placement={placement}
        className="pick"
        label={label}
        testId={testId}
      >
        {filter ? (
          <div className="pick__filter">
            <MagnifyingGlass className="pick__glass" aria-hidden="true" />
            <input
              ref={inputRef}
              className="pick__input"
              type="text"
              role="combobox"
              aria-label={label}
              aria-expanded="true"
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeItem ? optId(activeItem) : undefined}
              placeholder={placeholder ?? 'Filter'}
              value={query}
              autoComplete="off"
              spellCheck={false}
              data-testid={testId ? `${testId}-filter` : undefined}
              data-focus-home
              onChange={(e) => {
                setQuery(e.currentTarget.value);
                setActive(0);
              }}
              onKeyDown={onKey}
            />
          </div>
        ) : null}
        <div
          ref={listRef}
          id={listId}
          className="pick__list"
          data-scrolls={scrolls || undefined}
          data-focus-home={filter ? undefined : true}
          role="listbox"
          aria-label={label}
          aria-multiselectable={multiple || undefined}
          tabIndex={filter ? -1 : 0}
          aria-activedescendant={!filter && activeItem ? optId(activeItem) : undefined}
          onKeyDown={filter ? undefined : onKey}
        >
          {flat.length === 0 ? <p className="pick__empty">{emptyText}</p> : null}
          {rows.map((r, ri) => (
            <div key={`${r.heading ?? ''}-${ri}`} role="group" aria-label={r.heading ?? undefined}>
              {r.heading ? (
                <p className="pick__group" aria-hidden="true">
                  {r.heading}
                </p>
              ) : null}
              {r.items.map((i) => {
                const on = sel.has(i.id);
                const isActive = activeItem?.id === i.id;
                return (
                  <div
                    key={i.id}
                    id={optId(i)}
                    role="option"
                    aria-selected={on}
                    aria-disabled={i.disabled || undefined}
                    className="pick__opt"
                    data-active={isActive || undefined}
                    data-pick-id={i.id}
                    data-testid={testId ? `${testId}-option` : undefined}
                    onPointerMove={() => {
                      const at = flat.indexOf(i);
                      if (at >= 0 && at !== active) setActive(at);
                    }}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => pick(i)}
                  >
                    <span className="pick__check" aria-hidden="true">
                      {on ? <Check /> : null}
                    </span>
                    <span className="pick__label">{i.label}</span>
                    {i.detail ? <span className="pick__detail">{i.detail}</span> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {footer}
      </Popover>
    </>
  );
}
