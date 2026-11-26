/**
 * The viewer's guesses and the reveal. Kept in memory only: the page may sit
 * in a sandboxed iframe where storage throws, and a guess is a moment, not a
 * setting. A team's truth shows once the viewer has guessed for it, revealed
 * it without guessing, or turned the reveal on for every team.
 */
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TeamRole } from '@paddock/shared';

/** A guess: the seat the viewer thinks had the brief, or no one. */
export type Guess = TeamRole | 'none';

export interface RevealState {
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
