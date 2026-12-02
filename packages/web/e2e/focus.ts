import { expect, type Locator, type Page } from '@playwright/test';

/** Two frames after a close, the focus is on a live element, not on `body`. */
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
 * Counts frames in which `opened` is on screen after its trigger has left the
 * page. A tooltip or menu must never outlive its trigger by a frame.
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
