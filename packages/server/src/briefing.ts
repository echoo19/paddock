// The briefing is drawn once at begin_session and stored, so get_briefing does the same work and
// answers the same shape for a control as for any other session.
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

// Private per data directory, so the public session id says nothing about the seed.
export function briefingKey(db: Db): string {
  const have = getMeta(db, 'briefing_key');
  if (have) return have;
  const key = randomBytes(32).toString('hex');
  setMeta(db, 'briefing_key', key);
  return key;
}

// The label keeps the project's working title; changing it would change every seed.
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
