import type { DailyTableName } from './daily-tables.js';

/** DI token for where the daily tables come from (ClickHouse; tests swap in their own). */
export const DAILY_SOURCE = Symbol('DAILY_SOURCE');

/** One row as the source returns it: JSON values, 64-bit integers possibly as strings. */
export type RawRow = Record<string, unknown>;

/** The six `mart.meta_*` views, rows as returned. */
export interface RawMeta {
  days: RawRow[];
  abilities: RawRow[];
  monsters: RawRow[];
  codex: RawRow[];
  patches: RawRow[];
  drops: RawRow[];
}

export interface DailyRawData {
  /** Rows of each daily table: `day` ('YYYY-MM-DD'), key columns, measure columns. */
  tables: Record<DailyTableName, RawRow[]>;
  meta: RawMeta;
}

export interface DailySource {
  /**
   * True when the data cannot change while the server runs (a snapshot file): DailyStore reads it
   * before the server listens and never checks it again.
   */
  readonly fixed?: boolean;
  /** `mart.data_version.refreshedAt`: changes once the 04:00 KST rebuild has finished. */
  readVersion(): Promise<string>;
  /** All nine daily tables and six meta views. */
  readAll(): Promise<DailyRawData>;
}
