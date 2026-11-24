/**
 * Colors the canvas uses. They mirror the CSS tokens in styles.css (which are
 * written in OKLCH); PixiJS wants numbers.
 */
export const PALETTE = {
  void: 0x07090e,
  ground: 0x0b0e15,
  groundDot: 0x1a2130,
  runoff: 0x10141d,
  asphalt: 0x1e2430,
  asphaltLine: 0x232937,
  edge: 0xd9f1ff,
  edgeGlow: 0x4cc9ff,
  kerbRed: 0xff3b4f,
  kerbWhite: 0xf3f5f8,
  rubber: 0x040507,
  smoke: 0xc9d2e0,
  dust: 0xb59a74,
  sparkHot: 0xfff3b0,
  sparkWarm: 0xffa53a,
  startLine: 0xf8fafc,
  fastest: 0xb45cff,
  accent: 0xc6f432,
} as const;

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

/** A version of a car color bright enough to glow on the dark track. */
export function glowColor(hex: string): number {
  const n = hexToNumber(hex);
  if (luminance(hex) > 0.08) return n;
  // Very dark liveries glow in a lifted tint of themselves.
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  const lift = (v: number) => Math.min(255, Math.round(v + (255 - v) * 0.55));
  return (lift(r) << 16) | (lift(g) << 8) | lift(b);
}
