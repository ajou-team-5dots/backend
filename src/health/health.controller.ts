import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';

import { ClickHouseService } from '../clickhouse/clickhouse.service.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { Public } from '../security/public.decorator.js';

export interface HealthStatus {
  status: 'ok';
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly clickHouse: ClickHouseService,
    private readonly daily: DailyStore,
  ) {}

  /**
   * Ready to serve (Docker healthcheck, load balancer): no key needed, reveals nothing.
   * 503 with Retry-After until the daily tables are in memory, so a deploy only passes its
   * healthcheck once screen APIs can answer.
   */
  @Public()
  @Get()
  check(): HealthStatus {
    this.daily.current();
    return { status: 'ok' };
  }

  /** SELECT 1 against ClickHouse. 503 when it cannot be reached. Needs the API key. */
  @Get('db')
  async checkDb(): Promise<HealthStatus> {
    if (!(await this.clickHouse.isReachable())) {
      throw new ServiceUnavailableException('데이터베이스를 사용할 수 없습니다.');
    }
    return { status: 'ok' };
  }
}
