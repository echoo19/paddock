// Keyed to world pixel coordinates, so patterns move with the ground and never crawl when the
// camera pans.

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

/** A coverage above the threshold is drawn. */
export function bayer(x: number, y: number): number {
  return BAYER4[((y & 3) << 2) | (x & 3)]!;
}

/** In [0, 1). */
export function hash2(x: number, y: number, salt = 0): number {
  let h = Math.imul(x ^ 0x27d4eb2d, 0x85ebca6b) ^ Math.imul(y + 0x165667b1, 0xc2b2ae35) ^ salt;
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
