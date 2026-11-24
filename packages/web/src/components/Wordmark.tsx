/**
 * The Paddock wordmark: the P set in the position plate the broadcast puts
 * on every car (an ink box with the figure knocked out), then the rest of the
 * name in the same condensed cut. Built from the product's own geometry, so
 * it reads as Paddock without a separate logo.
 */
export function Wordmark() {
  return (
    <>
      <span className="wordmark__plate" aria-hidden="true">
        P
      </span>
      <span aria-hidden="true">addock</span>
      <span className="visually-hidden">Paddock</span>
    </>
  );
}
