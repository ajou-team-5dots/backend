import { Module } from '@nestjs/common';

import { ClickHouseModule } from '../clickhouse/clickhouse.module.js';

import { DailyModule } from '../daily/daily.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [ClickHouseModule, DailyModule],
  controllers: [HealthController],
})
export class HealthModule {}
