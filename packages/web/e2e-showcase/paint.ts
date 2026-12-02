import type { Locator, Page } from '@playwright/test';

export /**
 * Time from a press to the first frame showing the view it asked for, checked
 * each animation frame; `frames` 1 means the next paint shows it. `ready` is a
 * selector, or `self:<attr>=<value>` for the pressed element itself.
 */
async function clickToPaint(
  page: Page,
  target: Locator,
  ready: string,
  how: 'warm' | 'cold' = 'warm',
): Promise<{ ms: number; frames: number; blank: boolean }> {
  if (how === 'warm') {
    await target.hover();
    await page.waitForTimeout(150);
  }
  const handle = await target.elementHandle();
  if (!handle) throw new Error('nothing to press');
  return page.evaluate(
    ([el, sel]) =>
      new Promise<{ ms: number; frames: number; blank: boolean }>((resolve) => {
        const t0 = performance.now();
        let frames = 0;
        let blank = false;
        const self = /^self:([\w-]+)=(.*)$/.exec(sel);
        const done = () =>
          self
            ? (el as HTMLElement).getAttribute(self[1]!) === self[2]
            : !!document.querySelector(sel);
        const check = () => {
          frames += 1;
          // Between the press and the view: a loading state, or no view at all, is a blank.
          if (
            document.querySelector('[data-testid="loading-state"]') ||
            !document.querySelector(
              '[data-testid="showcase"][data-state="ready"], [data-testid^="screen-"]',
            )
          )
            blank = true;
          if (done()) resolve({ ms: performance.now() - t0, frames, blank });
          else if (frames > 600) resolve({ ms: Infinity, frames, blank });
          else requestAnimationFrame(check);
        };
        // An element of a chart is SVG, which has no click(): dispatch the event as a press does.
        el.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, view: window }),
        );
        requestAnimationFrame(check);
      }),
    [handle, ready] as const,
  );
}
