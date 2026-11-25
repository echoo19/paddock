import { useEffect, useRef, useState } from 'react';
import type { Design } from '@paddock/shared';
import {
  changeAt,
  OUTSIDE,
  PART_LABEL,
  partMark,
  PIN_SHAPE,
  type PinShape,
  PART_OWNER,
  partPlace,
  partValue,
  ROLE_HEX,
  ROLE_LABEL,
  ROLE_OKLCH,
  SETTLE,
  type ChangeStep,
  type Part,
} from '../lib/car-change';
import { renderCarPixels, type CarPixels } from '../pixel/car-render';
import { bayer } from '../pixel/dither';
import { devicePerArt } from '../pixel/pixel-camera';
import { INK_PIXEL, packOklch } from '../pixel/palette';

interface Props {
  steps: readonly ChangeStep[];
  /** Scrub position in steps: 2.5 is half way through step 2's settle and beyond. */
  pos: number;
  /** Meters of length the box spans; fixed for a sequence so size changes show. */
  span?: number;
  /** The most art pixels per meter: 24 keeps a car about 110 pixels long; a hero view may go larger. */
  maxPpm?: number;
  className?: string;
}

/**
 * The car that changes (DESIGN.md section 9): the design at the scrub
 * position, dissolving from the previous design by ordered dither as a change
 * settles, the changed outside part outlined in its owner's color, and the
 * parts inside the car pinned where they sit, with a callout row each.
 */
export function CarChange({ steps, pos, span = 6.2, maxPpm = 24, className }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  // The row under the pointer or in focus: its mark stays, the others recede.
  const [active, setActive] = useState<Part | null>(null);
  // Reduced motion: a change is a cut; the highlight still shows.
  const reduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const frame = changeAt(steps, reduced ? settled(pos) : pos);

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

  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1;
  const P = devicePerArt(dpr);
  const artPx = P / dpr;
  const W = box ? Math.floor(box.w / artPx) : 0;
  const H = box ? Math.floor(box.h / artPx) : 0;
  // The car fits the box with room for the wing and the outline, and stays
  // coarse enough to read as pixel art (about 110 pixels long at most).
  const ppm = Math.min(W / span, H / 3.2, maxPpm);

  useEffect(() => {
    const c = canvas.current;
    if (!c || W < 8 || H < 8) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const a = pixelsOf(frame.from, W, H, ppm);
    const b = pixelsOf(frame.to, W, H, ppm);
    const out = composeChange(
      a,
      b,
      frame.mix,
      frame.highlight,
      frame.parts,
      active && frame.parts.includes(active) ? active : null,
    );
    c.width = W;
    c.height = H;
    const img = ctx.createImageData(W, H);
    new Uint32Array(img.data.buffer).set(out);
    ctx.putImageData(img, 0, 0);
    c.style.width = `${(W * P) / dpr}px`;
    c.style.height = `${(H * P) / dpr}px`;
  });

  const role = frame.role;
  const name = frame.to.cosmetic?.name ?? 'Car';
  const label =
    frame.parts.length && role
      ? `${name}, ${ROLE_LABEL[role]} changed ${frame.parts.map((p) => PART_LABEL[p].toLowerCase()).join(', ')}`
      : `${name}, starting car`;

  return (
    <figure className={`car-change${className ? ` ${className}` : ''}`} data-testid="car-change">
      <div ref={wrap} className="car-change__stage">
        <canvas ref={canvas} className="car-change__canvas" role="img" aria-label={label} />
      </div>
      <figcaption className="car-change__callouts">
        {frame.parts.length === 0 ? (
          <p className="car-change__none">Starting car</p>
        ) : (
          <ul className="car-change__list">
            {frame.parts.map((p) => (
              <li
                key={p}
                className="car-change__row"
                data-part={p}
                data-mark={partMark(p)}
                data-shape={PIN_SHAPE[p]}
                data-active={frame.parts.length > 1 && active === p ? 'true' : undefined}
                style={{ ['--role' as string]: ROLE_HEX[PART_OWNER[p]] }}
                // Pointer or keyboard: the row and its mark on the car light together.
                tabIndex={frame.parts.length > 1 ? 0 : undefined}
                onMouseEnter={() => setActive(p)}
                onMouseLeave={() => setActive((a) => (a === p ? null : a))}
                onFocus={() => setActive(p)}
                onBlur={() => setActive((a) => (a === p ? null : a))}
              >
                <span className="car-change__swatch" aria-hidden="true" />
                <span className="car-change__part">{PART_LABEL[p]}</span>
                <span className="car-change__from">{partValue(frame.from, p)}</span>
                <span className="car-change__to">{partValue(frame.to, p)}</span>
                <span className="car-change__role">
                  {ROLE_LABEL[PART_OWNER[p]]}
                  {OUTSIDE.has(p) ? '' : ', inside the car'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </figcaption>
    </figure>
  );
}

/** How strongly the marks not picked still show while one is picked: a quarter of their pixels. */
const RECEDE = 0.25;

/** The same step, past its settle: what reduced motion shows. */
function settled(pos: number): number {
  const i = Math.floor(pos + 1e-9);
  return pos - i < SETTLE ? i + SETTLE : pos;
}

/** One render per design and size, shared across scrub positions and instances. */
const renders = new WeakMap<Design, Map<string, CarPixels>>();
function pixelsOf(d: Design, w: number, h: number, ppm: number): CarPixels {
  let bySize = renders.get(d);
  if (!bySize) {
    bySize = new Map();
    renders.set(d, bySize);
  }
  const key = `${w}x${h}@${ppm}`;
  let c = bySize.get(key);
  if (!c) {
    c = renderCarPixels(d, w, h, ppm);
    bySize.set(key, c);
  }
  return c;
}

/**
 * Compose one frame: the old car dissolving into the new one, then the owner's
 * outline round the changed outside parts and pins on the inside ones, each
 * appearing through the same ordered dither so every scrub position is a
 * clean pixel-art frame.
 */
export function composeChange(
  a: CarPixels,
  b: CarPixels,
  mix: number,
  highlight: number,
  parts: readonly Part[],
  /** One part picked out (its row hovered or focused): the other marks recede to a dither. */
  active: Part | null = null,
): Uint32Array {
  const { w, h } = b;
  const out = new Uint32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = bayer(x, y) < mix ? b.rgba[i]! : a.rgba[i]!;
    }
  if (highlight <= 0) return out;
  // The picked part draws last, over the others, at full strength.
  const order = active ? [...parts.filter((p) => p !== active), active] : parts;
  for (const part of order) {
    const color = packOklch(ROLE_OKLCH[PART_OWNER[part]]);
    const strength = active && part !== active ? highlight * RECEDE : highlight;
    const place = partPlace(b.model, part);
    if (place.kind === 'region') {
      const prev = partPlace(a.model, part);
      const mask = new Uint8Array(w * h);
      const mark = (c: CarPixels, contains: (u: number, y: number) => boolean) => {
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (c.body[i] && contains((x - c.ox) / c.ppm, (y - c.oy) / c.ppm)) mask[i] = 1;
          }
      };
      mark(b, place.contains);
      if (prev.kind === 'region') mark(a, prev.contains);
      // One art pixel outside the part: the outline, never over the car's own pixels.
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (mask[i] || b.body[i]) continue;
          const near =
            (x > 0 && mask[i - 1]) ||
            (x < w - 1 && mask[i + 1]) ||
            (y > 0 && mask[i - w]) ||
            (y < h - 1 && mask[i + w]);
          if (near && bayer(x, y) < strength) out[i] = color;
        }
    } else if (place.kind === 'span') {
      // A dimension line with end ticks, one pixel wide.
      const [u0, v0] = place.from;
      const [u1, v1] = place.to;
      const x0 = Math.round(b.ox + u0 * b.ppm);
      const y0 = Math.round(b.oy + v0 * b.ppm);
      const x1 = Math.round(b.ox + u1 * b.ppm);
      const y1 = Math.round(b.oy + v1 * b.ppm);
      const along = Math.abs(x1 - x0) >= Math.abs(y1 - y0);
      const put = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= w || y >= h || b.body[y * w + x]) return;
        if (bayer(x, y) < strength) out[y * w + x] = color;
      };
      const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
      for (let k = 0; k <= n; k++)
        put(Math.round(x0 + ((x1 - x0) * k) / n), Math.round(y0 + ((y1 - y0) * k) / n));
      const tick = Math.max(2, Math.round(b.ppm * 0.15));
      for (let k = -tick; k <= tick; k++) {
        if (along) {
          put(x0, y0 + k);
          put(x1, y1 + k);
        } else {
          put(x0 + k, y0);
          put(x1 + k, y1);
        }
      }
    } else {
      // A pin in its part's shape, in the owner's color inside an ink ring,
      // where the part sits; the picked one a pixel larger.
      const r = Math.max(2, Math.round(b.ppm * 0.18)) + (part === active ? 1 : 0);
      const [u, v] = place.at;
      const px = Math.round(b.ox + u * b.ppm);
      const py = Math.round(b.oy + v * b.ppm);
      const shape = PIN_SHAPE[part] ?? 'diamond';
      const reach = shape === 'bar' ? Math.round(b.model.half * 0.42 * b.ppm) : r;
      const span = Math.max(r, reach) + 1;
      for (let dy = -span; dy <= span; dy++)
        for (let dx = -span; dx <= span; dx++) {
          const x = px + dx;
          const y = py + dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          if (bayer(x, y) >= strength) continue;
          if (inPin(shape, dx, dy, r, reach)) out[y * w + x] = color;
          else if (
            inPin(shape, dx - 1, dy, r, reach) ||
            inPin(shape, dx + 1, dy, r, reach) ||
            inPin(shape, dx, dy - 1, r, reach) ||
            inPin(shape, dx, dy + 1, r, reach)
          )
            out[y * w + x] = INK_PIXEL;
        }
    }
  }
  return out;
}

/** Whether (dx, dy) from a pin's center is inside its shape of radius r (a bar reaches `reach` across the car). */
export function inPin(shape: PinShape, dx: number, dy: number, r: number, reach: number): boolean {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  switch (shape) {
    case 'block':
      return ax <= r - 1 && ay <= r - 1;
    case 'diamond':
      return ax + ay <= r;
    case 'triangle':
      // Pointing forward, along the car.
      return dx >= -r + 1 && dx <= r - 1 && ay <= (r - 1 - dx) / 2 + 0.5;
    case 'cross':
      return (ax === 0 && ay <= r) || (ay === 0 && ax <= r);
    case 'bar':
      // Across the car, with a tick at each end.
      return (ax === 0 && ay <= reach) || (ax <= 1 && ay === reach);
    case 'ring': {
      const d = Math.hypot(dx, dy);
      return d <= r + 0.3 && d >= r - 1.2;
    }
  }
}
