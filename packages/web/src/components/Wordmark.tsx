import { PRODUCT_NAME, WORDMARK } from '../lib/brand';

/** The short name in a car's position plate. Its accessible name is the full name. */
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
