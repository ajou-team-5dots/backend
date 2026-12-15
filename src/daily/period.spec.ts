import type { DailySnapshot } from './daily-snapshot.js';
import {
  COMPARE_ERROR,
  compareFields,
  dayIndexes,
  dayWindow,
  periodOf,
  resolveCompare,
} from './period.js';

/** 20 days, 2026-11-01 (index 0) .. 2026-11-20 (index 19). */
const DAYS = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
const snapshot = { dayIndex: new Map(DAYS.map((d, i) => [d, i])) } as unknown as DailySnapshot;

describe('기간 계산 (period.py window·dlabel)', () => {
  it('끝 날짜에서 앞으로 n일, 첫날 앞은 잘린다', () => {
    expect(dayWindow(10, 7)).toEqual({ lo: 4, hi: 10 });
    expect(dayWindow(2, 7)).toEqual({ lo: 0, hi: 2 });
    expect(dayIndexes(dayWindow(2, 7))).toEqual([0, 1, 2]);
  });

  it('기간을 날짜로', () => {
    const days = ['2026-11-01', '2026-11-02', '2026-11-03'];
    expect(periodOf(days, { lo: 1, hi: 2 })).toEqual({
      from: '2026-11-02',
      to: '2026-11-03',
      days: 2,
    });
  });
});

describe('비교 기간 B (resolveCompare)', () => {
  it('값이 없으면 조회 기간 바로 앞 같은 일수', () => {
    // A = 11-14..11-20 (13..19) → B = 11-07..11-13 (6..12).
    expect(resolveCompare(snapshot, 19, 7, {})).toEqual({ lo: 6, hi: 12 });
    // A = 11-08..11-14 → B = 11-01..11-07: exactly fits.
    expect(resolveCompare(snapshot, 13, 7, {})).toEqual({ lo: 0, hi: 6 });
  });

  it('기본 B가 데이터 첫날 앞으로 잘리면 빈 B(일수가 A와 달라지므로)', () => {
    expect(resolveCompare(snapshot, 12, 7, {})).toBeUndefined();
    expect(resolveCompare(snapshot, 2, 7, {})).toBeUndefined();
  });

  it('규칙을 지킨 B는 그대로 쓴다(바로 앞이 아니어도 됨)', () => {
    expect(resolveCompare(snapshot, 19, 7, { compareTo: '2026-11-07', compareDays: 7 })).toEqual({
      lo: 0,
      hi: 6,
    });
    // B ends the day before A starts.
    expect(resolveCompare(snapshot, 19, 3, { compareTo: '2026-11-16', compareDays: 3 })).toEqual({
      lo: 13,
      hi: 15,
    });
  });

  it.each([
    ['일수가 A와 다름', 19, 7, '2026-11-10', 5],
    ['A와 하루 겹침', 19, 7, '2026-11-14', 7],
    ['A 안에 있음', 19, 7, '2026-11-18', 2],
    ['A보다 뒤', 9, 3, '2026-11-20', 3],
    ['데이터 첫날 앞으로 잘림', 19, 7, '2026-11-05', 7],
    ['A가 첫날부터라 앞에 자리가 없음', 2, 7, '2026-11-01', 7],
  ])('400: %s', (_label, end, days, compareTo, compareDays) => {
    expect(() => resolveCompare(snapshot, end, days, { compareTo, compareDays })).toThrow(
      COMPARE_ERROR,
    );
  });

  it('데이터에 없는 compareTo는 그 필드만 밝히는 400', () => {
    expect(() =>
      resolveCompare(snapshot, 19, 7, { compareTo: '2026-10-01', compareDays: 7 }),
    ).toThrow('잘못된 입력: compareTo');
  });

  it('compareFields: 빈 B면 둘 다 null, 아니면 B 날짜와 B로 만든 값', () => {
    const build = vi.fn(({ lo, hi }: { lo: number; hi: number }) => hi - lo);
    expect(compareFields(DAYS, undefined, build)).toEqual({ comparePeriod: null, compare: null });
    expect(build).not.toHaveBeenCalled();
    expect(compareFields(DAYS, { lo: 6, hi: 12 }, build)).toEqual({
      comparePeriod: { from: '2026-11-07', to: '2026-11-13', days: 7 },
      compare: 6,
    });
  });
});
