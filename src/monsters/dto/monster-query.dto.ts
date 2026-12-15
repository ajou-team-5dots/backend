import { z } from 'zod';

import {
  checkComparePair,
  compareQuery,
  dataVersionQuery,
  periodQuery,
  scopeQuery,
} from '../../common/screen-query.js';

/**
 * Input of GET /monsters/{monsterId}[/…] (SCREEN_API_GUIDE.md 5장 「몬스터 카드」·「입력 검증」).
 * A well-formed but unknown `monsterId` is a 404 in the service, not a 400 here. Places are checked
 * for their shape only, not against the monster's places: a place it never was at gives zeros.
 */
export const monsterParamsSchema = z.object({
  monsterId: z.string().regex(/^[a-z0-9_]{1,64}$/),
});

export type MonsterParamsDto = z.infer<typeof monsterParamsSchema>;

/** GET /monsters/{monsterId} takes no values: only `v`, which does not change the response. */
export const monsterInfoQuerySchema = z.object({ v: dataVersionQuery });

export type MonsterInfoQueryDto = z.infer<typeof monsterInfoQuerySchema>;

const DUNGEON_AREAS = ['forest', 'mountain', 'mine', 'nether'] as const;

/**
 * The stages each area can have: the field 0, the unknown kind 1, a dungeon 2~5. A Map, so an
 * input key such as `constructor` never finds an Object.prototype member.
 */
const AREA_STAGES: ReadonlyMap<string, readonly number[]> = new Map([
  ['field', [0]],
  ['unknown', [1]],
  ...DUNGEON_AREAS.map((area): [string, number[]] => [area, [2, 3, 4, 5]]),
]);

/** One digit; whether it fits the area is checked with the area. */
const stageQuery = z.string().regex(/^\d$/).transform(Number).optional();

/** The monster cards' common query: the period, `scope` and the place (`area`·`stage`). */
const monsterCardQuery = periodQuery.extend({
  scope: scopeQuery,
  area: z.enum(['field', 'unknown', ...DUNGEON_AREAS]).optional(),
  stage: stageQuery,
});

/** A pair given together or not at all; else both fields are named. */
const pairIssue = (
  ctx: z.RefinementCtx,
  fields: readonly [string, string],
  a: unknown,
  b: unknown,
): boolean => {
  if ((a === undefined) === (b === undefined)) {
    return false;
  }
  fields.forEach((field) => {
    ctx.addIssue({ code: 'custom', path: [field], message: '둘 다 있거나 둘 다 없어야 함' });
  });
  return true;
};

/** `area` and `stage` together (period.py `place`), the stage one the area can have. */
const checkPlace = (
  { area, stage }: { area?: string | undefined; stage?: number | undefined },
  ctx: z.RefinementCtx,
): void => {
  if (pairIssue(ctx, ['area', 'stage'], area, stage)) {
    return;
  }
  if (area !== undefined && stage !== undefined && !AREA_STAGES.get(area)?.includes(stage)) {
    ctx.addIssue({ code: 'custom', path: ['stage'], message: '장소에 없는 단계' });
  }
};

/** GET …/outcomes and …/abilities: with the optional compare period B. */
export const monsterCardQuerySchema = monsterCardQuery
  .extend(compareQuery)
  .superRefine((query, ctx) => {
    checkPlace(query, ctx);
    checkComparePair(query, ctx);
  });

export type MonsterCardQueryDto = z.infer<typeof monsterCardQuerySchema>;

/**
 * GET …/comparison: `peers` (period.py `group`) and the compare place (`cmpPlace`), a dungeon stage
 * 2~5 given as both `compareArea` and `compareStage` or neither. Only `peers=area` uses it.
 */
export const monsterComparisonQuerySchema = monsterCardQuery
  .extend({
    peers: z.enum(['grade', 'area']).default('grade'),
    compareArea: z.enum(DUNGEON_AREAS).optional(),
    compareStage: z
      .string()
      .regex(/^[2-5]$/)
      .transform(Number)
      .optional(),
  })
  .superRefine((query, ctx) => {
    checkPlace(query, ctx);
    pairIssue(ctx, ['compareArea', 'compareStage'], query.compareArea, query.compareStage);
  });

export type MonsterComparisonQueryDto = z.infer<typeof monsterComparisonQuerySchema>;

/** GET …/readiness: `by` (period.py `dim`: `wi`·`lb`·`at`) and the optional compare period B. */
export const monsterReadinessQuerySchema = monsterCardQuery
  .extend({
    ...compareQuery,
    by: z.enum(['weapon', 'level', 'armor']).default('weapon'),
  })
  .superRefine((query, ctx) => {
    checkPlace(query, ctx);
    checkComparePair(query, ctx);
  });

export type MonsterReadinessQueryDto = z.infer<typeof monsterReadinessQuerySchema>;
