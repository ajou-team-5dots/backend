import { z } from 'zod';

import { checkComparePair, compareQuery, periodQuery } from '../../common/screen-query.js';

/** GET /overview: the view period only. */
export const overviewQuerySchema = periodQuery;

export type OverviewQueryDto = z.infer<typeof overviewQuerySchema>;

/**
 * GET /overview/difficulty: the view period, and an optional compare period given as both
 * `compareTo` and `compareDays` or neither (period.py `cmp_end`·`cmp_n`).
 */
export const difficultyQuerySchema = periodQuery.extend(compareQuery).superRefine(checkComparePair);

export type DifficultyQueryDto = z.infer<typeof difficultyQuerySchema>;
