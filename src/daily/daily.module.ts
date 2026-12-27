import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { ClickHouseModule } from '../clickhouse/clickhouse.module.js';
import { ClickHouseService } from '../clickhouse/clickhouse.service.js';
import type { Env } from '../config/env.schema.js';
import { ClickHouseDailySource } from './clickhouse-daily-source.service.js';
import { DataNotReadyFilter } from './data-not-ready.filter.js';
import { DAILY_SOURCE } from './daily-source.js';
import { DailyStore } from './daily-store.service.js';
import { FileDailySource } from './file-daily-source.js';

/**
 * The daily tables in memory (SCREEN_API_GUIDE.md 6장 1·2번). Screen API modules import this and
 * call `DailyStore.current()` once per request.
 */
@Module({
  imports: [ClickHouseModule],
  providers: [
    {
      provide: DAILY_SOURCE,
      inject: [ConfigService, ClickHouseService],
      useFactory: (config: ConfigService<Env, true>, clickHouse: ClickHouseService) =>
        config.get('DATA_SOURCE', { infer: true }) === 'file'
          ? new FileDailySource(config.get('SNAPSHOT_FILE', { infer: true }))
          : new ClickHouseDailySource(clickHouse),
    },
    DailyStore,
    { provide: APP_FILTER, useClass: DataNotReadyFilter },
  ],
  exports: [DailyStore],
})
export class DailyModule {}
