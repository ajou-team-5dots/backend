import { EMPTY_GROUP, type Group, type Hist } from '../lib/range-agg/index.js';

/**
 * Value helpers of the reference implementation (period.js `r4`·`rate`·`perDay`·`pctVec`·`median`).
 * Same rounding as period.js; period.py rounds half to even, so a value can differ in the last
 * (1e-4) place (SCREEN_API_GUIDE.md 7장).
 */

/** Rounded to 4 decimal places. */
export const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/** k ÷ n × m (100 = percent), null when n is 0. */
export const rate = (k: number, n: number, m = 100): number | null => (n ? r4((m * k) / n) : null);

/** Daily average over `days` days, null when there are none. */
export const perDay = (x: number, days: number): number | null => (days ? r4(x / days) : null);

/** Shares of the total in percent, null when the total is 0 (nothing to draw). */
export const pctVec = (v: readonly number[]): number[] | null => {
  const total = v.reduce((a, b) => a + b, 0);
  return total ? v.map((x) => r4((100 * x) / total)) : null;
};

/** Median of a histogram ÷ scale, rounded; null when empty. */
export const median = (hist: Hist, scale = 1): number | null => {
  const value = hist.median(scale);
  return value === null ? null : r4(value);
};

/** A vector measure, or `size` zeros when the group had no rows (range-agg gives []). */
export const vectorOr = (v: readonly number[], size: number): number[] =>
  v.length ? [...v] : Array.from({ length: size }, () => 0);

/** Sum of a vector. */
export const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);

/** Groups by their key values, looked up with EMPTY_GROUP for a key with no rows. */
export const lookup = (
  groups: readonly Group[],
  cols: readonly string[],
): ((...key: (string | number)[]) => Group) => {
  const map = new Map(groups.map((g) => [cols.map((c) => g.key(c)).join('|'), g]));
  return (...key) => map.get(key.join('|')) ?? EMPTY_GROUP;
};
