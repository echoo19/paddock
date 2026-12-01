/**
 * Guards for the design language (DESIGN.md). They read the stylesheets and
 * the sources as text and fail on anything the language rules out, so a
 * later change cannot quietly bring back a raw color, a pill, a glow, a loop,
 * an emoji, text under 12px, a second typeface, or drop a test hook.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const pkg = join(import.meta.dirname, '..');
const src = join(pkg, 'src');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = walk(src).map((p) => ({
  path: relative(src, p).split('\\').join('/'),
  text: readFileSync(p, 'utf8'),
}));
const css = files.filter((f) => f.path.endsWith('.css'));
const code = files.filter((f) => /\.(ts|tsx)$/.test(f.path));
const TOKENS = 'styles/tokens.css';
const tokensCss = css.find((f) => f.path === TOKENS)?.text ?? '';
const styleSheets = css.filter((f) => f.path !== TOKENS);

/** CSS without comments, as [selector, body] rules (flat; @media bodies are scanned as text too). */
function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

function declarations(text: string): { selector: string; prop: string; value: string }[] {
  const out: { selector: string; prop: string; value: string }[] = [];
  const clean = stripComments(text);
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(clean))) {
    const selector = (m[1] ?? '').trim();
    for (const decl of (m[2] ?? '').split(';')) {
      const i = decl.indexOf(':');
      if (i < 0) continue;
      out.push({
        selector,
        prop: decl.slice(0, i).trim().toLowerCase(),
        value: decl.slice(i + 1).trim(),
      });
    }
  }
  return out;
}

const decls = styleSheets.flatMap((f) => declarations(f.text).map((d) => ({ ...d, file: f.path })));

/** Custom properties declared in tokens.css, with their raw values. */
const tokens = new Map(
  [...stripComments(tokensCss).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [
    m[1] ?? '',
    (m[2] ?? '').trim(),
  ]),
);

/** Variables a component sets for itself (a livery, a percentage, a lane). */
const LOCAL_VARS = new Set([
  // A stage's distance from the top of the document, for fitting it to the first screen (showcase/fit.ts).
  '--stage-top',
  '--travel',
  '--role',
  '--car',
  '--car-rim',
  '--pct',
  '--lane',
  '--lanes',
  '--cols',
  '--safe',
  '--panel-gap',
  '--lines',
  // The outcome board's team column: the room its longest name needs (Board.tsx).
  '--give',
  // The dashboard primitives (src/dash/, DESIGN.md section 19): a mark's color, a legend key's,
  // a tooltip's place, a scrubber's share and its marks' places, a small multiple's narrowest
  // width, an activity's sender, a donut's size, a leaderboard's two column templates.
  '--c',
  '--key',
  '--tx',
  '--ty',
  '--share',
  '--at',
  '--min',
  '--who',
  '--size',
  '--db-cols',
  '--db-cols-narrow',
  '--db-cols-tiny',
  '--rows',
  // The leaderboard's template without its `mid` columns, for a board under 340px.
  '--db-cols-mid',
]);

const px = (v: string) => Number(v.replace('px', ''));

describe('tokens', () => {
  it('every var() used in a stylesheet or a component is a token or a known local', () => {
    const unknown: string[] = [];
    for (const f of [...styleSheets, ...code]) {
      for (const m of f.text.matchAll(/var\((--[a-z0-9-]+)/g)) {
        const name = m[1] ?? '';
        if (!tokens.has(name) && !LOCAL_VARS.has(name)) unknown.push(`${f.path}: ${name}`);
      }
    }
    expect(unknown).toEqual([]);
  });

  it('colors are OKLCH custom properties with role names', () => {
    const colorTokens = [...tokens].filter(([, v]) => /oklch\(/.test(v));
    expect(colorTokens.length).toBeGreaterThan(20);
    for (const [name, v] of tokens) {
      expect(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i.test(v), `${name}: ${v}`).toBe(false);
    }
  });
});

describe('color', () => {
  it('no raw color in a stylesheet outside tokens.css', () => {
    const raw = /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|oklch|oklab|lab|lch|color-mix)\(/i;
    const named = /^(white|black|red|green|blue|yellow|orange|purple|gray|grey)$/i;
    const bad = decls.filter(
      (d) => raw.test(d.value) || d.value.split(/\s+/).some((w) => named.test(w)),
    );
    expect(bad.map((d) => `${d.file} ${d.selector} { ${d.prop}: ${d.value} }`)).toEqual([]);
  });

  it('no raw color in a component; liveries and the canvas palette live in their own files', () => {
    // The stage's colors are OKLCH ramps in pixel/palette.ts (no hex there
    // either); car art and replay defaults are the cars' own liveries.
    // lib/theme.ts derives the chrome's colors and writes them as OKLCH strings for tokens.css.
    const allowed = new Set([
      'lib/theme.ts',
      'lib/palette.ts',
      'race/car-art.ts',
      'race/replay-index.ts',
      'lab/car-change-build.ts',
      // The cars' entry tones and the reference network's neutral livery (DESIGN.md 19.9).
      'showcase/livery.ts',
      // The vendors' official colour marks, generated from the package's files (assets/brands).
      'lib/brand-marks.ts',
    ]);
    const raw = /['"`]#[0-9a-f]{3,8}['"`]|\b(rgba?|hsla?|oklch)\(/i;
    const bad = code.filter((f) => !allowed.has(f.path) && raw.test(f.text)).map((f) => f.path);
    expect(bad).toEqual([]);
  });

  it('every livery mark can carry the dark-livery rim', () => {
    // A component sets a car color only through liveryBar or liveryVars, which add
    // --car-rim for a livery too dark for the panel or the asphalt.
    const setsCar = /\[\s*'--car'\s+as\s+string\s*\]|background:\s*[a-z?.]*primary/i;
    const bad = code
      .filter((f) => f.path !== 'lib/livery.ts' && setsCar.test(f.text))
      .map((f) => f.path);
    expect(bad).toEqual([]);
    // Every rule that paints a livery has a rim beside it.
    const painters = decls.filter((d) => /var\(--car\b(?!-)/.test(d.value)).map((d) => d.selector);
    const rimmed = new Set(
      decls.filter((d) => /var\(--car-rim/.test(d.value)).map((d) => d.selector),
    );
    const missing = painters.filter((sel) => !rimmed.has(sel) && !rimmed.has(`${sel}::after`));
    expect(missing).toEqual([]);
  });
});

describe('accent', () => {
  it('filled orange is the primary control; elsewhere it is a dot, a check or a progress fill', () => {
    // DESIGN.md 2.1: one persistent live indicator per session (a dot), and a
    // filled orange surface only for the primary action.
    const allowed =
      /btn--primary|icon-btn--primary|status__dot|nav__live|meter__fill|budget__cells|::selection|\[data-active\]::before/;
    const bad = decls
      .filter((d) => /^background(-color)?$/.test(d.prop) && d.value.includes('var(--accent)'))
      .filter((d) => !allowed.test(d.selector))
      .map((d) => `${d.file} ${d.selector}`);
    expect(bad).toEqual([]);
  });
});

describe('timing colors', () => {
  it('personal-best green and fastest purple come only from the track-and-distance helpers', () => {
    // DESIGN.md 2.1: a time is compared only with runs on the same track over
    // the same laps, and the first lap on a circuit is neutral.
    const bad: string[] = [];
    for (const f of code.filter((c) => c.path.startsWith('screens/'))) {
      const sets = /isPersonalBest=|' is-best'|is-personal/.test(f.text);
      if (!sets) continue;
      if (/isPersonalBest=/.test(f.text) && !/isPersonalBestAt\(/.test(f.text))
        bad.push(`${f.path}: personal best not from isPersonalBestAt`);
      if (/' is-best'/.test(f.text) && !/comparableBest\(/.test(f.text))
        bad.push(`${f.path}: fastest not from comparableBest`);
      if (/<=\s*bestSoFar|Math\.min\(\s*\.\.\.runs/.test(f.text))
        bad.push(`${f.path}: compares laps across tracks by hand`);
    }
    expect(bad).toEqual([]);
  });
});

describe('shape', () => {
  it('the radius ladder tops out at 6px', () => {
    const ladder = [...tokens].filter(([n]) => /^--r-\d$/.test(n));
    expect(ladder.length).toBeGreaterThanOrEqual(3);
    for (const [name, v] of ladder) expect(px(v), name).toBeLessThanOrEqual(6);
    expect(tokens.get('--r-round')).toBe('50%');
  });

  it('every border-radius is a token, and only true circles are round', () => {
    // Circles: the live dot, status dots, chart and minimap points, the
    // scrubber thumb and its marks, the gap-scale dots, the effect scale's
    // whole-step ring and its key, the changing car's brake-disc swatch.
    // The car's ring on the first screen (as wide as it is tall, sized each frame) and the
    // analysis's control-team mark, an 8px ring.
    const circle =
      /dot|thumb|scrub__mark|nav__live|gapscale__dot|escale__whole|escale-key__glyph--whole|data-shape='ring'|stage__ring|at-cond/;
    const bad: string[] = [];
    for (const d of decls.filter((d) => d.prop.startsWith('border') && d.prop.endsWith('radius'))) {
      const parts = d.value.split(/\s+/);
      const ok = parts.every((p) => p === '0' || /^var\(--r-(1|2|3|round)\)$/.test(p));
      if (!ok) bad.push(`${d.file} ${d.selector}: ${d.value}`);
      if (d.value.includes('--r-round') && !circle.test(d.selector))
        bad.push(`pill on a rectangle: ${d.selector}`);
    }
    expect(bad).toEqual([]);
  });

  it('components set no radius of their own beyond the smallest step', () => {
    const bad: string[] = [];
    for (const f of code) {
      if (/borderRadius/.test(f.text)) bad.push(`${f.path}: borderRadius`);
      for (const m of f.text.matchAll(/\brx=\{(\d+(?:\.\d+)?)\}/g))
        if (Number(m[1]) > 2) bad.push(`${f.path}: rx=${m[1]}`);
    }
    expect(bad).toEqual([]);
  });
});

describe('no decoration on chrome', () => {
  it('no gradients, glass, glows or text shadows', () => {
    const bad = [...styleSheets, ...code]
      .filter((f) =>
        /(linear|radial|conic)-gradient\(|backdrop-filter|text-shadow|drop-shadow\(/.test(
          stripComments(f.text),
        ),
      )
      .map((f) => f.path);
    expect(bad).toEqual([]);
  });

  it('shadows only on floating layers, and only the shadow tokens', () => {
    // Level 2 and 3 (DESIGN.md 2.5): the dock, the results, the chart tooltip, and the
    // interaction layer's floating surfaces (section 14).
    const floating = /^\.(race-builder|results|chart__tip|tip|pop|cmdk|sheet|toast)$/;
    const bad = decls
      .filter((d) => d.prop === 'box-shadow')
      .filter(
        (d) =>
          !d.selector.split(',').every((s) => floating.test(s.trim())) ||
          !/^var\(--shadow-(float|overlay)\)$/.test(d.value),
      )
      .map((d) => `${d.file} ${d.selector}: ${d.value}`);
    expect(bad).toEqual([]);
    for (const f of code) expect(/boxShadow/.test(f.text), f.path).toBe(false);
  });
});

describe('motion', () => {
  it('nothing loops, pulses, shimmers or spins', () => {
    const bad: string[] = [];
    for (const f of [...css, ...code]) {
      const t = stripComments(f.text);
      if (/\binfinite\b/.test(t)) bad.push(`${f.path}: infinite`);
      for (const m of t.matchAll(/@keyframes\s+([\w-]+)/g))
        if (/pulse|shimmer|glow|breath|blink|spin|bounce/i.test(m[1] ?? ''))
          bad.push(`${f.path}: @keyframes ${m[1]}`);
    }
    for (const d of decls.filter((d) => d.prop === 'animation-iteration-count'))
      if (d.value.replace('!important', '').trim() !== '1')
        bad.push(`${d.file} ${d.selector}: ${d.value}`);
    expect(bad).toEqual([]);
  });

  it('durations come from tokens: 150 to 200ms in chrome, at most 400ms in the broadcast', () => {
    const ms = (name: string) => Number((tokens.get(name) ?? '').replace('ms', ''));
    for (const name of ['--dur-1', '--dur-2']) {
      expect(ms(name), name).toBeGreaterThanOrEqual(150);
      expect(ms(name), name).toBeLessThanOrEqual(200);
    }
    for (const name of ['--dur-move', '--dur-hold'])
      expect(ms(name), name).toBeLessThanOrEqual(400);
    // The longest tower travel (four places) stays inside the broadcast cap.
    expect(ms('--dur-move') + 3 * ms('--dur-move-step')).toBeLessThanOrEqual(400);
    // Leaving is always quicker than arriving.
    expect(ms('--dur-exit')).toBeLessThan(ms('--dur-2'));
    const bad = decls
      .filter((d) => /^(transition|animation)(-duration|-delay)?$/.test(d.prop))
      .filter((d) => /\d(ms|s)\b/.test(d.value))
      .map((d) => `${d.file} ${d.selector}: ${d.value}`);
    expect(bad).toEqual([]);
  });

  it('easing comes from the two curve tokens', () => {
    const bad = decls
      .filter((d) => /^(transition|animation)(-timing-function)?$/.test(d.prop))
      .filter((d) =>
        /\b(ease|ease-in|ease-out|ease-in-out|linear)\b|cubic-bezier|steps\(/.test(
          d.value.replace(/var\([^)]*\)/g, ''),
        ),
      )
      .map((d) => `${d.file} ${d.selector}: ${d.value}`);
    expect(bad).toEqual([]);
    for (const f of code)
      expect(/cubic-bezier|transition:|animation:/.test(f.text), f.path).toBe(false);
  });

  it('keyframes move only transform and opacity, never layout', () => {
    const bad: string[] = [];
    for (const f of styleSheets) {
      for (const m of stripComments(f.text).matchAll(
        /@keyframes\s+([\w-]+)\s*\{([\s\S]*?\})\s*\}/g,
      ))
        for (const p of (m[2] ?? '').matchAll(/([a-z-]+)\s*:/g))
          if (
            !['opacity', 'transform', 'background', 'background-color', 'color'].includes(
              p[1] ?? '',
            )
          )
            bad.push(`${f.path} @keyframes ${m[1]}: ${p[1]}`);
    }
    expect(bad).toEqual([]);
  });

  it('reduced motion removes every travel and keeps fades', () => {
    const all = styleSheets.map((f) => f.text).join('\n');
    const media = all.slice(all.indexOf('@media (prefers-reduced-motion: reduce)'));
    // Enter and leave distances go to zero.
    expect(media).toMatch(/--shift:\s*0px/);
    expect(media).toMatch(/--shift-exit:\s*0px/);
    // Every transform transition outside hover and press states snaps.
    const travelling = decls
      .filter((d) => d.prop === 'transition' && /\b(transform|clip-path)\b/.test(d.value))
      .filter((d) => !/\[data-leaving\]|^\.results$|^\.arrival$/.test(d.selector))
      .map((d) => d.selector);
    for (const sel of travelling) expect(media.includes(sel), sel).toBe(true);
    // Keyframe enters move only by the --shift token.
    for (const f of styleSheets)
      for (const m of stripComments(f.text).matchAll(/@keyframes[\s\S]*?\}\s*\}/g))
        expect(/translate[XY]?\([^)]*\d+px/.test(m[0]), `${f.path}: ${m[0].slice(0, 40)}`).toBe(
          false,
        );
  });

  it('only transform, opacity, clip-path and colors transition', () => {
    const allowed = new Set([
      'transform',
      'opacity',
      'clip-path',
      'color',
      'background-color',
      'border-color',
      'fill',
      'stroke',
    ]);
    const bad: string[] = [];
    for (const d of decls.filter(
      (d) => d.prop === 'transition' || d.prop === 'transition-property',
    )) {
      for (const part of d.value.split(',')) {
        const prop = part.trim().split(/\s+/)[0] ?? '';
        if (prop !== 'none' && !allowed.has(prop)) bad.push(`${d.file} ${d.selector}: ${prop}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('reduced motion is honored', () => {
    expect(styleSheets.some((f) => /@media \(prefers-reduced-motion: reduce\)/.test(f.text))).toBe(
      true,
    );
  });
});

describe('type', () => {
  it('every font size is a token, and no token is under 12px', () => {
    const sizes = [...tokens].filter(([n]) => n.startsWith('--fs-'));
    expect(sizes.length).toBeGreaterThanOrEqual(6);
    for (const [name, v] of sizes) expect(px(v), name).toBeGreaterThanOrEqual(12);
    const bad = decls
      .filter((d) => d.prop === 'font-size' && !/^var\(--fs-[a-z-]+\)$/.test(d.value))
      .map((d) => `${d.file} ${d.selector}: ${d.value}`);
    expect(bad).toEqual([]);
    const font = decls.filter((d) => d.prop === 'font' && d.value !== 'inherit');
    expect(font.map((d) => `${d.file} ${d.selector}`)).toEqual([]);
  });

  it('components set no font size or weight of their own (car numbers are pixel digits in the art)', () => {
    const bad = code
      .filter((f) => /fontSize|fontWeight|fontFamily/.test(f.text))
      .map((f) => f.path);
    expect(bad).toEqual([]);
  });

  it('weights are tokens, 700 at most', () => {
    for (const [name, v] of [...tokens].filter(([n]) => n.startsWith('--fw-')))
      expect(Number(v), name).toBeLessThanOrEqual(700);
    const bad = decls
      .filter((d) => d.prop === 'font-weight' && !/^var\(--fw-[a-z]+\)$/.test(d.value))
      .map((d) => `${d.file} ${d.selector}: ${d.value}`);
    expect(bad).toEqual([]);
  });

  it('one UI family and one mono, declared once, bundled from npm', () => {
    expect(tokens.get('--font-sans')).toMatch(/^'Archivo Variable'/);
    expect(tokens.get('--font-mono')).toMatch(/^'JetBrains Mono Variable'/);
    const imports = [...tokensCss.matchAll(/@import\s+'([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual([
      '@fontsource-variable/archivo/wdth.css',
      '@fontsource-variable/jetbrains-mono/wght.css',
    ]);
    const families = decls.filter((d) => d.prop === 'font-family');
    expect(families.every((d) => /^var\(--font-(sans|mono)\)$/.test(d.value))).toBe(true);
    for (const f of styleSheets) expect(/@import|@font-face/.test(f.text), f.path).toBe(false);
    // No pixel font anywhere: pixel lettering lives only inside the car art.
    for (const f of [...code, ...css])
      expect(
        /pixel|press start|silkscreen|vt323/i.test(f.text.match(/font-family[^;]*/g)?.join() ?? ''),
        f.path,
      ).toBe(false);
  });

  it('mono only where characters are copied or must align', () => {
    // Connect and sign-in commands, content hashes (the audit hash), entry ids
    // in the integrity list.
    const allowed = new Set([
      'screens/AuditTab.tsx',
      'components/ui.tsx',
      'components/IntegrityBanner.tsx',
      'screens/RaceScreen.tsx',
      'screens/WorkshopScreen.tsx',
      'screens/SignedOutScreen.tsx',
    ]);
    const bad = code
      .filter((f) => /className=["'`{][^>]*\bmono\b/.test(f.text) && !allowed.has(f.path))
      .map((f) => f.path);
    expect(bad).toEqual([]);
  });

  it('no uppercase labels and no opened tracking', () => {
    const bad = decls
      .filter(
        (d) =>
          (d.prop === 'text-transform' && d.value.includes('uppercase')) ||
          (d.prop === 'letter-spacing' && !/^(0|normal|-|var\(--track-)/.test(d.value)),
      )
      .map((d) => `${d.file} ${d.selector}: ${d.prop} ${d.value}`);
    expect(bad).toEqual([]);
  });
});

describe('copy and icons', () => {
  it('no emoji, en or em dashes or dot chains anywhere in the UI sources', () => {
    const emoji = /\p{Extended_Pictographic}/u;
    const bad: string[] = [];
    // The pages' own HTML too: their static <title>s are what a tab or a link preview shows.
    const pages = ['index.html', 'lab.html', 'showcase/index.html'].map((path) => ({
      path,
      text: readFileSync(join(pkg, path), 'utf8'),
    }));
    for (const f of [...code, ...css, ...pages]) {
      if (emoji.test(f.text)) bad.push(`${f.path}: emoji`);
      // The post's site allows neither dash.
      if (/\u2014/.test(f.text)) bad.push(`${f.path}: em dash`);
      if (/\u2013/.test(f.text)) bad.push(`${f.path}: en dash`);
      // "Example Ring · 3 laps": a paired fact is set in its own span in ink-3, not chained by a dot.
      if (/[\u00b7\u2022\u22c5]/.test(f.text)) bad.push(`${f.path}: dot chain`);
    }
    expect(bad).toEqual([]);
  });

  it('one icon set at one weight; only transport glyphs are filled', () => {
    const bad: string[] = [];
    for (const f of code) {
      for (const m of f.text.matchAll(/from '([^']+)'/g)) {
        const mod = m[1] ?? '';
        if (
          /icon|lucide|heroicons|feather|tabler|radix-ui\/react-icons/i.test(mod) &&
          mod !== '@phosphor-icons/react'
        )
          bad.push(`${f.path}: ${mod}`);
      }
      for (const m of f.text.matchAll(/<(\w+)[^>]*\bweight=["{]'?(\w+)/g)) {
        // Transport glyphs, and the verdict marks of the two verdicts that cleared
        // the noise floor (DESIGN.md, "Rationale audit"; test/audit-ui.test.tsx).
        const transport = ['Play', 'Pause'].includes(m[1] ?? '') && m[2] === 'fill';
        const verdict = f.path === 'components/audit.tsx' && m[1] === 'Glyph';
        if (!transport && !verdict) bad.push(`${f.path}: <${m[1]} weight=${m[2]}>`);
      }
    }
    expect(bad).toEqual([]);
    const app = code.find((f) => f.path === 'App.tsx')?.text ?? '';
    expect(app).toMatch(/IconContext\.Provider/);
    expect(app).toMatch(/weight: 'regular'/);
  });
});

describe('test hooks survive the restyle', () => {
  it('every data-testid README.md lists as stable is still in the source', () => {
    const readme = readFileSync(join(pkg, 'README.md'), 'utf8');
    const block = readme.slice(
      readme.indexOf('Stable `data-testid`s'),
      readme.indexOf('Keyboard on race'),
    );
    const ids = [...block.matchAll(/`([a-z0-9{},-]+)`/g)].map((m) => m[1] ?? '');
    expect(ids.length).toBeGreaterThan(50);
    const all = code.map((f) => f.text).join('\n');
    const missing: string[] = [];
    for (const id of ids) {
      // Attributes the rows carry (`data-position` and the like).
      if (id.startsWith('data-')) {
        if (!all.includes(`${id}=`)) missing.push(id);
        continue;
      }
      const brace = id.match(/^([a-z0-9-]*)\{([^}]+)\}$/);
      if (brace) {
        const prefix = brace[1] ?? '';
        // Generated from a list (`playback-speed-${s}`) or written out.
        const generated = all.includes(`\`${prefix}\${`);
        const literal = (brace[2] ?? '')
          .split(',')
          .every((v) => all.includes(`'${prefix}${v}'`) || all.includes(`"${prefix}${v}"`));
        if (!generated && !literal) missing.push(id);
      } else if (!all.includes(`"${id}"`) && !all.includes(`'${id}'`)) {
        missing.push(id);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('pixel art', () => {
  // The stage, the car renders, and the one checkered flag (DESIGN.md section 14).
  const stage = [
    'race/renderer.ts',
    // The stage's first frame, painted before the renderer is up.
    'race/first-frame.ts',
    'components/CarPixel.tsx',
    'components/CarChange.tsx',
    'components/FlagPixel.tsx',
  ];

  it('every pixel surface takes its pixel size from the one rule, a whole number of device pixels', () => {
    // DESIGN.md, "Pixel grid": one art pixel is devicePerArt(dpr) device
    // pixels on every surface, so no screen mixes pixel sizes.
    const surfaces = code.filter((f) => /getContext\(|BufferImageSource/.test(f.text));
    expect(surfaces.map((f) => f.path).sort()).toEqual([...stage].sort());
    for (const f of surfaces) expect(f.text, f.path).toMatch(/devicePerArt\(/);
  });

  it('nothing on the stage is smoothed, filtered or stretched', () => {
    const renderer = code.find((f) => f.path === 'race/renderer.ts')?.text ?? '';
    expect(renderer).toMatch(/scaleMode: 'nearest'/);
    expect(renderer).toMatch(/antialias: false/);
    expect(renderer).toMatch(/resolution: 1,/);
    expect(renderer).not.toMatch(/'linear'|BlurFilter|filters\s*=|blendMode/);
    for (const f of code) {
      expect(/imageSmoothingEnabled\s*=\s*true/.test(f.text), f.path).toBe(false);
      // No fake screen effects: scanlines, screen curvature, CRT glow.
      expect(
        /scanline|crt|barrel|vignette/i.test(f.text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')),
        f.path,
      ).toBe(false);
    }
    // A car render is shown pixelated, and so is the stage's canvas, whose backing store is capped
    // at twice its CSS size on a denser screen (stageDpr); no stylesheet filters anything.
    const pixelated = decls.filter((d) => d.prop === 'image-rendering').map((d) => d.selector);
    expect(pixelated).toEqual([
      '.stage__canvas canvas',
      '.car-pixel__canvas',
      '.car-change__canvas',
      '.flag-pixel',
    ]);
    expect(decls.filter((d) => d.prop === 'filter').map((d) => d.selector)).toEqual([]);
  });

  it('the stage palette is written as OKLCH ramps, with no raw color', () => {
    const palette = code.find((f) => f.path === 'pixel/palette.ts')?.text ?? '';
    expect(palette).toMatch(/STAGE_RAMPS = \{/);
    expect(/['"`]#[0-9a-f]{3,8}['"`]/i.test(palette)).toBe(false);
    // Only the palette and the color math turn colors into pixels.
    const packs = code.filter((f) => /packRgba\(/.test(f.text)).map((f) => f.path);
    expect(packs.sort()).toEqual(['pixel/color.ts', 'pixel/palette.ts']);
  });
});
