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
          { ...result, dataVersion: undefined, period: undefined },
          {
            ...series,
            dataVersion: undefined,
            period: undefined,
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
