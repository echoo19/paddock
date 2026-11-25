/**
 * The showcase bundle's data files (docs/API.md, "Showcase bundle"). Every
 * file is a script that makes one `__paddockShowcase.put(key, json)` call, so
 * the page works from disk as well as from any static host: a page opened
 * from `file://` cannot fetch its neighbours, but it can add a script tag.
 *
 * The exported `index.html` defines `window.__paddockShowcase` in an inline
 * script before `data/index.js` runs; inside the app this module defines it
 * the first time it is needed. Nothing here ever calls `fetch`.
 */

export interface ShowcaseRegistry {
  /** Called by every data file. */
  put(key: string, value: unknown): void;
  /** Values put so far, by key. */
  d: Record<string, unknown>;
}

declare global {
  interface Window {
    __paddockShowcase?: ShowcaseRegistry;
  }
}

/** The same definition the exported index.html inlines (see showcase/index.html). */
export function ensureRegistry(): ShowcaseRegistry {
  const w = window;
  if (!w.__paddockShowcase) {
    const reg: ShowcaseRegistry = {
      d: {},
      put(key, value) {
        reg.d[key] = value;
      },
    };
    w.__paddockShowcase = reg;
  }
  // A registry from an older inline script may lack `d`.
  const reg = w.__paddockShowcase;
  if (!reg.d) reg.d = {};
  return reg;
}

/** A data file did not load, or loaded without putting its key. */
export class BundleFileError extends Error {
  constructor(
    readonly key: string,
    readonly file: string,
    reason: string,
  ) {
    super(`${file}: ${reason}`);
    this.name = 'BundleFileError';
  }
}

const inFlight = new Map<string, Promise<unknown>>();

/**
 * The value a data file puts under `key`, adding `<script src=base+file>` the
 * first time it is asked for. `file` is relative to the bundle's root, as the
 * documents name it; `base` is where that root is relative to the page.
 */
export function loadKey(key: string, file: string, base = ''): Promise<unknown> {
  const reg = ensureRegistry();
  if (key in reg.d) return Promise.resolve(reg.d[key]);
  const pending = inFlight.get(key);
  if (pending) return pending;
  if (!isBundlePath(file)) {
    return Promise.reject(new BundleFileError(key, file, 'not a file inside the bundle'));
  }
  const p = new Promise<unknown>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = base + file;
    s.async = true;
    s.onload = () => {
      s.remove();
      inFlight.delete(key);
      if (key in reg.d) resolve(reg.d[key]);
      else reject(new BundleFileError(key, file, `loaded, but did not define ${key}`));
    };
    s.onerror = () => {
      s.remove();
      inFlight.delete(key);
      reject(new BundleFileError(key, file, 'could not be loaded'));
    };
    document.head.appendChild(s);
  });
  inFlight.set(key, p);
  return p;
}

/** The schema's rule for a bundle file: relative, no scheme, no leading slash, no `..`. */
export function isBundlePath(file: string): boolean {
  return /^(?!.*\.\.)[A-Za-z0-9_-][A-Za-z0-9._/-]*$/.test(file);
}
