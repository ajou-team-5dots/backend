import type { ClickHouseService } from '../clickhouse/clickhouse.service.js';
import {
  ClickHouseDailySource,
  DATA_VERSION_SQL,
  dailyTableSql,
  META_SQL,
} from './clickhouse-daily-source.service.js';
import { DAILY_TABLE_NAMES } from './daily-tables.js';

describe('ClickHouseDailySource', () => {
  it('플레이어 해시는 쿼리 안에서 문자열로 바꿔 읽는다(2^53 넘는 값의 반올림 방지)', () => {
    expect(dailyTableSql('monb')).toContain('arrayMap(x -> toString(x), t.`pl`) AS `pl`');
    expect(dailyTableSql('monb')).toMatch(/^SELECT toString\(t\.day\) AS day, `monster`, /);
    expect(dailyTableSql('mon')).not.toContain('arrayMap');
  });

  it('mart의 daily_*·meta_*·data_version만 읽는다', () => {
    const sql = [...DAILY_TABLE_NAMES.map(dailyTableSql), ...Object.values(META_SQL)];
    sql.forEach((query) => {
      expect(query).toMatch(/ FROM mart\.(daily|meta)_[a-z]+( AS t)?( |$)/);
    });
    expect(DATA_VERSION_SQL).toContain('FROM mart.data_version');
  });

  it('SELECT *를 쓰지 않는다: 백과 설정값은 응답에 쓰는 7개 열만 읽는다', () => {
    const sql = [...DAILY_TABLE_NAMES.map(dailyTableSql), ...Object.values(META_SQL)];
    sql.forEach((query) => {
      expect(query).not.toMatch(/SELECT \*/);
    });
    expect(META_SQL.codex).toBe(
      'SELECT monster, `maxHp`, `attackDamage`, `attackInterval`, `attackRange`, ' +
        '`detectionRange`, `pursuitRange`, `movementSpeed` FROM mart.meta_codex ORDER BY monster',
    );
  });

  it('표 9개와 메타 6개를 이름별로 모은다', async () => {
    const query = vi.fn((sql: string) => Promise.resolve([{ sql }]));
    const source = new ClickHouseDailySource({ query } as unknown as ClickHouseService);
    const { tables, meta } = await source.readAll();
    expect(Object.keys(tables)).toEqual([...DAILY_TABLE_NAMES]);
    expect(tables.atk).toEqual([{ sql: dailyTableSql('atk') }]);
    expect(meta.drops).toEqual([{ sql: META_SQL.drops }]);
    expect(query).toHaveBeenCalledTimes(DAILY_TABLE_NAMES.length + Object.keys(META_SQL).length);
  });

  it('data_version이 비어 있으면 실패한다', async () => {
    const empty = new ClickHouseDailySource({
      query: vi.fn().mockResolvedValue([]),
    } as unknown as ClickHouseService);
    await expect(empty.readVersion()).rejects.toThrow('mart.data_version');
  });
});
