import { BadRequestException } from '@nestjs/common';

import type { DayRange } from '../lib/range-agg/index.js';
import type { Period } from '../types/screen-api.js';

import type { DailySnapshot } from './daily-snapshot.js';

/**
 * Day ranges of the screen API (SCREEN_API_GUIDE.md 5장, period.py `window`·`prev_window`·`dlabel`).
 * Day indexes are positions in `meta.days` (0 = first day with data).
 */

/** `n` days ending on day `end`, cut at the first day (period.py `window`). */
export const dayWindow = (end: number, n: number): DayRange => ({
  lo: Math.max(0, end - n + 1),
  hi: end,
});

/** Day indexes of a range, oldest first. */
export const dayIndexes = (range: DayRange): number[] =>
  Array.from({ length: range.hi - range.lo + 1 }, (_, i) => range.lo + i);

/** The range as dates (period.py `dlabel`). */
export const periodOf = (days: readonly string[], range: DayRange): Period => ({
  from: days[range.lo] ?? '',
  to: days[range.hi] ?? '',
  days: range.hi - range.lo + 1,
});

/**
 * The day index of a `to`-like query value. A date outside the data is a 400 naming the field only.
 */
export const dayIndexOf = (snapshot: DailySnapshot, field: string, date: string): number => {
  const index = snapshot.dayIndex.get(date);
  if (index === undefined) {
    throw new BadRequestException(`잘못된 입력: ${field}`);
  }
  return index;
};

/** The 400 of a compare period that breaks a rule: both fields, never the values. */
export const COMPARE_ERROR = '잘못된 입력: compareTo, compareDays';

export interface CompareQuery {
  compareTo?: string | undefined;
  compareDays?: number | undefined;
}

/**
 * The compare period B of a view of `days` days ending on day `end` (SCREEN_API_GUIDE.md 5장
 * 「비교 기간」): exactly `days` days, all with data, ending before the view starts.
 * - Without `compareTo`·`compareDays`: the `days` days just before the view, or undefined (an
 *   empty B) when they are not all in the data. period.py `prev_window` keeps a cut window; the API
 *   does not, so B always has the view's length.
 * - With them: a `compareTo` outside the data is a 400 naming it; a B of another length, cut at
 *   the first day, or not before the view is a 400 naming both fields.
 */
export const resolveCompare = (
  snapshot: DailySnapshot,
  end: number,
  days: number,
  { compareTo, compareDays }: CompareQuery,
): DayRange | undefined => {
  if (compareTo === undefined || compareDays === undefined) {
    const lo = end - 2 * days + 1;
    return lo >= 0 ? { lo, hi: end - days } : undefined;
  }
  const hi = dayIndexOf(snapshot, 'compareTo', compareTo);
  const lo = hi - compareDays + 1;
  if (compareDays !== days || lo < 0 || hi >= dayWindow(end, days).lo) {
    throw new BadRequestException(COMPARE_ERROR);
  }
  return { lo, hi };
};

/**
 * The compare fields of a card response: B's dates and `build` run on B, both null when B is
 * empty (or the card is not compared, e.g. `scope=all`).
 */
export const compareFields = <T>(
  days: readonly string[],
  range: DayRange | undefined,
  build: (range: DayRange) => T,
): { comparePeriod: Period | null; compare: T | null } =>
  range === undefined
    ? { comparePeriod: null, compare: null }
    : { comparePeriod: periodOf(days, range), compare: build(range) };
