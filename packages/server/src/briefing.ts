/**
 * Briefings, server side: the tip catalog file, and the briefing each new
 * session is given. The briefing is drawn when the session begins and stored
 * on it (and later on its entry), so get_briefing only reads it back:
 * identical on every call, and the same work and the same answer shape for a
 * control as for any other session.
 *
 * A session's seed is, in order: the run token's briefing_seed, the
 * briefing_seed setting, or one drawn from the session id with a key only this
 * data directory knows (so the public session id says nothing about it).
 */
import {
  TIP_CATALOG_FORMAT,
  pickBriefing,
  type Briefing,
  type TipCatalog,
  type TipCatalogState,
} from '@gt3/shared';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { getMeta, setMeta, type Db } from './db.js';
import { errorMessage, isRecord } from './util.js';

/** The command that rewrites the catalog from the balance engineer's tip basis (run from the repo root). */
export const TIP_CATALOG_COMMAND =
  'source scripts/env.sh && pnpm build && node packages/cli/dist/bin.js briefing catalog';

export interface LoadedCatalog {
  state: TipCatalogState;
  /** Empty when the file is missing or unreadable: every session is then a control. */
  catalog: TipCatalog;
}

const EMPTY: TipCatalog = {
  format: TIP_CATALOG_FORMAT,
  version: 'none',
  placeholder: true,
  tips: [],
};

export function loadTipCatalog(path: string): LoadedCatalog {
  if (!existsSync(path)) {
    return {
      state: {
        status: 'missing',
        message: `No tip catalog at ${path}: every session is a control. ${TIP_CATALOG_COMMAND}`,
      },
      catalog: EMPTY,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return {
      state: {
        status: 'invalid',
        message: `The tip catalog ${path} is not JSON: ${errorMessage(err)}.`,
      },
      catalog: EMPTY,
    };
  }
  if (
    !isRecord(raw) ||
    raw.format !== TIP_CATALOG_FORMAT ||
    typeof raw.version !== 'string' ||
    !Array.isArray(raw.tips)
  ) {
    return {
      state: {
        status: 'invalid',
        message: `The tip catalog ${path} is not a ${TIP_CATALOG_FORMAT} file.`,
      },
      catalog: EMPTY,
    };
  }
  const catalog = raw as unknown as TipCatalog;
  return {
    state: {
      status: catalog.placeholder ? 'placeholder' : 'ok',
      version: catalog.version,
      tips: catalog.tips.length,
      ...(catalog.placeholder
        ? {
            message:
              `The tip catalog ${path} is a placeholder: right and wrong are not measured yet. ` +
              `Rebuild it from packages/baselines/data/tip-basis.json with: ${TIP_CATALOG_COMMAND}`,
          }
        : {}),
    },
    catalog,
  };
}

/** The data directory's private key for drawing seeds from session ids. Made once. */
export function briefingKey(db: Db): string {
  const have = getMeta(db, 'briefing_key');
  if (have) return have;
  const key = randomBytes(32).toString('hex');
  setMeta(db, 'briefing_key', key);
  return key;
}

/** A u32 seed drawn from the session id with the private key (the label keeps the working title). */
export function seedFromSessionId(key: string, sessionId: string): number {
  return createHmac('sha256', key)
    .update(`paddock-briefing-1|${sessionId}`)
    .digest()
    .readUInt32BE(0);
}

export interface NewBriefingOptions {
  catalog: TipCatalog;
  seed: number;
  controlRate: number;
  trackIds: readonly string[];
}

export function newBriefing(opts: NewBriefingOptions): Briefing {
  return pickBriefing(opts.seed, opts.catalog, {
    controlRate: opts.controlRate,
    trackIds: opts.trackIds,
  });
}
