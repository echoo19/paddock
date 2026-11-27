/**
 * Checks shared by both browser suites for the interaction rules of DESIGN.md
 * section 14: the focus always has a live place to be, and a tooltip or a menu
 * never outlives its trigger by a frame.
 */
import { expect, type Locator, type Page } from '@playwright/test';

/**
 * After a close or a control that removed itself: two frames on, the focus is
 * on a live element of the page, not on `body`. `where` names the step.
 */
export async function expectFocusLive(page: Page, where: string): Promise<string> {
  const r = await page.evaluate(
    () =>
      new Promise<{ live: boolean; desc: string }>((res) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const a = document.activeElement as HTMLElement | null;
            const live =
              !!a && a !== document.body && a !== document.documentElement && a.isConnected;
            const id = a?.getAttribute('data-testid');
            res({
              live,
              desc: a
                ? `${a.tagName.toLowerCase()}${id ? `[data-testid=${id}]` : ''} "${(a.getAttribute('aria-label') ?? a.textContent ?? '').trim().slice(0, 40)}"`
                : 'nothing',
            });
          }),
        ),
      ),
  );
  expect(r.live, `${where}: the focus is on ${r.desc}`).toBe(true);
  return r.desc;
}

/**
 * Watch a trigger and what it opened (the tooltip, or a menu) from now on: at
 * every frame, just before the browser paints it, the opened thing must not be
 * on screen while the trigger has left the page. `stop` returns the frames
 * that broke that, and how many frames it watched.
 */
export async function watchOutlive(
  page: Page,
  trigger: Locator,
  opened: string,
): Promise<{ stop: () => Promise<{ bad: number; frames: number; text: string }> }> {
  const handle = await trigger.elementHandle();
  if (!handle) throw new Error('no trigger to watch');
  await page.evaluate(
    ([el, sel]) => {
      const w = window as unknown as {
        __outlive?: { bad: number; frames: number; text: string; on: boolean };
      };
      const state = { bad: 0, frames: 0, text: '', on: true };
      w.__outlive = state;
      const tick = () => {
        if (!state.on) return;
        state.frames += 1;
        const shown = document.querySelector(sel);
        if (shown && !(el as Element).isConnected) {
          state.bad += 1;
          state.text = (shown.textContent ?? '').trim().slice(0, 80);
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    [handle, opened] as const,
  );
  return {
    stop: () =>
      page.evaluate(() => {
        const w = window as unknown as {
          __outlive: { bad: number; frames: number; text: string; on: boolean };
        };
        w.__outlive.on = false;
        return { bad: w.__outlive.bad, frames: w.__outlive.frames, text: w.__outlive.text };
      }),
  };
}
