import { Controller, Get, Param, Query } from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type {
  MonsterAbilitiesResponse,
  MonsterComparisonResponse,
  MonsterInfoResponse,
  MonsterOutcomesResponse,
  MonsterReadinessResponse,
} from '../types/screen-api.js';

import {
  type MonsterCardQueryDto,
  monsterCardQuerySchema,
  type MonsterComparisonQueryDto,
  monsterComparisonQuerySchema,
  type MonsterInfoQueryDto,
  monsterInfoQuerySchema,
  type MonsterParamsDto,
  monsterParamsSchema,
  type MonsterReadinessQueryDto,
  monsterReadinessQuerySchema,
} from './dto/monster-query.dto.js';
import { MonstersService } from './monsters.service.js';

/** The params are validated as an object, so a 400 names the field (`monsterId`). */
const params = new ZodValidationPipe(monsterParamsSchema);

@Controller('monsters')
export class MonstersController {
  constructor(private readonly monstersService: MonstersService) {}

  /** GET /monsters/small_zombie: name, codex, drops and places (every day). */
  @Get(':monsterId')
  info(
    @Param(params) { monsterId }: MonsterParamsDto,
    // Validated so a malformed `v` is a 400 like on every screen route; it does not change the value.
    @Query(new ZodValidationPipe(monsterInfoQuerySchema)) _query: MonsterInfoQueryDto,
  ): MonsterInfoResponse {
    return this.monstersService.info(monsterId);
  }

  /** GET /monsters/small_zombie/outcomes?to=2026-11-16&days=7[&scope=all][&area=forest&stage=3] */
  @Get(':monsterId/outcomes')
  outcomes(
    @Param(params) { monsterId }: MonsterParamsDto,
    @Query(new ZodValidationPipe(monsterCardQuerySchema)) query: MonsterCardQueryDto,
  ): MonsterOutcomesResponse {
    return this.monstersService.outcomes(monsterId, query);
  }

  /** GET …/comparison?to=…&days=…[&peers=area][&compareArea=mine&compareStage=4] */
  @Get(':monsterId/comparison')
  comparison(
    @Param(params) { monsterId }: MonsterParamsDto,
    @Query(new ZodValidationPipe(monsterComparisonQuerySchema)) query: MonsterComparisonQueryDto,
  ): MonsterComparisonResponse {
    return this.monstersService.comparison(monsterId, query);
  }

  /** GET …/readiness?to=…&days=…[&by=level] */
  @Get(':monsterId/readiness')
  readiness(
    @Param(params) { monsterId }: MonsterParamsDto,
    @Query(new ZodValidationPipe(monsterReadinessQuerySchema)) query: MonsterReadinessQueryDto,
  ): MonsterReadinessResponse {
    return this.monstersService.readiness(monsterId, query);
  }

  /** GET …/abilities?to=…&days=… */
  @Get(':monsterId/abilities')
  abilities(
    @Param(params) { monsterId }: MonsterParamsDto,
    @Query(new ZodValidationPipe(monsterCardQuerySchema)) query: MonsterCardQueryDto,
  ): MonsterAbilitiesResponse {
    return this.monstersService.abilities(monsterId, query);
  }
}
