/**
 * A menu that grows out of its trigger: its transform origin is the trigger's point on the menu's
 * edge. Portaled and fixed so a clipped parent never cuts it. The enter is a `@starting-style`
 * transition, so a close mid-enter reverses from where it is.
 */
import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePresence } from '../lib/presence';
import { useLatest } from '../data/hooks';
import { onDetach, registerAnchor } from './focus';

export type Placement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end';

export interface Placed {
  left: number;
  top: number;
  side: 'top' | 'bottom';
  align: 'start' | 'end';
  /** In the menu's own pixels: the trigger's centre on the near edge. */
  originX: number;
  originY: number;
}

const GAP = 4;
const MARGIN = 8;

/** Flips to the other side or alignment where the viewport has no room. */
export function place(
  anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  prefer: Placement = 'bottom-start',
): Placed {
  const [pSide, pAlign] = prefer.split('-') as ['top' | 'bottom', 'start' | 'end'];
  const roomBelow = viewport.height - anchor.bottom - GAP - MARGIN;
  const roomAbove = anchor.top - GAP - MARGIN;
  const side: 'top' | 'bottom' =
    pSide === 'bottom'
      ? roomBelow >= size.height || roomBelow >= roomAbove
        ? 'bottom'
        : 'top'
      : roomAbove >= size.height || roomAbove >= roomBelow
        ? 'top'
        : 'bottom';
  const fitsStart = anchor.left + size.width <= viewport.width - MARGIN;
  const fitsEnd = anchor.right - size.width >= MARGIN;
  const align: 'start' | 'end' =
    pAlign === 'start'
      ? fitsStart || !fitsEnd
        ? 'start'
        : 'end'
      : fitsEnd || !fitsStart
        ? 'end'
        : 'start';
  let left = align === 'start' ? anchor.left : anchor.right - size.width;
  left = Math.min(Math.max(MARGIN, left), Math.max(MARGIN, viewport.width - MARGIN - size.width));
  let top = side === 'bottom' ? anchor.bottom + GAP : anchor.top - GAP - size.height;
  top = Math.max(MARGIN, Math.min(top, viewport.height - MARGIN - size.height));
  const cx = anchor.left + anchor.width / 2 - left;
  const originX = Math.min(Math.max(0, cx), size.width);
  const originY = side === 'bottom' ? 0 : size.height;
  return {
    left: Math.round(left),
    top: Math.round(top),
    side,
    align,
    originX: Math.round(originX),
    originY: Math.round(originY),
  };
}

export function Popover({
  open,
  anchor,
  onClose,
  placement = 'bottom-start',
  children,
  className = '',
  label,
  testId,
  role = 'dialog',
  returnFocus = true,
}: {
  open: boolean;
  anchor: HTMLElement | null;
  onClose: (why: 'escape' | 'outside' | 'blur') => void;
  placement?: Placement;
  children: ReactNode;
  className?: string;
  label: string;
  testId?: string;
  role?: 'dialog' | 'menu' | 'listbox';
  /** Escape gives the focus back to the trigger. */
  returnFocus?: boolean;
}) {
  const presence = usePresence<HTMLDivElement>(open);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const id = useId();
  const box = () => document.getElementById(id);

  // Re-placed after every render, since a pick can move its trigger.
  const measure = useLatest(() => {
    const el = box();
    if (!el || !anchor) return;
    const next = place(
      anchor.getBoundingClientRect(),
      { width: el.offsetWidth, height: el.offsetHeight },
      { width: window.innerWidth, height: window.innerHeight },
      placement,
    );
    setPlaced((p) =>
      p &&
      p.left === next.left &&
      p.top === next.top &&
      p.originX === next.originX &&
      p.originY === next.originY &&
      p.side === next.side
        ? p
        : next,
    );
  });
  useLayoutEffect(() => {
    if (open) measure.current();
  });
  useEffect(() => {
    if (!open) return;
    const on = () => measure.current();
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, { capture: true, passive: true });
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('scroll', on, { capture: true });
    };
  }, [open, measure]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (box()?.contains(t) || anchor?.contains(t)) return;
      onClose('outside');
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- box() reads the element by its id
  }, [open, anchor, onClose]);

  useLayoutEffect(() => {
    const el = box();
    if (!el || !open) return;
    registerAnchor(el, anchor);
    return () => registerAnchor(el, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- box() reads the element by its id
  }, [open, anchor, presence.mounted]);

  // A detached trigger closes its menu before the next paint, with no exit fade.
  const skipExit = presence.skipExit;
  useEffect(() => {
    if (!open || !anchor) return;
    return onDetach(anchor, () => {
      skipExit();
      onClose('outside');
    });
  }, [open, anchor, onClose, skipExit]);

  if (!presence.mounted || typeof document === 'undefined') return null;
  return createPortal(
    <div
      {...presence.props}
      id={id}
      className={`pop ${className}`}
      role={role}
      aria-label={label}
      data-testid={testId}
      data-side={placed?.side}
      data-align={placed?.align}
      data-placed={placed ? 'true' : undefined}
      style={
        placed
          ? {
              left: placed.left,
              top: placed.top,
              transformOrigin: `${placed.originX}px ${placed.originY}px`,
            }
          : { left: -9999, top: -9999 }
      }
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          onClose('escape');
          if (returnFocus) anchor?.focus();
        }
      }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!to) return;
        if (e.currentTarget.contains(to) || anchor?.contains(to)) return;
        onClose('blur');
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
