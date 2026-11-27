/**
 * The page's interaction layer (DESIGN.md section 14): the action registry,
 * the key dispatcher that runs its shortcuts, the one tooltip, the command
 * menu, the shortcut sheet and the one-line notice an action may leave
 * ("Link copied"). Mounted once, around the app and around the exported
 * showcase.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Command, X } from '@phosphor-icons/react';
import { usePresence } from '../lib/presence';
import {
  ariaKeys,
  keyLabel,
  keyMatches,
  ownsKey,
  Registry,
  RegistryProvider,
  useActions,
  useRegistry,
  useRegistrySnapshot,
} from './actions';
import { CommandMenu } from './CommandMenu';
import { tip, TipLayer } from './Tooltip';
import { ancestors, focusLive, guardFocus, returnTarget } from './focus';

interface Layer {
  openMenu: (how: 'keyboard' | 'pointer') => void;
  openSheet: () => void;
  /** Close the open layer and give the focus back to what had it. */
  close: () => void;
  /** A one-line notice that an action did what it said. */
  notify: (text: string) => void;
}

const LayerCtx = createContext<Layer | null>(null);

export function useLayer(): Layer | null {
  return useContext(LayerCtx);
}

export const MENU_KEYS = ['Mod+k'] as const;
export const SHEET_KEYS = ['?'] as const;

type Open = null | { kind: 'menu'; how: 'keyboard' | 'pointer' } | { kind: 'sheet' };

/** What stays usable behind an open dialog: the tooltip, the notices, the dialog itself. */
const KEEP = '.cmdk-scrim, .notice-layer, .tip';

function focusables(root: HTMLElement): HTMLElement[] {
  return [
    ...root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => !el.closest('[inert]'));
}

/**
 * One layer at a time (DESIGN.md section 14): the command menu or the shortcut
 * sheet. While one is open it owns the keyboard: Tab cycles inside it, Escape
 * closes it, its own shortcut closes it, and no key reaches the page behind,
 * which is inert. Every close goes through `close`, which gives the focus back
 * to what had it when the first layer opened. Opening one from the other
 * replaces it and keeps that opener.
 */
export function InteractionRoot({ children }: { children: ReactNode }) {
  const registry = useMemo(() => new Registry(), []);
  const [open, setOpen] = useState<Open>(null);
  const openRef = useRef<Open>(null);
  const opener = useRef<HTMLElement | null>(null);
  const inerted = useRef<Element[]>([]);
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);

  const release = () => {
    for (const el of inerted.current) el.removeAttribute('inert');
    inerted.current = [];
  };
  const openerPath = useRef<Element[]>([]);
  const show = useCallback((next: Exclude<Open, null>) => {
    if (!openRef.current) {
      // Opened from inside a picker: the picker closes, so the way back is its trigger.
      const back = returnTarget(document.activeElement);
      opener.current = back;
      openerPath.current = back ? ancestors(back) : [];
    }
    openRef.current = next;
    setOpen(next);
  }, []);
  const close = useCallback(() => {
    if (!openRef.current) return;
    openRef.current = null;
    setOpen(null);
    // The page is usable again before the focus goes back to it.
    for (const el of inerted.current) el.removeAttribute('inert');
    inerted.current = [];
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
    // Gone meanwhile (a reveal or a route change took it): the nearest live place it was in.
    if (!back?.isConnected || document.activeElement !== back) focusLive(...openerPath.current);
  }, []);

  // Focus never falls to the page's body when what had it is removed.
  useEffect(() => guardFocus(), []);

  const layer = useMemo<Layer>(
    () => ({
      openMenu: (how) => show({ kind: 'menu', how }),
      openSheet: () => show({ kind: 'sheet' }),
      close,
      notify: (text) => setNotice((n) => ({ text, n: (n?.n ?? 0) + 1 })),
    }),
    [show, close],
  );

  // The page behind an open layer cannot be reached, by focus or pointer.
  useLayoutEffect(() => {
    if (!open) return;
    for (const el of [...document.body.children]) {
      if (el.matches(KEEP) || el.hasAttribute('inert') || el.tagName === 'SCRIPT') continue;
      el.setAttribute('inert', '');
      inerted.current.push(el);
    }
    return release;
  }, [open]);

  // The top layer gets every key first.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (!openRef.current) return;
      const top = document.querySelector<HTMLElement>('[data-layer="top"]');
      const mod = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k';
      const own = (keys: readonly string[]) => keys.some((k) => keyMatches(k, e));
      const stop = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };
      if (e.key === 'Escape') {
        stop();
        close();
        return;
      }
      if (mod) {
        stop();
        if (open.kind === 'menu') close();
        else show({ kind: 'menu', how: 'keyboard' });
        return;
      }
      if (open.kind === 'sheet' && own(SHEET_KEYS) && !ownsKey(e.target, e.key)) {
        stop();
        close();
        return;
      }
      if (e.key === 'Tab' && top) {
        const list = focusables(top);
        stop();
        if (list.length === 0) return;
        const at = list.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey
          ? list[(at <= 0 ? list.length : at) - 1]!
          : list[(at + 1) % list.length]!;
        next.focus();
        return;
      }
      // A key from outside the layer (it cannot have the focus, but just in case) goes nowhere.
      if (!top || !top.contains(e.target as Node)) stop();
    };
    // Focus that lands behind the layer comes back to it.
    const onFocus = (e: FocusEvent) => {
      // Closed already (the focus is on its way back to the opener).
      if (!openRef.current) return;
      const top = document.querySelector<HTMLElement>('[data-layer="top"]');
      if (top && !top.contains(e.target as Node) && !(e.target as Element).closest?.(KEEP))
        (focusables(top)[0] ?? top).focus();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('focusin', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('focusin', onFocus);
    };
  }, [open, close, show]);

  // The shortcuts: one listener for the page, silent while a layer is open. A
  // field keeps its typing and a focused control the keys it uses; otherwise
  // the registry runs the action.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || openRef.current) return;
      const a = registry.match(e);
      if (!a) return;
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod && ownsKey(e.target, e.key)) return;
      // An open menu owns the keys it uses.
      if ((e.target as HTMLElement | null)?.closest?.('.pop') && !isMod) return;
      e.preventDefault();
      a.run(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [registry]);

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 1800);
    return () => clearTimeout(id);
  }, [notice]);

  return (
    <RegistryProvider registry={registry}>
      <LayerCtx.Provider value={layer}>
        <GlobalActions
          menuOpen={open?.kind === 'menu'}
          onMenu={() => (open?.kind === 'menu' ? close() : show({ kind: 'menu', how: 'keyboard' }))}
          onSheet={() => (open?.kind === 'sheet' ? close() : show({ kind: 'sheet' }))}
        />
        {children}
        <TipLayer />
        <CommandMenu
          open={open?.kind === 'menu'}
          instant={open?.kind === 'menu' && open.how === 'keyboard'}
          onClose={close}
        />
        <ShortcutSheet open={open?.kind === 'sheet'} onClose={close} />
        <Notice notice={notice} />
      </LayerCtx.Provider>
    </RegistryProvider>
  );
}

function GlobalActions({
  menuOpen,
  onMenu,
  onSheet,
}: {
  menuOpen: boolean;
  onMenu: () => void;
  onSheet: () => void;
}) {
  useActions([
    {
      id: 'page.menu',
      label: menuOpen ? 'Close the command menu' : 'Open the command menu',
      group: 'Page',
      keys: MENU_KEYS,
      run: onMenu,
      menu: false,
    },
    {
      id: 'page.shortcuts',
      label: 'Keyboard shortcuts',
      group: 'Page',
      keys: SHEET_KEYS,
      run: onSheet,
      keywords: 'keys help',
    },
  ]);
  return null;
}

/** The masthead's way into the command menu, for a reader without a keyboard. */
export function CommandButton({ className = '' }: { className?: string }) {
  const layer = useLayer();
  if (!layer) return null;
  return (
    <button
      type="button"
      className={`cmdk-btn ${className}`}
      onClick={() => layer.openMenu('pointer')}
      aria-label="Search and jump"
      aria-keyshortcuts={ariaKeys(MENU_KEYS)}
      data-testid="command-open"
      {...tip('Search and jump', { keys: MENU_KEYS, side: 'bottom' })}
    >
      <Command aria-hidden="true" />
      <span className="cmdk-btn__label">Search</span>
      <kbd className="kbd cmdk-btn__kbd">{keyLabel(MENU_KEYS[0])}</kbd>
    </button>
  );
}

/** Every shortcut the page has now, grouped as the registry groups them. */
function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const presence = usePresence<HTMLDivElement>(open);
  const { actions } = useRegistrySnapshot();
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (open) closeRef.current?.focus({ preventScroll: true });
  }, [open]);
  const close = onClose;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const box = presence.props.ref.current;
      if (box && !box.contains(e.target as Node)) close();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  });
  const groups = useMemo(() => {
    const out: { group: string; list: typeof actions }[] = [];
    for (const a of actions) {
      if (!a.keys?.length) continue;
      const g = out.find((x) => x.group === a.group);
      if (g) g.list.push(a);
      else out.push({ group: a.group, list: [a] });
    }
    // The page's own keys last: what this screen does comes first.
    return [...out.filter((g) => g.group !== 'Page'), ...out.filter((g) => g.group === 'Page')];
  }, [actions]);
  if (!presence.mounted || typeof document === 'undefined') return null;
  return createPortal(
    <div className="cmdk-scrim" data-leaving={presence.leaving || undefined}>
      <div
        {...presence.props}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        data-testid="shortcut-sheet"
        data-layer={open ? 'top' : undefined}
      >
        <header className="sheet__head">
          <h2 id="sheet-title" className="sheet__title">
            Keyboard shortcuts
          </h2>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn icon-btn--ghost icon-btn--sm"
            onClick={close}
            aria-label="Close"
            {...tip('Close', { keys: ['Escape'] })}
          >
            <X aria-hidden="true" />
          </button>
        </header>
        <div className="sheet__body">
          {groups.map((g) => (
            <section key={g.group} className="sheet__group" aria-label={g.group}>
              <h3 className="sheet__group-title">{g.group}</h3>
              <dl className="sheet__list">
                {g.list.map((a) => (
                  <div
                    key={a.id}
                    className="sheet__row"
                    data-testid="shortcut-row"
                    data-action={a.id}
                  >
                    <dt className="sheet__label">{a.label}</dt>
                    <dd className="sheet__keys">
                      {a.keys!.map((k, i) => (
                        <span key={k} className="sheet__key">
                          {i > 0 ? <span className="sheet__or">or</span> : null}
                          <kbd className="kbd">{keyLabel(k)}</kbd>
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Notice({ notice }: { notice: { text: string; n: number } | null }) {
  const presence = usePresence<HTMLDivElement>(notice !== null);
  const [last, setLast] = useState('');
  if (notice && notice.text !== last) setLast(notice.text);
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="notice-layer" aria-live="polite" data-testid="notice">
      {presence.mounted ? (
        <div {...presence.props} className="toast" key={notice?.n}>
          {notice?.text ?? last}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

/** Whether the registry is there: a component drawn alone keeps working without shortcuts. */
export function useHasRegistry(): boolean {
  return useRegistry() !== null;
}
