import { Logger } from '@nestjs/common';
import { dailyRaw } from '../../test/fixtures/daily-raw.js';

import type { RawRow } from '../daily/daily-source.js';
import { buildSnapshot, type DailySnapshot } from '../daily/daily-snapshot.js';
import type { DailyStore } from '../daily/daily-store.service.js';

import { buildCatalog, CatalogService } from './catalog.service.js';

const VERSION = '2026-11-03 19:00:00.000';

/**
 * The fixture plus mon rows for the list rules. Encounters over all days:
 * small_zombie 89 (숲|3 30 · 필드|0 20 from day 2 · 광산|4 20 from day 3 · 종류 모름|1 19),
 * tie_b 30 (day 1), aaa 30 (day 3 only), few 29.
 */
const snapshot = (): DailySnapshot => {
  const raw = dailyRaw();
  const [base] = raw.tables.mon;
  const mon = (day: string, monster: string, place: string, enc: number): RawRow => ({
    ...base,
    day,
    monster,
    place,
    enc: String(enc),
  });
  raw.tables.mon.push(
    mon('2026-11-02', 'small_zombie', '필드|0', 20),
    mon('2026-11-02', 'small_zombie', '종류 모름|1', 19),
    // Ties with 필드|0 (20) but is met a day later, although '광산' sorts before '필드'.
    mon('2026-11-03', 'small_zombie', '광산|4', 20),
    mon('2026-11-01', 'tie_b', '광산|4', 30),
    mon('2026-11-03', 'aaa', '네더|2', 15),
    mon('2026-11-03', 'aaa', '광산|2', 15),
    mon('2026-11-02', 'few', '숲|2', 29),
  );
  raw.meta.patches.push({ day: '2026-11-02', label: '중간 패치' });
  return buildSnapshot(VERSION, raw);
};

describe('buildCatalog', () => {
  it('날짜는 meta_days 전체, 던전은 4종 2~5단계', () => {
    const catalog = buildCatalog(snapshot());
    expect(catalog.dataVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(catalog.dates).toEqual({
      from: '2026-11-01',
      to: '2026-11-03',
      list: ['2026-11-01', '2026-11-02', '2026-11-03'],
    });
    expect(catalog.dungeons).toEqual([
      { id: 'forest', name: '숲', stages: [2, 3, 4, 5] },
      { id: 'mountain', name: '바위산', stages: [2, 3, 4, 5] },
      { id: 'mine', name: '광산', stages: [2, 3, 4, 5] },
      { id: 'nether', name: '네더', stages: [2, 3, 4, 5] },
    ]);
  });

  it('패치는 데이터 범위 안의 것만', () => {
    // The fixture's 10/14 and 11/17 patches fall outside 11/01~11/03.
    expect(buildCatalog(snapshot()).patches).toEqual([{ date: '2026-11-02', label: '중간 패치' }]);
  });

  it('몬스터는 교전 30회 이상, 많은 순, 같으면 집계표에서 먼저 나온 순', () => {
    const ids = buildCatalog(snapshot()).monsters.map(({ id }) => id);
    // tie_b (11/01) comes before aaa (11/03) although 'aaa' sorts first by name.
    expect(ids).toEqual(['small_zombie', 'tie_b', 'aaa']);
  });

  it('장소는 20회 이상, 많은 순, 같으면 먼저 나온 순', () => {
    const { monsters } = buildCatalog(snapshot());
    expect(monsters[0]?.places).toEqual([
      { area: 'forest', stage: 3 },
      { area: 'field', stage: 0 },
      { area: 'mine', stage: 4 },
    ]);
    // aaa: 15 + 15 at two places, neither reaches 20.
    expect(monsters[2]?.places).toEqual([]);
  });

  it('API가 정하지 않은 장소(필드 3단계 등)는 장소 목록에서 뺀다', () => {
    const raw = dailyRaw();
    const [base] = raw.tables.mon;
    raw.tables.mon.push({ ...base, day: '2026-11-02', place: '필드|3', enc: '25' });
    const [zombie] = buildCatalog(buildSnapshot(VERSION, raw)).monsters;
    expect(zombie?.places).toEqual([{ area: 'forest', stage: 3 }]);
  });

  it('이름·역할·등급은 meta_monsters에서, 없으면 id와 null', () => {
    const [zombie, , aaa] = buildCatalog(snapshot()).monsters;
    expect(zombie).toMatchObject({ name: '작은 좀비', role: 'mob', grade: 'weak' });
    expect(aaa).toMatchObject({ name: 'aaa', role: null, grade: null });
  });

  it('응답에 플레이어 번호가 없다', () => {
    expect(JSON.stringify(buildCatalog(snapshot()))).not.toContain('18446744073709551615');
  });
});

describe('CatalogService', () => {
  it('스냅숏마다 한 번 만들고, 같은 스냅숏이면 같은 (얼린) 객체를 준다', () => {
    let current = snapshot();
    const store = { current: () => current } as unknown as DailyStore;
    const service = new CatalogService(store);
    const first = service.get();
    expect(service.get()).toBe(first);
    expect(Object.isFrozen(first.monsters[0]?.places)).toBe(true);

    current = buildSnapshot('2026-11-04 19:00:00.000', dailyRaw());
    const next = service.get();
    expect(next).not.toBe(first);
    expect(next.dataVersion).not.toBe(first.dataVersion);
  });

  it('API 모양으로 바꿀 수 없어 뺀 장소는 개수만 경고로 남긴다', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const raw = dailyRaw();
    const [base] = raw.tables.mon;
    raw.tables.mon.push({ ...base, day: '2026-11-02', place: '필드|3', enc: '25' });
    const current = buildSnapshot(VERSION, raw);
    const service = new CatalogService({ current: () => current } as unknown as DailyStore);
    service.get();
    service.get(); // built once per snapshot, so warned once
    expect(warn).toHaveBeenCalledOnce();
    const logged = warn.mock.calls.flat().join(' ');
    expect(logged).toContain('1개');
    expect(logged).not.toContain('필드');
    expect(logged).not.toContain('small_zombie');
    warn.mockRestore();
  });

  it('뺀 장소가 없으면 경고하지 않는다', () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const current = snapshot();
    new CatalogService({ current: () => current } as unknown as DailyStore).get();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
