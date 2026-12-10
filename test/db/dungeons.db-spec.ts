import { ConsoleLogger, type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../../src/app.module.js';
import type { Env } from '../../src/config/env.schema.js';
import { DailyStore } from '../../src/daily/daily-store.service.js';
import { DUNGEON_STAGES, DUNGEONS } from '../../src/daily/places.js';
import { API_KEY_HEADER } from '../../src/security/api-key.guard.js';
import type {
  DungeonDeathsResponse,
  DungeonFlowResponse,
  DungeonMonstersResponse,
  DungeonPlayersResponse,
  DungeonTrendResponse,
  OverviewResponse,
} from '../../src/types/screen-api.js';

const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);

// Needs a real ClickHouse (CLICKHOUSE_* in .env). One read of the daily tables, then the dungeon
// screen's five cards: the default screen (last 7 days) checked against each other and against
// /overview, and every dungeon × stage × scope timed for the largest response and slowest call.
describe('GET /dungeons/{dungeonId}/… (실제 DB)', () => {
  let app: INestApplication;
  let store: DailyStore;
  let key: string | undefined;
  let to = '';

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
  });

  afterAll(async () => {
    await app.close();
  });

  it('마지막 날 기준 7일: 다섯 카드가 200이고 값이 서로, 그리고 /overview와 맞는다', async () => {
    const period = `to=${to}&days=7`;
    const overview = (await get<OverviewResponse>(`/overview?${period}`)).body;
    // One dungeon after another: twenty calls at once would pile up listeners on the server.
    const lines: string[] = [];
    await DUNGEONS.reduce(async (previous, { id }) => {
      await previous;
      lines.push(
        await (async () => {
          const [trend, players, flow, deaths, monsters] = await Promise.all([
            get<DungeonTrendResponse>(`/dungeons/${id}/trend?${period}`),
            get<DungeonPlayersResponse>(`/dungeons/${id}/players?${period}`),
            get<DungeonFlowResponse>(`/dungeons/${id}/flow?${period}`),
            get<DungeonDeathsResponse>(`/dungeons/${id}/deaths?${period}`),
            get<DungeonMonstersResponse>(`/dungeons/${id}/monsters?${period}`),
          ]);
          const runs = deaths.body.deathRuns[0]?.n ?? 0;

          // Same table and days as the main trend card: the same daily encounters and runs.
          expect(trend.body.period).toMatchObject({ to, days: 7 });
          expect(trend.body.enc).toEqual(overview.trend.kinds[id].enc);
          expect(trend.body.runs).toEqual(overview.trend.kinds[id].runs);
          // Runs over the view, three ways: the trend's days, death runs and the sankey's entries.
          expect(sum(trend.body.runs)).toBe(runs);
          expect(flow.body.sankey.entry).toBe(runs);
          expect(sum(flow.body.sankey.pre)).toBe(runs);
          // Run types count every run (classified + short), and so does the main play card.
          expect(flow.body.runType[0]?.n).toBe(runs);
          expect(flow.body.runType[0]?.n).toBe(sum(overview.play.kinds[id].n));
          // Stage rows are 0 (every stage) then 2~5; the stages add up to at most every stage.
          expect(players.body.level.map(({ stage }) => stage)).toEqual([0, ...DUNGEON_STAGES]);
          expect(sum(deaths.body.deathRuns.slice(1).map(({ n }) => n))).toBeLessThanOrEqual(runs);
          expect(players.body.level[0]?.n).toBeLessThanOrEqual(runs);
          // The map: one stage 2~5, three layers of 60 cells.
          expect(DUNGEON_STAGES).toContain(deaths.body.map.stage);
          expect(deaths.body.map.layers.map((l) => l.length)).toEqual([60, 60, 60]);
          // The monster table: no boss summons, most encounters first.
          expect(monsters.body.rows.filter(({ role }) => role === 'summon')).toEqual([]);
          const perDay = monsters.body.rows.map(({ encPerDay }) => encPerDay ?? 0);
          expect(perDay).toEqual([...perDay].sort((x, y) => y - x));

          return `${id}: 런 ${runs} · 교전 ${sum(trend.body.enc)} · 몬스터 ${monsters.body.rows.length}종 · 지도 ${deaths.body.map.stage}단계`;
        })(),
      );
    }, Promise.resolve());
    new Logger('dungeons.db-spec').log(`기간 ${overview.period.from}~${to} · ${lines.join(' / ')}`);
  });

  it('모든 던전 × 단계 × scope: 가장 큰 응답과 가장 느린 계산', async () => {
    const cards = ['trend', 'players', 'flow', 'deaths', 'monsters'];
    const calls = DUNGEONS.flatMap(({ id }) =>
      [0, ...DUNGEON_STAGES].flatMap((stage) =>
        ['period', 'all'].flatMap((scope) =>
          cards.map((card) => ({
            card,
            path: `/dungeons/${id}/${card}?to=${to}&days=7&scope=${scope}${stage ? `&stage=${stage}` : ''}`,
          })),
        ),
      ),
    );
    const worst = new Map(cards.map((card) => [card, { bytes: 0, ms: 0 }]));
    // One after another on purpose: each call is timed alone.
    await calls.reduce(async (previous, { card, path }) => {
      await previous;
      const { bytes, ms } = await get<unknown>(path);
      const w = worst.get(card) ?? { bytes: 0, ms: 0 };
      worst.set(card, { bytes: Math.max(w.bytes, bytes), ms: Math.max(w.ms, ms) });
    }, Promise.resolve());
    new Logger('dungeons.db-spec').log(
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
});
