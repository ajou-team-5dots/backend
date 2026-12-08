import { ConsoleLogger, type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import { DailyStore } from '../../src/daily/daily-store.service.js';
import type { DailySnapshot } from '../../src/daily/daily-snapshot.js';

const total = (snapshot: DailySnapshot, table: string, measure: string): number => {
  const { days } = snapshot.meta;
  const [group] = snapshot.aggregator.agg({
    table,
    days: { lo: 0, hi: days.length - 1 },
    by: [],
    sums: [measure],
  });
  return group?.n(measure) ?? 0;
};

// Needs a real ClickHouse (CLICKHOUSE_* in .env). Reads mart.daily_* 9 and mart.meta_* 6 once,
// the same read the server does at startup (about 43,000 rows).
describe('집계표 로더 (실제 DB)', () => {
  let app: INestApplication;
  let store: DailyStore;

  beforeAll(async () => {
    // Nest's default test logger drops log/warn: use the normal one so the read summary prints.
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .setLogger(new ConsoleLogger())
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    store = app.get(DailyStore);
  });

  afterAll(async () => {
    await app.close();
  });

  it('집계표 9개와 메타 뷰 6개를 읽는다', async () => {
    const started = performance.now();
    await expect(store.refresh()).resolves.toBe(true);
    const snapshot = store.current();
    const { meta } = snapshot;

    expect(snapshot.dataVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(meta.days.length).toBeGreaterThan(0);
    expect(meta.monsters.size).toBeGreaterThan(0);
    expect(meta.patches.length).toBeGreaterThan(0);

    // Compare with dashboard_v3 verify.py `totals` (runs 4,060 · encounters 207,766 ·
    // kills 190,745 on 12/04 data); a difference means the data moved or a read went wrong.
    new Logger('daily.db-spec').log(
      [
        `읽기 ${Math.round(performance.now() - started)}ms`,
        `날짜 ${meta.days[0] ?? ''}~${meta.days[meta.days.length - 1] ?? ''}(${meta.days.length}일)`,
        `행 ${snapshot.rowCount}`,
        `색인 ${Math.round(snapshot.stats.typedArrayBytes / 1e6)}MB`,
        `런 ${total(snapshot, 'run', 'n')}`,
        `교전 ${total(snapshot, 'mon', 'enc')}`,
        `처치 ${total(snapshot, 'mon', 'kills')}`,
      ].join(' · '),
    );
    expect(total(snapshot, 'mon', 'enc')).toBeGreaterThan(0);
  });

  it('읽은 뒤 /health → 200', async () => {
    await store.refresh();
    await request(app.getHttpServer()).get('/health').expect(200).expect({ status: 'ok' });
  });
});
