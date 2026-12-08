import { z } from 'zod';

/**
 * Query values shared by the screen API routes (SCREEN_API_GUIDE.md 5장 「공통 쿼리」).
 * Route schemas are `z.object`s, which drop unknown query keys.
 */

/** `v`: the dataVersion the frontend knows. For caching only, never for the values. */
export const dataVersionQuery = z
  .string()
  .regex(/^[0-9a-f]{12}$/)
  .optional();
