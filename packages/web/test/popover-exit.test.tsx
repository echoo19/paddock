// @vitest-environment jsdom
/**
 * A popover whose anchor alone leaves the page, while the component that owns it stays, goes at
 * once (review 28): it does not linger through its exit fade where nothing is any more. Closed in
 * the ordinary way it still fades.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { Popover } from '../src/interact/Popover';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom has no transitions: give every element a real exit fade, as the stylesheet does.
beforeEach(() => {
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el, p) => {
    const s = real(el, p);
    return new Proxy(s, {
      get: (t, k) => (k === 'transitionDuration' ? '0.2s' : (Reflect.get(t, k) as unknown)),
    });
  });
});

function Owner() {
  const [open, setOpen] = useState(true);
  const [anchorShown, setAnchorShown] = useState(true);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div>
      {anchorShown ? (
        <button ref={setAnchor} type="button" data-testid="anchor">
          Menu
        </button>
      ) : null}
      <button type="button" data-testid="drop" onClick={() => setAnchorShown(false)}>
        Drop the anchor
      </button>
      <button type="button" data-testid="close" onClick={() => setOpen(false)}>
        Close
      </button>
      <Popover
        open={open && !!anchor}
        anchor={anchor}
        onClose={() => setOpen(false)}
        label="Menu"
        testId="pop"
      >
        <p>Inside</p>
      </Popover>
    </div>
  );
}

describe('a popover and its exit', () => {
  it('goes at once, without its fade, when its anchor leaves and its owner stays', async () => {
    render(<Owner />);
    expect(screen.getByTestId('pop')).toBeTruthy();
    fireEvent.click(screen.getByTestId('drop'));
    // The detach is seen by a mutation observer, a microtask after the anchor goes.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('pop')).toBeNull();
    // The owner is still there.
    expect(screen.getByTestId('close')).toBeTruthy();
  });

  it('still fades when closed in the ordinary way', () => {
    render(<Owner />);
    fireEvent.click(screen.getByTestId('close'));
    const pop = screen.getByTestId('pop');
    expect(pop.hasAttribute('data-leaving')).toBe(true);
    fireEvent.transitionEnd(pop, { propertyName: 'opacity' });
    expect(screen.queryByTestId('pop')).toBeNull();
  });
});
