import { z } from 'zod';

import { periodQuery, scopeQuery } from '../../common/screen-query.js';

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

/** GET …/trend: no `scope` (always the view). */
export const dungeonTrendQuerySchema = periodQuery.extend({
  stage: dungeonStageQuery.optional(),
});

export type DungeonTrendQueryDto = z.infer<typeof dungeonTrendQuerySchema>;

/** GET …/players: no `stage` (rows for every stage anyway). */
export const dungeonPlayersQuerySchema = periodQuery.extend({
  scope: scopeQuery,
});

export type DungeonPlayersQueryDto = z.infer<typeof dungeonPlayersQuerySchema>;

/** GET …/flow and …/monsters. */
export const dungeonStageQuerySchema = dungeonPlayersQuerySchema.extend({
  stage: dungeonStageQuery.optional(),
});

export type DungeonStageQueryDto = z.infer<typeof dungeonStageQuerySchema>;

/** GET …/deaths: `mapStage` picks the map's stage when `stage` is left out. */
export const dungeonDeathsQuerySchema = dungeonStageQuerySchema.extend({
  mapStage: dungeonStageQuery.optional(),
});

export type DungeonDeathsQueryDto = z.infer<typeof dungeonDeathsQuerySchema>;
