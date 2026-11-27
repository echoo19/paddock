/**
 * One registry of the page's actions (DESIGN.md section 14). A button, its
 * keyboard shortcut, its tooltip, the command menu and the shortcut sheet all
 * read the same entry, so a label or a key is written once and can never
 * disagree between them. A screen registers what it can do while it is
 * mounted (`useActions`); the registry runs the shortcut, and the command menu
 * lists the actions with whatever the screen offers to jump to
 * (`useCommandItems`).
 */
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

export interface Action {
  /** Stable id, `area.verb`: `build.toggle`. */
  id: string;
  /** What the action does, in the words a button or a menu row says. */
  label: string;
  /** The sheet's and the menu's group: `Build`, `Analysis`, `Page`. */
  group: string;
  /**
   * The keys that run it, in the registry's notation: a single key (`j`, `?`,
   * `[`), a named key (`Space`, `ArrowLeft`), or `Mod+k` (Command on a Mac,
   * Control elsewhere). The first is the one a tooltip names.
   */
  keys?: readonly string[];
  /** Runs it; from a key, with the key's event (Shift makes a step finer). */
  run: (e?: KeyboardEvent) => void;
  /** False while it cannot run: its button is disabled and its key does nothing. */
  enabled?: boolean;
  /** Offered in the command menu (default true). */
  menu?: boolean;
  /** More words the command menu matches. */
  keywords?: string;
  /**
   * Listed after everything else in the command menu, never the row Enter runs on opening:
   * for an action that cannot be undone (revealing a team).
   */
  last?: boolean;
}

/** A place the command menu can take the reader: a team, a turn, a message, a board. */
export interface CommandItem {
  id: string;
  label: string;
  /** Quieter words after the label: the model, the round, the seat. */
  detail?: string;
  group: string;
  keywords?: string;
  run: () => void;
}

type Listener = () => void;

export class Registry {
  private actions = new Map<string, Action>();
  private sources = new Map<string, readonly CommandItem[]>();
  private listeners = new Set<Listener>();
  private version = 0;
  private snapshot: { actions: Action[]; items: CommandItem[]; version: number } = {
    actions: [],
    items: [],
    version: 0,
  };

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private changed() {
    this.version += 1;
    this.snapshot = {
      actions: [...this.actions.values()],
      items: [...this.sources.values()].flat(),
      version: this.version,
    };
    for (const l of this.listeners) l();
  }

  getSnapshot = () => this.snapshot;

  set(owner: symbol, list: readonly Action[]): void {
    const keyOf = this.owned.get(owner) ?? new Set<string>();
    for (const id of keyOf) this.actions.delete(id);
    const next = new Set<string>();
    for (const a of list) {
      this.actions.set(a.id, a);
      next.add(a.id);
    }
    this.owned.set(owner, next);
    this.changed();
  }

  drop(owner: symbol): void {
    for (const id of this.owned.get(owner) ?? []) this.actions.delete(id);
    this.owned.delete(owner);
    this.changed();
  }

  private owned = new Map<symbol, Set<string>>();

  setItems(owner: string, items: readonly CommandItem[]): void {
    this.sources.set(owner, items);
    this.changed();
  }

  dropItems(owner: string): void {
    this.sources.delete(owner);
    this.changed();
  }

  get(id: string): Action | undefined {
    return this.actions.get(id);
  }

  /** The enabled action a key event runs, if any. */
  match(
    e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  ): Action | null {
    for (const a of this.actions.values()) {
      if (a.enabled === false || !a.keys) continue;
      if (a.keys.some((k) => keyMatches(k, e))) return a;
    }
    return null;
  }
}

const isMac = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Whether a key in the registry's notation is the key pressed. */
export function keyMatches(
  spec: string,
  e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
): boolean {
  const mod = spec.startsWith('Mod+');
  const key = mod ? spec.slice(4) : spec;
  const modDown = isMac() ? e.metaKey : e.ctrlKey;
  if (mod !== modDown) return false;
  if (e.altKey) return false;
  if (!mod && (e.metaKey || e.ctrlKey)) return false;
  const pressed = e.key === ' ' ? 'Space' : e.key;
  if (key.length === 1) return pressed.toLowerCase() === key.toLowerCase();
  return pressed === key;
}

/** A key as a reader sees it on a key cap. */
export function keyLabel(spec: string): string {
  const mod = spec.startsWith('Mod+');
  const key = mod ? spec.slice(4) : spec;
  const named: Record<string, string> = {
    Space: 'Space',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    Escape: 'Esc',
    Enter: 'Enter',
  };
  const cap = named[key] ?? key.toUpperCase();
  return mod ? `${isMac() ? '⌘' : 'Ctrl '}${cap}` : cap;
}

/** The value `aria-keyshortcuts` takes for a key in the registry's notation. */
export function ariaKeys(keys: readonly string[] | undefined): string | undefined {
  if (!keys?.length) return undefined;
  return keys
    .map((k) => {
      const mod = k.startsWith('Mod+');
      const key = mod ? k.slice(4) : k;
      const base = key === '?' ? 'Shift+?' : key.length === 1 ? key.toUpperCase() : key;
      return mod ? `${isMac() ? 'Meta' : 'Control'}+${base}` : base;
    })
    .join(' ');
}

const Ctx = createContext<Registry | null>(null);

export function RegistryProvider({
  registry,
  children,
}: {
  registry: Registry;
  children: ReactNode;
}) {
  return <Ctx.Provider value={registry}>{children}</Ctx.Provider>;
}

/** The registry around a component, or none (a component drawn alone, in a unit test). */
export function useRegistry(): Registry | null {
  return useContext(Ctx);
}

/**
 * Register the actions a mounted screen offers. The list is read afresh on
 * every render (labels follow state: Play becomes Pause), and dropped on
 * unmount.
 */
export function useActions(list: readonly Action[]): void {
  const reg = useRegistry();
  const owner = useMemo(() => Symbol('actions'), []);
  const latest = useRef(list);
  useLayoutEffect(() => {
    latest.current = list;
  });
  // A signature of what the sheet and the menu show; runs are read through the ref.
  const sig = list
    .map(
      (a) =>
        `${a.id}|${a.label}|${a.enabled !== false}|${(a.keys ?? []).join(',')}|${a.menu !== false}`,
    )
    .join(';');
  useEffect(() => {
    if (!reg) return;
    reg.set(
      owner,
      latest.current.map((a) => ({
        ...a,
        run: (e?: KeyboardEvent) => latest.current.find((x) => x.id === a.id)?.run(e),
      })),
    );
  }, [reg, owner, sig]);
  useEffect(() => () => reg?.drop(owner), [reg, owner]);
}

/** What the command menu can jump to from this screen, while it is mounted. */
export function useCommandItems(owner: string, items: readonly CommandItem[]): void {
  const reg = useRegistry();
  const latest = useRef(items);
  useLayoutEffect(() => {
    latest.current = items;
  });
  const sig = items.map((i) => `${i.id}|${i.label}|${i.detail ?? ''}`).join(';');
  useEffect(() => {
    if (!reg) return;
    reg.setItems(
      owner,
      latest.current.map((i) => ({
        ...i,
        run: () => latest.current.find((x) => x.id === i.id)?.run(),
      })),
    );
  }, [reg, owner, sig]);
  useEffect(() => () => reg?.dropItems(owner), [reg, owner]);
}

/** The registry's current actions and items, kept in step. */
export function useRegistrySnapshot(): { actions: Action[]; items: CommandItem[] } {
  const reg = useRegistry();
  const empty = useMemo(() => ({ actions: [], items: [], version: 0 }), []);
  return useSyncExternalStore(
    reg?.subscribe ?? (() => () => {}),
    reg?.getSnapshot ?? (() => empty),
    reg?.getSnapshot ?? (() => empty),
  );
}

/** The keys of registered actions by id, for buttons that run them: none when not registered. */
export function useKeys(): (id: string) => readonly string[] {
  const { actions } = useRegistrySnapshot();
  return (id) => actions.find((a) => a.id === id)?.keys ?? [];
}

/** One action by id, for a button that draws it. */
export function useAction(id: string): Action | undefined {
  const { actions } = useRegistrySnapshot();
  return actions.find((a) => a.id === id);
}

/**
 * Targets whose own keys win over a shortcut: typing goes into a field, and a
 * focused control keeps the keys it uses (Space and Enter press a button,
 * arrows move a slider, a listbox, a tab list or a radio group). A letter
 * shortcut still works on a focused button, so a click does not take the
 * keyboard away.
 */
export function ownsKey(target: EventTarget | null, key: string): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== 'function') return false;
  if (el.isContentEditable) return true;
  const field = el.closest('textarea, select, [contenteditable="true"], [contenteditable=""]');
  if (field) return true;
  const input = el.closest('input');
  if (input) {
    const type = (input.getAttribute('type') ?? 'text').toLowerCase();
    if (!['checkbox', 'radio', 'range', 'button', 'submit', 'reset'].includes(type)) return true;
    if (type === 'range')
      return key.startsWith('Arrow') || key === 'Home' || key === 'End' || key.startsWith('Page');
    return key === ' ' || key === 'Enter';
  }
  if (key === ' ' || key === 'Enter')
    return !!el.closest(
      'button, a[href], summary, [role="button"], [role="tab"], [role="option"], [role="menuitem"], [role="checkbox"], [role="switch"]',
    );
  if (key.startsWith('Arrow') || key === 'Home' || key === 'End')
    return !!el.closest(
      '[role="slider"], [role="listbox"], [role="tablist"], [role="radiogroup"], [role="menu"], [role="grid"], [role="tree"]',
    );
  return false;
}
