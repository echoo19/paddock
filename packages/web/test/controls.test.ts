// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { FrameLoop, PlaybackClock, throttleTicks, type ClockState } from '../src/race/clock';
import { ownsKey } from '../src/interact/actions';
import { pollUntil, shouldStillNavigate, sleep } from '../src/lib/lifetime';

describe('frame loop (finding 7)', () => {
  it('consumes the full wall delta: a one-second stall at 16x advances 16 s of replay', () => {
    const clock = new PlaybackClock(100);
    clock.setSpeed(16);
    clock.play();
    const loop = new FrameLoop(clock);
    loop.step(1000);
    loop.step(1016);
    const before = clock.time;
    const { intervalMs } = loop.step(2016);
    expect(intervalMs).toBe(1000);
    expect(clock.time - before).toBeCloseTo(16, 9);
  });

  it('starts fresh after a re-anchor, so time spent hidden is not played', () => {
    const clock = new PlaybackClock(100);
    clock.play();
    const loop = new FrameLoop(clock);
    loop.step(0);
    loop.step(500);
    loop.reanchor();
    loop.step(60_000);
    expect(clock.time).toBeCloseTo(0.5, 9);
    loop.step(60_100);
    expect(clock.time).toBeCloseTo(0.6, 9);
  });

  it('reports the end of the replay once', () => {
    const clock = new PlaybackClock(1);
    clock.play();
    const loop = new FrameLoop(clock);
    loop.step(0);
    expect(loop.step(2000).ended).toBe(true);
    expect(loop.step(2100).ended).toBe(false);
  });
});

describe('time display throttle (finding 8)', () => {
  it('passes play/pause/seek/speed at once but at most one tick per window at 16x', () => {
    let wall = 0;
    const seen: ClockState[] = [];
    const clock = new PlaybackClock(1000);
    clock.subscribe(
      throttleTicks(
        (s) => seen.push(s),
        125,
        () => wall,
      ),
    );
    clock.setSpeed(16);
    clock.play();
    const immediate = seen.length;
    expect(immediate).toBe(2);
    for (let f = 0; f < 120; f++) {
      wall += 1000 / 60;
      clock.tick(1 / 60);
    }
    // Two seconds of 60 Hz frames: at most one update per 125 ms.
    expect(seen.length - immediate).toBeLessThanOrEqual(17);
    expect(seen.length - immediate).toBeGreaterThanOrEqual(15);
    const n = seen.length;
    clock.pause();
    clock.seek(10);
    clock.setSpeed(2);
    expect(seen.length).toBe(n + 3);
  });
});

describe('global shortcuts and focused controls (finding 14)', () => {
  it('treat buttons, links, inputs, tabs, and sliders as interactive, plain elements not', () => {
    document.body.innerHTML = `
      <button id="b"><span id="inner">Pack</span></button>
      <a id="a" href="#x">x</a><input id="i" type="range"><div role="tab" id="t">t</div>
      <div id="plain"><canvas id="c"></canvas></div>`;
    // Space presses a focused button, link or tab; arrows move a focused slider.
    for (const id of ['b', 'inner', 'a', 't'])
      expect(ownsKey(document.getElementById(id), ' '), id).toBe(true);
    expect(ownsKey(document.getElementById('i'), 'ArrowRight')).toBe(true);
    // The canvas and the page itself keep nothing: the stage's keys reach it.
    for (const id of ['plain', 'c'])
      for (const k of [' ', 'ArrowRight', 'k'])
        expect(ownsKey(document.getElementById(id), k)).toBe(false);
    expect(ownsKey(document.body, ' ')).toBe(false);
    expect(ownsKey(window, ' ')).toBe(false);
  });
});

describe('screen lifetime (finding 11)', () => {
  it('stops polling and drops updates once the screen is gone', async () => {
    const controller = new AbortController();
    let fetches = 0;
    const updates: number[] = [];
    const run = pollUntil(
      () => Promise.resolve(++fetches),
      () => false,
      (n) => {
        updates.push(n);
        if (n === 3) controller.abort();
      },
      { signal: controller.signal, intervalMs: 1, wait: (ms, signal) => sleep(ms, signal) },
    );
    await expect(run).resolves.toBeUndefined();
    expect(fetches).toBe(3);
    expect(updates).toEqual([1, 2, 3]);
  });

  it('ignores a status that resolves after the screen has gone', async () => {
    const controller = new AbortController();
    let resolve!: (n: number) => void;
    const onUpdate = vi.fn();
    const run = pollUntil(
      () => new Promise<number>((r) => (resolve = r)),
      () => true,
      onUpdate,
      {
        signal: controller.signal,
        intervalMs: 1,
      },
    );
    controller.abort();
    resolve(1);
    await run;
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('navigates only while the screen lives and the user has not moved on', () => {
    const live = new AbortController();
    expect(shouldStillNavigate(live.signal, '#/garage', '#/garage')).toBe(true);
    expect(shouldStillNavigate(live.signal, '#/garage', '#/standings')).toBe(false);
    live.abort();
    expect(shouldStillNavigate(live.signal, '#/garage', '#/garage')).toBe(false);
  });
});
