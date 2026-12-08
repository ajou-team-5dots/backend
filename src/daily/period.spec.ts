import { dayIndexes, dayWindow, periodOf, previousWindow } from './period.js';

describe('기간 계산 (period.py window·prev_window·dlabel)', () => {
  it('끝 날짜에서 앞으로 n일, 첫날 앞은 잘린다', () => {
    expect(dayWindow(10, 7)).toEqual({ lo: 4, hi: 10 });
    expect(dayWindow(2, 7)).toEqual({ lo: 0, hi: 2 });
    expect(dayIndexes(dayWindow(2, 7))).toEqual([0, 1, 2]);
  });

  it('비교 기간 기본값은 바로 앞 같은 길이, 앞에 날짜가 없으면 빈 기간', () => {
    expect(previousWindow(10, 7)).toEqual({ lo: 0, hi: 3 });
    expect(previousWindow(13, 7)).toEqual({ lo: 0, hi: 6 });
    // e − n = 0: one day before the view (cut to that day), as period.py.
    expect(previousWindow(7, 7)).toEqual({ lo: 0, hi: 0 });
    expect(previousWindow(6, 7)).toBeUndefined();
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
