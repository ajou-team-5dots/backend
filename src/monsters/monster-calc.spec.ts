import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { dailyRaw } from '../../test/fixtures/daily-raw.js';
import { expectClose } from '../../test/fixtures/expect-close.js';
import type { RawRow } from '../daily/daily-source.js';
import { buildSnapshot, type DailySnapshot } from '../daily/daily-snapshot.js';
import type { DailyStore } from '../daily/daily-store.service.js';
import { placeToArea } from '../daily/places.js';
import type { DungeonId, MonsterPlace, Peers, ReadinessBy, Scope } from '../types/screen-api.js';

import type { MonsterCardQueryDto } from './dto/monster-query.dto.js';
import { MonstersService } from './monsters.service.js';

/**
 * Compares with the reference implementation: test/fixtures/reference/monster.json holds random
 * daily tables (20 days) and period.py `monster` run on them, and the info card as export_web.py
 * builds it (make-monster.py next to it). Values may differ by one 1e-4 step
 * (SCREEN_API_GUIDE.md 7장: rounding and summing order).
 */
interface RefPeriod {
  from: string;
  to: string;
  days: number;
}

interface ReferenceBand {
  band: number;
  players: number;
  low: boolean;
}

interface ReferenceMonster {
  period: RefPeriod;
  m78: { days: string[]; viewFrom: string; day: unknown[] };
  m910: unknown;
  m11: unknown;
  m2: {
    cmpPlace: string | null;
    mePlace: string | null;
    units: number;
    me: unknown;
    metrics: unknown;
  };
  m345: { dim: string; bands: ReferenceBand[]; overall: unknown };
  m6: { ability: string; dmgShare: number | null; use: number; bench: { same: boolean } }[];
}

interface ReferenceCase {
  query: {
    monster: string;
    place: string;
    to: string;
    days: number;
    scope?: Scope;
    dim?: 'wi' | 'lb' | 'at';
    group?: 'grade' | 'place';
    cmpPlace?: string;
  };
  monster: ReferenceMonster;
  /** kpi and period with scope 'view': the API's summary is always the view. */
  viewKpi: unknown;
  viewPeriod: RefPeriod;
}

interface ReferenceInfo {
  monster: string;
  ko: string;
  role: string | null;
  tier: string | null;
  codex: Record<string, number | null>;
  places: [string, number][];
}

interface Reference {
  days: string[];
  tables: Record<'mon' | 'monb' | 'atk', RawRow[]>;
  monsters: RawRow[];
  abilities: RawRow[];
  codex: RawRow[];
  drops: RawRow[];
  info: ReferenceInfo[];
  cases: ReferenceCase[];
}

const reference = JSON.parse(
  await readFile(
    path.resolve(import.meta.dirname, '../../test/fixtures/reference/monster.json'),
    'utf8',
  ),
) as Reference;

/**
 * The fixture with the reference tables, days and meta (the other tables still fit), plus any
 * `extraMon` rows.
 */
const snapshot = (extraMon: RawRow[] = []): DailySnapshot => {
  const raw = dailyRaw();
  raw.meta.days = reference.days.map((day, di) => ({ di, day, label: day.slice(5) }));
  raw.meta.monsters = reference.monsters;
  raw.meta.abilities = reference.abilities;
  raw.meta.codex = reference.codex;
  raw.meta.drops = reference.drops;
  raw.tables = {
    ...raw.tables,
    ...reference.tables,
    mon: [...reference.tables.mon, ...extraMon],
  };
  return buildSnapshot('2026-11-20 19:00:00.000', raw);
};

/** A reference 'MM/DD' as the ISO date. */
const iso = (label: string): string =>
  reference.days.find((d) => d.slice(5).replace('-', '/') === label) ?? label;
const isoPeriod = (p: RefPeriod): RefPeriod => ({ ...p, from: iso(p.from), to: iso(p.to) });

/** A reference place key as the API's place; null for none. */
const areaOf = (place: string | null): MonsterPlace | null =>
  place === null ? null : placeToArea(place);

const BY: Record<string, ReadinessBy> = { wi: 'weapon', lb: 'level', at: 'armor' };
const PEERS: Record<string, Peers> = { grade: 'grade', place: 'area' };

const s = snapshot();
const service = new MonstersService({ current: () => s } as unknown as DailyStore);

/** The query of a reference case, as the controller passes it on. */
const cardQuery = (query: ReferenceCase['query']): MonsterCardQueryDto => {
  const place = query.place === '전체' ? null : placeToArea(query.place);
  return {
    to: query.to,
    days: query.days,
    scope: query.scope ?? 'period',
    ...(place ? { area: place.area, stage: place.stage } : {}),
  };
};

describe('몬스터 상세 계산 (기준 구현 period.py monster와 대조)', () => {
  describe.each(reference.cases)(
    '$query.monster place=$query.place to=$query.to days=$query.days scope=$query.scope dim=$query.dim group=$query.group cmp=$query.cmpPlace',
    ({ query, monster: ref, viewKpi, viewPeriod }) => {
      const q = cardQuery(query);
      const period = isoPeriod(ref.period);

      it('outcomes', () => {
        const result = service.outcomes(query.monster, q);
        // The reference's `events` are its EVENTS constant: the fixture's patches are used below.
        const { days, viewFrom, day } = ref.m78;
        const axis = days.map(iso);
        expect(result.dataVersion).toBe(s.dataVersion);
        expectClose(
          { ...result, dataVersion: undefined },
          {
            dataVersion: undefined,
            // Always the view: the summary and the daily axis ignore the scope.
            period: isoPeriod(viewPeriod),
            scope: q.scope,
            summary: viewKpi,
            daily: {
              day,
              days: axis,
              viewFrom: iso(viewFrom),
              // The fixture's patches (2026-10-14, 2026-11-17), not the reference EVENTS.
              events: axis.includes('2026-11-17') ? [{ date: '2026-11-17', label: '대개편' }] : [],
            },
            duration: ref.m910,
            unkilledEnd: ref.m11,
          },
          'outcomes',
        );
      });

      it('comparison', () => {
        const peers = PEERS[query.group ?? 'grade'] ?? 'grade';
        const cmp = areaOf(query.cmpPlace ?? null);
        const result = service.comparison(query.monster, {
          ...q,
          peers,
          // The reference compare places are dungeon stages, as the API accepts.
          ...(cmp ? { compareArea: cmp.area as DungeonId, compareStage: cmp.stage } : {}),
        });
        // `group` is the query echoed back; the API answers `peers` instead.
        const { cmpPlace, mePlace, units, me: meValues, metrics } = ref.m2;
        const me = areaOf(mePlace);
        // peers=grade shows this monster's own place; the reference echoes `cmp_place or me_place`.
        const compare = peers === 'grade' ? me : areaOf(cmpPlace);
        expectClose(
          { ...result, dataVersion: undefined },
          {
            units,
            me: meValues,
            metrics,
            dataVersion: undefined,
            period,
            scope: q.scope,
            peers,
            compareArea: compare?.area ?? null,
            compareStage: compare?.stage ?? null,
            meArea: me?.area ?? null,
            meStage: me?.stage ?? null,
          },
          'comparison',
        );
      });

      it('readiness', () => {
        const by = BY[query.dim ?? 'wi'] ?? 'weapon';
        const result = service.readiness(query.monster, { ...q, by });
        expectClose(
          { ...result, dataVersion: undefined },
          {
            dataVersion: undefined,
            period,
            scope: q.scope,
            by,
            // The API hides counts below 5 players and marks those bands low (7장).
            bands: ref.m345.bands.map((b) => ({
              ...b,
              players: b.players >= 5 ? b.players : null,
              low: b.low || b.players < 5,
            })),
            overall: ref.m345.overall,
          },
          'readiness',
        );
      });

      it('abilities', () => {
        const result = service.abilities(query.monster, q);
        expectClose(
          { ...result, dataVersion: undefined },
          { dataVersion: undefined, period, scope: q.scope, rows: ref.m6 },
          'abilities',
        );
      });
    },
  );

  describe.each(reference.info)('기본 정보 $monster (export_web.py와 대조)', (ref) => {
    it('이름·역할·등급·백과·드롭·장소', () => {
      const result = service.info(ref.monster);
      // Drops follow the API rule: every monster in the view, in `i` order, no NULL p·q (7장).
      const drops = reference.drops
        .filter((d) => d.monster === ref.monster && d.p !== null && d.q !== null)
        .sort((a, b) => Number(a.i) - Number(b.i))
        .map(({ name, rarity, p, q }) => ({ name, rarity, p, q }));
      expect(result).toEqual({
        dataVersion: s.dataVersion,
        id: ref.monster,
        name: ref.ko,
        role: ref.role,
        grade: ref.tier,
        codex: ref.codex,
        drops,
        places: ref.places.map(([place, enc]) => ({ ...placeToArea(place), enc })),
      });
    });
  });

  it('대조 사례에 장소 네 가지·peers 두 가지·by 세 가지·전체 날짜·잘린 기간·등급 없는 몬스터·동점이 모두 있다', () => {
    const { cases } = reference;
    const places = cases.map(({ query }) => query.place);
    expect(places).toContain('전체');
    expect(places).toContain('필드|0');
    expect(places).toContain('종류 모름|1');
    expect(places.some((p) => (areaOf(p)?.stage ?? 0) >= 2)).toBe(true);
    expect(new Set(cases.map(({ query }) => query.group ?? 'grade'))).toEqual(
      new Set(['grade', 'place']),
    );
    expect(cases.some(({ query }) => query.group === 'place' && query.cmpPlace)).toBe(true);
    expect(new Set(cases.map(({ query }) => query.dim ?? 'wi'))).toEqual(
      new Set(['wi', 'lb', 'at']),
    );
    expect(cases.some(({ query }) => query.scope === 'all')).toBe(true);
    expect(cases.some(({ query, viewPeriod }) => viewPeriod.days < query.days)).toBe(true);
    // No grade: no meta row (ghost, wisp) or one without role and tier (mystery).
    const graded = new Set(
      reference.monsters.filter((m) => m.role !== null).map((m) => String(m.monster)),
    );
    expect(cases.filter(({ query }) => !graded.has(query.monster)).length).toBeGreaterThanOrEqual(
      3,
    );
    // Ties decided by the reference's order: cave_spider's two dungeon places (광산|4 met first
    // though 광산|3 sorts first) and two abilities with the same damage and uses.
    const spider = cases.find(({ query }) => query.monster === 'cave_spider');
    expect(spider?.monster.m2.mePlace).toBe('광산|4');
    expect(spider?.monster.m6.slice(0, 2).map((r) => r.ability)).toEqual([
      'cave_spider_slam',
      'cave_spider_bite',
    ]);
    expect(spider?.monster.m6[0]?.dmgShare).toBe(spider?.monster.m6[1]?.dmgShare);
    expect(reference.info.find((i) => i.monster === 'cave_spider')?.places).toEqual([
      ['필드|0', 25],
      ['광산|4', 20],
      ['광산|3', 20],
    ]);
    // The players rule and the bench's both branches are exercised.
    const bands = cases.flatMap(({ monster }) => monster.m345.bands);
    expect(bands.some((b) => b.players > 0 && b.players < 5)).toBe(true);
    const benches = cases.flatMap(({ monster }) => monster.m6.map((r) => r.bench.same));
    expect(new Set(benches)).toEqual(new Set([true, false]));
  });

  it('peers=grade는 요청의 비교 장소를 무시한다', () => {
    const q: MonsterCardQueryDto = { to: '2026-11-20', days: 7, scope: 'period' };
    const plain = service.comparison('small_zombie', { ...q, peers: 'grade' });
    const asked = service.comparison('small_zombie', {
      ...q,
      peers: 'grade',
      compareArea: 'mine',
      compareStage: 4,
    });
    expect(asked).toEqual(plain);
    expect([asked.compareArea, asked.compareStage]).toEqual([asked.meArea, asked.meStage]);
  });

  it('peers=area에서 비교 장소를 생략하면 API 모양이 없는 장소 키도 원래 키로 비교한다', () => {
    // '숲|1' (a dungeon at stage 1) has no API shape but is a comparison unit in period.py.
    const template = reference.tables.mon[0] ?? {};
    const odd = (monster: string, enc: number): RawRow => ({
      ...template,
      day: '2026-11-20',
      monster,
      place: '숲|1',
      enc: String(enc),
    });
    const withOdd = snapshot([odd('slime', 1000), odd('skeleton', 50), odd('wisp', 40)]);
    const oddService = new MonstersService({ current: () => withOdd } as unknown as DailyStore);
    const q: MonsterCardQueryDto = { to: '2026-11-20', days: 7, scope: 'period' };
    const result = oddService.comparison('slime', { ...q, peers: 'area' });
    // Compared at slime's busiest key as it is; the place it cannot name is null.
    expect(result.units).toBe(2);
    expect(result.me.encPerDay).toBeCloseTo(1000 / 7);
    expect([result.meArea, result.meStage, result.compareArea, result.compareStage]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('메타에만 있는 몬스터는 값이 0인 200, 어디에도 없는 몬스터는 404', () => {
    const q: MonsterCardQueryDto = { to: '2026-11-20', days: 7, scope: 'period' };
    expect(service.outcomes('frost_wraith', q).summary).toEqual({
      encPerDay: 0,
      enc: 0,
      deaths: 0,
      kills: 0,
      death100: null,
      killRate: null,
    });
    // In the tables but not in the meta: a 200 too.
    expect(service.info('ghost').name).toBe('ghost');
    expect(() => service.info('dragon')).toThrow('없는 몬스터');
    expect(() => service.abilities('dragon', q)).toThrow('없는 몬스터');
  });
});
