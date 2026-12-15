import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { dailyRaw } from '../../test/fixtures/daily-raw.js';
import { expectClose } from '../../test/fixtures/expect-close.js';
import type { RawRow } from '../daily/daily-source.js';
import { buildSnapshot, type DailySnapshot } from '../daily/daily-snapshot.js';
import type { DailyStore } from '../daily/daily-store.service.js';
import { DUNGEONS } from '../daily/places.js';
import type { Scope } from '../types/screen-api.js';

import { DungeonsService } from './dungeons.service.js';

/**
 * Compares with the reference implementation: test/fixtures/reference/dungeon.json holds random
 * daily tables (20 days) and period.py `dungeon` run on them (make-dungeon.py next to it).
 * Values may differ by one 1e-4 step (SCREEN_API_GUIDE.md 7장: rounding and summing order).
 */
interface Bar {
  stage: number;
  pct: number[] | null;
  nPerDay: number | null;
  n: number;
}

interface ReferenceDungeon {
  period: { from: string; to: string; days: number };
  recent: Record<string, unknown> & {
    days: string[];
    viewFrom: string;
    events: { day: string; label: string }[];
  };
  level: Bar[];
  armor: Bar[];
  runType: (Omit<Bar, 'n'> & { shortPerDay: number | null })[];
  encPerRun: Bar[];
  sankey: unknown;
  toFirst: Bar[];
  toNext: Bar[];
  deathRuns: unknown[];
  polar: { stage: number; layers: Record<string, number[]>; totals: number[]; outer: number[] };
  monTable: (Record<string, unknown> & { monster: string; enc: number; ttkN: number })[];
}

interface ReferenceCase {
  query: {
    dungeon: string;
    to: string;
    days: number;
    scope?: Scope;
    stage?: number;
    mapStage?: number;
  };
  dungeon: ReferenceDungeon;
}

interface Reference {
  days: string[];
  tables: Record<'run' | 'encd' | 'polar' | 'mon', RawRow[]>;
  monsters: RawRow[];
  cases: ReferenceCase[];
}

const reference = JSON.parse(
  await readFile(
    path.resolve(import.meta.dirname, '../../test/fixtures/reference/dungeon.json'),
    'utf8',
  ),
) as Reference;

/** The fixture with the reference tables, days and monsters (the other tables still fit). */
const snapshot = (): DailySnapshot => {
  const raw = dailyRaw();
  raw.meta.days = reference.days.map((day, di) => ({ di, day, label: day.slice(5) }));
  raw.meta.monsters = reference.monsters;
  raw.tables = { ...raw.tables, ...reference.tables };
  return buildSnapshot('2026-11-20 19:00:00.000', raw);
};

/** A reference 'MM/DD' as the ISO date. */
const iso = (label: string): string =>
  reference.days.find((d) => d.slice(5).replace('-', '/') === label) ?? label;
const isoPeriod = (p: ReferenceDungeon['period']): unknown => ({
  ...p,
  from: iso(p.from),
  to: iso(p.to),
});

/** The API adds `n` (vector total, already there for bars) and `low` (n < 30) to stage bars. */
const withLow = <T extends { n: number }>(rows: T[]): (T & { low: boolean })[] =>
  rows.map((r) => ({ ...r, low: r.n < 30 }));

const s = snapshot();
const service = new DungeonsService({ current: () => s } as unknown as DailyStore);
const names = new Map(reference.monsters.map((m) => [m.monster, m]));

describe('던전 상세 계산 (기준 구현 period.py dungeon과 대조)', () => {
  describe.each(reference.cases)(
    '$query.dungeon to=$query.to days=$query.days scope=$query.scope stage=$query.stage mapStage=$query.mapStage',
    ({ query, dungeon: ref }) => {
      const id = DUNGEONS.find(({ name }) => name === query.dungeon)?.id ?? '';
      const q = { to: query.to, days: query.days, scope: query.scope ?? ('period' as const) };
      const period = isoPeriod(ref.period);

      it('trend', () => {
        // Always the view: the reference `recent` ignores scope too.
        const result = service.trend(id, { to: q.to, days: q.days, stage: query.stage });
        const { days, viewFrom, events, ...series } = ref.recent;
        expect(result.dataVersion).toBe(s.dataVersion);
        expectClose(
          {
            ...result,
            dataVersion: undefined,
            period: undefined,
            comparePeriod: undefined,
            compare: undefined,
          },
          {
            ...series,
            dataVersion: undefined,
            period: undefined,
            comparePeriod: undefined,
            compare: undefined,
            days: days.map(iso),
            viewFrom: iso(viewFrom),
            // The fixture's patches (2026-10-14, 2026-11-17), not the reference EVENTS.
            events: days.map(iso).includes('2026-11-17')
              ? [{ date: '2026-11-17', label: '대개편' }]
              : [],
          },
          'trend',
        );
        expect(result.period.to).toBe(iso(ref.recent.days[ref.recent.days.length - 1] ?? ''));
        expect(result.period.from).toBe(iso(viewFrom));
      });

      it('players', () => {
        const result = service.players(id, q);
        expectClose(
          { period: result.period, scope: result.scope, level: result.level, armor: result.armor },
          { period, scope: q.scope, level: withLow(ref.level), armor: withLow(ref.armor) },
          'players',
        );
      });

      it('flow', () => {
        const result = service.flow(id, { ...q, stage: query.stage });
        // The reference runType has no `n`: the API adds the runs (the four `c` slots), which are
        // the two daily averages times the days (each rounded to 1e-4, so Math.round is exact).
        const runsOf = (r: { nPerDay: number | null; shortPerDay: number | null }): number =>
          Math.round(((r.nPerDay ?? 0) + (r.shortPerDay ?? 0)) * ref.period.days);
        expectClose(
          {
            period: result.period,
            scope: result.scope,
            runType: result.runType,
            encPerRun: result.encPerRun,
            sankey: result.sankey,
            toFirst: result.toFirst,
            toNext: result.toNext,
          },
          {
            period,
            scope: q.scope,
            runType: withLow(ref.runType.map((r) => ({ ...r, n: runsOf(r) }))),
            encPerRun: withLow(ref.encPerRun),
            sankey: ref.sankey,
            toFirst: withLow(ref.toFirst),
            toNext: withLow(ref.toNext),
          },
          'flow',
        );
      });

      it('deaths', () => {
        const result = service.deaths(id, { ...q, stage: query.stage, mapStage: query.mapStage });
        const { layers, ...map } = ref.polar;
        expectClose(
          {
            period: result.period,
            scope: result.scope,
            deathRuns: result.deathRuns,
            map: result.map,
          },
          {
            period,
            scope: q.scope,
            deathRuns: ref.deathRuns,
            map: { ...map, layers: [0, 1, 2].map((l) => layers[String(l)]) },
          },
          'deaths',
        );
      });

      it('monsters', () => {
        const result = service.monsters(id, { ...q, stage: query.stage });
        expectClose(
          { period: result.period, scope: result.scope, rows: result.rows },
          {
            period,
            scope: q.scope,
            // The API leaves out `enc` and `ttkN` and adds the monster's name, role and grade.
            rows: ref.monTable.map(({ enc: _enc, ttkN: _ttkN, ...row }) => {
              const info = names.get(row.monster);
              return {
                ...row,
                name: info?.ko ?? row.monster,
                role: info?.role ?? null,
                grade: info?.tier ?? null,
              };
            }),
          },
          'monsters',
        );
      });
    },
  );

  it('대조 사례에 잘린 기간·전체 날짜·단계·지도 단계·몬스터 교전 동점·이름 없는 몬스터가 모두 있다', () => {
    const { cases } = reference;
    expect(cases.some(({ query, dungeon }) => dungeon.period.days < query.days)).toBe(true);
    expect(cases.some(({ query }) => query.scope === 'all')).toBe(true);
    expect(cases.some(({ query }) => query.stage !== undefined)).toBe(true);
    expect(
      cases.some(({ query }) => query.stage === undefined && query.mapStage !== undefined),
    ).toBe(true);
    expect(
      cases.some(({ query }) => query.stage !== undefined && query.mapStage !== undefined),
    ).toBe(true);
    expect(
      cases.some(({ dungeon }) => {
        const enc = dungeon.monTable.map((r) => r.enc);
        return new Set(enc).size < enc.length;
      }),
    ).toBe(true);
    expect(cases.some(({ dungeon }) => dungeon.monTable.some((r) => !names.has(r.monster)))).toBe(
      true,
    );
  });

  it('보스 소환물은 몬스터 표에서 빠진다', () => {
    const summons = reference.monsters.filter((m) => m.role === 'summon').map((m) => m.monster);
    expect(summons.length).toBeGreaterThan(0);
    reference.cases.forEach(({ query }) => {
      const id = DUNGEONS.find(({ name }) => name === query.dungeon)?.id ?? '';
      const { rows } = service.monsters(id, {
        to: query.to,
        days: query.days,
        scope: query.scope ?? 'period',
        stage: query.stage,
      });
      expect(rows.filter((r) => summons.includes(r.monster))).toEqual([]);
    });
  });

  it('없는 던전은 404', () => {
    expect(() => service.trend('castle', { to: '2026-11-20', days: 7 })).toThrow('없는 던전');
  });
});

/**
 * B (SCREEN_API_GUIDE.md 5장 「비교 기간」): each card's `compare` is what the card gives when it is
 * asked for B's dates as the view. Every period case of the reference, with the default B and with
 * a B chosen two days earlier.
 */
describe('던전 카드의 비교 기간 B = B 날짜로 부른 결과', () => {
  const end = (to: string): number => s.dayIndex.get(to) ?? -1;
  const periodCases = reference.cases.filter(({ query }) => (query.scope ?? 'period') === 'period');
  const withB = periodCases.flatMap(({ query }) => {
    const id = DUNGEONS.find(({ name }) => name === query.dungeon)?.id ?? '';
    const base = { id, query, to: query.to, days: query.days, stage: query.stage };
    // A B ending two days before the view, when it fits in the data.
    const hi = end(query.to) - query.days - 2;
    const chosen =
      hi - query.days + 1 >= 0
        ? [{ ...base, compareTo: reference.days[hi], compareDays: query.days, label: 'chosen' }]
        : [];
    return [{ ...base, compareTo: undefined, compareDays: undefined, label: 'default' }, ...chosen];
  });

  it('B가 있는 사례와 빈 사례가 모두 있다', () => {
    const results = withB.map((c) => service.players(c.id, { ...c, scope: 'period' }));
    expect(results.some((r) => r.compare !== null)).toBe(true);
    expect(results.some((r) => r.compare === null && r.comparePeriod === null)).toBe(true);
    expect(withB.some((c) => c.label === 'chosen')).toBe(true);
  });

  describe.each(withB)(
    '$query.dungeon to=$to days=$days stage=$stage B=$label',
    ({ id, stage, ...c }) => {
      const q = { to: c.to, days: c.days, compareTo: c.compareTo, compareDays: c.compareDays };
      const card = { ...q, scope: 'period' as const };
      const b = service.players(id, card).comparePeriod;
      // The same card asked for B as its view.
      const asView = { to: b?.to ?? '', days: b?.days ?? 0, scope: 'period' as const };

      it('trend: B 자기 날짜만(7일로 늘리지 않음), Day N 정렬', () => {
        const result = service.trend(id, { ...q, stage });
        expect(result.comparePeriod).toEqual(b);
        if (!b || !result.compare) {
          expect(result.compare).toBeNull();
          return;
        }
        const other = service.trend(id, { to: b.to, days: b.days, stage });
        const n = b.days;
        expect(result.compare.days).toHaveLength(n);
        expect(result.compare.days[0]).toBe(b.from);
        expect(result.compare).toEqual({
          days: other.days.slice(-n),
          enc: other.enc.slice(-n),
          runs: other.runs.slice(-n),
          death: other.death.slice(-n),
          deathN: other.deathN.slice(-n),
          events: other.events.filter(({ date }) => date >= b.from),
        });
      });

      it('players', () => {
        const result = service.players(id, card);
        if (!b) {
          expect(result.compare).toBeNull();
          return;
        }
        const { level, armor } = service.players(id, asView);
        expect(result.compare).toEqual({ level, armor });
      });

      it('flow', () => {
        const result = service.flow(id, { ...card, stage });
        if (!b) {
          expect(result.compare).toBeNull();
          return;
        }
        const { runType, encPerRun, sankey, toFirst, toNext } = service.flow(id, {
          ...asView,
          stage,
        });
        expect(result.compare).toEqual({ runType, encPerRun, sankey, toFirst, toNext });
      });

      it('deaths: B 지도는 A가 고른 단계', () => {
        const result = service.deaths(id, { ...card, stage });
        if (!b) {
          expect(result.compare).toBeNull();
          return;
        }
        const { deathRuns, map } = service.deaths(id, {
          ...asView,
          stage,
          mapStage: result.map.stage,
        });
        expect(result.compare).toEqual({ deathRuns, map });
        expect(result.compare?.map.stage).toBe(result.map.stage);
      });

      it('monsters: A의 행마다 몬스터 id로 맞춘 B 값', () => {
        const result = service.monsters(id, { ...card, stage });
        if (!b) {
          expect(result.compare).toBeNull();
          return;
        }
        const other = new Map(
          service
            .monsters(id, { ...asView, stage })
            .rows.map(({ name, role, grade, ...row }) => [row.monster, row]),
        );
        const none = { encPerDay: 0, death100: null, ttk: null, hp: null, level: null, low: true };
        expect(result.compare?.rows).toEqual(
          result.rows.map(({ monster }) => other.get(monster) ?? { monster, ...none }),
        );
      });
    },
  );

  it('A 행의 몬스터가 B에 없으면 그 행은 0과 null(low)로 남는다', () => {
    const cases = withB.map((c) => service.monsters(c.id, { ...c, scope: 'period' }));
    const missing = cases.some(
      (r) => r.compare?.rows.some((row) => row.encPerDay === 0 && row.low) ?? false,
    );
    expect(missing).toBe(true);
  });

  it('scope=all이면 B가 있어도 compare는 null', () => {
    const result = service.players('forest', { to: '2026-11-20', days: 7, scope: 'all' });
    expect(result.comparePeriod).toBeNull();
    expect(result.compare).toBeNull();
  });

  it.each(['period', 'all'] as const)('규칙을 어긴 B는 scope=%s여도 400', (scope) => {
    expect(() =>
      service.flow('forest', {
        to: '2026-11-20',
        days: 7,
        scope,
        compareTo: '2026-11-15',
        compareDays: 7,
      }),
    ).toThrow('잘못된 입력: compareTo, compareDays');
  });
});
