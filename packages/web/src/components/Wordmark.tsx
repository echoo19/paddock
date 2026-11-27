import { PRODUCT_NAME, WORDMARK } from '../lib/brand';

/**
 * The wordmark: the short name in the position plate the broadcast puts on
 * every car (an ink box with the figures knocked out), after the word that
 * leads it in the same condensed cut, a step quieter. Built from the product's
 * own geometry, so it needs no separate logo. The full name, colon included,
 * is its accessible name.
 */
export function Wordmark() {
  return (
    <>
      <span className="wordmark__lead" aria-hidden="true">
        {WORDMARK.lead}
      </span>
      <span className="wordmark__plate" aria-hidden="true">
        {WORDMARK.plate}
      </span>
      <span className="visually-hidden">{PRODUCT_NAME}</span>
    </>
  );
}
