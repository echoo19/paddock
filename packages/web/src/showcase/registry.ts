/**
 * Each bundle data file is a script calling `__gt3Showcase.put(key, json)`, because a page opened
 * from `file://` cannot fetch its neighbours but can add a script tag. Never use `fetch` here.
 */

export interface ShowcaseRegistry {
  put(key: string, value: unknown): void;
  d: Record<string, unknown>;
}

declare global {
  interface Window {
    __gt3Showcase?: ShowcaseRegistry;
  }
}

/** Keep in step with the inline definition in showcase/index.html. */
export function ensureRegistry(): ShowcaseRegistry {
  const w = window;
  if (!w.__gt3Showcase) {
    const reg: ShowcaseRegistry = {
      d: {},
      put(key, value) {
        reg.d[key] = value;
      },
    };
    w.__gt3Showcase = reg;
  }
  // A registry from an older inline script may lack `d`.
  const reg = w.__gt3Showcase;
  if (!reg.d) reg.d = {};
  return reg;
}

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

/** `file` is relative to the bundle root; `base` is that root relative to the page. */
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
