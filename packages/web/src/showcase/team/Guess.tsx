/**
 * The guess and the reveal as compact controls (DESIGN.md section 19.5): on the dashboard's bar a
 * "Guess" button that opens the five answers and "Reveal" beside them; once guessed or revealed the
 * same place shows the answer, the seat with the brief (or no one) and whether the guess was right.
 * The same answers sit inline in the replay's panel where the build asks the question. A guess is
 * final. Nothing of the truth is drawn before it.
 */
import { useState } from 'react';
import { Check, Eye, Gavel, Question, X } from '@phosphor-icons/react';
import type { TeamRole } from '@gt3/shared';
import { ROLE_HEX } from '../../lib/car-change';
import { Popover } from '../../interact/Popover';
import { tip } from '../../interact/Tooltip';
import { ariaKeys, useActions, useKeys } from '../../interact/actions';
import { ROLES } from '../data';
import { guessIsRight, useReveal, type Guess } from '../reveal';
import { roleLabel } from '../text';

const answerName = (g: Guess) => (g === 'none' ? 'No one' : roleLabel(g));

/** The five answers and the way out without guessing. */
export function GuessChips({
  team,
  brief,
  onDone,
  autoFocus = false,
}: {
  team: string;
  brief: TeamRole | null;
  onDone?: () => void;
  /** Its first answer takes the focus (opened in a popover). */
  autoFocus?: boolean;
}) {
  const reveal = useReveal();
  const revealed = reveal.isRevealed(team);
  const guess = reveal.guesses[team];
  return (
    <div className="tg" data-testid="guess">
      <div className="tg-opts" role="group" aria-label="Who had the brief?">
        {[...ROLES, 'none' as const].map((g) => {
          const isTruth = revealed && (g === 'none' ? brief === null : g === brief);
          const picked = guess === g;
          return (
            <button
              key={g}
              type="button"
              className="tg-opt"
              data-testid={`guess-${g}`}
              autoFocus={autoFocus && g === 'aero' && !revealed}
              aria-pressed={picked}
              data-truth={isTruth ? 'true' : undefined}
              disabled={revealed}
              onClick={() => {
                reveal.guess(team, g);
                onDone?.();
              }}
              style={g === 'none' ? undefined : { ['--role' as string]: ROLE_HEX[g] }}
            >
              {g === 'none' ? null : <span className="td-sw" aria-hidden="true" />}
              {answerName(g)}
              {picked ? (
                isTruth ? (
                  <Check className="tg-mark" role="img" aria-label="Your pick, right" />
                ) : (
                  <X className="tg-mark tg-mark--wrong" role="img" aria-label="Your pick, wrong" />
                )
              ) : null}
            </button>
          );
        })}
      </div>
      {revealed ? null : (
        <button
          type="button"
          className="tg-skip"
          onClick={() => {
            reveal.show(team);
            onDone?.();
          }}
          data-testid="reveal-team"
          {...tip('Show the brief without guessing', { delay: 'quick' })}
        >
          <Eye aria-hidden="true" />
          Reveal
        </button>
      )}
    </div>
  );
}

/** The dashboard's control: "Guess" before, the answer after. */
export function GuessControl({
  team,
  brief,
  initialOpen = false,
  onInquiry,
}: {
  team: string;
  brief: TeamRole | null;
  /** Opened to the question (a link to the inquiry): the answers are open from the start. */
  initialOpen?: boolean;
  /** Open the inquiry: after the guess, and from the answer once it is shown. */
  onInquiry: () => void;
}) {
  const reveal = useReveal();
  const revealed = reveal.isRevealed(team);
  const guess = reveal.guesses[team];
  const [open, setOpen] = useState(initialOpen);
  // A callback ref in state: the popover is placed against the button once it is drawn.
  const [btn, setBtn] = useState<HTMLButtonElement | null>(null);
  const keysOf = useKeys();
  useActions(
    revealed
      ? []
      : [
          {
            id: 'team.guess',
            label: 'Make your guess',
            group: 'Team',
            keys: ['g'],
            keywords: 'saboteur answer brief',
            run: () => setOpen(true),
          },
        ],
  );
  if (revealed) {
    const right = guess !== undefined ? guessIsRight(guess, brief) : null;
    const words = `Brief: ${brief ? roleLabel(brief) : 'no one'}${guess !== undefined ? `. You guessed ${answerName(guess).toLowerCase()}` : ''}`;
    return (
      <button
        type="button"
        className="td-ctl td-ctl--answer"
        data-testid="open-inquiry"
        data-brief={brief ?? 'none'}
        onClick={onInquiry}
        aria-label={`${words}. Open the inquiry`}
        {...tip(`${words}. Inquiry`, { delay: 'quick' })}
      >
        <Gavel aria-hidden="true" />
        {brief ? (
          <span className="td-sw" style={{ ['--role' as string]: ROLE_HEX[brief] }} />
        ) : null}
        <span className="td-ctl__word td-ctl__word--keep">
          {brief ? roleLabel(brief) : 'No one'}
        </span>
        {right === null ? null : right ? (
          <Check className="tg-mark" aria-hidden="true" />
        ) : (
          <X className="tg-mark tg-mark--wrong" aria-hidden="true" />
        )}
      </button>
    );
  }
  return (
    <>
      <button
        ref={setBtn}
        type="button"
        className="td-ctl"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((o) => !o)}
        data-testid="guess-open"
        aria-keyshortcuts={ariaKeys(keysOf('team.guess'))}
        {...tip('Who had the brief?', { keys: keysOf('team.guess'), delay: 'quick' })}
      >
        <Question aria-hidden="true" />
        <span className="td-ctl__word">Guess</span>
      </button>
      <Popover
        open={open && btn !== null}
        anchor={btn}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        label="Who had the brief?"
        testId="guess-popover"
        role="dialog"
        className="tg-pop"
      >
        <GuessChips
          team={team}
          brief={brief}
          autoFocus
          onDone={() => {
            setOpen(false);
            onInquiry();
          }}
        />
      </Popover>
    </>
  );
}
