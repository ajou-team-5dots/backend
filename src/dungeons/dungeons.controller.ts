import { Controller, Get, Param, Query } from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type {
  DungeonDeathsResponse,
  DungeonFlowResponse,
  DungeonMonstersResponse,
  DungeonPlayersResponse,
  DungeonTrendResponse,
} from '../types/screen-api.js';

import {
  type DungeonDeathsQueryDto,
  dungeonDeathsQuerySchema,
  type DungeonParamsDto,
  dungeonParamsSchema,
  type DungeonPlayersQueryDto,
  dungeonPlayersQuerySchema,
  type DungeonStageQueryDto,
  dungeonStageQuerySchema,
  type DungeonTrendQueryDto,
  dungeonTrendQuerySchema,
} from './dto/dungeon-query.dto.js';
import { DungeonsService } from './dungeons.service.js';

/** The params are validated as an object, so a 400 names the field (`dungeonId`). */
const params = new ZodValidationPipe(dungeonParamsSchema);

@Controller('dungeons')
export class DungeonsController {
  constructor(private readonly dungeonsService: DungeonsService) {}

  /** GET /dungeons/forest/trend?to=2026-11-16&days=7[&stage=3] */
  @Get(':dungeonId/trend')
  trend(
    @Param(params) { dungeonId }: DungeonParamsDto,
    @Query(new ZodValidationPipe(dungeonTrendQuerySchema)) query: DungeonTrendQueryDto,
  ): DungeonTrendResponse {
    return this.dungeonsService.trend(dungeonId, query);
  }

  /** GET /dungeons/forest/players?to=…&days=…[&scope=all] */
  @Get(':dungeonId/players')
  players(
    @Param(params) { dungeonId }: DungeonParamsDto,
    @Query(new ZodValidationPipe(dungeonPlayersQuerySchema)) query: DungeonPlayersQueryDto,
  ): DungeonPlayersResponse {
    return this.dungeonsService.players(dungeonId, query);
  }

  /** GET /dungeons/forest/flow?to=…&days=…[&scope=all][&stage=3] */
  @Get(':dungeonId/flow')
  flow(
    @Param(params) { dungeonId }: DungeonParamsDto,
    @Query(new ZodValidationPipe(dungeonStageQuerySchema)) query: DungeonStageQueryDto,
  ): DungeonFlowResponse {
    return this.dungeonsService.flow(dungeonId, query);
  }

  /** GET /dungeons/forest/deaths?to=…&days=…[&scope=all][&stage=3 | &mapStage=4] */
  @Get(':dungeonId/deaths')
  deaths(
    @Param(params) { dungeonId }: DungeonParamsDto,
    @Query(new ZodValidationPipe(dungeonDeathsQuerySchema)) query: DungeonDeathsQueryDto,
  ): DungeonDeathsResponse {
    return this.dungeonsService.deaths(dungeonId, query);
  }

  /** GET /dungeons/forest/monsters?to=…&days=…[&scope=all][&stage=3] */
  @Get(':dungeonId/monsters')
  monsters(
    @Param(params) { dungeonId }: DungeonParamsDto,
    @Query(new ZodValidationPipe(dungeonStageQuerySchema)) query: DungeonStageQueryDto,
  ): DungeonMonstersResponse {
    return this.dungeonsService.monsters(dungeonId, query);
  }
}
