import { Controller, Get, Query } from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { DifficultyResponse, OverviewResponse } from '../types/screen-api.js';

import {
  type DifficultyQueryDto,
  difficultyQuerySchema,
  type OverviewQueryDto,
  overviewQuerySchema,
} from './dto/overview-query.dto.js';
import { OverviewService } from './overview.service.js';

@Controller('overview')
export class OverviewController {
  constructor(private readonly overviewService: OverviewService) {}

  /** GET /overview?to=2026-11-16&days=7: trend, progress and play of the main screen. */
  @Get()
  overview(
    @Query(new ZodValidationPipe(overviewQuerySchema)) query: OverviewQueryDto,
  ): OverviewResponse {
    return this.overviewService.overview(query);
  }

  /** GET /overview/difficulty?to=2026-11-16&days=7[&compareTo=…&compareDays=…] */
  @Get('difficulty')
  difficulty(
    @Query(new ZodValidationPipe(difficultyQuerySchema)) query: DifficultyQueryDto,
  ): DifficultyResponse {
    return this.overviewService.difficulty(query);
  }
}
