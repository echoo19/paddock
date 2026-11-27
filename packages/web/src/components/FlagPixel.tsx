import { useEffect, useRef } from 'react';
import { devicePerArt } from '../pixel/pixel-camera';
import { packOklch, STAGE_RAMPS } from '../pixel/palette';

/**
 * The one moment of fun (DESIGN.md section 14): when the reader names the
 * seat that had the brief, a marshal's checkered flag beside the verdict
 * waves once, in the stage's pixel art (its paint white, its tire black, its
 * steel), stepped like a sprite, and comes to rest. Half a second, once, never
 * again for that team; under reduced motion it is simply there, at rest.
 */
const W = 18;
const H = 14;
const FLAG_W = 12;
const FLAG_H = 8;
const CHECK = 2;
/** Six stepped frames, then rest: the wave's height in art pixels on each. */
const WAVE = [1, 1.5, 1.5, 1, 0.5, 0];
const FRAME_MS = 85;

function draw(ctx: CanvasRenderingContext2D, amp: number, phase: number) {
  const img = ctx.createImageData(W, H);
  const px = new Uint32Array(img.data.buffer);
  const white = packOklch(STAGE_RAMPS.paint[2]);
  const shade = packOklch(STAGE_RAMPS.paint[0]);
  const black = packOklch(STAGE_RAMPS.rubber[1]);
  const steel = packOklch(STAGE_RAMPS.steel[2]);
  const steelDark = packOklch(STAGE_RAMPS.steel[0]);
  const set = (x: number, y: number, c: number) => {
    if (x >= 0 && x < W && y >= 0 && y < H) px[y * W + x] = c;
  };
  // The pole, lit on its left.
  for (let y = 1; y < H; y++) {
    set(1, y, steel);
    set(2, y, steelDark);
  }
  set(1, 0, steel);
  // The flag: each column lifted by the wave, the far end most.
  for (let x = 0; x < FLAG_W; x++) {
    const lift = Math.round(amp * Math.sin(phase + x * 0.75) * (x / FLAG_W + 0.3));
    for (let y = 0; y < FLAG_H; y++) {
      const dark = (Math.floor(x / CHECK) + Math.floor(y / CHECK)) % 2 === 1;
      // The trailing edge of each fold in shade, so the cloth reads as turning.
      const folded = amp > 0 && Math.sin(phase + x * 0.75) < -0.6;
      set(3 + x, 1 + y - lift, dark ? black : folded ? shade : white);
    }
  }
  ctx.putImageData(img, 0, 0);
}

export function FlagPixel({ play }: { play: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const P = devicePerArt(dpr);
    c.width = W;
    c.height = H;
    c.style.width = `${(W * P) / dpr}px`;
    c.style.height = `${(H * P) / dpr}px`;
    const reduced =
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!play || reduced) {
      draw(ctx, 0, 0);
      return;
    }
    let i = 0;
    draw(ctx, WAVE[0]!, 0);
    const id = setInterval(() => {
      i += 1;
      if (i >= WAVE.length) {
        clearInterval(id);
        draw(ctx, 0, 0);
        return;
      }
      draw(ctx, WAVE[i]!, i * 1.1);
    }, FRAME_MS);
    return () => clearInterval(id);
  }, [play]);
  return <canvas ref={ref} className="flag-pixel" aria-hidden="true" data-testid="flag-pixel" />;
}
