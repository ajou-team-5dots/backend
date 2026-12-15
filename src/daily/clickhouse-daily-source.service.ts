import { Injectable } from '@nestjs/common';
import { ClickHouseService } from '../clickhouse/clickhouse.service.js';
import type { MonsterCodex } from '../types/screen-api.js';
import type { DailyRawData, DailySource, RawMeta, RawRow } from './daily-source.js';
import { DAILY_TABLE_NAMES, DAILY_TABLE_SPECS, type DailyTableName } from './daily-tables.js';

const quote = (column: string): string => `\`${column}\``;

/**
 * The codex settings the API answers with (MonsterCodex). mart.meta_codex has `monster` and 16
 * values; the other 9 (names, rank and tier, family and role ids, locations, page links, images)
 * are left unread, which keeps them out of memory and out of any later response.
 */
export const CODEX_COLUMNS = [
  'maxHp',
  'attackDamage',
  'attackInterval',
  'attackRange',
  'detectionRange',
  'pursuitRange',
  'movementSpeed',
] as const satisfies readonly (keyof MonsterCodex)[];

/**
 * SELECT for one daily table. Columns are named one by one from DAILY_TABLE_SPECS (no SELECT *),
 * and nothing here comes from a request, so there is no value to bind. No ORDER BY: range-agg
 * ranks the rows by (day, keys) itself, so `ordered` breaks ties the same way whatever order the
 * rows come in.
 */
export const dailyTableSql = (name: DailyTableName): string => {
  const spec = DAILY_TABLE_SPECS[name];
  const columns = [
    ...spec.keys.map(([key]) => quote(key)),
    ...spec.meas.map(([measure, kind]) =>
      // Player hashes (UInt64) as text: if the server sends UInt64 as a JSON number,
      // JSON.parse rounds values above 2^53 and two players can become one.
      // The source column is named through the table alias `t`, because an alias with the same
      // name as a column can shadow it in ClickHouse (see data-analysis 26_daily_mon.sql).
      kind === 's'
        ? `arrayMap(x -> toString(x), t.${quote(measure)}) AS ${quote(measure)}`
        : quote(measure),
    ),
  ];
  return `SELECT toString(t.day) AS day, ${columns.join(', ')} FROM mart.daily_${name} AS t`;
};

/** The meta views (SCREEN_API_GUIDE.md 6장 2번). ORDER BY keeps the meta hash stable. */
export const META_SQL: Readonly<Record<keyof RawMeta, string>> = {
  days: 'SELECT di, toString(day) AS day, label FROM mart.meta_days ORDER BY di',
  abilities: 'SELECT ability, kind, kindKo, label FROM mart.meta_abilities ORDER BY ability',
  monsters: 'SELECT monster, ko, role, tier FROM mart.meta_monsters ORDER BY monster',
  // Game settings per monster (Nullable, no player data). A renamed column fails the read with
  // the column name, instead of turning into null in the response.
  codex: `SELECT monster, ${CODEX_COLUMNS.map(quote).join(', ')} FROM mart.meta_codex ORDER BY monster`,
  patches: 'SELECT toString(day) AS day, label FROM mart.meta_patches ORDER BY day',
  drops: 'SELECT monster, kills, i, name, rarity, p, q FROM mart.meta_drops ORDER BY monster, i',
};

export const DATA_VERSION_SQL =
  'SELECT toString(refreshedAt) AS refreshedAt FROM mart.data_version ORDER BY refreshedAt DESC LIMIT 1';

/** Reads `mart.daily_*`, `mart.meta_*` and `mart.data_version` only (never raw events). */
@Injectable()
export class ClickHouseDailySource implements DailySource {
  constructor(private readonly clickHouse: ClickHouseService) {}

  async readVersion(): Promise<string> {
    const [row] = await this.clickHouse.query<{ refreshedAt?: unknown }>(DATA_VERSION_SQL);
    if (typeof row?.refreshedAt !== 'string' || row.refreshedAt === '') {
      throw new Error('mart.data_version이 비어 있습니다.');
    }
    return row.refreshedAt;
  }

  async readAll(): Promise<DailyRawData> {
    const read = (sql: string): Promise<RawRow[]> => this.clickHouse.query<RawRow>(sql);
    const [tableRows, metaRows] = await Promise.all([
      Promise.all(DAILY_TABLE_NAMES.map((name) => read(dailyTableSql(name)))),
      Promise.all(
        (Object.keys(META_SQL) as (keyof RawMeta)[]).map(
          async (key) => [key, await read(META_SQL[key])] as const,
        ),
      ),
    ]);
    const tables = Object.fromEntries(
      DAILY_TABLE_NAMES.map((name, i) => [name, tableRows[i] ?? []]),
    ) as Record<DailyTableName, RawRow[]>;
    const meta = Object.fromEntries(metaRows) as unknown as RawMeta;
    return { tables, meta };
  }
}
