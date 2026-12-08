import type { DailyRawData, DailySource } from '../../src/daily/daily-source.js';

/**
 * A tiny, consistent set of daily tables and meta views (3 days, 2026-11-01..03), shaped like
 * ClickHouse JSONEachRow output: (U)Int64 as strings, Map as {"value": "count"}, Date as text.
 * Player hashes are made up. Every call returns a fresh copy the caller may edit.
 */
export const dailyRaw = (): DailyRawData => ({
  tables: {
    run: [
      {
        day: '2026-11-01',
        kind: '숲',
        stage: '3',
        n: '4',
        died: '1',
        encR: '40',
        c: ['1', '1', '1', '1'],
        lb: ['0', '1', '1', '1', '1'],
        ab: ['1', '2', '1'],
        eb: ['1', '1', '1', '1'],
        pm: ['1', '0', '0', '0', '0', '1', '0', '0'],
        nf: '1',
        tf: ['1', '1', '1', '0'],
        tg: ['0', '1', '1', '1', '1'],
      },
    ],
    encd: [
      { day: '2026-11-01', kind: '숲', stage: '3', enc: '10', deaths: '1' },
      { day: '2026-11-02', kind: '숲', stage: '3', enc: '20', deaths: '2' },
      { day: '2026-11-02', kind: '숲', stage: '4', enc: '5', deaths: '0' },
    ],
    diff: [
      {
        day: '2026-11-01',
        scope: '던전 전체',
        enc: '10',
        deaths: '1',
        kills: '8',
        hpSum: 12.5,
        hpN: '9',
        ttk: { '15': '2', '5': '1' },
      },
    ],
    prog: [{ day: '2026-11-03', kill: ['1', '0', '0', '2', '0', '0'], mine: ['3', '0', '1', '0'] }],
    polar: [
      {
        day: '2026-11-02',
        kind: '숲',
        stage: '3',
        layer: '2',
        cells: Array.from({ length: 60 }, (_, i) => (i === 13 ? '2' : '0')),
      },
    ],
    mon: [
      {
        day: '2026-11-01',
        monster: 'small_zombie',
        place: '숲|3',
        enc: '30',
        kills: '25',
        deaths: '2',
        solo: '20',
        hpSum: 40.25,
        hpN: '28',
        ttk: { '30': '10', '10': '10' },
        lvl: { '55': '30' },
        durK: { '20': '25' },
        durU: { '40': '5' },
        tbK: ['0', '0', '5', '10', '10', '0', '0', '0', '0'],
        tbU: ['0', '0', '0', '0', '5', '0', '0', '0', '0'],
        c11: ['2', '1', '1', '0', '1', '0'],
      },
    ],
    monb: [
      {
        day: '2026-11-01',
        monster: 'small_zombie',
        place: '숲|3',
        dim: 'wi',
        band: '2',
        enc: '12',
        kills: '10',
        deaths: '1',
        dur: { '20': '12' },
        // Above 2^53: Number() would turn both into the same value.
        pl: ['18446744073709551614', '18446744073709551615', '7'],
      },
      {
        day: '2026-11-02',
        monster: 'small_zombie',
        place: '숲|3',
        dim: 'wi',
        band: '2',
        enc: '3',
        kills: '3',
        deaths: '0',
        dur: { '10': '3' },
        pl: ['7'],
      },
    ],
    atk: [
      {
        day: '2026-11-01',
        monster: 'small_zombie',
        place: '숲|3',
        ability: 'bite',
        use: '6',
        hitUse: '4',
        hit: '5',
        multi: '1',
        ev: '6',
        ta: ['4', '1', '0', '0'],
        pctSum: 51.5,
        pct1Sum: 40.25,
        dmg: '33',
        kill: '1',
      },
    ],
    unl: [{ day: '2026-11-02', monster: 'small_zombie', place: '숲|3', unl: ['2', '1'] }],
  },
  meta: {
    days: [
      { di: 0, day: '2026-11-01', label: '11/01' },
      { di: 1, day: '2026-11-02', label: '11/02' },
      { di: 2, day: '2026-11-03', label: '11/03' },
    ],
    abilities: [{ ability: 'bite', kind: 'melee', kindKo: '근접', label: '물기' }],
    monsters: [
      { monster: 'small_zombie', ko: '작은 좀비', role: 'mob', tier: 'weak' },
      { monster: 'mystery', ko: null, role: null, tier: null },
    ],
    codex: [{ monster: 'small_zombie', maxHp: 20, attackDamage: 3.5, pursuitRange: null }],
    patches: [
      { day: '2026-11-17', label: '대개편' },
      { day: '2026-10-14', label: 'HP 상향' },
    ],
    drops: [
      {
        monster: 'small_zombie',
        kills: '25',
        i: '1',
        name: '썩은 살점',
        rarity: 'common',
        p: null,
        q: null,
      },
      {
        monster: 'small_zombie',
        kills: '25',
        i: '0',
        name: '뼈',
        rarity: 'common',
        p: 0.5,
        q: 1.2,
      },
    ],
  },
});

/** A DailySource over fixed data. Change `version` or `data` to simulate the 04:00 rebuild. */
export class FakeDailySource implements DailySource {
  constructor(
    public version = '2026-11-03 19:00:00.000',
    public data: DailyRawData = dailyRaw(),
  ) {}

  readVersion(): Promise<string> {
    return Promise.resolve(this.version);
  }

  readAll(): Promise<DailyRawData> {
    return Promise.resolve(this.data);
  }
}
