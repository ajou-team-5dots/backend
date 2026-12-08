import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { dailyRaw } from '../../test/fixtures/daily-raw.js';
import type { RawRow } from '../daily/daily-source.js';
import { buildSnapshot, type DailySnapshot } from '../daily/daily-snapshot.js';
import { dayWindow, previousWindow } from '../daily/period.js';
import { DUNGEONS } from '../daily/places.js';

import { buildDifficulty, buildOverview } from './overview-calc.js';

/**
 * Compares with the reference implementation: test/fixtures/reference/home.json holds random daily
 * tables (20 days) and period.py `home` run on them (make-home.py next to it).
 * Values may differ by one 1e-4 step (SCREEN_API_GUIDE.md 7장: rounding and summing order).
 */
interface ReferenceCase {
  query: { to: string; days: number; compareTo?: string; compareDays?: number };
  home: {
    period: unknown;
    trend: { days: string[]; kinds: Record<string, unknown> };
    diff: { view: unknown; cmp: unknown; rows: { scope: string; cells: unknown }[] };
    progress: Record<string, unknown> & { days: string[] };
    play: { kinds: Record<string, unknown> };
  };
}

interface Reference {
  days: string[];
  tables: Record<'run' | 'encd' | 'diff' | 'prog', RawRow[]>;
  cases: ReferenceCase[];
}

const reference = JSON.parse(
  await readFile(
    path.resolve(import.meta.dirname, '../../test/fixtures/reference/home.json'),
    'utf8',
  ),
) as Reference;

/** The fixture with the reference tables and days (the other tables' 11/01~03 rows still fit). */
const snapshot = (): DailySnapshot => {
  const raw = dailyRaw();
  raw.meta.days = reference.days.map((day, di) => ({ di, day, label: day.slice(5) }));
  raw.tables = { ...raw.tables, ...reference.tables };
  return buildSnapshot('2026-11-20 19:00:00.000', raw);
};

/** The reference output in API names: ISO dates, dungeonId keys, `all` for every dungeon. */
const iso = (label: unknown): unknown =>
  typeof label === 'string'
    ? reference.days.find((d) => d.slice(5).replace('-', '/') === label)
    : label;
const isoPeriod = (p: unknown): unknown =>
  p === null
    ? null
    : {
        ...(p as object),
        from: iso((p as { from: string }).from),
        to: iso((p as { to: string }).to),
      };
const byId = (kinds: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(DUNGEONS.map(({ id, name }) => [id, kinds[name]]));

/** Deep equality with numbers allowed to differ by one 1e-4 step. */
const expectClose = (actual: unknown, expected: unknown, at = ''): void => {
  if (typeof expected === 'number' && typeof actual === 'number') {
    expect(Math.abs(actual - expected), at).toBeLessThanOrEqual(1e-4 + 1e-9);
    return;
  }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    expect(actual.length, at).toBe(expected.length);
    expected.forEach((e, i) => {
      expectClose(actual[i], e, `${at}[${i}]`);
    });
    return;
  }
  if (
    expected !== null &&
    typeof expected === 'object' &&
    actual !== null &&
    typeof actual === 'object'
  ) {
    expect(Object.keys(actual).sort(), at).toEqual(Object.keys(expected).sort());
    Object.entries(expected).forEach(([key, e]) => {
      expectClose((actual as Record<string, unknown>)[key], e, `${at}.${key}`);
    });
    return;
  }
  expect(actual, at).toEqual(expected);
};

const argsOf = (s: DailySnapshot, query: ReferenceCase['query']) => {
  const end = s.dayIndex.get(query.to) ?? -1;
  const view = dayWindow(end, query.days);
  const compare =
    query.compareTo === undefined || query.compareDays === undefined
      ? previousWindow(end, query.days)
      : dayWindow(s.dayIndex.get(query.compareTo) ?? -1, query.compareDays);
  return { view, compare };
};

describe('메인 화면 계산 (기준 구현 period.py home과 대조)', () => {
  const s = snapshot();

  describe.each(reference.cases)('to=$query.to days=$query.days', ({ query, home }) => {
    const { view, compare } = argsOf(s, query);

    it('GET /overview', () => {
      const { dataVersion, period, trend, progress, play } = buildOverview(s, { view });
      expect(dataVersion).toBe(s.dataVersion);
      expectClose(period, isoPeriod(home.period), 'period');
      expectClose(
        { days: trend.days, kinds: trend.kinds },
        { days: home.trend.days.map(iso), kinds: byId(home.trend.kinds) },
        'trend',
      );
      // The API leaves out the reference's killLabels·mineLabels (the screen has the names).
      const { killLabels, mineLabels, ...counts } = home.progress;
      expect([killLabels, mineLabels]).toEqual([
        ['필드', '1단계', '2단계', '3단계', '4단계', '5단계'],
        ['일반', '고급', '희귀', '유일'],
      ]);
      expectClose(progress, { ...counts, days: home.progress.days.map(iso) }, 'progress');
      expectClose(play, { kinds: byId(home.play.kinds) }, 'play');
    });

    it('GET /overview/difficulty', () => {
      const result = buildDifficulty(s, { view, compare });
      expectClose(
        { period: result.period, compare: result.compare, rows: result.rows },
        {
          period: isoPeriod(home.diff.view),
          compare: isoPeriod(home.diff.cmp),
          rows: home.diff.rows.map(({ scope, cells }) => ({
            scope: DUNGEONS.find(({ name }) => name === scope)?.id ?? 'all',
            cells,
          })),
        },
        'difficulty',
      );
    });
  });

  it('추이의 events는 가로축 안 패치만(기준 구현에는 없고 API가 더한다)', () => {
    // The fixture's patches: 2026-10-14 and 2026-11-17.
    expect(buildOverview(s, { view: dayWindow(19, 7) }).trend.events).toEqual([
      { date: '2026-11-17', label: '대개편' },
    ]);
    expect(buildOverview(s, { view: dayWindow(9, 7) }).trend.events).toEqual([]);
  });

  it('대조 사례에 잘린 기간·빈 비교 기간·직접 고른 비교 기간이 모두 있다', () => {
    const kinds = reference.cases.map(({ query, home }) => ({
      cut: (home.period as { days: number }).days < query.days,
      emptyCompare: home.diff.cmp === null,
      chosen: query.compareTo !== undefined,
    }));
    expect(kinds.some((k) => k.cut)).toBe(true);
    expect(kinds.some((k) => k.emptyCompare)).toBe(true);
    expect(kinds.some((k) => k.chosen)).toBe(true);
  });
});
