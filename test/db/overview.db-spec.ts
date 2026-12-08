import { ConsoleLogger, type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import type { Env } from '../../src/config/env.schema.js';
import { DailyStore } from '../../src/daily/daily-store.service.js';
import { API_KEY_HEADER } from '../../src/security/api-key.guard.js';
import type { DifficultyResponse, OverviewResponse } from '../../src/types/screen-api.js';

// Needs a real ClickHouse (CLICKHOUSE_* in .env). One read of the daily tables, then the main
// screen's two routes for the last 7 days (the default screen).
describe('GET /overview, /overview/difficulty (실제 DB)', () => {
  let app: INestApplication;
  let store: DailyStore;
  let key: string | undefined;

  const get = async <T>(path: string): Promise<{ body: T; ms: number }> => {
    const started = performance.now();
    const call = request(app.getHttpServer()).get(path);
    const { body } = (await (key ? call.set(API_KEY_HEADER, key) : call).expect(200)) as {
      body: T;
    };
    return { body, ms: Math.round(performance.now() - started) };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .setLogger(new ConsoleLogger())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    store = app.get(DailyStore);
    await store.refresh();
    // The .env key, if any (with API_KEYS empty the guard is off).
    [key] = app.get<ConfigService<Env, true>>(ConfigService).get('API_KEYS', { infer: true });
  });

  afterAll(async () => {
    await app.close();
  });

  it('마지막 날 기준 7일로 두 경로가 200이고 값이 서로 맞는다', async () => {
    const { days } = store.current().meta;
    const to = days[days.length - 1] ?? '';
    const overview = await get<OverviewResponse>(`/overview?to=${to}&days=7`);
    const difficulty = await get<DifficultyResponse>(`/overview/difficulty?to=${to}&days=7`);

    expect(overview.body.period).toMatchObject({ to, days: 7 });
    expect(overview.body.trend.days).toHaveLength(7);
    expect(difficulty.body.compare).toMatchObject({ to: days[days.length - 8], days: 7 });

    // The trend's encounters over the 7 days are the dungeons' part of the difficulty card's
    // encounters for 'all' (which also has stage 1 runs of unknown kind).
    const trendEnc = Object.values(overview.body.trend.kinds)
      .flatMap(({ enc }) => enc)
      .reduce((a, b) => a + b, 0);
    const all = difficulty.body.rows.find(({ scope }) => scope === 'all');
    expect(trendEnc).toBeGreaterThan(0);
    expect(trendEnc).toBeLessThanOrEqual(all?.cells.death.nView ?? 0);

    new Logger('overview.db-spec').log(
      [
        `기간 ${overview.body.period.from}~${overview.body.period.to}`,
        `/overview ${overview.ms}ms ${JSON.stringify(overview.body).length}B`,
        `/overview/difficulty ${difficulty.ms}ms ${JSON.stringify(difficulty.body).length}B`,
        `던전 교전 ${trendEnc} / 전체 ${all?.cells.death.nView ?? 0}`,
      ].join(' · '),
    );
  });
});
