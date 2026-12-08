import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ClickHouseModule } from '../clickhouse/clickhouse.module.js';
import { ClickHouseDailySource } from './clickhouse-daily-source.service.js';
import { DataNotReadyFilter } from './data-not-ready.filter.js';
import { DAILY_SOURCE } from './daily-source.js';
import { DailyStore } from './daily-store.service.js';

/**
 * The daily tables in memory (SCREEN_API_GUIDE.md 6장 1·2번). Screen API modules import this and
 * call `DailyStore.current()` once per request.
 */
@Module({
  imports: [ClickHouseModule],
  providers: [
    { provide: DAILY_SOURCE, useClass: ClickHouseDailySource },
    DailyStore,
    { provide: APP_FILTER, useClass: DataNotReadyFilter },
  ],
  exports: [DailyStore],
})
export class DailyModule {}
