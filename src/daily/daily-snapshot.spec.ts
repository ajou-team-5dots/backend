import { dailyRaw } from '../../test/fixtures/daily-raw.js';
import { EMPTY_GROUP } from '../lib/range-agg/index.js';
import { buildSnapshot, CALC_VERSION, DailyLoadError } from './daily-snapshot.js';

const VERSION = '2026-11-03 19:00:00.000';

const loadError = (run: () => unknown): DailyLoadError => {
  try {
    run();
  } catch (error) {
    if (error instanceof DailyLoadError) {
      return error;
    }
    throw error;
  }
  throw new Error('DailyLoadError가 나지 않음');
};

describe('buildSnapshot', () => {
  it('날짜를 순번으로, 문자열 숫자를 숫자로 바꿔 range-agg에 넣는다', () => {
    const { aggregator, dayIndex, meta, rowCount } = buildSnapshot(VERSION, dailyRaw());
    expect(meta.days).toEqual(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(meta.dayLabels).toEqual(['11/01', '11/02', '11/03']);
    expect(dayIndex.get('2026-11-02')).toBe(1);
    expect(rowCount).toBe(12);

    // stage는 숫자여야 eq 조건이 맞는다(문자열이면 오류 없이 0이 나온다).
    const [stage3] = aggregator.agg({
      table: 'encd',
      days: { lo: 0, hi: 2 },
      where: [{ col: 'stage', op: 'eq', value: 3 }],
      by: [],
      sums: ['enc', 'deaths'],
    });
    expect(stage3?.n('enc')).toBe(30);
    expect(stage3?.n('deaths')).toBe(3);

    const [run] = aggregator.agg({
      table: 'run',
      days: { lo: 0, hi: 0 },
      by: [],
      sums: ['n', 'c'],
    });
    expect(run?.n('n')).toBe(4);
    expect(run?.v('c')).toEqual([1, 1, 1, 1]);
  });

  it('분포(Map)를 값 순서의 [값, 건수, …]로 바꾼다', () => {
    const { aggregator } = buildSnapshot(VERSION, dailyRaw());
    const [diff] = aggregator.agg({ table: 'diff', days: { lo: 0, hi: 2 }, by: [] });
    expect(diff?.hist('ttk').total()).toBe(3);
    expect(diff?.hist('ttk').median()).toBe(15);
    const [mon] = aggregator.agg({ table: 'mon', days: { lo: 0, hi: 2 }, by: [] });
    expect(mon?.hist('durK', 'durU').total()).toBe(30);
  });

  it('2^53을 넘는 플레이어 해시도 서로 다른 사람으로 센다', () => {
    const { aggregator } = buildSnapshot(VERSION, dailyRaw());
    const [all] = aggregator.agg({
      table: 'monb',
      days: { lo: 0, hi: 2 },
      by: [],
      distinct: ['pl'],
    });
    expect(all?.distinct('pl')).toBe(3);
  });

  it('daily_atk의 빈 쪽(NULL) 값은 0으로 더한다', () => {
    const raw = dailyRaw();
    const [atk] = raw.tables.atk;
    if (atk) {
      atk.use = null;
    }
    const [group] = buildSnapshot(VERSION, raw).aggregator.agg({
      table: 'atk',
      days: { lo: 0, hi: 2 },
      by: [],
      sums: ['use', 'hit'],
    });
    expect(group?.n('use')).toBe(0);
    expect(group?.n('hit')).toBe(5);
  });

  it('daily_atk 밖의 NULL 값은 형식 오류로 읽기를 멈춘다', () => {
    const raw = dailyRaw();
    const [mon] = raw.tables.mon;
    if (mon) {
      mon.enc = null;
    }
    expect(loadError(() => buildSnapshot(VERSION, raw)).message).toContain(
      'mart.daily_mon.enc: 숫자가 아님',
    );
  });

  it('메타를 읽는다: 이름 없는 몬스터는 id, NULL 설정값·드롭은 빼고, 패치는 오래된 순', () => {
    const { meta } = buildSnapshot(VERSION, dailyRaw());
    expect(meta.monsters.get('small_zombie')).toEqual({
      name: '작은 좀비',
      role: 'mob',
      grade: 'weak',
    });
    expect(meta.monsters.get('mystery')).toEqual({ name: 'mystery', role: null, grade: null });
    expect(meta.abilities.get('bite')).toEqual({ kind: 'melee', kindKo: '근접', label: '물기' });
    expect(meta.codex.get('small_zombie')).toEqual({ maxHp: 20, attackDamage: 3.5 });
    expect(meta.patches.map((p) => p.date)).toEqual(['2026-10-14', '2026-11-17']);
    expect(meta.drops.get('small_zombie')).toEqual({
      kills: 25,
      items: [{ name: '뼈', rarity: 'common', p: 0.5, q: 1.2 }],
    });
  });

  it('dataVersion은 12자 hex이고 갱신 시각·메타가 바뀌면 바뀐다', () => {
    const base = buildSnapshot(VERSION, dailyRaw()).dataVersion;
    expect(base).toMatch(/^[0-9a-f]{12}$/);
    expect(buildSnapshot(VERSION, dailyRaw()).dataVersion).toBe(base);
    expect(buildSnapshot('2026-11-04 19:00:00.000', dailyRaw()).dataVersion).not.toBe(base);
    const renamed = dailyRaw();
    const [monster] = renamed.meta.monsters;
    if (monster) {
      monster.ko = '꼬마 좀비';
    }
    expect(buildSnapshot(VERSION, renamed).dataVersion).not.toBe(base);
    expect(CALC_VERSION).not.toBe('');
  });

  it('버전에 쓰지 않는 값과 플레이어 번호를 스냅숏에 남기지 않는다', () => {
    const snapshot = buildSnapshot(VERSION, dailyRaw());
    const text = JSON.stringify(snapshot, (_key, value: unknown) =>
      value instanceof Map ? [...value] : value,
    );
    expect(text).not.toContain('18446744073709551615');
  });

  describe('읽기 실패', () => {
    it('meta_days 날짜에 빈틈이 있으면', () => {
      const raw = dailyRaw();
      raw.meta.days[2] = { di: 2, day: '2026-11-04', label: '11/04' };
      expect(loadError(() => buildSnapshot(VERSION, raw)).message).toContain('mart.meta_days.day');
    });

    it('meta_days 순번이 0부터 이어지지 않으면', () => {
      const raw = dailyRaw();
      raw.meta.days = raw.meta.days.map((row) => ({ ...row, di: Number(row.di) + 1 }));
      expect(loadError(() => buildSnapshot(VERSION, raw)).message).toContain('mart.meta_days.di');
    });

    it('집계표 날짜 범위가 meta_days와 다르면', () => {
      const raw = dailyRaw();
      raw.tables.prog = [{ ...raw.tables.prog[0], day: '2026-11-02' }];
      expect(loadError(() => buildSnapshot(VERSION, raw)).message).toContain('첫날~마지막 날');
    });

    it('집계표나 메타 뷰가 비어 있으면', () => {
      const emptyTable = dailyRaw();
      emptyTable.tables.unl = [];
      expect(loadError(() => buildSnapshot(VERSION, emptyTable)).message).toContain(
        'mart.daily_unl',
      );
      const emptyMeta = dailyRaw();
      emptyMeta.meta.patches = [];
      expect(loadError(() => buildSnapshot(VERSION, emptyMeta)).message).toContain(
        'mart.meta_patches',
      );
    });

    it('플레이어 번호가 문자열이 아니면(이미 반올림됐을 수 있음) 값 없이 알린다', () => {
      const raw = dailyRaw();
      const [row] = raw.tables.monb;
      if (row) {
        row.pl = [2 ** 60, 7];
      }
      const { message } = loadError(() => buildSnapshot(VERSION, raw));
      expect(message).toContain('mart.daily_monb.pl');
      expect(message).toContain('number');
      expect(message).not.toContain(String(2 ** 60).slice(0, 8));
    });

    it('숫자가 아닌 값은 표·열 이름만 알리고 값은 되풀이하지 않는다', () => {
      const raw = dailyRaw();
      const [row] = raw.tables.mon;
      if (row) {
        row.enc = 'g1secretwalletaddress';
      }
      const { message } = loadError(() => buildSnapshot(VERSION, raw));
      expect(message).toContain('mart.daily_mon.enc');
      expect(message).not.toContain('g1secret');
    });
  });

  it('행이 없는 묶음은 EMPTY_GROUP으로 채울 수 있다', () => {
    const { aggregator } = buildSnapshot(VERSION, dailyRaw());
    const groups = aggregator.agg({ table: 'encd', days: { lo: 2, hi: 2 }, by: [] });
    expect(groups[0] ?? EMPTY_GROUP).toBe(EMPTY_GROUP);
  });
});
