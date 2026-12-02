/** Canvas colors as numbers for PixiJS. Neutrals mirror styles/tokens.css. */
export const PALETTE = {
  void: 0x060807,
  ground: 0x0a0c0b,
  groundDot: 0x1b1f1d,
  runoff: 0x111413,
  asphalt: 0x1f2322,
  asphaltLine: 0x272c2a,
  edge: 0xdff6ff,
  edgeGlow: 0x4cc9ff,
  kerbRed: 0xf0373f,
  kerbWhite: 0xc8cecb,
  rubber: 0x040505,
  smoke: 0xc8cfcc,
  dust: 0xb59a74,
  sparkHot: 0xfff3b0,
  sparkWarm: 0xffa53a,
  startLine: 0xf6f8f7,
  section: 0xf6f8f7,
  ghost: 0xe6f1ee,
} as const;

/** For a design that names no color. */
export const NEUTRAL_LIVERY = '#9aa09d';

export function hexToNumber(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.replace(/(.)/g, '$1$1') : h;
  const n = Number.parseInt(full.slice(0, 6), 16);
  return Number.isFinite(n) ? n : 0xffffff;
}

/** Relative luminance of a hex color, 0-1. */
export function luminance(hex: string): number {
  const n = hexToNumber(hex);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (ch[0] ?? 0) + 0.7152 * (ch[1] ?? 0) + 0.0722 * (ch[2] ?? 0);
}

/** At or under this luminance a livery is too dark for the asphalt. */
export const DARK_LIVERY = 0.08;

export function glowColor(hex: string): number {
  const n = hexToNumber(hex);
  if (luminance(hex) > DARK_LIVERY) return n;
  // Very dark liveries glow in a lifted tint of themselves.
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lift = (v: number) => Math.min(255, Math.round(v + (255 - v) * 0.55));
  return (lift(r) << 16) | (lift(g) << 8) | lift(b);
}

/** The lifted tint car-art.ts uses for a too-dark livery, as CSS; null otherwise. */
export function liveryRim(hex: string): string | null {
  if (luminance(hex) > DARK_LIVERY) return null;
  return `#${glowColor(hex).toString(16).padStart(6, '0')}`;
}
