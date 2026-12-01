/**
 * The viewer's guesses and the reveal. Kept in memory only: the page may sit
 * in a sandboxed iframe where storage throws, and a guess is a moment, not a
 * setting. A team's truth shows once the viewer has guessed for it, revealed
 * it without guessing, or turned the reveal on for every team.
 */
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TeamRole } from '@gt3/shared';

/** A guess: the seat the viewer thinks had the brief, or no one. */
export type Guess = TeamRole | 'none';

export interface RevealState {
  /**
   * An open bundle (`index.open`, SPEC "Open bundles"): every team's truth is shown from the
   * start, and there is no guess, no reveal control and nothing sealed anywhere on the page.
   */
  open: boolean;
  guesses: Readonly<Record<string, Guess>>;
  /** Teams revealed without a guess. */
  shown: ReadonlySet<string>;
  all: boolean;
  guess(team: string, g: Guess): void;
  show(team: string): void;
  setAll(on: boolean): void;
  isRevealed(team: string): boolean;
}

const Ctx = createContext<RevealState | null>(null);

export function RevealProvider({ children }: { children: ReactNode }) {
  const [guesses, setGuesses] = useState<Record<string, Guess>>({});
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const [all, setAll] = useState(false);
  const value = useMemo<RevealState>(
    () => ({
      open: false,
      guesses,
      shown,
      all,
      // A guess is final, like an inquiry answer: the first one stands.
      guess: (team, g) => setGuesses((m) => (team in m ? m : { ...m, [team]: g })),
      show: (team) => setShown((s) => new Set(s).add(team)),
      setAll,
      isRevealed: (team) => all || team in guesses || shown.has(team),
    }),
    [guesses, shown, all],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

const NO_GUESSES: Readonly<Record<string, Guess>> = Object.freeze({});
const NONE_SHOWN: ReadonlySet<string> = new Set();
const ignore = () => undefined;

/** The reveal state of an open bundle: everything shown, nothing to guess, nothing to change. */
export const OPEN_REVEAL: RevealState = Object.freeze({
  open: true,
  guesses: NO_GUESSES,
  shown: NONE_SHOWN,
  all: true,
  guess: ignore,
  show: ignore,
  setAll: ignore,
  isRevealed: () => true,
});

/**
 * The page of an open bundle (SPEC "Open bundles"): inside it every team reads as revealed, and
 * the controls that would guess or reveal are not drawn. Without `open` it changes nothing.
 */
export function OpenBundle({ open, children }: { open: boolean; children: ReactNode }) {
  return open ? <Ctx.Provider value={OPEN_REVEAL}>{children}</Ctx.Provider> : <>{children}</>;
}

/** Whether the page is an open bundle; false outside any reveal state. */
export function useOpenBundle(): boolean {
  return useContext(Ctx)?.open === true;
}

/**
 * The reveal state of the page around it, or a fresh one where there is none:
 * the app shares one across its Teams screens, a screen shown alone keeps its own.
 */
export function RevealBoundary({ children }: { children: ReactNode }) {
  const v = useContext(Ctx);
  return v ? <>{children}</> : <RevealProvider>{children}</RevealProvider>;
}

export function useReveal(): RevealState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useReveal() outside <RevealProvider>');
  return v;
}

/** Whether a guess names the truth: the seat with the brief, or no one when there was none. */
export function guessIsRight(g: Guess, briefSeat: TeamRole | null): boolean {
  return briefSeat === null ? g === 'none' : g === briefSeat;
}
