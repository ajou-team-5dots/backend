import { promisify } from 'node:util';
import { gunzip as gunzipCallback, gzip as gzipCallback } from 'node:zlib';

import { DailyLoadError } from './daily-snapshot.js';
import type { DailyRawData, RawMeta, RawRow } from './daily-source.js';
import { DAILY_TABLE_NAMES, DAILY_TABLE_SPECS } from './daily-tables.js';

/** Bump when the file layout changes; a file of another format is refused at startup. */
export const SNAPSHOT_FORMAT = 1;

const gzip = promisify(gzipCallback);
const gunzip = promisify(gunzipCallback);

const META_KEYS = [
  'days',
  'abilities',
  'monsters',
  'codex',
  'patches',
  'drops',
] as const satisfies readonly (keyof RawMeta)[];

/** What `pnpm snapshot:dump` writes (gzip JSON) and FileDailySource reads. */
export interface SnapshotFile {
  format: typeof SNAPSHOT_FORMAT;
  /** mart.data_version.refreshedAt of the dumped read: the snapshot's dataVersion. */
  refreshedAt: string;
  /** When the dump ran (ISO), for people reading the file only. */
  dumpedAt: string;
  data: DailyRawData;
}

const fail = (problem: string): never => {
  throw new DailyLoadError(`스냅숏 파일: ${problem}`);
};

/**
 * Player hashes (cityHash64 of a wallet address) → '0', '1', '2', … in order of first appearance.
 * The file is committed to a public repo, and a hash can be matched back to an address by hashing
 * known addresses, so the hashes never leave the dump. Counts and set unions stay the same: the
 * mapping is one-to-one and shared by every table, like buildSnapshot's own ids.
 */
export const anonymizePlayers = (raw: DailyRawData): DailyRawData => {
  const ids = new Map<string, string>();
  const anonymize = (value: unknown): unknown => {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map((hash: unknown) => {
      if (typeof hash !== 'string') {
        return hash;
      }
      let id = ids.get(hash);
      if (id === undefined) {
        id = String(ids.size);
        ids.set(hash, id);
      }
      return id;
    });
  };
  const tables = Object.fromEntries(
    DAILY_TABLE_NAMES.map((name) => {
      const setColumns = DAILY_TABLE_SPECS[name].meas
        .filter(([, kind]) => kind === 's')
        .map(([measure]) => measure);
      const rows = raw.tables[name].map((row): RawRow => {
        const copy = { ...row };
        setColumns.forEach((column) => {
          copy[column] = anonymize(copy[column]);
        });
        return copy;
      });
      return [name, rows];
    }),
  ) as DailyRawData['tables'];
  return { tables, meta: raw.meta };
};

export const encodeSnapshot = async (
  refreshedAt: string,
  raw: DailyRawData,
  dumpedAt: Date,
): Promise<Buffer> => {
  const file: SnapshotFile = {
    format: SNAPSHOT_FORMAT,
    refreshedAt,
    dumpedAt: dumpedAt.toISOString(),
    data: anonymizePlayers(raw),
  };
  return gzip(JSON.stringify(file));
};

const isRows = (value: unknown): value is RawRow[] => Array.isArray(value);

/**
 * Parses a snapshot file. Checks the layout only (format, every table and meta view present as a
 * list); the rows themselves are checked by buildSnapshot, the same as rows read from ClickHouse.
 */
export const decodeSnapshot = async (
  gzipped: Buffer,
): Promise<Pick<SnapshotFile, 'refreshedAt' | 'data'>> => {
  let file: unknown;
  try {
    file = JSON.parse((await gunzip(gzipped)).toString('utf8'));
  } catch {
    return fail('gzip JSON이 아님');
  }
  if (file === null || typeof file !== 'object') {
    return fail('객체가 아님');
  }
  const { format, refreshedAt, data } = file as Partial<Record<keyof SnapshotFile, unknown>>;
  if (format !== SNAPSHOT_FORMAT) {
    return fail(`형식 버전이 ${String(SNAPSHOT_FORMAT)}이 아님`);
  }
  if (typeof refreshedAt !== 'string' || refreshedAt === '') {
    return fail('refreshedAt이 없음');
  }
  const { tables, meta } = (data ?? {}) as Partial<Record<keyof DailyRawData, unknown>>;
  const tableRows = (tables ?? {}) as Record<string, unknown>;
  const metaRows = (meta ?? {}) as Record<string, unknown>;
  DAILY_TABLE_NAMES.forEach((name) => {
    if (!isRows(tableRows[name])) {
      fail(`daily_${name}가 없음`);
    }
  });
  META_KEYS.forEach((key) => {
    if (!isRows(metaRows[key])) {
      fail(`meta_${key}가 없음`);
    }
  });
  return { refreshedAt, data: data as DailyRawData };
};
