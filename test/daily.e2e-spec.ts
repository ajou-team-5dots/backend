import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../src/app.setup.js';
import { ClickHouseService } from '../src/clickhouse/clickhouse.service.js';
import { DATA_NOT_READY_RETRY_AFTER_S } from '../src/daily/data-not-ready.exception.js';
import { DAILY_SOURCE } from '../src/daily/daily-source.js';
import { DailyStore } from '../src/daily/daily-store.service.js';

import { FakeDailySource } from './fixtures/daily-raw.js';

// No database: the daily tables come from a fake source, and a failing read is simulated by
// making that source throw (SCREEN_API_GUIDE.md 7장: provider swap instead of env changes).
describe('집계표 읽기 (e2e)', () => {
  let app: NestExpressApplication;
  let store: DailyStore;
  const source = new FakeDailySource();
  const readVersion = vi.spyOn(source, 'readVersion');

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    readVersion.mockRejectedValue(new Error('down'));
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ClickHouseService)
      .useValue({ isReachable: vi.fn().mockResolvedValue(true), onApplicationShutdown: vi.fn() })
      .overrideProvider(DAILY_SOURCE)
      .useValue(source)
      .compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS));
    await app.init();
    store = app.get(DailyStore);
    await store.refresh();
  });

  afterAll(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  it('읽기 전에는 /health가 503이고 Retry-After·no-store를 준다', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(503);
    expect(response.headers['retry-after']).toBe(String(DATA_NOT_READY_RETRY_AFTER_S));
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      statusCode: 503,
      message: expect.any(String) as string,
      error: 'Service Unavailable',
    });
  });

  it('읽기 실패 응답에 DB 오류 내용이 없다', async () => {
    const response = await request(app.getHttpServer()).get('/health').expect(503);
    expect(JSON.stringify(response.body)).not.toContain('down');
  });

  it('읽기가 끝나면 /health가 200', async () => {
    readVersion.mockRestore();
    await expect(store.refresh()).resolves.toBe(true);
    await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
  });
});
