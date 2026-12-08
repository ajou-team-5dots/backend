import {
  type AggSpec,
  type Cond,
  type DailyTable,
  type Group,
  type Hist,
  type IndexStats,
  type KeyValue,
  type MeasureKind,
  NO_HIST,
} from './types.js';

/** Histogram of one series: distinct values sorted, then per-day entries (CSR by day). */
interface SeriesHist {
  dict: Int32Array;
  /** Entries of day d are start[d] .. start[d + 1]; a day range is one contiguous slice. */
  start: Int32Array;
  idx: Int32Array;
  cnt: Float64Array;
}

/** Player numbers of one series, per day (CSR by day). */
interface SeriesSet {
  start: Int32Array;
  ids: Int32Array;
}

/**
 * All rows of one table that share the non-day key (e.g. one shop in one region), laid out
 * by day. Numbers and per-slot lists are running totals over days, so any period's sum is one
 * subtraction.
 */
interface Series {
  /** Position in (key...) order: the order a row-by-row loop over the sorted table meets them. */
  rank: number;
  /** Key values without di, in table key order. */
  key: KeyValue[];
  /** present[d] = days with a row before day d. */
  present: Int32Array;
  /** Days with a row, ascending. */
  days: Int32Array;
  /** Running totals per n/v measure: index (d * width + slot), width 1 for n. */
  prefix: Map<string, { width: number; data: Float64Array }>;
  hists: Map<string, SeriesHist>;
  sets: Map<string, SeriesSet>;
}

interface IndexedTable {
  name: string;
  rows: number;
  /** Name of the day column (the first key). */
  dayCol: string;
  /** Key columns without di. */
  cols: string[];
  series: Series[];
  /** col -> value -> series (rank order) */
  index: Map<string, Map<string, Series[]>>;
  /** Value range per h measure, for merging several series on one dense buffer. */
  histRange: Map<string, { min: number; max: number }>;
}

/** One series over [lo, hi] (or one day) that belongs to a group. */
interface Segment {
  s: Series;
  lo: number;
  hi: number;
}

interface Acc {
  keyValues: KeyValue[];
  sums: Map<string, number | Float64Array>;
  segments: Segment[];
  firstDay: number;
  firstRank: number;
}

const ROW_SEPARATOR = '\u0001';

/**
 * Accepted h values (integers). The merge buffer for several series spans the value range, so
 * this caps it at about 8 MB per merge. Durations in 0.1 s units stay far below it.
 */
export const HIST_VALUE_MIN = 0;
export const HIST_VALUE_MAX = 1_000_000;

/**
 * Median over (value, count) pairs given in ascending value order: the middle value, or the mean
 * of the two middle values for an even count, divided by scale. Not rounded.
 */
const medianOf = (
  n: number,
  each: (visit: (value: number, count: number) => boolean) => void,
  scale: number,
): number | null => {
  if (!n) {
    return null;
  }
  const lo = Math.floor((n - 1) / 2);
  const hi = Math.floor(n / 2);
  let c = 0;
  let a: number | null = null;
  let b: number | null = null;
  each((value, count) => {
    const c2 = c + count;
    if (a === null && lo < c2) {
      a = value;
    }
    if (hi < c2) {
      b = value;
      return false;
    }
    c = c2;
    return true;
  });
  return ((a ?? 0) + (b ?? 0)) / 2 / scale;
};

const histOfOne = (h: SeriesHist, lo: number, hi: number): Hist => {
  const counts = new Float64Array(h.dict.length);
  let total = 0;
  for (let k = h.start[lo] ?? 0; k < (h.start[hi + 1] ?? 0); k += 1) {
    const c = h.cnt[k] ?? 0;
    counts[h.idx[k] ?? 0] += c;
    total += c;
  }
  return {
    total: () => total,
    median: (scale = 1) =>
      medianOf(
        total,
        (visit) => {
          for (let i = 0; i < counts.length; i += 1) {
            if (counts[i] && !visit(h.dict[i] ?? 0, counts[i] ?? 0)) {
              return;
            }
          }
        },
        scale,
      ),
  };
};

/** Several series and/or measures: add onto one buffer spanning the value range. */
const histOfMany = (
  parts: { h: SeriesHist; lo: number; hi: number }[],
  range: { min: number; max: number },
): Hist => {
  const counts = new Float64Array(range.max - range.min + 1);
  let total = 0;
  let minSeen = Infinity;
  let maxSeen = -Infinity;
  parts.forEach(({ h, lo, hi }) => {
    for (let k = h.start[lo] ?? 0; k < (h.start[hi + 1] ?? 0); k += 1) {
      const value = h.dict[h.idx[k] ?? 0] ?? 0;
      const c = h.cnt[k] ?? 0;
      counts[value - range.min] += c;
      total += c;
      if (value < minSeen) minSeen = value;
      if (value > maxSeen) maxSeen = value;
    }
  });
  return {
    total: () => total,
    median: (scale = 1) =>
      medianOf(
        total,
        (visit) => {
          for (let v = minSeen; v <= maxSeen; v += 1) {
            const c = counts[v - range.min] ?? 0;
            if (c && !visit(v, c)) {
              return;
            }
          }
        },
        scale,
      ),
  };
};

const lowerBound = (sorted: Int32Array, x: number): number => {
  let a = 0;
  let b = sorted.length;
  while (a < b) {
    const mid = Math.floor((a + b) / 2);
    if ((sorted[mid] ?? 0) < x) a = mid + 1;
    else b = mid;
  }
  return a;
};

const toCsr = <T>(perDay: (T[] | undefined)[], days: number) => {
  const start = new Int32Array(days + 1);
  let total = 0;
  for (let d = 0; d < days; d += 1) {
    start[d] = total;
    total += perDay[d]?.length ?? 0;
  }
  start[days] = total;
  return { start, total };
};

/**
 * Adds up daily tables over any day range, in memory. Built once from the tables; then each
 * agg() call groups and sums without scanning rows:
 * - rows sharing a non-day key form a series laid out by day;
 * - n and v measures are running totals, so a range costs one subtraction per series;
 * - h measures add only the range's entries (per-series value dictionary, no Map, no sort);
 * - s measures are unioned only when distinct() is called.
 */
export class RangeAggregator {
  private readonly tables = new Map<string, IndexedTable>();

  /**
   * @param dayCount days in the data; day values in the rows must be 0..dayCount-1
   * @param tables daily tables (see DailyTable); row order does not matter
   */
  constructor(
    private readonly dayCount: number,
    tables: DailyTable[],
  ) {
    tables.forEach((t) => {
      this.tables.set(t.name, this.indexTable(t));
    });
  }

  agg(spec: AggSpec): Group[] {
    const table = this.tables.get(spec.table);
    if (!table || !spec.days) {
      return [];
    }
    const { lo, hi } = spec.days;
    const byDay = spec.by.includes(table.dayCol);
    const colAt = new Map(table.cols.map((c, i) => [c, i]));
    const sums = spec.sums ?? [];
    const groups = new Map<string, Acc>();

    const add = (s: Series, from: number, to: number, day: number | undefined) => {
      const keyValues = spec.by.map((c) =>
        c === table.dayCol ? (day ?? 0) : (s.key[colAt.get(c) ?? 0] ?? ''),
      );
      const id = keyValues.join(ROW_SEPARATOR);
      let acc = groups.get(id);
      if (!acc) {
        acc = { keyValues, sums: new Map(), segments: [], firstDay: Infinity, firstRank: Infinity };
        groups.set(id, acc);
      }
      sums.forEach((m) => {
        const p = s.prefix.get(m);
        if (!p) return;
        if (p.width === 1) {
          const prev = (acc.sums.get(m) as number | undefined) ?? 0;
          acc.sums.set(m, prev + ((p.data[to + 1] ?? 0) - (p.data[from] ?? 0)));
          return;
        }
        let slots = acc.sums.get(m) as Float64Array | undefined;
        if (!slots) {
          slots = new Float64Array(p.width);
          acc.sums.set(m, slots);
        }
        const a = from * p.width;
        const b = (to + 1) * p.width;
        for (let i = 0; i < p.width; i += 1) {
          slots[i] += (p.data[b + i] ?? 0) - (p.data[a + i] ?? 0);
        }
      });
      acc.segments.push({ s, lo: from, hi: to });
      if (spec.ordered) {
        const first = s.days[lowerBound(s.days, from)] ?? Infinity;
        if (first < acc.firstDay || (first === acc.firstDay && s.rank < acc.firstRank)) {
          acc.firstDay = first;
          acc.firstRank = s.rank;
        }
      }
    };

    this.candidates(table, spec.where ?? []).forEach((s) => {
      if ((s.present[hi + 1] ?? 0) - (s.present[lo] ?? 0) === 0) {
        return;
      }
      if (byDay) {
        for (let k = lowerBound(s.days, lo); k < s.days.length && (s.days[k] ?? 0) <= hi; k += 1) {
          const d = s.days[k] ?? 0;
          add(s, d, d, d);
        }
      } else {
        add(s, lo, hi, undefined);
      }
    });

    let accs = [...groups.values()];
    if (spec.having) {
      const { min, orKey } = spec.having;
      const orAt = orKey ? spec.by.indexOf(orKey.col) : -1;
      accs = accs.filter(
        (acc) =>
          Object.entries(min).every(
            ([m, x]) => ((acc.sums.get(m) as number | undefined) ?? 0) >= x,
          ) ||
          (orKey !== undefined && acc.keyValues[orAt] === orKey.value),
      );
    }
    if (spec.ordered) {
      accs.sort((a, b) => a.firstDay - b.firstDay || a.firstRank - b.firstRank);
    }
    return accs.map((acc) => this.toGroup(table, spec, acc));
  }

  private toGroup(table: IndexedTable, spec: AggSpec, acc: Acc): Group {
    const at = new Map(spec.by.map((c, i) => [c, i]));
    return {
      key: (col) => acc.keyValues[at.get(col) ?? -1] ?? '',
      n: (m) => (acc.sums.get(m) as number | undefined) ?? 0,
      v: (m) => {
        const slots = acc.sums.get(m);
        return slots instanceof Float64Array ? Array.from(slots) : [];
      },
      hist: (...measures) => {
        const parts = measures.flatMap((m) =>
          acc.segments
            .map(({ s, lo, hi }) => ({ h: s.hists.get(m), lo, hi }))
            .filter((p): p is { h: SeriesHist; lo: number; hi: number } => p.h !== undefined),
        );
        if (!parts.length) {
          return NO_HIST;
        }
        if (parts.length === 1) {
          const [only] = parts;
          return only ? histOfOne(only.h, only.lo, only.hi) : NO_HIST;
        }
        const range = { min: Infinity, max: -Infinity };
        measures.forEach((m) => {
          const x = table.histRange.get(m);
          if (x) {
            range.min = Math.min(range.min, x.min);
            range.max = Math.max(range.max, x.max);
          }
        });
        return histOfMany(parts, range);
      },
      distinct: (m) => {
        const seen = new Set<number>();
        acc.segments.forEach(({ s, lo, hi }) => {
          const set = s.sets.get(m);
          if (!set) return;
          for (let k = set.start[lo] ?? 0; k < (set.start[hi + 1] ?? 0); k += 1) {
            seen.add(set.ids[k] ?? 0);
          }
        });
        return seen.size;
      },
    };
  }

  /** Series that can match: through the first eq/in condition's index, then every condition. */
  private candidates(table: IndexedTable, where: Cond[]): Series[] {
    const colAt = new Map(table.cols.map((c, i) => [c, i]));
    let pool = table.series;
    const keyed = where.find((c) => (c.op === 'eq' || c.op === 'in') && table.index.has(c.col));
    let values: KeyValue[] | undefined;
    if (keyed?.op === 'eq') values = [keyed.value];
    if (keyed?.op === 'in') values = keyed.values;
    if (keyed && values) {
      const byValue = table.index.get(keyed.col);
      pool = values.flatMap((v) => byValue?.get(String(v)) ?? []).sort((x, y) => x.rank - y.rank);
    }
    if (!where.length) {
      return pool;
    }
    return pool.filter((s) =>
      where.every((c) => {
        const value = s.key[colAt.get(c.col) ?? -1];
        switch (c.op) {
          case 'eq':
            return value === c.value;
          case 'ne':
            return value !== c.value;
          case 'in':
            return c.values.includes(value ?? '');
          case 'notIn':
            return !c.values.includes(value ?? '');
          case 'notPrefix':
            return !String(value).startsWith(c.value);
          default:
            return true;
        }
      }),
    );
  }

  private indexTable(t: DailyTable): IndexedTable {
    const { name } = t;
    const days = this.dayCount;
    const cols = t.keys.slice(1);
    const nk = t.keys.length;
    const byKey = new Map<
      string,
      { key: KeyValue[]; rows: Map<number, DailyTable['rows'][number]> }
    >();
    t.rows.forEach((row) => {
      const key = row.slice(1, nk) as KeyValue[];
      const id = key.join(ROW_SEPARATOR);
      let entry = byKey.get(id);
      if (!entry) {
        entry = { key, rows: new Map() };
        byKey.set(id, entry);
      }
      const day = Number(row[0]);
      if (!Number.isInteger(day) || day < 0 || day >= days) {
        throw new Error(
          `range-agg: ${t.name} 날짜 순번이 0..${days - 1} 밖입니다: ${String(row[0])}`,
        );
      }
      if (entry.rows.has(day)) {
        throw new Error(`range-agg: ${t.name}에 같은 날·같은 키 행이 두 번 있습니다(날짜 ${day})`);
      }
      entry.rows.set(day, row);
    });

    const histRange = new Map<string, { min: number; max: number }>();
    const series: Series[] = [];
    // Rank = key order (numbers numerically, strings by code point, as Python and ClickHouse sort
    // them): within one day, rows and so first appearances come in this order.
    const compareKeys = (a: KeyValue[], b: KeyValue[]): number => {
      for (let i = 0; i < a.length; i += 1) {
        const x = a[i] ?? '';
        const y = b[i] ?? '';
        if (x !== y) {
          if (typeof x === 'number' && typeof y === 'number') return x - y;
          return String(x) < String(y) ? -1 : 1;
        }
      }
      return 0;
    };
    [...byKey.values()]
      .sort((a, b) => compareKeys(a.key, b.key))
      .forEach(({ key, rows }, rank) => {
        const present = new Int32Array(days + 1);
        const dayList: number[] = [];
        for (let d = 0; d < days; d += 1) {
          present[d + 1] = (present[d] ?? 0) + (rows.has(d) ? 1 : 0);
          if (rows.has(d)) dayList.push(d);
        }
        const s: Series = {
          rank,
          key,
          present,
          days: Int32Array.from(dayList),
          prefix: new Map(),
          hists: new Map(),
          sets: new Map(),
        };
        t.meas.forEach(([m], j) => {
          const kind: MeasureKind = t.meas[j]?.[1] ?? 'n';
          const cell = (d: number) => rows.get(d)?.[nk + j];
          if (kind === 'n' || kind === 'v') {
            const width =
              kind === 'n'
                ? 1
                : Math.max(
                    0,
                    ...dayList.map((d) => (cell(d) as number[] | undefined)?.length ?? 0),
                  );
            const data = new Float64Array((days + 1) * width);
            for (let d = 0; d < days; d += 1) {
              const value = cell(d);
              for (let i = 0; i < width; i += 1) {
                const x =
                  kind === 'n'
                    ? Number(value ?? 0)
                    : Number((value as number[] | undefined)?.[i] ?? 0);
                data[(d + 1) * width + i] = (data[d * width + i] ?? 0) + x;
              }
            }
            s.prefix.set(m, { width, data });
          } else if (kind === 'h') {
            const perDay = Array.from({ length: days }, (_, d) => {
              const flat = (cell(d) as number[] | undefined) ?? [];
              const pairs: [number, number][] = [];
              for (let i = 0; i + 1 < flat.length; i += 2) {
                const value = flat[i] ?? 0;
                const count = flat[i + 1] ?? 0;
                // Merging several series sizes a buffer by the value range, and values are kept
                // as Int32: an out-of-range value would cost memory per request or be truncated.
                if (!Number.isInteger(value) || value < HIST_VALUE_MIN || value > HIST_VALUE_MAX) {
                  throw new Error(
                    `range-agg: ${t.name}.${m} 분포 값은 ${HIST_VALUE_MIN}..${HIST_VALUE_MAX} 정수여야 합니다: ${value}`,
                  );
                }
                if (!Number.isFinite(count) || count < 0) {
                  throw new Error(`range-agg: ${t.name}.${m} 분포 건수가 잘못됐습니다: ${count}`);
                }
                pairs.push([value, count]);
              }
              return pairs;
            });
            const dict = Int32Array.from(
              [...new Set(perDay.flat().map(([v]) => v))].sort((a, b) => a - b),
            );
            const at = new Map([...dict].map((v, i) => [v, i]));
            const { start, total } = toCsr(perDay, days);
            const idx = new Int32Array(total);
            const cnt = new Float64Array(total);
            let k = 0;
            perDay.forEach((pairs) =>
              pairs.forEach(([v, c]) => {
                idx[k] = at.get(v) ?? 0;
                cnt[k] = c;
                k += 1;
              }),
            );
            s.hists.set(m, { dict, start, idx, cnt });
            if (dict.length) {
              const r = histRange.get(m) ?? { min: Infinity, max: -Infinity };
              histRange.set(m, {
                min: Math.min(r.min, dict[0] ?? 0),
                max: Math.max(r.max, dict[dict.length - 1] ?? 0),
              });
            }
          } else {
            const perDay = Array.from(
              { length: days },
              (_, d) => (cell(d) as number[] | undefined) ?? [],
            );
            const { start, total } = toCsr(perDay, days);
            const ids = new Int32Array(total);
            let k = 0;
            perDay.forEach((list) =>
              list.forEach((id) => {
                ids[k] = id;
                k += 1;
              }),
            );
            s.sets.set(m, { start, ids });
          }
        });
        series.push(s);
      });

    const index = new Map<string, Map<string, Series[]>>();
    cols.forEach((c, i) => {
      const byValue = new Map<string, Series[]>();
      series.forEach((s) => {
        const v = String(s.key[i]);
        const list = byValue.get(v) ?? [];
        list.push(s);
        byValue.set(v, list);
      });
      index.set(c, byValue);
    });
    return {
      name,
      rows: t.rows.length,
      dayCol: t.keys[0] ?? 'day',
      cols,
      series,
      index,
      histRange,
    };
  }

  /** Distinct values of a key column, e.g. to check input against known keys. */
  keyValues(table: string, col: string): Set<string> {
    return new Set(this.tables.get(table)?.index.get(col)?.keys() ?? []);
  }

  /** Whether some series has these key values (e.g. a given shop in a given region). */
  hasSeries(table: string, match: Record<string, KeyValue>): boolean {
    const t = this.tables.get(table);
    if (!t) return false;
    const entries = Object.entries(match);
    return t.series.some((s) => entries.every(([c, v]) => s.key[t.cols.indexOf(c)] === v));
  }

  /** Size of the index, for capacity planning. */
  stats(): IndexStats {
    let rows = 0;
    let series = 0;
    let bytes = 0;
    this.tables.forEach((t) => {
      rows += t.rows;
      series += t.series.length;
      t.series.forEach((s) => {
        bytes += s.present.byteLength + s.days.byteLength;
        s.prefix.forEach((p) => {
          bytes += p.data.byteLength;
        });
        s.hists.forEach((h) => {
          bytes += h.dict.byteLength + h.start.byteLength + h.idx.byteLength + h.cnt.byteLength;
        });
        s.sets.forEach((x) => {
          bytes += x.start.byteLength + x.ids.byteLength;
        });
      });
    });
    return { tables: this.tables.size, rows, series, typedArrayBytes: bytes };
  }
}
