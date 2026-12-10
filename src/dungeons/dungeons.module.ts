import { Module } from '@nestjs/common';

import { DailyModule } from '../daily/daily.module.js';

import { DungeonsController } from './dungeons.controller.js';
import { DungeonsService } from './dungeons.service.js';

@Module({
  imports: [DailyModule],
  controllers: [DungeonsController],
  providers: [DungeonsService],
})
export class DungeonsModule {}
