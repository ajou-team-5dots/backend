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
  MonsterAbilitiesResponse,
  MonsterComparisonResponse,
  MonsterInfoResponse,
  MonsterOutcomesResponse,
  MonsterReadinessResponse,
} from '../src/types/screen-api.js';

import { FakeDailySource } from './fixtures/daily-raw.js';
import { TEST_API_KEY } from './test-env.js';

// No database: the fixture has 3 days (2026-11-01~03) and one monster with rows, small_zombie at
// forest stage 3 (30 encounters on 11/01, readiness rows on 11/01~02, one ability). The values
// themselves are compared with the reference implementation in src/monsters/monster-calc.spec.ts;
// here: routing, input and the fixture's few rows.
const CARDS = ['outcomes', 'comparison', 'readiness', 'abilities'];
const PERIOD = 'to=2026-11-03&days=7';
const PATHS = [
  '/monsters/small_zombie',
  ...CARDS.map((c) => `/monsters/small_zombie/${c}?${PERIOD}`),
];

describe('GET /monsters/{monsterId}[/…] (e2e)', () => {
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
    const responses = await Promise.all(PATHS.map((path) => get(path).expect(503)));
    responses.forEach((response) => {
      expect(response.headers['retry-after']).toBeDefined();
    });
    readVersion.mockRestore();
    await expect(store.refresh()).resolves.toBe(true);
  });

  it('키가 없으면 401', async () => {
    await Promise.all(PATHS.map((path) => request(app.getHttpServer()).get(path).expect(401)));
  });

  it('기본 정보: 이름·역할·등급, 백과(없는 값은 null), NULL 드롭 제외, 20회 이상 장소', async () => {
    const body = (await get('/monsters/small_zombie').expect(200)).body as MonsterInfoResponse;
    expect(body).toEqual({
      dataVersion: store.current().dataVersion,
      id: 'small_zombie',
      name: '작은 좀비',
      role: 'mob',
      grade: 'weak',
      codex: {
        maxHp: 20,
        attackDamage: 3.5,
        attackInterval: null,
        attackRange: null,
        detectionRange: null,
        pursuitRange: null,
        movementSpeed: null,
      },
      drops: [{ name: '뼈', rarity: 'common', p: 0.5, q: 1.2 }],
      places: [{ area: 'forest', stage: 3, enc: 30 }],
    });
    // In the meta only (never fought): a 200 with no places, codex or drops.
    const mystery = (await get('/monsters/mystery').expect(200)).body as MonsterInfoResponse;
    expect(mystery).toMatchObject({
      name: 'mystery',
      role: null,
      grade: null,
      drops: [],
      places: [],
    });
    expect(Object.values(mystery.codex)).toEqual(Array.from({ length: 7 }, () => null));
  });

  it('outcomes: summary·daily는 조회 기간(잘린 기간), duration·unkilledEnd는 scope', async () => {
    const body = (await get(`/monsters/small_zombie/outcomes?${PERIOD}`).expect(200))
      .body as MonsterOutcomesResponse;
    expect(body).toEqual({
      dataVersion: store.current().dataVersion,
      period: { from: '2026-11-01', to: '2026-11-03', days: 3 },
      scope: 'period',
      summary: {
        encPerDay: 10,
        enc: 30,
        deaths: 2,
        kills: 25,
        death100: 6.6667,
        killRate: 83.3333,
      },
      daily: {
        days: ['2026-11-01', '2026-11-02', '2026-11-03'],
        viewFrom: '2026-11-01',
        day: [
          { enc: 30, deaths: 2, kills: 25, death: 6.6667 },
          { enc: 0, deaths: 0, kills: 0, death: null },
          { enc: 0, deaths: 0, kills: 0, death: null },
        ],
        events: [],
      },
      duration: {
        killed: { n: 25, share: 83.3333, median: 2, pct: [0, 0, 20, 40, 40, 0, 0, 0, 0] },
        unkilled: { n: 5, share: 16.6667, median: 4, pct: [0, 0, 0, 0, 100, 0, 0, 0, 0] },
      },
      unkilledEnd: { n: [2, 1, 1, 0, 1, 0], pct: [40, 20, 20, 0, 20, 0] },
      // A is cut at the first day: nothing before it, so no B.
      comparePeriod: null,
      compare: null,
    });

    // A day without encounters as the view: the summary is that day, scope=all covers the rest.
    const all = (
      await get('/monsters/small_zombie/outcomes?to=2026-11-03&days=1&scope=all').expect(200)
    ).body as MonsterOutcomesResponse;
    expect(all.period).toEqual({ from: '2026-11-03', to: '2026-11-03', days: 1 });
    expect(all.scope).toBe('all');
    expect(all.summary).toMatchObject({ enc: 0, encPerDay: 0, death100: null });
    expect(all.daily.viewFrom).toBe('2026-11-03');
    expect(all.daily.days).toHaveLength(3);
    expect(all.duration.killed.n).toBe(25);
  });

  it('나온 적 없는 장소는 404가 아니라 값이 0', async () => {
    const body = (
      await get(`/monsters/small_zombie/outcomes?${PERIOD}&area=forest&stage=4`).expect(200)
    ).body as MonsterOutcomesResponse;
    expect(body.summary).toEqual({
      encPerDay: 0,
      enc: 0,
      deaths: 0,
      kills: 0,
      death100: null,
      killRate: null,
    });
    expect(body.duration.killed).toEqual({ n: 0, share: null, median: null, pct: null });
    expect(body.unkilledEnd).toEqual({ n: [0, 0, 0, 0, 0, 0], pct: null });
    const field = (
      await get(`/monsters/small_zombie/abilities?${PERIOD}&area=field&stage=0`).expect(200)
    ).body as MonsterAbilitiesResponse;
    expect(field.rows).toEqual([]);
  });

  it('comparison: 전체면 교전이 가장 많은 장소, peers=grade는 그 장소를 비교 장소로', async () => {
    const body = (await get(`/monsters/small_zombie/comparison?${PERIOD}`).expect(200))
      .body as MonsterComparisonResponse;
    expect(body).toEqual({
      dataVersion: store.current().dataVersion,
      period: { from: '2026-11-01', to: '2026-11-03', days: 3 },
      scope: 'period',
      peers: 'grade',
      compareArea: 'forest',
      compareStage: 3,
      meArea: 'forest',
      meStage: 3,
      units: 0,
      me: { enc: 30, encPerDay: 10, death100: 6.6667, killRate: 83.3333, ttk: 2, level: 55 },
      metrics: { encPerDay: null, death100: null, killRate: null, ttk: null, level: null },
    });
    // peers=grade ignores the compare place; peers=area uses it.
    const cmp = 'compareArea=mine&compareStage=4';
    await get(`/monsters/small_zombie/comparison?${PERIOD}&${cmp}`).expect(200).expect(body);
    const area = (
      await get(`/monsters/small_zombie/comparison?${PERIOD}&peers=area&${cmp}`).expect(200)
    ).body as MonsterComparisonResponse;
    expect(area).toMatchObject({ peers: 'area', compareArea: 'mine', compareStage: 4 });
    // Without a compare place, peers=area compares at this monster's own place.
    const own = (await get(`/monsters/small_zombie/comparison?${PERIOD}&peers=area`).expect(200))
      .body as MonsterComparisonResponse;
    expect(own).toMatchObject({ compareArea: 'forest', compareStage: 3 });
    // At the field (never a comparison unit) the place is the one asked for.
    const field = (
      await get(`/monsters/small_zombie/comparison?${PERIOD}&area=field&stage=0`).expect(200)
    ).body as MonsterComparisonResponse;
    expect(field).toMatchObject({ meArea: 'field', meStage: 0, compareArea: 'field' });
    expect(field.me.enc).toBe(0);
  });

  it('readiness: by의 칸을 모두 주고, 5명 미만이면 players null·low', async () => {
    const body = (await get(`/monsters/small_zombie/readiness?${PERIOD}`).expect(200))
      .body as MonsterReadinessResponse;
    expect(body.by).toBe('weapon');
    expect(body.bands.map(({ band }) => band)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    // Two days of band 2 with three different players (the same one on both days).
    expect(body.bands[2]).toEqual({
      band: 2,
      enc: 15,
      encPerDay: 5,
      players: null,
      death100: 6.6667,
      killRate: 86.6667,
      dur: 2,
      low: true,
    });
    expect(body.bands[0]).toEqual({
      band: 0,
      enc: 0,
      encPerDay: 0,
      players: null,
      death100: null,
      killRate: null,
      dur: null,
      low: true,
    });
    expect(body.overall).toEqual({ encPerDay: 10, death100: 6.6667, killRate: 83.3333, dur: 2 });

    const level = (await get(`/monsters/small_zombie/readiness?${PERIOD}&by=level`).expect(200))
      .body as MonsterReadinessResponse;
    expect(level.bands).toHaveLength(5);
    expect(level.bands.every(({ enc }) => enc === 0)).toBe(true);
    const armor = (await get(`/monsters/small_zombie/readiness?${PERIOD}&by=armor`).expect(200))
      .body as MonsterReadinessResponse;
    expect(armor.bands).toHaveLength(6);
  });

  it('abilities: 기술 이름·비중·명중, 같은 등급 비교 대상이 없으면 bench는 비어 있다', async () => {
    const body = (await get(`/monsters/small_zombie/abilities?${PERIOD}`).expect(200))
      .body as MonsterAbilitiesResponse;
    expect(body.rows).toEqual([
      {
        ability: 'bite',
        name: '근접',
        kind: '근접',
        use: 6,
        useShare: 100,
        dmgShare: 100,
        hitRate: 66.6667,
        pct: 10.3,
        pct1: 8.05,
        hit: 5,
        multiShare: 20,
        evPerHit: 1.2,
        bench: { n: 0, same: false, hitRate: null, pct: null },
      },
    ]);
  });

  it('없는 몬스터는 다섯 경로 모두 404, 형식이 틀린 monsterId는 400', async () => {
    const { body } = await get('/monsters/dragon').expect(404);
    expect(body).toEqual({
      statusCode: 404,
      message: '없는 몬스터: monsterId',
      error: 'Not Found',
    });
    expect(JSON.stringify(body)).not.toContain('dragon');
    await Promise.all(CARDS.map((card) => get(`/monsters/dragon/${card}?${PERIOD}`).expect(404)));
    // In the meta only: every card is a 200.
    await Promise.all(CARDS.map((card) => get(`/monsters/mystery/${card}?${PERIOD}`).expect(200)));
    await expectBadInput('/monsters/Small_Zombie', 'monsterId', 'Small_Zombie');
    await expectBadInput(`/monsters/small-zombie/outcomes?${PERIOD}`, 'monsterId', 'small-zombie');
  });

  it('Object.prototype 이름(__proto__·constructor)도 없는 몬스터라 404', async () => {
    await Promise.all(
      ['__proto__', 'constructor'].flatMap((id) => [
        get(`/monsters/${id}`).expect(404),
        get(`/monsters/${id}/outcomes?${PERIOD}`).expect(404),
      ]),
    );
    const { body } = await get('/monsters/__proto__').expect(404);
    expect(body).toEqual({
      statusCode: 404,
      message: '없는 몬스터: monsterId',
      error: 'Not Found',
    });
  });

  it('장소 쿼리: area·stage는 함께, 단계는 장소에 맞게', async () => {
    const base = `/monsters/small_zombie/outcomes?${PERIOD}`;
    await expectBadInput(`${base}&area=forest`, 'area, stage');
    await expectBadInput(`${base}&stage=3`, 'area, stage');
    await expectBadInput(`${base}&area=field&stage=3`, 'stage');
    await expectBadInput(`${base}&area=unknown&stage=0`, 'stage');
    await expectBadInput(`${base}&area=forest&stage=1`, 'stage');
    await expectBadInput(`${base}&area=castle&stage=3`, 'area', 'castle');
    // Object.prototype names are not areas either: only `area` is named, never a 500.
    await expectBadInput(`${base}&area=constructor&stage=1`, 'area', 'constructor');
    await expectBadInput(`${base}&area=__proto__&stage=1`, 'area', '__proto__');
    await expectBadInput(`${base}&area=forest&stage=03`, 'stage');
    await expectBadInput(`${base}&area=forest&area=mine&stage=3`, 'area');
    await get(`${base}&area=unknown&stage=1`).expect(200);
    await get(`${base}&area=nether&stage=5`).expect(200);
  });

  it('카드 쿼리: scope·peers·by·비교 장소의 정해진 값만', async () => {
    const at = (card: string, extra: string): string =>
      `/monsters/small_zombie/${card}?${PERIOD}&${extra}`;
    await expectBadInput(at('abilities', 'scope=everything'), 'scope', 'everything');
    await expectBadInput(at('comparison', 'peers=everyone'), 'peers', 'everyone');
    await expectBadInput(at('readiness', 'by=helmet'), 'by', 'helmet');
    await expectBadInput(
      at('comparison', 'peers=area&compareArea=mine'),
      'compareArea, compareStage',
    );
    await expectBadInput(
      at('comparison', 'peers=area&compareStage=3'),
      'compareArea, compareStage',
    );
    await expectBadInput(
      at('comparison', 'compareArea=field&compareStage=0'),
      'compareArea, compareStage',
    );
    await expectBadInput(at('comparison', 'compareArea=mine&compareStage=1'), 'compareStage');
    await expectBadInput('/monsters/small_zombie?v=XYZ', 'v', 'XYZ');
    await expectBadInput('/monsters/small_zombie/outcomes?days=7', 'to');
    await expectBadInput('/monsters/small_zombie/outcomes?to=2026-11-03&days=0x7', 'days');
    // Unknown queries are dropped.
    const { body } = await get(`/monsters/small_zombie/readiness?${PERIOD}`).expect(200);
    await get(`/monsters/small_zombie/readiness?${PERIOD}&x=1&peers=area`).expect(200).expect(body);
  });

  it('비교 기간 B: outcomes·readiness·abilities에 B 값, KPI와 참조선은 A만', async () => {
    // A = 11/03 (no encounters), B = 11/01 (all of them).
    const chosen = 'to=2026-11-03&days=1&compareTo=2026-11-01&compareDays=1';
    const outcomes = (await get(`/monsters/small_zombie/outcomes?${chosen}`).expect(200))
      .body as MonsterOutcomesResponse;
    expect(outcomes.summary.enc).toBe(0);
    expect(outcomes.comparePeriod).toEqual({ from: '2026-11-01', to: '2026-11-01', days: 1 });
    expect(outcomes.compare).toEqual({
      daily: {
        days: ['2026-11-01'],
        viewFrom: '2026-11-01',
        day: [{ enc: 30, deaths: 2, kills: 25, death: 6.6667 }],
        events: [],
      },
      duration: {
        killed: { n: 25, share: 83.3333, median: 2, pct: [0, 0, 20, 40, 40, 0, 0, 0, 0] },
        unkilled: { n: 5, share: 16.6667, median: 4, pct: [0, 0, 0, 0, 100, 0, 0, 0, 0] },
      },
      unkilledEnd: { n: [2, 1, 1, 0, 1, 0], pct: [40, 20, 20, 0, 20, 0] },
    });

    const readiness = (await get(`/monsters/small_zombie/readiness?${chosen}`).expect(200))
      .body as MonsterReadinessResponse;
    expect(Object.keys(readiness.compare ?? {})).toEqual(['bands']);
    expect(readiness.compare?.bands).toHaveLength(readiness.bands.length);
    expect(readiness.overall.encPerDay).toBe(0);

    // The abilities of A = 11/01 against B = nothing before: B is empty.
    const abilities = (
      await get('/monsters/small_zombie/abilities?to=2026-11-01&days=1').expect(200)
    ).body as MonsterAbilitiesResponse;
    expect([abilities.comparePeriod, abilities.compare]).toEqual([null, null]);
    // A = 11/02 (no attacks) against B = 11/01: B's rows follow A's, so there are none. The
    // fixture's attacks are all on 11/01; matching B rows to A rows is checked with the reference
    // data in src/monsters/monster-calc.spec.ts.
    const later = (await get('/monsters/small_zombie/abilities?to=2026-11-02&days=1').expect(200))
      .body as MonsterAbilitiesResponse;
    expect(later.rows).toEqual([]);
    expect(later.comparePeriod).toEqual({ from: '2026-11-01', to: '2026-11-01', days: 1 });
    expect(later.compare).toEqual({ rows: [] });

    // comparison takes no B: the keys are dropped like any unknown query.
    const { body } = await get(`/monsters/small_zombie/comparison?${PERIOD}`).expect(200);
    await get(`/monsters/small_zombie/comparison?${PERIOD}&compareTo=2026-11-01&compareDays=9`)
      .expect(200)
      .expect(body);
  });

  it('규칙을 어긴 B는 세 카드 모두 400', async () => {
    // One request at a time: many parallel requests overflow the test server's listeners.
    await ['outcomes', 'readiness', 'abilities']
      .flatMap((card) => [
        () =>
          expectBadInput(
            `/monsters/small_zombie/${card}?to=2026-11-03&days=1&compareTo=2026-11-01&compareDays=2`,
            'compareTo, compareDays',
          ),
        () =>
          expectBadInput(
            `/monsters/small_zombie/${card}?to=2026-11-02&days=1&compareTo=2026-11-02&compareDays=1`,
            'compareTo, compareDays',
          ),
        () =>
          expectBadInput(
            `/monsters/small_zombie/${card}?to=2026-11-03&days=1&compareDays=1`,
            'compareTo, compareDays',
          ),
        () =>
          expectBadInput(
            `/monsters/small_zombie/${card}?to=2026-11-03&days=1&compareTo=2026-10-31&compareDays=1`,
            'compareTo',
            '2026-10-31',
          ),
      ])
      .reduce(async (prev, check) => {
        await prev;
        await check();
      }, Promise.resolve());
  });

  it('데이터에 없는 날짜는 scope=all이어도 400', async () => {
    await expectBadInput(
      '/monsters/small_zombie/readiness?to=2026-12-25&days=7&scope=all',
      'to',
      '2026-12-25',
    );
    await expectBadInput(
      '/monsters/small_zombie/outcomes?to=2026-10-31&days=7',
      'to',
      '2026-10-31',
    );
  });
});
