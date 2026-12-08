import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { DAILY_SOURCE } from '../../src/daily/daily-source.js';
import { API_KEY_HEADER } from '../../src/security/api-key.guard.js';
import { FakeDailySource } from '../fixtures/daily-raw.js';
import { TEST_API_KEY } from '../test-env.js';

// Needs a real ClickHouse (CLICKHOUSE_* in .env). Run with `pnpm test:db`; not part of
// `pnpm check` or CI. The DB is shared, so keep this to a couple of light queries.
describe('ClickHouse (실제 DB)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    // The daily tables are not part of this test. Read for real, the startup read would still be
    // running when the app closes and end in ECONNRESET; daily.db-spec.ts reads them.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DAILY_SOURCE)
      .useValue(new FakeDailySource())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /health/db → 200', async () => {
    await request(app.getHttpServer())
      .get('/health/db')
      .set(API_KEY_HEADER, TEST_API_KEY)
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('small_zombie 교전 4,429 (고활동 포함, 현재 수치: front와 같은 조건)', async () => {
    await request(app.getHttpServer())
      .get('/encounters/count?monster=small_zombie')
      .set(API_KEY_HEADER, TEST_API_KEY)
      .expect(200)
      .expect({ monster: 'small_zombie', encounters: 4429, known: true });
  });
});
