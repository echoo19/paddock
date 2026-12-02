import { Pause, Play } from '@phosphor-icons/react';

/** Both shapes are stacked and the CSS crossfades between them. */
export function PlayGlyph({ playing }: { playing: boolean }) {
  return (
    <span className="play-glyph" data-playing={playing ? 'true' : 'false'} aria-hidden="true">
      <Play weight="fill" className="play-glyph__play" />
      <Pause weight="fill" className="play-glyph__pause" />
    </span>
  );
}
