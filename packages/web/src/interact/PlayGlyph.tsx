import { Pause, Play } from '@phosphor-icons/react';

/**
 * Play and Pause as one glyph that turns from one into the other (DESIGN.md
 * section 14): both shapes are drawn, stacked, and the state crossfades and
 * scales between them, so the control shows its new state as it changes.
 */
export function PlayGlyph({ playing }: { playing: boolean }) {
  return (
    <span className="play-glyph" data-playing={playing ? 'true' : 'false'} aria-hidden="true">
      <Play weight="fill" className="play-glyph__play" />
      <Pause weight="fill" className="play-glyph__pause" />
    </span>
  );
}
