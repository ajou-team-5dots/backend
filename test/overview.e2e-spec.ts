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
import type { DifficultyResponse, OverviewResponse } from '../src/types/screen-api.js';

import { FakeDailySource } from './fixtures/daily-raw.js';
import { TEST_API_KEY } from './test-env.js';

// No database: the fixture has 3 days (2026-11-01~03). The values themselves are compared with
// the reference implementation in src/overview/overview-calc.spec.ts; here: routing and input.
describe('GET /overview, /overview/difficulty (e2e)', () => {
  let app: NestExpressApplication;
  let store: DailyStore;
  const source = new FakeDailySource();
  const readVersion = vi.spyOn(source, 'readVersion');

  const get = (path: string): request.Test =>
    request(app.getHttpServer()).get(path).set(API_KEY_HEADER, TEST_API_KEY);

  /** A 400 that names `fields` only and does not repeat `sent` (the value that was wrong). */
  const expectBadInput = async (path: string, fields: string, sent = ''): Promise<void> => {
    const { body } = await get(path).expect(400);
    expect(body).toEqual({
      statusCode: 400,
      message: `잘못된 입력: ${fields}`,
      error: 'Bad Request',
    });
    if (sent !== '') {
      expect(JSON.stringify(body)).not.toContain(sent);
    }
  };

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

  it('읽기 전에는 503과 Retry-After', async () => {
    const responses = await Promise.all(
      ['/overview', '/overview/difficulty'].map((path) =>
        get(`${path}?to=2026-11-03&days=7`).expect(503),
      ),
    );
    responses.forEach((response) => {
      expect(response.headers['retry-after']).toBeDefined();
    });
    readVersion.mockRestore();
    await expect(store.refresh()).resolves.toBe(true);
  });

  it('키가 없으면 401', async () => {
    await request(app.getHttpServer()).get('/overview?to=2026-11-03&days=7').expect(401);
    await request(app.getHttpServer()).get('/overview/difficulty?to=2026-11-03&days=7').expect(401);
  });

  it('GET /overview: 잘린 기간과 날마다 값(없는 날은 0)', async () => {
    const body = (await get('/overview?to=2026-11-03&days=7').expect(200)).body as OverviewResponse;
    expect(body.dataVersion).toBe(store.current().dataVersion);
    expect(body.period).toEqual({ from: '2026-11-01', to: '2026-11-03', days: 3 });
    expect(body.trend.days).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(Object.keys(body.trend.kinds)).toEqual(['forest', 'mountain', 'mine', 'nether']);
    expect(body.trend.kinds.forest).toEqual({
      enc: [10, 25, 0],
      runs: [4, 0, 0],
      death: [10, 8, null],
      deathN: [
        [1, 10],
        [2, 25],
        [0, 0],
      ],
    });
    expect(body.trend.events).toEqual([]);
    expect(body.progress.kill).toEqual([
      [0, 0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0, 0],
      [1, 0, 0, 2, 0, 0],
    ]);
    expect(body.play.kinds.forest).toEqual({
      pct: [33.3333, 33.3333, 33.3333],
      n: [1, 1, 1, 1],
      classifiedPerDay: 1,
      shortPerDay: 0.3333,
    });
    expect(body.play.kinds.nether).toEqual({
      pct: null,
      n: [0, 0, 0, 0],
      classifiedPerDay: 0,
      shortPerDay: 0,
    });
  });

  it('GET /overview/difficulty: 앞에 날짜가 없으면 compare null, cmp·diff null, low', async () => {
    const body = (await get('/overview/difficulty?to=2026-11-03&days=3').expect(200))
      .body as DifficultyResponse;
    expect(body.compare).toBeNull();
    expect(body.rows.map(({ scope }) => scope)).toEqual([
      'all',
      'forest',
      'mountain',
      'mine',
      'nether',
    ]);
    expect(body.rows[0]?.cells.death).toEqual({
      view: 10,
      cmp: null,
      nView: 10,
      nCmp: 0,
      diff: null,
      low: true,
    });
  });

  it('GET /overview/difficulty: 비교 기간을 직접 고른다, diff는 A − B', async () => {
    const body = (
      await get(
        '/overview/difficulty?to=2026-11-03&days=1&compareTo=2026-11-01&compareDays=1',
      ).expect(200)
    ).body as DifficultyResponse;
    expect(body.period).toEqual({ from: '2026-11-03', to: '2026-11-03', days: 1 });
    expect(body.compare).toEqual({ from: '2026-11-01', to: '2026-11-01', days: 1 });
    expect(body.comparePeriod).toEqual(body.compare);
    // The fixture's daily_diff has one row, on 11/01: all of it is in the compare period.
    expect(body.rows[0]?.cells.kill).toMatchObject({ view: null, cmp: 80, nCmp: 10, diff: null });

    // A = 11/02 (no row) against B = 11/01: only B has values, so there is no difference.
    const swapped = (
      await get('/overview/difficulty?to=2026-11-02&days=1&compareTo=2026-11-01&compareDays=1')
    ).body as DifficultyResponse;
    expect(swapped.rows[0]?.cells.death).toMatchObject({ view: null, cmp: 10, diff: null });
  });

  it('GET /overview/difficulty: 기본 B는 바로 앞 같은 일수, 잘리면 null', async () => {
    const one = (await get('/overview/difficulty?to=2026-11-02&days=1').expect(200))
      .body as DifficultyResponse;
    expect(one.compare).toEqual({ from: '2026-11-01', to: '2026-11-01', days: 1 });
    // A = 11/02~03 (2 days): B would be 11/01 alone (cut), so it is empty.
    const cut = (await get('/overview/difficulty?to=2026-11-03&days=2').expect(200))
      .body as DifficultyResponse;
    expect(cut.compare).toBeNull();
  });

  it('GET /overview/difficulty: 규칙을 어긴 B는 400(두 필드 이름만)', async () => {
    await Promise.all(
      [
        'to=2026-11-03&days=1&compareTo=2026-11-01&compareDays=2', // not as long as A
        'to=2026-11-03&days=2&compareTo=2026-11-02&compareDays=2', // overlaps A, cut
        'to=2026-11-03&days=1&compareTo=2026-11-03&compareDays=1', // A itself
        'to=2026-11-01&days=1&compareTo=2026-11-03&compareDays=1', // after A
      ].map((query) => expectBadInput(`/overview/difficulty?${query}`, 'compareTo, compareDays')),
    );
  });

  it('모르는 쿼리와 v는 응답을 바꾸지 않는다', async () => {
    const { body } = await get('/overview?to=2026-11-03&days=7').expect(200);
    await get(`/overview?to=2026-11-03&days=7&v=${store.current().dataVersion}&scope=all&x=1`)
      .expect(200)
      .expect(body);
  });

  it('형식이 틀린 입력은 400이고, 메시지에 받은 값이 없다', async () => {
    await expectBadInput('/overview?days=7', 'to');
    await expectBadInput('/overview?to=2026-11-03', 'days');
    await expectBadInput('/overview?to=11%2F03&days=7', 'to', '11/03');
    await Promise.all(
      ['0', '401', '0x10', '1e2', '%207', '-1', '1.5', '1234'].map((days) =>
        expectBadInput(`/overview?to=2026-11-03&days=${days}`, 'days'),
      ),
    );
    await expectBadInput('/overview?to=2026-11-03&days=7&v=ZZsecretZZ00', 'v', 'ZZsecret');
    await expectBadInput(
      '/overview/difficulty?to=2026-11-03&days=7&compareTo=2026-11-01',
      'compareTo, compareDays',
    );
    await expectBadInput(
      '/overview/difficulty?to=2026-11-03&days=7&compareDays=3',
      'compareTo, compareDays',
    );
    // compareDays has the same format rule as days (both fields present, the count malformed).
    await Promise.all(
      ['0', '401', '0x10', '1e2', '%207', '-1', '1.5', '1234'].map((compareDays) =>
        expectBadInput(
          `/overview/difficulty?to=2026-11-03&days=7&compareTo=2026-11-01&compareDays=${compareDays}`,
          'compareDays',
        ),
      ),
    );
  });

  it('데이터에 없는 날짜는 400', async () => {
    await expectBadInput('/overview?to=2026-12-25&days=7', 'to', '2026-12-25');
    await expectBadInput('/overview/difficulty?to=2026-10-31&days=7', 'to', '2026-10-31');
    await expectBadInput(
      '/overview/difficulty?to=2026-11-03&days=7&compareTo=2026-10-01&compareDays=3',
      'compareTo',
      '2026-10-01',
    );
  });
});
