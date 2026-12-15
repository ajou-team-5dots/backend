import { z } from 'zod';

import {
  checkComparePair,
  compareQuery,
  periodQuery,
  scopeQuery,
} from '../../common/screen-query.js';

/**
 * Input of GET /dungeons/{dungeonId}/… (SCREEN_API_GUIDE.md 5장 「던전 카드」·「입력 검증」).
 * A well-formed but unknown `dungeonId` is a 404 in the service, not a 400 here.
 */
export const dungeonParamsSchema = z.object({
  dungeonId: z.string().regex(/^[a-z0-9_]{1,64}$/),
});

export type DungeonParamsDto = z.infer<typeof dungeonParamsSchema>;

/** A dungeon stage 2~5 (`stage`, `mapStage`). Stage 1 has no dungeon kind. */
const dungeonStageQuery = z
  .string()
  .regex(/^[2-5]$/)
  .transform(Number);

/** The view and the optional compare period B, which every dungeon card takes. */
const dungeonPeriodQuery = periodQuery.extend(compareQuery);

/** GET …/trend: no `scope` (always the view). */
export const dungeonTrendQuerySchema = dungeonPeriodQuery
  .extend({
    stage: dungeonStageQuery.optional(),
  })
  .superRefine(checkComparePair);

export type DungeonTrendQueryDto = z.infer<typeof dungeonTrendQuerySchema>;

const dungeonCardQuery = dungeonPeriodQuery.extend({
  scope: scopeQuery,
});

const dungeonStageCardQuery = dungeonCardQuery.extend({
  stage: dungeonStageQuery.optional(),
});

/** GET …/players: no `stage` (rows for every stage anyway). */
export const dungeonPlayersQuerySchema = dungeonCardQuery.superRefine(checkComparePair);

export type DungeonPlayersQueryDto = z.infer<typeof dungeonPlayersQuerySchema>;

/** GET …/flow and …/monsters. */
export const dungeonStageQuerySchema = dungeonStageCardQuery.superRefine(checkComparePair);

export type DungeonStageQueryDto = z.infer<typeof dungeonStageQuerySchema>;

/** GET …/deaths: `mapStage` picks the map's stage when `stage` is left out. */
export const dungeonDeathsQuerySchema = dungeonStageCardQuery
  .extend({
    mapStage: dungeonStageQuery.optional(),
  })
  .superRefine(checkComparePair);

export type DungeonDeathsQueryDto = z.infer<typeof dungeonDeathsQuerySchema>;
