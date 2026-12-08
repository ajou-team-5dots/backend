import { Module } from '@nestjs/common';

import { DailyModule } from '../daily/daily.module.js';

import { OverviewController } from './overview.controller.js';
import { OverviewService } from './overview.service.js';

@Module({
  imports: [DailyModule],
  controllers: [OverviewController],
  providers: [OverviewService],
})
export class OverviewModule {}
