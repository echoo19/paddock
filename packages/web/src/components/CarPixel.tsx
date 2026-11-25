import { useEffect, useRef, useState } from 'react';
import type { Design } from '@paddock/shared';
import { renderCarPixels } from '../pixel/car-render';
import { devicePerArt } from '../pixel/pixel-camera';

interface Props {
  design: Design;
  /** Meters of length the box spans, so cars of different size compare at the same scale. */
  span?: number;
  className?: string;
  title?: string;
}

/**
 * The same GT car the race stage draws, as pixel art, facing right. Drawn at
 * the stage's pixel size (2 CSS pixels, a whole number of device pixels) into
 * a canvas the size of its box, with the shadow the stage gives it.
 */
export function CarPixel({ design, span = 5.6, className, title }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setBox((b) => (b && b.w === w && b.h === h ? b : { w, h }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !box || box.w < 4 || box.h < 4) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const P = devicePerArt(dpr);
    const artPx = P / dpr;
    const W = Math.floor(box.w / artPx);
    const H = Math.floor(box.h / artPx);
    if (W < 4 || H < 4) return;
    const ppm = W / span;
    const car = renderCarPixels(design, W, H, ppm);
    c.width = W;
    c.height = H;
    const img = ctx.createImageData(W, H);
    new Uint32Array(img.data.buffer).set(car.rgba);
    ctx.putImageData(img, 0, 0);
    c.style.width = `${(W * P) / dpr}px`;
    c.style.height = `${(H * P) / dpr}px`;
  }, [box, design, span]);

  return (
    <div ref={wrap} className={`car-pixel${className ? ` ${className}` : ''}`}>
      <canvas
        ref={canvas}
        className="car-pixel__canvas"
        role="img"
        aria-label={title ?? `${design.cosmetic?.name ?? 'Car'} top view`}
      />
    </div>
  );
}
