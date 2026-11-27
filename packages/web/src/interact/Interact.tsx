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
  ownsKey,
  Registry,
  RegistryProvider,
  useActions,
  useRegistry,
  useRegistrySnapshot,
} from './actions';
import { CommandMenu } from './CommandMenu';
import { tip, TipLayer } from './Tooltip';

interface Layer {
  openMenu: (how: 'keyboard' | 'pointer') => void;
  openSheet: () => void;
  /** A one-line notice that an action did what it said. */
  notify: (text: string) => void;
}

const LayerCtx = createContext<Layer | null>(null);

export function useLayer(): Layer | null {
  return useContext(LayerCtx);
}

export const MENU_KEYS = ['Mod+k'] as const;
export const SHEET_KEYS = ['?'] as const;

export function InteractionRoot({ children }: { children: ReactNode }) {
  const registry = useMemo(() => new Registry(), []);
  const [menu, setMenu] = useState<null | 'keyboard' | 'pointer'>(null);
  const [sheet, setSheet] = useState(false);
  const [notice, setNotice] = useState<{ text: string; n: number } | null>(null);
  const layer = useMemo<Layer>(
    () => ({
      openMenu: (how) => {
        setSheet(false);
        setMenu(how);
      },
      openSheet: () => {
        setMenu(null);
        setSheet(true);
      },
      notify: (text) => setNotice((n) => ({ text, n: (n?.n ?? 0) + 1 })),
    }),
    [],
  );

  // The shortcuts: one listener for the page. A field keeps its typing and a
  // focused control the keys it uses; otherwise the registry runs the action.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const a = registry.match(e);
      if (!a) return;
      const isMod = e.metaKey || e.ctrlKey;
      if (!isMod && ownsKey(e.target, e.key)) return;
      // An open menu or dialog owns the keyboard, except its own shortcut, which closes it.
      const inLayer = (e.target as HTMLElement | null)?.closest?.('.cmdk, .sheet, .pop');
      if (inLayer && !isMod) return;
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
          menuOpen={menu !== null}
          onMenu={() => (menu ? setMenu(null) : setMenu('keyboard'))}
          onSheet={() => setSheet((s) => !s)}
        />
        {children}
        <TipLayer />
        <CommandMenu
          open={menu !== null}
          instant={menu === 'keyboard'}
          onClose={() => setMenu(null)}
        />
        <ShortcutSheet open={sheet} onClose={() => setSheet(false)} />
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
  const opener = useRef<HTMLElement | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (open) {
      opener.current = document.activeElement as HTMLElement | null;
      closeRef.current?.focus({ preventScroll: true });
    }
  }, [open]);
  const close = useCallback(() => {
    onClose();
    const back = opener.current;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }, [onClose]);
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
        onKeyDown={(e) => {
          if (e.key === 'Escape' || e.key === '?') {
            e.preventDefault();
            e.stopPropagation();
            close();
          }
        }}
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
