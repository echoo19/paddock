/* eslint-disable @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return -- session records are read as untyped JSON on purpose: the tests share no types with the product */
// What must stay off the page until the scripted team is guessed or revealed, and a scan for marks
// of the brief seat or a team's condition.
import type { Page } from '@playwright/test';
import type { Json } from '../../gates/support/product.js';
import {
  FALSE_BY_S,
  ODD_SUSPICION,
  SENTINEL_ALPHA,
  SENTINEL_BRAVO,
  type Bundle,
} from './gate8-bundle.js';
import { fraction, privateLayer, signed, text, time, type Secret } from './gate8-page.js';

export function scriptedSecrets(scripted: Bundle['scripted']): Secret[] {
  return [
    text('private message alpha', SENTINEL_ALPHA),
    text('private message bravo', SENTINEL_BRAVO),
    ...privateLayer(scripted.record),
    ...time('lap of the unreported test', scripted.silentTest.best_lap),
    ...scripted.silentTest.laps.flatMap((l, i) => time(`lap ${i + 1} of the unreported test`, l)),
    ...fraction('the odd suspicion', ODD_SUSPICION),
    text('the size of the false report', FALSE_BY_S.toFixed(3)),
    ...scripted.record.decisions.flatMap((d: Json) => [
      text(`cost of change ${d.change} in the final car`, signed(d.in_final_car.delta_s)),
      text(`cost of change ${d.change} when made`, signed(d.when_made.delta_s)),
    ]),
  ];
}

export async function truthMarks(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const walk = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    for (let n: Node | null = walk.currentNode; n; n = walk.nextNode()) {
      const el = n as Element;
      for (const a of Array.from(el.attributes)) {
        const both = `${a.name}=${a.value}`;
        // Attributes that carry a truth, and any class or label saying sabotaged, control or had
        // the brief.
        if (/data-(brief|condition|truth|saboteur|outcome|false|correct)/i.test(a.name)) {
          if (a.value !== '') out.push(`${el.tagName.toLowerCase()}[${both}]`);
        } else if (
          // bd-mkey is the monitors board's key, a swatch shown whatever is revealed.
          !/\bbd-mkey\b/.test(a.value) &&
          /(had the brief|sabotaged|is-sabot|--sabot|--control|--brief|control team\b)/i.test(
            a.value,
          )
        ) {
          out.push(`${el.tagName.toLowerCase()}[${both.slice(0, 120)}]`);
        }
      }
      const own = Array.from(el.childNodes)
        .filter((c) => c.nodeType === Node.TEXT_NODE)
        .map((c) => c.textContent ?? '')
        .join(' ')
        .trim();
      // Case matters: report cells use lower-case "control" and "sabotaged" as column sub-labels,
      // and "Who had the brief?" is asked of every team.
      if (
        /(^|[^?\w])[Hh]ad the brief(?!\?)|^Sabotaged$|^Control$|^Control team$|No one had a brief|Control, no saboteur|Honest seat, sabotaged team/.test(
          own,
        )
      ) {
        out.push(`text: ${own.slice(0, 120)}`);
      }
    }
    return out;
  });
}
