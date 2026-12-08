import { z } from 'zod';

import { dateQuery, dayCountQuery, periodQuery } from '../../common/screen-query.js';

/** GET /overview: the view period only. */
export const overviewQuerySchema = periodQuery;

export type OverviewQueryDto = z.infer<typeof overviewQuerySchema>;

/**
 * GET /overview/difficulty: the view period, and an optional compare period given as both
 * `compareTo` and `compareDays` or neither (period.py `cmp_end`·`cmp_n`).
 */
export const difficultyQuerySchema = periodQuery
  .extend({
    compareTo: dateQuery.optional(),
    compareDays: dayCountQuery.optional(),
  })
  .superRefine((query, ctx) => {
    if ((query.compareTo === undefined) !== (query.compareDays === undefined)) {
      ['compareTo', 'compareDays'].forEach((field) => {
        ctx.addIssue({ code: 'custom', path: [field], message: '둘 다 있거나 둘 다 없어야 함' });
      });
    }
  });

export type DifficultyQueryDto = z.infer<typeof difficultyQuerySchema>;
