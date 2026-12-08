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

/**
 * The same length just before the view ending on `end` (period.py `prev_window`).
 * undefined when nothing comes before: the compare period is empty.
 */
export const previousWindow = (end: number, n: number): DayRange | undefined =>
  end - n >= 0 ? dayWindow(end - n, n) : undefined;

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
