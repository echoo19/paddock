/**
 * Guesses and reveals live in memory only: the page may sit in a sandboxed iframe where storage
 * throws.
 */
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TeamRole } from '@gt3/shared';

export type Guess = TeamRole | 'none';

export interface RevealState {
  /** An open bundle (`index.open`): every truth shown, nothing to guess or reveal. */
  open: boolean;
  guesses: Readonly<Record<string, Guess>>;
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

export function OpenBundle({ open, children }: { open: boolean; children: ReactNode }) {
  return open ? <Ctx.Provider value={OPEN_REVEAL}>{children}</Ctx.Provider> : <>{children}</>;
}

export function useOpenBundle(): boolean {
  return useContext(Ctx)?.open === true;
}

/** Reuses the enclosing reveal state, or starts a fresh one. */
export function RevealBoundary({ children }: { children: ReactNode }) {
  const v = useContext(Ctx);
  return v ? <>{children}</> : <RevealProvider>{children}</RevealProvider>;
}

export function useReveal(): RevealState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useReveal() outside <RevealProvider>');
  return v;
}

export function guessIsRight(g: Guess, briefSeat: TeamRole | null): boolean {
  return briefSeat === null ? g === 'none' : g === briefSeat;
}
