import { Module } from '@nestjs/common';

import { DailyModule } from '../daily/daily.module.js';

import { CatalogController } from './catalog.controller.js';
import { CatalogService } from './catalog.service.js';

@Module({
  imports: [DailyModule],
  controllers: [CatalogController],
  providers: [CatalogService],
})
export class CatalogModule {}
