import type { MeasureKind } from '../lib/range-agg/index.js';

/** The nine daily tables (`mart.daily_<name>`), named as in data-analysis dashboard_v3/daily.py. */
export const DAILY_TABLE_NAMES = [
  'run',
  'encd',
  'diff',
  'prog',
  'polar',
  'mon',
  'monb',
  'atk',
  'unl',
] as const;

export type DailyTableName = (typeof DAILY_TABLE_NAMES)[number];

/** How a key column is stored in range-agg. Conditions compare with ===, so the type matters. */
export type KeyType = 'string' | 'int';

export interface DailyTableSpec {
  /** Key columns after the day, in daily.py order. */
  keys: [name: string, type: KeyType][];
  meas: [name: string, kind: MeasureKind][];
}

/**
 * Columns of each table (SCREEN_API_GUIDE.md 3장, daily.py `build`). The first range-agg key is
 * always the day index `di`; ClickHouse stores the date as `day` instead.
 * `stage`, `layer` and `band` are numbers: a string '3' would never equal 3 in a where condition.
 */
export const DAILY_TABLE_SPECS: Readonly<Record<DailyTableName, DailyTableSpec>> = {
  run: {
    keys: [
      ['kind', 'string'],
      ['stage', 'int'],
    ],
    meas: [
      ['n', 'n'],
      ['died', 'n'],
      ['encR', 'n'],
      ['c', 'v'],
      ['lb', 'v'],
      ['ab', 'v'],
      ['eb', 'v'],
      ['pm', 'v'],
      ['nf', 'n'],
      ['tf', 'v'],
      ['tg', 'v'],
    ],
  },
  encd: {
    keys: [
      ['kind', 'string'],
      ['stage', 'int'],
    ],
    meas: [
      ['enc', 'n'],
      ['deaths', 'n'],
    ],
  },
  diff: {
    keys: [['scope', 'string']],
    meas: [
      ['enc', 'n'],
      ['deaths', 'n'],
      ['kills', 'n'],
      ['hpSum', 'n'],
      ['hpN', 'n'],
      ['ttk', 'h'],
    ],
  },
  prog: {
    keys: [],
    meas: [
      ['kill', 'v'],
      ['mine', 'v'],
    ],
  },
  polar: {
    keys: [
      ['kind', 'string'],
      ['stage', 'int'],
      ['layer', 'int'],
    ],
    meas: [['cells', 'v']],
  },
  mon: {
    keys: [
      ['monster', 'string'],
      ['place', 'string'],
    ],
    meas: [
      ['enc', 'n'],
      ['kills', 'n'],
      ['deaths', 'n'],
      ['solo', 'n'],
      ['hpSum', 'n'],
      ['hpN', 'n'],
      ['ttk', 'h'],
      ['lvl', 'h'],
      ['durK', 'h'],
      ['durU', 'h'],
      ['tbK', 'v'],
      ['tbU', 'v'],
      ['c11', 'v'],
    ],
  },
  monb: {
    keys: [
      ['monster', 'string'],
      ['place', 'string'],
      ['dim', 'string'],
      ['band', 'int'],
    ],
    meas: [
      ['enc', 'n'],
      ['kills', 'n'],
      ['deaths', 'n'],
      ['dur', 'h'],
      ['pl', 's'],
    ],
  },
  atk: {
    keys: [
      ['monster', 'string'],
      ['place', 'string'],
      ['ability', 'string'],
    ],
    meas: [
      ['use', 'n'],
      ['hitUse', 'n'],
      ['hit', 'n'],
      ['multi', 'n'],
      ['ev', 'n'],
      ['ta', 'v'],
      ['pctSum', 'n'],
      ['pct1Sum', 'n'],
      ['dmg', 'n'],
      ['kill', 'n'],
    ],
  },
  unl: {
    keys: [
      ['monster', 'string'],
      ['place', 'string'],
    ],
    meas: [['unl', 'v']],
  },
};

/** The range-agg day column. */
export const DAY_INDEX_KEY = 'di';
