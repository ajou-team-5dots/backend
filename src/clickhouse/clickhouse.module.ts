import { ClickHouseLogLevel, createClient } from '@clickhouse/client';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema.js';

import { CLICKHOUSE_CLIENT } from './clickhouse.constants.js';
import { ClickHouseService } from './clickhouse.service.js';

@Module({
  providers: [
    {
      // One client per process: it keeps an HTTP keep-alive pool, so a client per request
      // would open a new connection every time.
      provide: CLICKHOUSE_CLIENT,
      inject: [ConfigService],
      // DATA_SOURCE=file has no DB: no client, so nothing can reach one (ClickHouseService answers 503).
      useFactory: (config: ConfigService<Env, true>) =>
        config.get('DATA_SOURCE', { infer: true }) === 'file'
          ? null
          : createClient({
              url: config.get('CLICKHOUSE_URL', { infer: true }),
              username: config.get('CLICKHOUSE_USER', { infer: true }),
              password: config.get('CLICKHOUSE_PASSWORD', { infer: true }),
              database: config.get('CLICKHOUSE_DB', { infer: true }),
              request_timeout: config.get('CLICKHOUSE_REQUEST_TIMEOUT_MS', { infer: true }),
              // The client's own logger prints the server address, port and stack on a refused
              // connection. ClickHouseService logs the error kind and code instead.
              log: { level: ClickHouseLogLevel.OFF },
              // No clickhouse_settings: the production `api` user is readonly=2, and sending a
              // `readonly` setting from the client is rejected by the server.
            }),
    },
    ClickHouseService,
  ],
  exports: [ClickHouseService],
})
export class ClickHouseModule {}
