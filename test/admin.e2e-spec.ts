import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../src/app.setup.js';
import { QueryCacheService } from '../src/cache/query-cache.service.js';
import { ClickHouseService } from '../src/clickhouse/clickhouse.service.js';
import { DAILY_SOURCE } from '../src/daily/daily-source.js';
import { DailyStore } from '../src/daily/daily-store.service.js';
import { API_KEY_HEADER } from '../src/security/api-key.guard.js';
import { REVALIDATE_TOKEN_HEADER } from '../src/security/revalidate-token.guard.js';

import { FakeDailySource } from './fixtures/daily-raw.js';
import { TEST_API_KEY, TEST_REVALIDATE_TOKEN } from './test-env.js';

const CLEAR = '/admin/cache/clear';

// No database: checks that only REVALIDATE_TOKEN can clear the cache.
describe('POST /admin/cache/clear (e2e)', () => {
  let app: NestExpressApplication;
  let cache: QueryCacheService;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ClickHouseService)
      .useValue({ onApplicationShutdown: vi.fn() })
      .overrideProvider(DAILY_SOURCE)
      .useValue(new FakeDailySource())
      .compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS));
    await app.init();
    // /health answers 503 until the daily tables are read.
    await app.get(DailyStore).refresh();
    cache = app.get(QueryCacheService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    cache.clear();
    await cache.wrap(['a'], () => Promise.resolve(1));
    await cache.wrap(['b'], () => Promise.resolve(2));
  });

  it('토큰이 없으면 401이고 캐시는 그대로다', async () => {
    await request(app.getHttpServer()).post(CLEAR).expect(401);
    expect(cache.size).toBe(2);
  });

  it('틀린 토큰은 401', async () => {
    await request(app.getHttpServer())
      .post(CLEAR)
      .set(REVALIDATE_TOKEN_HEADER, `${TEST_REVALIDATE_TOKEN}x`)
      .expect(401);
    expect(cache.size).toBe(2);
  });

  it('API 키로는 비울 수 없다', async () => {
    await request(app.getHttpServer()).post(CLEAR).set(API_KEY_HEADER, TEST_API_KEY).expect(401);
    expect(cache.size).toBe(2);
  });

  it('맞는 토큰이면 API 키 없이도 200, 비운 항목 수를 돌려준다', async () => {
    await request(app.getHttpServer())
      .post(CLEAR)
      .set(REVALIDATE_TOKEN_HEADER, TEST_REVALIDATE_TOKEN)
      .expect(200)
      .expect({ cleared: 2 });
    expect(cache.size).toBe(0);
  });

  // APP_OPTIONS turns the body parsers off: a body is ignored, never parsed (no 400 on bad JSON,
  // no 413 over the old 100 KB limit), and the route works the same without one.
  it.each([
    ['JSON', 'application/json', '{"cleared":999}'],
    ['깨진 JSON', 'application/json', '{not json'],
    ['100KB 넘는 form', 'application/x-www-form-urlencoded', `x=${'a'.repeat(200_000)}`],
  ])('본문은 읽지 않는다(%s): 결과가 본문 없을 때와 같다', async (_label, type, body) => {
    await request(app.getHttpServer())
      .post(CLEAR)
      .set(REVALIDATE_TOKEN_HEADER, TEST_REVALIDATE_TOKEN)
      .set('Content-Type', type)
      .send(body)
      .expect(200)
      .expect({ cleared: 2 });
    expect(cache.size).toBe(0);
  });
});
