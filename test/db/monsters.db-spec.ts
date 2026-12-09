import { ConsoleLogger, type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import type { Env } from '../../src/config/env.schema.js';
import { DailyStore } from '../../src/daily/daily-store.service.js';
import { API_KEY_HEADER } from '../../src/security/api-key.guard.js';
import type {
  CatalogResponse,
  DungeonMonstersResponse,
  MonsterAbilitiesResponse,
  MonsterComparisonResponse,
  MonsterInfoResponse,
  MonsterOutcomesResponse,
  MonsterPlace,
  MonsterReadinessResponse,
} from '../../src/types/screen-api.js';

const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
const placeQuery = (p: MonsterPlace | undefined): string =>
  p ? `&area=${p.area}&stage=${p.stage}` : '';

// Needs a real ClickHouse (CLICKHOUSE_* in .env). One read of the daily tables, then the monster
// screen's five cards: the default screen (last 7 days) checked against each other, /catalog and
// the dungeon monster table, and every monster × place × card option timed for the largest
// response and slowest call.
describe('GET /monsters/{monsterId}[/…] (실제 DB)', () => {
  let app: INestApplication;
  let store: DailyStore;
  let key: string | undefined;
  let to = '';
  let dayCount = 0;
  let catalog: CatalogResponse;

  const get = async <T>(path: string): Promise<{ body: T; ms: number; bytes: number }> => {
    const started = performance.now();
    const call = request(app.getHttpServer()).get(path);
    const { body, text } = (await (key ? call.set(API_KEY_HEADER, key) : call).expect(200)) as {
      body: T;
      text: string;
    };
    return { body, ms: performance.now() - started, bytes: Buffer.byteLength(text) };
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
    const { days } = store.current().meta;
    to = days[days.length - 1] ?? '';
    dayCount = days.length;
    catalog = (await get<CatalogResponse>('/catalog')).body;
  });

  afterAll(async () => {
    await app.close();
  });

  it('마지막 날 기준 7일: 다섯 카드가 200이고 값이 서로, /catalog, 던전 몬스터 표와 맞는다', async () => {
    const period = `to=${to}&days=7`;
    let checked = 0;
    // One monster after another: many calls at once would pile up listeners on the server.
    await catalog.monsters.reduce(async (previous, monster) => {
      await previous;
      const base = `/monsters/${monster.id}`;
      const info = (await get<MonsterInfoResponse>(base)).body;
      // The same places as /catalog, which adds the counts.
      expect(info.places.map(({ area, stage }) => ({ area, stage }))).toEqual(monster.places);
      expect([info.name, info.role, info.grade]).toEqual([
        monster.name,
        monster.role,
        monster.grade,
      ]);
      const counts = info.places.map(({ enc }) => enc);
      expect(counts).toEqual([...counts].sort((x, y) => y - x));
      expect(info.drops.every(({ p, q }) => Number.isFinite(p) && Number.isFinite(q))).toBe(true);

      await [undefined, ...info.places].reduce(async (before, place) => {
        await before;
        const q = `${period}${placeQuery(place)}`;
        const [outcomes, comparison, readiness, abilities] = await Promise.all([
          get<MonsterOutcomesResponse>(`${base}/outcomes?${q}`),
          get<MonsterComparisonResponse>(`${base}/comparison?${q}`),
          get<MonsterReadinessResponse>(`${base}/readiness?${q}`),
          get<MonsterAbilitiesResponse>(`${base}/abilities?${q}`),
        ]);
        const { summary, daily, duration, unkilledEnd } = outcomes.body;
        // The summary is the last 7 days of the daily axis (the axis is exactly the view here).
        expect(outcomes.body.period).toMatchObject({ to, days: 7 });
        expect(daily.days[0]).toBe(daily.viewFrom);
        expect(sum(daily.day.map(({ enc }) => enc))).toBe(summary.enc);
        expect(sum(daily.day.map(({ deaths }) => deaths))).toBe(summary.deaths);
        expect(sum(daily.day.map(({ kills }) => kills))).toBe(summary.kills);
        // scope=period: the other parts use the same days as the summary.
        expect(duration.killed.n + duration.unkilled.n).toBe(summary.enc);
        expect(duration.killed.n).toBe(summary.kills);
        expect(unkilledEnd.n).toHaveLength(6);
        expect(sum(unkilledEnd.n)).toBeLessThanOrEqual(duration.unkilled.n);
        expect(readiness.body.overall).toMatchObject({
          encPerDay: summary.encPerDay,
          death100: summary.death100,
          killRate: summary.killRate,
        });
        expect(sum(readiness.body.bands.map(({ enc }) => enc))).toBeLessThanOrEqual(summary.enc);
        readiness.body.bands.forEach(({ players, low, enc }) => {
          expect(players === null || players >= 5).toBe(true);
          expect(low).toBe(enc < 30 || players === null);
        });
        // At one place, this monster's comparison values are the summary's.
        if (place) {
          expect(comparison.body).toMatchObject({ meArea: place.area, meStage: place.stage });
          expect(comparison.body.me).toMatchObject({
            enc: summary.enc,
            encPerDay: summary.encPerDay,
            death100: summary.death100,
            killRate: summary.killRate,
          });
        }
        expect([comparison.body.compareArea, comparison.body.compareStage]).toEqual([
          comparison.body.meArea,
          comparison.body.meStage,
        ]);
        // Ability shares: uses add up to 100 (up to rounding); damage without a cast is left out.
        const { rows } = abilities.body;
        if (rows.length) {
          expect(Math.abs(sum(rows.map(({ useShare }) => useShare ?? 0)) - 100)).toBeLessThan(0.01);
          expect(sum(rows.map(({ dmgShare }) => dmgShare ?? 0))).toBeLessThanOrEqual(100.01);
        }
        checked += 1;
      }, Promise.resolve());
    }, Promise.resolve());

    // The dungeon monster table (same `mon` rows) gives the same values as the monster cards.
    const forest = (
      await get<DungeonMonstersResponse>(`/dungeons/forest/monsters?${period}&stage=3`)
    ).body;
    await forest.rows.slice(0, 5).reduce(async (previous, row) => {
      await previous;
      const { me } = (
        await get<MonsterComparisonResponse>(
          `/monsters/${row.monster}/comparison?${period}&area=forest&stage=3`,
        )
      ).body;
      expect([me.encPerDay, me.death100, me.ttk, me.level]).toEqual([
        row.encPerDay,
        row.death100,
        row.ttk,
        row.level,
      ]);
    }, Promise.resolve());

    new Logger('monsters.db-spec').log(
      `기간 ~${to} 7일 · 몬스터 ${catalog.monsters.length}종 · 몬스터 × 장소 ${checked}개 대조`,
    );
  });

  it('모든 몬스터 × 장소 × 카드 조작: 가장 큰 응답과 가장 느린 계산', async () => {
    // Every day as the view: the longest daily axis and the most rows to add.
    const period = `to=${to}&days=${Math.min(dayCount, 400)}`;
    const variants: { card: string; extra: string }[] = [
      { card: 'outcomes', extra: '' },
      { card: 'comparison', extra: '&peers=grade' },
      { card: 'comparison', extra: '&peers=area' },
      { card: 'readiness', extra: '&by=weapon' },
      { card: 'readiness', extra: '&by=level' },
      { card: 'readiness', extra: '&by=armor' },
      { card: 'abilities', extra: '' },
    ];
    const calls = catalog.monsters.flatMap((monster) => [
      { card: 'info', path: `/monsters/${monster.id}` },
      ...[undefined, ...monster.places].flatMap((place) =>
        variants.map(({ card, extra }) => ({
          card,
          path: `/monsters/${monster.id}/${card}?${period}${placeQuery(place)}${extra}`,
        })),
      ),
    ]);
    const cards = ['info', 'outcomes', 'comparison', 'readiness', 'abilities'];
    const worst = new Map(cards.map((card) => [card, { bytes: 0, ms: 0 }]));
    // One after another on purpose: each call is timed alone.
    await calls.reduce(async (previous, { card, path }) => {
      await previous;
      const { bytes, ms } = await get<unknown>(path);
      const w = worst.get(card) ?? { bytes: 0, ms: 0 };
      worst.set(card, { bytes: Math.max(w.bytes, bytes), ms: Math.max(w.ms, ms) });
    }, Promise.resolve());
    new Logger('monsters.db-spec').log(
      `${calls.length}회 · ${cards
        .map((card) => {
          const w = worst.get(card) ?? { bytes: 0, ms: 0 };
          return `${card} 최대 ${w.bytes}B · 최장 ${Math.round(w.ms)}ms`;
        })
        .join(' / ')}`,
    );
    worst.forEach(({ ms }) => {
      expect(ms).toBeLessThan(1_000);
    });
  });

  it('집계표에 없고 메타에도 없는 몬스터는 404', async () => {
    const call = request(app.getHttpServer()).get('/monsters/no_such_monster_x');
    await (key ? call.set(API_KEY_HEADER, key) : call).expect(404);
  });
});
