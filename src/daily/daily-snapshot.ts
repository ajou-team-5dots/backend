import { createHash } from 'node:crypto';
import {
  type Cell,
  type DailyTable,
  type IndexStats,
  RangeAggregator,
} from '../lib/range-agg/index.js';
import type { DailyRawData, RawMeta, RawRow } from './daily-source.js';
import {
  DAILY_TABLE_NAMES,
  DAILY_TABLE_SPECS,
  DAY_INDEX_KEY,
  type DailyTableName,
} from './daily-tables.js';

/**
 * Bump when the screen calculation changes what the API returns for the same data, so that
 * dataVersion (and every cache key built on it) changes too.
 */
export const CALC_VERSION = '1';

/**
 * A read failure: the data is missing or malformed. The message names the table and column,
 * never a value, so it can be logged.
 */
export class DailyLoadError extends Error {
  override readonly name = 'DailyLoadError';
}

export interface AbilityInfo {
  kind: string;
  kindKo: string;
  label: string;
}

export interface MonsterInfo {
  /** Korean name; the id when the view has none. */
  name: string;
  /** mob, midboss, boss, summon; null when unknown. */
  role: string | null;
  /** weak, medium, strong, boss, summon (`tier` in the view); null when unknown. */
  grade: string | null;
}

export interface Patch {
  /** YYYY-MM-DD */
  date: string;
  label: string;
}

export interface DropItem {
  name: string;
  rarity: string;
  /** Drop chance per kill. */
  p: number;
  /** Count when it drops. */
  q: number;
}

export interface MonsterDrops {
  kills: number;
  items: DropItem[];
}

export interface DailyMeta {
  /** Dates (YYYY-MM-DD); the index is the day index `di`. */
  days: readonly string[];
  /** `'MM/DD'` labels, same index. */
  dayLabels: readonly string[];
  abilities: ReadonlyMap<string, AbilityInfo>;
  monsters: ReadonlyMap<string, MonsterInfo>;
  /** Codex settings per monster; NULL settings left out. */
  codex: ReadonlyMap<string, Readonly<Record<string, number | string>>>;
  /** Oldest first. All of them: an API keeps only those inside its axis. */
  patches: readonly Patch[];
  /** Drops per monster in `i` order; items with a NULL p or q left out (never in a response). */
  drops: ReadonlyMap<string, MonsterDrops>;
}

/** One consistent read of the tables and meta. Requests take one and use it throughout. */
export interface DailySnapshot {
  aggregator: RangeAggregator;
  /** 12 lowercase hex characters, opaque. Changes with the data, the meta or CALC_VERSION. */
  dataVersion: string;
  /** `mart.data_version.refreshedAt` the snapshot was read at (kept server-side only). */
  refreshedAt: string;
  meta: DailyMeta;
  /** YYYY-MM-DD → day index. */
  dayIndex: ReadonlyMap<string, number>;
  rowCount: number;
  stats: IndexStats;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;
const DAY_MS = 86_400_000;
/** The one table whose `n` measures may be NULL (see toDailyTable). */
const NULLABLE_SUM_TABLE: DailyTableName = 'atk';

const fail = (where: string, problem: string): never => {
  throw new DailyLoadError(`${where}: ${problem}`);
};

/** A number from JSON: ClickHouse sends (U)Int64 as strings, Float64 as numbers. */
const toNumber = (value: unknown, where: string): number => {
  let n: number = Number.NaN;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string' && DECIMAL.test(value)) {
    n = Number(value);
    if (!value.includes('.') && !Number.isSafeInteger(n)) {
      fail(where, '정수가 너무 큼');
    }
  }
  if (!Number.isFinite(n)) {
    fail(where, '숫자가 아님');
  }
  return n;
};

const toInteger = (value: unknown, where: string): number => {
  const n = toNumber(value, where);
  return Number.isInteger(n) ? n : fail(where, '정수가 아님');
};

const toText = (value: unknown, where: string): string =>
  typeof value === 'string' ? value : fail(where, '문자열이 아님');

const toNullableText = (value: unknown, where: string): string | null =>
  value === null || value === undefined ? null : toText(value, where);

const toIsoDate = (value: unknown, where: string): string => {
  const text = toText(value, where);
  return ISO_DATE.test(text) && !Number.isNaN(Date.parse(text)) ? text : fail(where, '날짜가 아님');
};

const toVector = (value: unknown, where: string): number[] =>
  Array.isArray(value) ? value.map((x) => toNumber(x, where)) : fail(where, '배열이 아님');

/** ClickHouse Map(Int32, UInt64) arrives as {"value": "count"}; range-agg wants [v, c, v, c, …]. */
const toHist = (value: unknown, where: string): number[] => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail(where, '분포(Map)가 아님');
  }
  return Object.entries(value)
    .map(([v, c]): [number, number] => [toInteger(v, where), toNumber(c, where)])
    .sort((a, b) => a[0] - b[0])
    .flat();
};

/**
 * Player hashes (cityHash64, UInt64) → small numbers 0, 1, 2, … shared by the whole read.
 * The query turns them into text (dailyTableSql), because a server may send UInt64 as a JSON
 * number, and JSON.parse rounds anything above 2^53 so two players could merge. The text is used
 * as is (range-agg keeps ids as 32-bit integers) and dropped once the read is done.
 */
const toIds = (value: unknown, where: string, ids: Map<string, number>): number[] => {
  if (!Array.isArray(value)) {
    return fail(where, '배열이 아님');
  }
  return value.map((hash) => {
    if (typeof hash !== 'string' || !/^\d+$/.test(hash)) {
      // The type only, never the value: it identifies a player.
      return fail(where, `플레이어 번호가 숫자 문자열이 아님(${typeof hash})`);
    }
    let id = ids.get(hash);
    if (id === undefined) {
      id = ids.size;
      ids.set(hash, id);
    }
    return id;
  });
};

const nonEmpty = (rows: RawRow[], where: string): RawRow[] =>
  rows.length > 0 ? rows : fail(where, '행이 없음');

const addDays = (isoDate: string, days: number): string =>
  new Date(Date.parse(isoDate) + days * DAY_MS).toISOString().slice(0, 10);

/** meta_days: di must run 0, 1, 2, … and the dates one day apart. */
const readDays = (rows: RawRow[]): { days: string[]; labels: string[] } => {
  const where = 'mart.meta_days';
  const days: string[] = [];
  const labels: string[] = [];
  nonEmpty(rows, where).forEach((row, i) => {
    if (toInteger(row.di, `${where}.di`) !== i) {
      fail(`${where}.di`, '0부터 빈틈없이 이어지지 않음');
    }
    const day = toIsoDate(row.day, `${where}.day`);
    if (i > 0 && day !== addDays(days[0] ?? '', i)) {
      fail(`${where}.day`, '하루씩 이어지지 않음');
    }
    days.push(day);
    labels.push(toText(row.label, `${where}.label`));
  });
  return { days, labels };
};

const readMeta = (raw: RawMeta, days: string[], dayLabels: string[]): DailyMeta => {
  const abilities = new Map<string, AbilityInfo>();
  nonEmpty(raw.abilities, 'mart.meta_abilities').forEach((row) => {
    const w = 'mart.meta_abilities';
    abilities.set(toText(row.ability, `${w}.ability`), {
      kind: toText(row.kind, `${w}.kind`),
      kindKo: toText(row.kindKo, `${w}.kindKo`),
      label: toText(row.label, `${w}.label`),
    });
  });

  const monsters = new Map<string, MonsterInfo>();
  nonEmpty(raw.monsters, 'mart.meta_monsters').forEach((row) => {
    const w = 'mart.meta_monsters';
    const id = toText(row.monster, `${w}.monster`);
    monsters.set(id, {
      name: toNullableText(row.ko, `${w}.ko`) || id,
      role: toNullableText(row.role, `${w}.role`),
      grade: toNullableText(row.tier, `${w}.tier`),
    });
  });

  const codex = new Map<string, Record<string, number | string>>();
  nonEmpty(raw.codex, 'mart.meta_codex').forEach((row) => {
    const w = 'mart.meta_codex';
    const settings: Record<string, number | string> = {};
    Object.entries(row).forEach(([column, value]) => {
      if (column === 'monster' || value === null || value === undefined) {
        return;
      }
      settings[column] =
        typeof value === 'string' && !DECIMAL.test(value)
          ? value
          : toNumber(value, `${w}.${column}`);
    });
    codex.set(toText(row.monster, `${w}.monster`), settings);
  });

  const patches = nonEmpty(raw.patches, 'mart.meta_patches')
    .map((row): Patch => ({
      date: toIsoDate(row.day, 'mart.meta_patches.day'),
      label: toText(row.label, 'mart.meta_patches.label'),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const drops = new Map<string, MonsterDrops>();
  nonEmpty(raw.drops, 'mart.meta_drops')
    .map((row) => ({ row, i: toInteger(row.i, 'mart.meta_drops.i') }))
    .sort((a, b) => a.i - b.i)
    .forEach(({ row }) => {
      const w = 'mart.meta_drops';
      const monster = toText(row.monster, `${w}.monster`);
      let entry = drops.get(monster);
      if (!entry) {
        entry = { kills: toNumber(row.kills, `${w}.kills`), items: [] };
        drops.set(monster, entry);
      }
      // Items in the codex but never seen in the logs have no p or q. They are left out rather
      // than sent as 0, which would read as "never drops" (SCREEN_API_GUIDE.md 5장).
      if (row.p === null || row.q === null || row.p === undefined || row.q === undefined) {
        return;
      }
      entry.items.push({
        name: toText(row.name, `${w}.name`),
        rarity: toText(row.rarity, `${w}.rarity`),
        p: toNumber(row.p, `${w}.p`),
        q: toNumber(row.q, `${w}.q`),
      });
    });

  return { days, dayLabels, abilities, monsters, codex, patches, drops };
};

/** Raw rows of one table → a range-agg table, with `day` turned into the day index. */
const toDailyTable = (
  name: DailyTableName,
  rows: RawRow[],
  dayIndex: ReadonlyMap<string, number>,
  ids: Map<string, number>,
): DailyTable => {
  const spec = DAILY_TABLE_SPECS[name];
  const where = `mart.daily_${name}`;
  const converted = nonEmpty(rows, where).map((row): Cell[] => {
    const di = dayIndex.get(toIsoDate(row.day, `${where}.day`));
    if (di === undefined) {
      return fail(`${where}.day`, 'mart.meta_days 날짜 목록 밖');
    }
    const keys = spec.keys.map(([key, type]) =>
      type === 'int' ? toInteger(row[key], `${where}.${key}`) : toText(row[key], `${where}.${key}`),
    );
    const values = spec.meas.map(([measure, kind]): Cell => {
      const value = row[measure];
      const at = `${where}.${measure}`;
      switch (kind) {
        case 'n':
          // daily_atk is a FULL OUTER JOIN: a side with nothing to add is NULL and counts as 0, as
          // daily.py's fillna(0). Anywhere else a NULL is a broken table and fails the read.
          return value === null && name === NULLABLE_SUM_TABLE ? 0 : toNumber(value, at);
        case 'v':
          return toVector(value, at);
        case 'h':
          return toHist(value, at);
        default:
          return toIds(value, at, ids);
      }
    });
    return [di, ...keys, ...values];
  });
  return {
    name,
    keys: [DAY_INDEX_KEY, ...spec.keys.map(([key]) => key)],
    meas: spec.meas,
    rows: converted,
  };
};

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * Builds a snapshot from one read. Throws DailyLoadError when the data does not hold together:
 * an empty table or view, a gap in meta_days, or table dates other than meta_days' range.
 */
export const buildSnapshot = (refreshedAt: string, raw: DailyRawData): DailySnapshot => {
  const { days, labels } = readDays(raw.meta.days);
  const dayIndex = new Map(days.map((day, i) => [day, i]));

  // meta_days must cover exactly the tables' first to last day.
  let first = '';
  let last = '';
  DAILY_TABLE_NAMES.forEach((name) => {
    raw.tables[name].forEach((row) => {
      const day = toIsoDate(row.day, `mart.daily_${name}.day`);
      if (first === '' || day < first) {
        first = day;
      }
      if (day > last) {
        last = day;
      }
    });
  });
  if (first !== days[0] || last !== days[days.length - 1]) {
    fail('mart.meta_days', '집계표의 첫날~마지막 날과 다름');
  }

  const ids = new Map<string, number>();
  const tables = DAILY_TABLE_NAMES.map((name) =>
    toDailyTable(name, raw.tables[name], dayIndex, ids),
  );
  ids.clear();
  const aggregator = new RangeAggregator(days.length, tables);
  const meta = readMeta(raw.meta, days, labels);
  const metaHash = sha256(JSON.stringify(raw.meta));
  return {
    aggregator,
    dataVersion: sha256([refreshedAt, metaHash, CALC_VERSION].join('\n')).slice(0, 12),
    refreshedAt,
    meta,
    dayIndex,
    rowCount: tables.reduce((sum, t) => sum + t.rows.length, 0),
    stats: aggregator.stats(),
  };
};
