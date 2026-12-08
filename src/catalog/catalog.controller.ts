import { Controller, Get, Query } from '@nestjs/common';

import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import type { CatalogResponse } from '../types/screen-api.js';

import { CatalogService } from './catalog.service.js';
import { type CatalogQueryDto, catalogQuerySchema } from './dto/catalog-query.dto.js';

@Controller('catalog')
export class CatalogController {
  constructor(private readonly catalogService: CatalogService) {}

  /** GET /catalog: dates, patches, dungeons and monsters for the app start. */
  @Get()
  get(
    // Validated so a malformed `v` is a 400 like on every screen route; it does not change the value.
    @Query(new ZodValidationPipe(catalogQuerySchema)) _query: CatalogQueryDto,
  ): CatalogResponse {
    return this.catalogService.get();
  }
}
