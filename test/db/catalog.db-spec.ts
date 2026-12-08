import { ConsoleLogger, type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { MIN_PLACE_ENC } from '../../src/common/criteria.js';
import type { Env } from '../../src/config/env.schema.js';
import { DailyStore } from '../../src/daily/daily-store.service.js';
import { placeToArea } from '../../src/daily/places.js';
import { API_KEY_HEADER } from '../../src/security/api-key.guard.js';
import type { CatalogResponse } from '../../src/types/screen-api.js';

// Needs a real ClickHouse (CLICKHOUSE_* in .env). One read of the daily tables, then /catalog.
describe('GET /catalog (실제 DB)', () => {
  let app: INestApplication;
  let store: DailyStore;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .setLogger(new ConsoleLogger())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    store = app.get(DailyStore);
    await store.refresh();
  });

  afterAll(async () => {
    await app.close();
  });

  it('목록을 만들고, 20회 이상 장소는 모두 API 장소 모양으로 바뀐다', async () => {
    const snapshot = store.current();
    const call = request(app.getHttpServer()).get('/catalog');
    // The .env key, if any (with API_KEYS empty the guard is off).
    const [key] = app.get<ConfigService<Env, true>>(ConfigService).get('API_KEYS', { infer: true });
    const { body } = (await (key ? call.set(API_KEY_HEADER, key) : call).expect(200)) as {
      body: CatalogResponse;
    };

    expect(body.dataVersion).toBe(snapshot.dataVersion);
    expect(body.dates.list).toEqual(snapshot.meta.days);
    expect(body.monsters.length).toBeGreaterThan(0);
    body.patches.forEach(({ date }) => {
      expect(date >= body.dates.from && date <= body.dates.to).toBe(true);
    });

    // A place the API cannot name would be dropped from the list silently: there must be none.
    const places = snapshot.aggregator.agg({
      table: 'mon',
      days: { lo: 0, hi: snapshot.meta.days.length - 1 },
      by: ['monster', 'place'],
      sums: ['enc'],
    });
    const unnamed = places.filter(
      (group) =>
        group.n('enc') >= MIN_PLACE_ENC && placeToArea(String(group.key('place'))) === null,
    );
    expect(unnamed.length).toBe(0);

    new Logger('catalog.db-spec').log(
      [
        `날짜 ${body.dates.from}~${body.dates.to}(${body.dates.list.length}일)`,
        `패치 ${body.patches.length}`,
        `몬스터 ${body.monsters.length}`,
        `장소 ${body.monsters.reduce((sum, m) => sum + m.places.length, 0)}`,
        `응답 ${JSON.stringify(body).length}B`,
      ].join(' · '),
    );
  });
});
