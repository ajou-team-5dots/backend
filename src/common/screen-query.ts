import { z } from 'zod';

/**
 * Query values shared by the screen API routes (SCREEN_API_GUIDE.md 5장 「공통 쿼리」·「입력 검증」).
 * Route schemas are `z.object`s, which drop unknown query keys. Whether a date is in the data is
 * checked against the snapshot in the service (`dayIndexOf`), not here.
 */

/** `v`: the dataVersion the frontend knows. For caching only, never for the values. */
export const dataVersionQuery = z
  .string()
  .regex(/^[0-9a-f]{12}$/)
  .optional();

/** An ISO date (`to`, `compareTo`). */
export const dateQuery = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * A day count 1~400 (`days`, `compareDays`). Digits are checked first: `z.coerce.number()` alone
 * would let '0x10', '1e2' and ' 7 ' through.
 */
export const dayCountQuery = z
  .string()
  .regex(/^\d{1,3}$/)
  .transform(Number)
  .pipe(z.number().int().min(1).max(400));

/** `to` and `days`, required on every route with a period. */
export const periodQuery = z.object({
  to: dateQuery,
  days: dayCountQuery,
  v: dataVersionQuery,
});

/**
 * The compare period B (`compareTo`·`compareDays`), optional. Add it with `.extend()` and check the
 * pair with `checkComparePair` in the route's `superRefine`; the rules against the view and the
 * data are `resolveCompare`'s (daily/period.ts).
 */
export const compareQuery = {
  compareTo: dateQuery.optional(),
  compareDays: dayCountQuery.optional(),
};

/** `compareTo` and `compareDays` together or not at all; else both fields are named. */
export const checkComparePair = (
  { compareTo, compareDays }: { compareTo?: string | undefined; compareDays?: number | undefined },
  ctx: z.RefinementCtx,
): void => {
  if ((compareTo === undefined) !== (compareDays === undefined)) {
    ['compareTo', 'compareDays'].forEach((field) => {
      ctx.addIssue({ code: 'custom', path: [field], message: '둘 다 있거나 둘 다 없어야 함' });
    });
  }
};

/** `scope`: the card's days, the view (default) or every day. */
export const scopeQuery = z.enum(['period', 'all']).default('period');
