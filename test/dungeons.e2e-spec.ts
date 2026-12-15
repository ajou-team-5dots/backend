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
import type {
  DungeonDeathsResponse,
  DungeonFlowResponse,
  DungeonMonstersResponse,
  DungeonPlayersResponse,
  DungeonTrendResponse,
} from '../src/types/screen-api.js';

import { FakeDailySource } from './fixtures/daily-raw.js';
import { TEST_API_KEY } from './test-env.js';

// No database: the fixture has 3 days (2026-11-01~03) and one forest stage 3 run on 11/01. The
// values themselves are compared with the reference implementation in
// src/dungeons/dungeon-calc.spec.ts; here: routing, input and the fixture's few rows.
const CARDS = ['trend', 'players', 'flow', 'deaths', 'monsters'];
const PERIOD = 'to=2026-11-03&days=7';

describe('GET /dungeons/{dungeonId}/… (e2e)', () => {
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
      CARDS.map((card) => get(`/dungeons/forest/${card}?${PERIOD}`).expect(503)),
    );
    responses.forEach((response) => {
      expect(response.headers['retry-after']).toBeDefined();
    });
    readVersion.mockRestore();
    await expect(store.refresh()).resolves.toBe(true);
  });

  it('키가 없으면 401', async () => {
    await Promise.all(
      CARDS.map((card) =>
        request(app.getHttpServer()).get(`/dungeons/forest/${card}?${PERIOD}`).expect(401),
      ),
    );
  });

  it('trend: 잘린 기간, 없는 날은 0, 7일보다 짧은 조회 기간은 가로축만 넓힌다', async () => {
    const body = (await get(`/dungeons/forest/trend?${PERIOD}`).expect(200))
      .body as DungeonTrendResponse;
    expect(body).toEqual({
      dataVersion: store.current().dataVersion,
      period: { from: '2026-11-01', to: '2026-11-03', days: 3 },
      days: ['2026-11-01', '2026-11-02', '2026-11-03'],
      viewFrom: '2026-11-01',
      enc: [10, 25, 0],
      runs: [4, 0, 0],
      death: [10, 8, null],
      deathN: [
        [1, 10],
        [2, 25],
        [0, 0],
      ],
      events: [],
      // A is cut at the first day: nothing before it, so no B.
      comparePeriod: null,
      compare: null,
    });

    const one = (await get('/dungeons/forest/trend?to=2026-11-03&days=1&stage=4').expect(200))
      .body as DungeonTrendResponse;
    expect(one.period).toEqual({ from: '2026-11-03', to: '2026-11-03', days: 1 });
    expect(one.viewFrom).toBe('2026-11-03');
    expect(one.days).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(one.enc).toEqual([0, 5, 0]);
  });

  it('trend는 scope를 받지 않는다(모르는 쿼리처럼 버린다)', async () => {
    const { body } = await get(`/dungeons/forest/trend?${PERIOD}`).expect(200);
    await get(`/dungeons/forest/trend?${PERIOD}&scope=all&x=1`).expect(200).expect(body);
  });

  it('players: 전체 단계(0)와 2~5단계 줄, n·low', async () => {
    const body = (await get(`/dungeons/forest/players?${PERIOD}&scope=all`).expect(200))
      .body as DungeonPlayersResponse;
    expect(body.scope).toBe('all');
    expect(body.period).toEqual({ from: '2026-11-01', to: '2026-11-03', days: 3 });
    expect(body.level.map(({ stage }) => stage)).toEqual([0, 2, 3, 4, 5]);
    expect(body.level[0]).toEqual({
      stage: 0,
      pct: [0, 25, 25, 25, 25],
      nPerDay: 1.3333,
      n: 4,
      low: true,
    });
    expect(body.level[1]).toEqual({ stage: 2, pct: null, nPerDay: 0, n: 0, low: true });
    expect(body.armor[2]).toMatchObject({ stage: 3, pct: [25, 50, 25], n: 4 });
  });

  it('flow: 런 유형 n은 짧은 런까지 더한 런 수, sankey는 고른 단계', async () => {
    const body = (await get(`/dungeons/forest/flow?${PERIOD}`).expect(200))
      .body as DungeonFlowResponse;
    expect(body.scope).toBe('period');
    expect(body.runType[0]).toEqual({
      stage: 0,
      pct: [33.3333, 33.3333, 33.3333],
      nPerDay: 1,
      shortPerDay: 0.3333,
      n: 4,
      low: true,
    });
    expect(body.sankey).toEqual({
      entry: 4,
      pre: [1, 1, 1],
      post: [1, 1, 0, 0],
      links: [
        [1, 0, 0, 0],
        [0, 1, 0, 0],
      ],
      perDay: { entry: 1.3333, pre: [0.3333, 0.3333, 0.3333], post: [0.3333, 0.3333, 0, 0] },
      foughtShare: 50,
    });
    const stage4 = (await get(`/dungeons/forest/flow?${PERIOD}&stage=4`).expect(200))
      .body as DungeonFlowResponse;
    expect(stage4.sankey).toMatchObject({ entry: 0, pre: [0, 0, 0], foughtShare: null });
  });

  it('deaths: 지도 단계는 stage → mapStage → 이동 기록이 가장 많은 단계(동점이면 낮은 단계)', async () => {
    const auto = (await get(`/dungeons/forest/deaths?${PERIOD}`).expect(200))
      .body as DungeonDeathsResponse;
    expect(auto.deathRuns[0]).toEqual({ stage: 0, rate: 25, died: 1, n: 4 });
    // The fixture has no movement layer at all: every stage ties at 0.
    expect(auto.map.stage).toBe(2);
    expect(auto.map.totals).toEqual([0, 0, 0]);
    expect(auto.map.layers.map((l) => l.length)).toEqual([60, 60, 60]);

    const picked = (await get(`/dungeons/forest/deaths?${PERIOD}&mapStage=3`).expect(200))
      .body as DungeonDeathsResponse;
    expect(picked.map.stage).toBe(3);
    expect(picked.map.layers[2]?.[13]).toBe(2);
    expect(picked.map.totals).toEqual([0, 0, 2]);
    expect(picked.map.outer).toEqual([0, 0, 0]);

    const staged = (await get(`/dungeons/forest/deaths?${PERIOD}&stage=4&mapStage=3`).expect(200))
      .body as DungeonDeathsResponse;
    expect(staged.map.stage).toBe(4);
  });

  it('monsters: 이름·역할·등급을 붙이고, 그 단계에 없으면 빈 표', async () => {
    const body = (await get(`/dungeons/forest/monsters?${PERIOD}`).expect(200))
      .body as DungeonMonstersResponse;
    expect(body.rows).toEqual([
      {
        monster: 'small_zombie',
        name: '작은 좀비',
        role: 'mob',
        grade: 'weak',
        encPerDay: 10,
        death100: 6.6667,
        ttk: 2,
        hp: 143.75,
        level: 55,
        low: false,
      },
    ]);
    const empty = (await get(`/dungeons/forest/monsters?${PERIOD}&stage=4`).expect(200))
      .body as DungeonMonstersResponse;
    expect(empty.rows).toEqual([]);
  });

  it('비교 기간 B: 기본은 바로 앞 같은 일수, 직접 고를 수 있고, 없으면 null', async () => {
    // A = 11/03, default B = 11/02.
    const trend = (await get('/dungeons/forest/trend?to=2026-11-03&days=1').expect(200))
      .body as DungeonTrendResponse;
    expect(trend.comparePeriod).toEqual({ from: '2026-11-02', to: '2026-11-02', days: 1 });
    // B's own day only (Day 1), not extended to the 3-day axis.
    expect(trend.compare).toEqual({
      days: ['2026-11-02'],
      enc: [25],
      runs: [0],
      death: [8],
      deathN: [[2, 25]],
      events: [],
    });

    // A = 11/03, B = 11/01 (the forest stage 3 run).
    const chosen = 'to=2026-11-03&days=1&compareTo=2026-11-01&compareDays=1';
    const players = (await get(`/dungeons/forest/players?${chosen}`).expect(200))
      .body as DungeonPlayersResponse;
    expect(players.comparePeriod).toEqual({ from: '2026-11-01', to: '2026-11-01', days: 1 });
    expect(players.compare?.level.find((r) => r.stage === 3)?.n).toBeGreaterThan(0);
    expect(players.level.find((r) => r.stage === 3)?.n).toBe(0);

    const flow = (await get(`/dungeons/forest/flow?${chosen}`).expect(200))
      .body as DungeonFlowResponse;
    expect(flow.compare?.runType.find((r) => r.stage === 0)?.n).toBeGreaterThan(0);

    const deaths = (await get(`/dungeons/forest/deaths?${chosen}`).expect(200))
      .body as DungeonDeathsResponse;
    // B's map shows A's stage even when B alone would pick another.
    expect(deaths.compare?.map.stage).toBe(deaths.map.stage);

    const monsters = (await get(`/dungeons/forest/monsters?${chosen}`).expect(200))
      .body as DungeonMonstersResponse;
    expect(monsters.compare?.rows.map((r) => r.monster)).toEqual(
      monsters.rows.map((r) => r.monster),
    );

    // scope=all is not compared.
    const all = (await get(`/dungeons/forest/players?${chosen}&scope=all`).expect(200))
      .body as DungeonPlayersResponse;
    expect([all.comparePeriod, all.compare]).toEqual([null, null]);
  });

  it('규칙을 어긴 B는 다섯 카드 모두 400', async () => {
    // One request at a time: many parallel requests overflow the test server's listeners.
    await CARDS.flatMap((card) => [
      () =>
        expectBadInput(
          `/dungeons/forest/${card}?to=2026-11-03&days=1&compareTo=2026-11-01&compareDays=2`,
          'compareTo, compareDays',
        ),
      () =>
        expectBadInput(
          `/dungeons/forest/${card}?to=2026-11-01&days=1&compareTo=2026-11-02&compareDays=1`,
          'compareTo, compareDays',
        ),
      () =>
        expectBadInput(
          `/dungeons/forest/${card}?to=2026-11-03&days=1&compareTo=2026-11-01`,
          'compareTo, compareDays',
        ),
      () =>
        expectBadInput(
          `/dungeons/forest/${card}?to=2026-11-03&days=1&compareTo=2026-10-31&compareDays=1`,
          'compareTo',
          '2026-10-31',
        ),
    ]).reduce(async (prev, check) => {
      await prev;
      await check();
    }, Promise.resolve());
  });

  it('없는 던전은 404, 형식이 틀린 dungeonId는 400', async () => {
    const { body } = await get(`/dungeons/castle/trend?${PERIOD}`).expect(404);
    expect(body).toEqual({ statusCode: 404, message: '없는 던전: dungeonId', error: 'Not Found' });
    expect(JSON.stringify(body)).not.toContain('castle');
    await Promise.all(CARDS.map((card) => get(`/dungeons/castle/${card}?${PERIOD}`).expect(404)));
    await expectBadInput(`/dungeons/FOREST/players?${PERIOD}`, 'dungeonId', 'FOREST');
  });

  it('Object.prototype 이름(__proto__·constructor)도 없는 던전이라 404', async () => {
    await Promise.all(
      ['__proto__', 'constructor'].map(async (id) => {
        const { body } = await get(`/dungeons/${id}/trend?${PERIOD}`).expect(404);
        expect(body).toEqual({
          statusCode: 404,
          message: '없는 던전: dungeonId',
          error: 'Not Found',
        });
      }),
    );
  });

  it('형식이 틀린 입력은 400이고, 메시지에 받은 값이 없다', async () => {
    await expectBadInput('/dungeons/forest/flow?days=7', 'to');
    await expectBadInput('/dungeons/forest/flow?to=2026-11-03', 'days');
    await Promise.all(
      ['1', '6', '0', '03', '2.0', 'all'].map((stage) =>
        expectBadInput(`/dungeons/forest/flow?${PERIOD}&stage=${stage}`, 'stage'),
      ),
    );
    await expectBadInput(`/dungeons/forest/trend?${PERIOD}&stage=1`, 'stage');
    await expectBadInput(`/dungeons/forest/deaths?${PERIOD}&mapStage=9`, 'mapStage');
    await expectBadInput(
      `/dungeons/forest/players?${PERIOD}&scope=everything`,
      'scope',
      'everything',
    );
    await expectBadInput(`/dungeons/forest/monsters?${PERIOD}&stage=2&stage=3`, 'stage');
  });

  it('데이터에 없는 날짜는 scope=all이어도 400', async () => {
    await expectBadInput(
      '/dungeons/forest/players?to=2026-12-25&days=7&scope=all',
      'to',
      '2026-12-25',
    );
    await expectBadInput('/dungeons/forest/trend?to=2026-10-31&days=7', 'to', '2026-10-31');
  });
});
