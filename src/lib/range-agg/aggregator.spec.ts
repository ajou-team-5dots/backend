import { HIST_VALUE_MAX, HIST_VALUE_MIN, RangeAggregator } from './aggregator.js';
import type { AggSpec, Cell, DailyTable, Group, KeyValue } from './types.js';

// The index against a plain row-by-row loop over the same random table: every group, every
// measure, every option. Made-up keys and ids only.

const prng = (seed: number): (() => number) => {
  let a = seed;
  return () => {
    a = (a * 16_807) % 2_147_483_647;
    return (a - 1) / 2_147_483_646;
  };
};

const DAYS = 12;
const rnd = prng(11);
const int = (max: number): number => Math.floor(rnd() * (max + 1));

const table: DailyTable = {
  name: 't',
  keys: ['day', 'unit', 'zone', 'band'],
  meas: [
    ['count', 'n'],
    ['weight', 'n'],
    ['slots', 'v'],
    ['dur', 'h'],
    ['dur2', 'h'],
    ['ids', 's'],
  ],
  rows: [],
};
for (let d = 0; d < DAYS; d += 1) {
  ['u_a', 'u_b', 'u_c', 'u_d'].forEach((unit) => {
    ['z1', 'z2', 'x_out'].forEach((zone) => {
      [0, 1, 2].forEach((band) => {
        if (rnd() < 0.55) {
          const hist = (max: number): number[] =>
            [...new Set(Array.from({ length: 1 + int(4) }, () => int(max)))]
              .sort((x, y) => x - y)
              .flatMap((v) => [v, 1 + int(3)]);
          table.rows.push([
            d,
            unit,
            zone,
            band,
            int(30),
            rnd() * 10,
            [int(5), int(5), int(5)],
            hist(60),
            hist(90),
            [...new Set(Array.from({ length: int(5) }, () => 1 + int(15)))],
          ]);
        }
      });
    });
  });
}
// Rows arrive in any order.
table.rows.sort(() => rnd() - 0.5);

interface Expected {
  key: KeyValue[];
  n: Record<string, number>;
  v: Record<string, number[]>;
  hist: Record<string, Map<number, number>>;
  ids: Set<number>;
  first: Cell[];
}

const at = (name: string): number => table.keys.indexOf(name);
const measureAt = (name: string): number =>
  table.keys.length + table.meas.findIndex(([m]) => m === name);

/** Compare rows by (day, key...) as a sorted table would order them. */
const rowOrder = (a: Cell[], b: Cell[]): number => {
  for (let i = 0; i < table.keys.length; i += 1) {
    const x = a[i] as KeyValue;
    const y = b[i] as KeyValue;
    if (x !== y) {
      if (typeof x === 'number' && typeof y === 'number') return x - y;
      return String(x) < String(y) ? -1 : 1;
    }
  }
  return 0;
};

const naive = (spec: AggSpec): Expected[] => {
  if (!spec.days) return [];
  const { lo, hi } = spec.days;
  const groups = new Map<string, Expected>();
  table.rows.forEach((row) => {
    const day = Number(row[0]);
    if (day < lo || day > hi) return;
    const ok = (spec.where ?? []).every((c) => {
      const value = row[at(c.col)] as KeyValue;
      switch (c.op) {
        case 'eq':
          return value === c.value;
        case 'ne':
          return value !== c.value;
        case 'in':
          return c.values.includes(value);
        case 'notIn':
          return !c.values.includes(value);
        default:
          return !String(value).startsWith(c.value);
      }
    });
    if (!ok) return;
    const key = spec.by.map((c) => row[at(c)] as KeyValue);
    const id = JSON.stringify(key);
    let g = groups.get(id);
    if (!g) {
      g = { key, n: {}, v: {}, hist: {}, ids: new Set(), first: row };
      groups.set(id, g);
    }
    if (rowOrder(row, g.first) < 0) g.first = row;
    (spec.sums ?? []).forEach((m) => {
      const cell = row[measureAt(m)];
      if (Array.isArray(cell)) {
        g.v[m] = (g.v[m] ?? cell.map(() => 0)).map((x, i) => x + (cell[i] ?? 0));
      } else {
        g.n[m] = (g.n[m] ?? 0) + Number(cell);
      }
    });
    ['dur', 'dur2'].forEach((m) => {
      const flat = row[measureAt(m)] as number[];
      const h = g.hist[m] ?? new Map<number, number>();
      for (let i = 0; i < flat.length; i += 2) {
        h.set(flat[i] ?? 0, (h.get(flat[i] ?? 0) ?? 0) + (flat[i + 1] ?? 0));
      }
      g.hist[m] = h;
    });
    (row[measureAt('ids')] as number[]).forEach((x) => g.ids.add(x));
  });
  let out = [...groups.values()];
  if (spec.having) {
    const { min, orKey } = spec.having;
    out = out.filter(
      (g) =>
        Object.entries(min).every(([m, x]) => (g.n[m] ?? 0) >= x) ||
        (orKey !== undefined && g.key[spec.by.indexOf(orKey.col)] === orKey.value),
    );
  }
  if (spec.ordered) out.sort((a, b) => rowOrder(a.first, b.first));
  return out;
};

const medianOf = (h: Map<number, number>, scale = 1): number | null => {
  const total = [...h.values()].reduce((a, b) => a + b, 0);
  if (!total) return null;
  const sorted = [...h.entries()]
    .sort((a, b) => a[0] - b[0])
    .flatMap(([v, c]) => Array<number>(c).fill(v));
  const lo = sorted[Math.floor((total - 1) / 2)] ?? 0;
  const hi = sorted[Math.floor(total / 2)] ?? 0;
  return (lo + hi) / 2 / scale;
};

const merge = (...hs: (Map<number, number> | undefined)[]): Map<number, number> => {
  const out = new Map<number, number>();
  hs.forEach((h) => h?.forEach((c, v) => out.set(v, (out.get(v) ?? 0) + c)));
  return out;
};

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));

const check = (agg: RangeAggregator, spec: AggSpec): string[] => {
  const got = agg.agg(spec);
  const want = naive(spec);
  const problems: string[] = [];
  const label = JSON.stringify(spec);
  if (got.length !== want.length) return [`${label}: groups ${got.length} vs ${want.length}`];
  const byKey = new Map(got.map((g: Group) => [JSON.stringify(spec.by.map((c) => g.key(c))), g]));
  want.forEach((w, i) => {
    const id = JSON.stringify(w.key);
    const g = spec.ordered ? got[i] : byKey.get(id);
    if (!g || JSON.stringify(spec.by.map((c) => g.key(c))) !== id) {
      problems.push(`${label}: group ${id} missing or out of order`);
      return;
    }
    (spec.sums ?? []).forEach((m) => {
      if (m === 'slots') {
        const a = g.v(m);
        const b = w.v[m] ?? [];
        if (a.length !== b.length || a.some((x, j) => !close(x, b[j] ?? 0)))
          problems.push(`${id} ${m}`);
      } else if (!close(g.n(m), w.n[m] ?? 0)) {
        problems.push(`${id} ${m}: ${g.n(m)} vs ${w.n[m]}`);
      }
    });
    [['dur'], ['dur2'], ['dur', 'dur2']].forEach((ms) => {
      const h = merge(...ms.map((m) => w.hist[m]));
      const mine = g.hist(...ms);
      if (mine.median(10) !== medianOf(h, 10)) problems.push(`${id} median ${ms.join('+')}`);
      if (mine.total() !== [...h.values()].reduce((a, b) => a + b, 0)) problems.push(`${id} total`);
    });
    if (g.distinct('ids') !== w.ids.size) problems.push(`${id} distinct`);
  });
  return problems;
};

describe('RangeAggregator = 행 하나씩 더한 결과', () => {
  const agg = new RangeAggregator(DAYS, [table]);
  const sums = ['count', 'weight', 'slots'];
  const ranges = [
    { lo: 0, hi: DAYS - 1 },
    { lo: 3, hi: 3 },
    { lo: 2, hi: 9 },
    { lo: DAYS - 1, hi: DAYS - 1 },
  ];
  const specs: AggSpec[] = ranges.flatMap((days) => [
    { table: 't', days, by: [], sums },
    { table: 't', days, by: ['unit'], sums, ordered: true },
    { table: 't', days, by: ['unit', 'zone'], sums, ordered: true },
    { table: 't', days, by: ['day'], sums },
    { table: 't', days, by: ['day', 'band'], sums },
    { table: 't', days, by: ['band'], sums, where: [{ col: 'unit', op: 'eq', value: 'u_b' }] },
    {
      table: 't',
      days,
      by: ['zone', 'band'],
      sums,
      where: [
        { col: 'unit', op: 'in', values: ['u_a', 'u_c'] },
        { col: 'zone', op: 'ne', value: 'z2' },
      ],
    },
    {
      table: 't',
      days,
      by: ['unit', 'zone'],
      sums,
      where: [
        { col: 'zone', op: 'notPrefix', value: 'x_' },
        { col: 'unit', op: 'notIn', values: ['u_d'] },
      ],
      having: { min: { count: 40 }, orKey: { col: 'unit', value: 'u_a' } },
      ordered: true,
    },
    { table: 't', days, by: ['unit'], sums, where: [{ col: 'band', op: 'eq', value: 2 }] },
  ]);

  it.each(specs.map((s, i) => [i, s] as const))('경우 %i', (_, spec) => {
    expect(check(agg, spec)).toEqual([]);
  });

  it('ordered의 순서는 행이 들어온 순서와 관계없다(동점도 같은 순서)', () => {
    const keysOf = (rows: Cell[][]): string[] =>
      new RangeAggregator(DAYS, [{ ...table, rows }])
        .agg({ table: 't', days: { lo: 0, hi: DAYS - 1 }, by: ['unit', 'zone'], ordered: true })
        .map((g) => `${g.key('unit')}|${g.key('zone')}`);
    const want = keysOf(table.rows);
    expect(keysOf([...table.rows].reverse())).toEqual(want);
    expect(keysOf([...table.rows].sort(() => rnd() - 0.5))).toEqual(want);
  });

  it('빈 기간·없는 표는 그룹이 없다', () => {
    expect(agg.agg({ table: 't', days: undefined, by: [], sums })).toEqual([]);
    expect(agg.agg({ table: 'nope', days: { lo: 0, hi: 1 }, by: [], sums })).toEqual([]);
  });

  it('같은 날·같은 키 행이 두 번이거나 날짜가 범위 밖이면 만들 때 거부한다', () => {
    const dup: DailyTable = { ...table, rows: [table.rows[0] ?? [], table.rows[0] ?? []] };
    expect(() => new RangeAggregator(DAYS, [dup])).toThrow('같은 날');
    const out: DailyTable = {
      ...table,
      rows: [[DAYS, 'u_a', 'z1', 0, 1, 1, [0, 0, 0], [], [], []]],
    };
    expect(() => new RangeAggregator(DAYS, [out])).toThrow('밖');
  });

  it('분포 값은 0..1,000,000 정수, 건수는 0 이상만 받는다(경계 포함)', () => {
    const one = (dur: number[]): DailyTable => ({
      name: 'h',
      keys: ['day', 'unit'],
      meas: [['dur', 'h']],
      rows: [[0, 'u', dur]],
    });
    const ok = new RangeAggregator(1, [one([HIST_VALUE_MIN, 1, HIST_VALUE_MAX, 2])]);
    const [g] = ok.agg({ table: 'h', days: { lo: 0, hi: 0 }, by: [] });
    expect(g?.hist('dur').median()).toBe(HIST_VALUE_MAX);
    expect(() => new RangeAggregator(1, [one([HIST_VALUE_MAX + 1, 1])])).toThrow('분포 값');
    expect(() => new RangeAggregator(1, [one([-1, 1])])).toThrow('분포 값');
    expect(() => new RangeAggregator(1, [one([1.5, 1])])).toThrow('분포 값');
    expect(() => new RangeAggregator(1, [one([1e8, 1])])).toThrow('분포 값');
    expect(() => new RangeAggregator(1, [one([3, -2])])).toThrow('건수');
    expect(() => new RangeAggregator(1, [one([3, Number.NaN])])).toThrow('건수');
  });

  it('색인 크기를 알려 준다', () => {
    const stats = agg.stats();
    expect(stats).toMatchObject({ tables: 1, rows: table.rows.length });
    expect(stats.series).toBeGreaterThan(0);
    expect(stats.typedArrayBytes).toBeGreaterThan(0);
  });
});
