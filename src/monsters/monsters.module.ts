import { Module } from '@nestjs/common';

import { DailyModule } from '../daily/daily.module.js';

import { MonstersController } from './monsters.controller.js';
import { MonstersService } from './monsters.service.js';

@Module({
  imports: [DailyModule],
  controllers: [MonstersController],
  providers: [MonstersService],
})
export class MonstersModule {}
