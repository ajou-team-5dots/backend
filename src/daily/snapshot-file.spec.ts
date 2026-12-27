import { gzip as gzipCallback } from 'node:zlib';
import { promisify } from 'node:util';

import { dailyRaw } from '../../test/fixtures/daily-raw.js';
import { buildSnapshot, DailyLoadError } from './daily-snapshot.js';
import { anonymizePlayers, decodeSnapshot, encodeSnapshot } from './snapshot-file.js';

const gzip = promisify(gzipCallback);
const V1 = '2026-11-03 19:00:00.000';
const HASH = '18446744073709551615';

describe('스냅숏 파일', () => {
  it('저장했다 읽으면 DB에서 읽은 것과 같은 스냅숏이 된다', async () => {
    const raw = dailyRaw();
    const decoded = await decodeSnapshot(await encodeSnapshot(V1, raw, new Date(0)));
    expect(decoded.refreshedAt).toBe(V1);
    const fromDb = buildSnapshot(V1, raw);
    const fromFile = buildSnapshot(decoded.refreshedAt, decoded.data);
    expect(fromFile.dataVersion).toBe(fromDb.dataVersion);
    expect(fromFile.rowCount).toBe(fromDb.rowCount);
    expect(fromFile.meta).toEqual(fromDb.meta);
  });

  it('플레이어 해시는 파일에 남지 않고, 같은 해시는 같은 번호가 된다', async () => {
    const encoded = await encodeSnapshot(V1, dailyRaw(), new Date(0));
    const { data } = await decodeSnapshot(encoded);
    expect(JSON.stringify(data)).not.toContain(HASH);
    const players = (raw: ReturnType<typeof dailyRaw>): unknown[] =>
      raw.tables.mon.flatMap((row) => (Array.isArray(row.pl) ? (row.pl as unknown[]) : []));
    const original = players(dailyRaw());
    const ids = players(anonymizePlayers(dailyRaw()));
    expect(ids).toHaveLength(original.length);
    // One-to-one: two entries share an id exactly when they shared a hash.
    original.forEach((a, i) => {
      original.forEach((b, j) => {
        expect(ids[i] === ids[j]).toBe(a === b);
      });
    });
  });

  it('원본 데이터를 바꾸지 않는다', () => {
    const raw = dailyRaw();
    anonymizePlayers(raw);
    expect(JSON.stringify(raw)).toContain(HASH);
  });

  it('형식이 다르거나 표가 빠진 파일은 거부한다', async () => {
    await expect(decodeSnapshot(Buffer.from('not gzip'))).rejects.toThrow(DailyLoadError);
    const file = (body: unknown): Promise<Buffer> => gzip(JSON.stringify(body));
    await expect(decodeSnapshot(await file({ format: 2 }))).rejects.toThrow('형식 버전');
    await expect(
      decodeSnapshot(await file({ format: 1, refreshedAt: V1, data: { tables: {}, meta: {} } })),
    ).rejects.toThrow('daily_run');
  });
});
