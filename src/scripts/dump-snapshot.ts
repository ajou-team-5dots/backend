import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { ClickHouseLogLevel, createClient } from '@clickhouse/client';
import { Logger } from '@nestjs/common';

import { ClickHouseService } from '../clickhouse/clickhouse.service.js';
import { readProcessEnv } from '../config/process-env.js';
import { ClickHouseDailySource } from '../daily/clickhouse-daily-source.service.js';
import { buildSnapshot } from '../daily/daily-snapshot.js';
import { decodeSnapshot, encodeSnapshot } from '../daily/snapshot-file.js';

/**
 * `pnpm snapshot:dump`: reads mart.daily_* / mart.meta_* / mart.data_version once, with the same
 * SQL the server uses (ClickHouseDailySource), and writes SNAPSHOT_FILE for DATA_SOURCE=file.
 * Needs the ClickHouse keys in .env. Read-only; player hashes are replaced before writing.
 */
const logger = new Logger('SnapshotDump');

const dump = async (): Promise<void> => {
  const env = readProcessEnv();
  if (env.DATA_SOURCE !== 'clickhouse') {
    throw new Error('DATA_SOURCE=clickhouse(기본값)일 때만 덤프합니다.');
  }
  const client = createClient({
    url: env.CLICKHOUSE_URL,
    username: env.CLICKHOUSE_USER,
    password: env.CLICKHOUSE_PASSWORD,
    database: env.CLICKHOUSE_DB,
    request_timeout: env.CLICKHOUSE_REQUEST_TIMEOUT_MS,
    log: { level: ClickHouseLogLevel.OFF },
  });
  try {
    const source = new ClickHouseDailySource(new ClickHouseService(client));
    const version = await source.readVersion();
    const raw = await source.readAll();
    if ((await source.readVersion()) !== version) {
      throw new Error('읽는 동안 data_version이 바뀌었습니다(04:00 갱신 중). 다시 실행하세요.');
    }
    const fromDb = buildSnapshot(version, raw);
    const encoded = await encodeSnapshot(version, raw, new Date());
    // Read the written bytes back the way the server will, and check nothing was lost.
    const decoded = await decodeSnapshot(encoded);
    const fromFile = buildSnapshot(decoded.refreshedAt, decoded.data);
    if (fromFile.dataVersion !== fromDb.dataVersion || fromFile.rowCount !== fromDb.rowCount) {
      throw new Error('스냅숏을 다시 읽은 결과가 DB와 다릅니다.');
    }
    await mkdir(dirname(env.SNAPSHOT_FILE), { recursive: true });
    await writeFile(env.SNAPSHOT_FILE, encoded);
    const { days } = fromFile.meta;
    logger.log(
      `스냅숏 저장: 버전 ${fromFile.dataVersion}, 행 ${String(fromFile.rowCount)}, ` +
        `날짜 ${days[0] ?? ''}~${days[days.length - 1] ?? ''}(${String(days.length)}일), ` +
        `${String(Math.round(encoded.length / 1024))}KB`,
    );
  } finally {
    await client.close();
  }
};

await dump();
