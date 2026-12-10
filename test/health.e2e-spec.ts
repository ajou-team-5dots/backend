import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../src/app.setup.js';
import { API_KEY_HEADER } from '../src/security/api-key.guard.js';
import { ClickHouseService } from '../src/clickhouse/clickhouse.service.js';
import { DAILY_SOURCE } from '../src/daily/daily-source.js';
import { DailyStore } from '../src/daily/daily-store.service.js';

import { FakeDailySource } from './fixtures/daily-raw.js';
import { TEST_API_KEY } from './test-env.js';

// No database: ClickHouseService is replaced, so this runs in `pnpm check` and CI.
describe('health (e2e)', () => {
  let app: NestExpressApplication;
  const isReachable = vi.fn<() => Promise<boolean>>();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ClickHouseService)
      .useValue({ isReachable, onApplicationShutdown: vi.fn() })
      .overrideProvider(DAILY_SOURCE)
      .useValue(new FakeDailySource())
      .compile();

    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS));
    await app.init();
    // /health answers 503 until the daily tables are read.
    await app.get(DailyStore).refresh();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health → 200 { status: ok }', async () => {
    await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
  });

  it('응답에 X-Powered-By 헤더가 없다', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(200);
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it('GET /health/db → DB에 닿으면 200', async () => {
    isReachable.mockResolvedValueOnce(true);
    await request(app.getHttpServer())
      .get('/health/db')
      .set(API_KEY_HEADER, TEST_API_KEY)
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET /health/db → DB에 못 닿으면 503', async () => {
    isReachable.mockResolvedValueOnce(false);
    await request(app.getHttpServer())
      .get('/health/db')
      .set(API_KEY_HEADER, TEST_API_KEY)
      .expect(503);
  });
});
