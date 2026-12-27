import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { APP_OPTIONS, configureApp } from '../src/app.setup.js';
import { encodeSnapshot } from '../src/daily/snapshot-file.js';

import { dailyRaw } from './fixtures/daily-raw.js';
import { TEST_API_KEY } from './test-env.js';

// DATA_SOURCE=file as on Vercel: no ClickHouse keys, no DB, no provider overrides. The app reads
// a snapshot file written by the same code as `pnpm snapshot:dump`.
describe('스냅숏 파일 모드 (e2e)', () => {
  let app: NestExpressApplication;
  let dir: string;

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    dir = await mkdtemp(path.join(tmpdir(), 'snapshot-e2e-'));
    const file = path.join(dir, 'daily.json.gz');
    await writeFile(file, await encodeSnapshot('2026-11-03 19:00:00.000', dailyRaw(), new Date()));
    vi.stubEnv('DATA_SOURCE', 'file');
    vi.stubEnv('SNAPSHOT_FILE', file);
    ['CLICKHOUSE_URL', 'CLICKHOUSE_USER', 'CLICKHOUSE_PASSWORD', 'CLICKHOUSE_DB'].forEach((key) => {
      vi.stubEnv(key, '');
    });
    // Imported after the env is set: ConfigModule.forRoot validates when app.module loads.
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication<NestExpressApplication>(APP_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('시작하자마자 /health가 200 (첫 요청에 503 없음)', async () => {
    await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
  });

  it('화면 API가 파일의 집계표로 답한다', async () => {
    const response = await request(app.getHttpServer())
      .get('/catalog')
      .set('x-api-key', TEST_API_KEY)
      .expect(200);
    expect(response.body).toBeTruthy();
  });

  it('DB가 없으므로 /health/db는 503', async () => {
    await request(app.getHttpServer()).get('/health/db').set('x-api-key', TEST_API_KEY).expect(503);
  });
});
