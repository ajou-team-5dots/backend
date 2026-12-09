import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { APP_OPTIONS, configureApp } from '../src/app.setup.js';
import { ClickHouseService } from '../src/clickhouse/clickhouse.service.js';
import { DAILY_SOURCE } from '../src/daily/daily-source.js';
import { DailyStore } from '../src/daily/daily-store.service.js';
import { API_KEY_HEADER } from '../src/security/api-key.guard.js';

import { FakeDailySource } from './fixtures/daily-raw.js';
import { TEST_API_KEY } from './test-env.js';

// No database: the daily tables come from the fixture (3 days, small_zombie 30 encounters at 숲|3).
describe('GET /catalog (e2e)', () => {
  let app: NestExpressApplication;
  let store: DailyStore;
  const source = new FakeDailySource();
  const readVersion = vi.spyOn(source, 'readVersion');

  const get = (path: string): request.Test =>
    request(app.getHttpServer()).get(path).set(API_KEY_HEADER, TEST_API_KEY);

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    // The first read fails, so the 503 case can be checked before the tables are in.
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

  it('읽기 전에는 503과 Retry-After', async () => {
    const response = await get('/catalog').expect(503);
    expect(response.headers['retry-after']).toBeDefined();
    readVersion.mockRestore();
    await expect(store.refresh()).resolves.toBe(true);
  });

  it('키가 없으면 401', async () => {
    await request(app.getHttpServer()).get('/catalog').expect(401);
  });

  it('날짜·패치·던전·몬스터 목록을 준다', async () => {
    const { body } = await get('/catalog').expect(200);
    expect(body).toEqual({
      dataVersion: store.current().dataVersion,
      dates: {
        from: '2026-11-01',
        to: '2026-11-03',
        list: ['2026-11-01', '2026-11-02', '2026-11-03'],
      },
      patches: [],
      dungeons: [
        { id: 'forest', name: '숲', stages: [2, 3, 4, 5] },
        { id: 'mountain', name: '바위산', stages: [2, 3, 4, 5] },
        { id: 'mine', name: '광산', stages: [2, 3, 4, 5] },
        { id: 'nether', name: '네더', stages: [2, 3, 4, 5] },
      ],
      monsters: [
        {
          id: 'small_zombie',
          name: '작은 좀비',
          role: 'mob',
          grade: 'weak',
          places: [{ area: 'forest', stage: 3 }],
        },
      ],
    });
    expect(body).not.toHaveProperty('period');
  });

  it('맞는 v와 모르는 쿼리는 응답을 바꾸지 않는다', async () => {
    const { body } = await get('/catalog').expect(200);
    await get(`/catalog?v=${store.current().dataVersion}&to=2026-11-02&days=1&x=1`)
      .expect(200)
      .expect(body);
    await get('/catalog?v=000000000000').expect(200).expect(body);
  });

  it('v 형식이 틀리면 400이고, 메시지에 받은 값이 없다', async () => {
    const response = await get('/catalog?v=ZZsecretZZ00').expect(400);
    expect(response.body).toEqual({
      statusCode: 400,
      message: '잘못된 입력: v',
      error: 'Bad Request',
    });
    expect(JSON.stringify(response.body)).not.toContain('ZZsecret');
    await get('/catalog?v=abc&v=def').expect(400);
  });
});
