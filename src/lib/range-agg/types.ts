/**
 * Kinds of measure in a daily table:
 * - n: a number to add up (count, sum)
 * - v: a fixed-length list added slot by slot (per-bucket counts)
 * - h: a value histogram, stored flat as [value, count, value, count, ...]; values are integers in
 *   HIST_VALUE_MIN..HIST_VALUE_MAX (0..1,000,000), counts finite and >= 0 (checked at build)
 * - s: a list of ids whose distinct count is wanted (e.g. players)
 */
export type MeasureKind = 'n' | 'v' | 'h' | 's';

export type KeyValue = string | number;

export type Cell = KeyValue | number[];

/**
 * One daily table: rows of [day, key..., measure...]. The first key column is the day, as an
 * integer index 0..dayCount-1; the other keys are strings or integers. At most one row per day
 * and key (the constructor throws otherwise); row order does not matter.
 */
export interface DailyTable {
  name: string;
  keys: string[];
  meas: [string, MeasureKind][];
  rows: Cell[][];
}

export type Cond =
  | { col: string; op: 'eq' | 'ne'; value: KeyValue }
  | { col: string; op: 'in' | 'notIn'; values: KeyValue[] }
  | { col: string; op: 'notPrefix'; value: string };

/** Day indexes, both ends included. */
export interface DayRange {
  lo: number;
  hi: number;
}

export interface AggSpec<T extends string = string> {
  table: T;
  /** undefined = an empty period: no groups. */
  days: DayRange | undefined;
  /** All must hold. Conditions are on key columns (not the day). */
  where?: Cond[];
  /** Group columns; the day column gives one group per day. [] = one total. */
  by: string[];
  /** n and v measures to add up. */
  sums?: string[];
  /** s measures to count distinct ids of. */
  distinct?: string[];
  /** Keep a group only if every listed sum reaches its minimum, or if `orKey` matches. */
  having?: { min: Record<string, number>; orKey?: { col: string; value: KeyValue } };
  /**
   * Order groups by their first row in (day, key...) order, i.e. the order a row-by-row loop over
   * the sorted table would meet them. Otherwise the order is unspecified.
   */
  ordered?: boolean;
  /** Only used by callers that pass specs on to other engines; ignored here. */
  hists?: string[][];
}

export interface Hist {
  /**
   * Median of the merged histogram: the middle value, or the mean of the two middle values when
   * the count is even, divided by `scale`. Not rounded. null when the histogram is empty.
   */
  median(scale?: number): number | null;
  /** Total count. */
  total(): number;
}

export interface Group {
  key(col: string): KeyValue;
  n(measure: string): number;
  /** [] when the group has no rows; otherwise the slot sums. */
  v(measure: string): number[];
  /** Histograms of one or more h measures, merged. */
  hist(...measures: string[]): Hist;
  distinct(measure: string): number;
}

export const NO_HIST: Hist = { median: () => null, total: () => 0 };

/** A group with no rows: zeros, empty lists, no median. */
export const EMPTY_GROUP: Group = {
  key: () => '',
  n: () => 0,
  v: () => [],
  hist: () => NO_HIST,
  distinct: () => 0,
};

export interface IndexStats {
  tables: number;
  rows: number;
  series: number;
  /** Bytes held in typed arrays (the index itself; JS object overhead not included). */
  typedArrayBytes: number;
}
