import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DAY_INDEX_KEY } from '../daily/daily-tables.js';
import { dayIndexes, periodOf } from '../daily/period.js';
import { DUNGEONS } from '../daily/places.js';
import { median, pctVec, perDay, r4, rate, vectorOr } from '../daily/values.js';
import { type DayRange, EMPTY_GROUP, type Group } from '../lib/range-agg/index.js';
import type {
  DifficultyCell,
  DifficultyMetric,
  DifficultyResponse,
  DifficultyRow,
  DungeonId,
  DungeonPlay,
  DungeonTrend,
  OverviewResponse,
} from '../types/screen-api.js';

/**
 * The main screen (period.py / period.js `home`): `trend`·`progress`·`play` for GET /overview and
 * `diff` for GET /overview/difficulty. The args objects hold every value the result depends on
 * besides the snapshot, so they can serve as cache keys (SCREEN_API_GUIDE.md 5장 「캐시와 버전」).
 */

export interface OverviewArgs {
  view: DayRange;
}

export interface DifficultyArgs {
  view: DayRange;
  /** undefined = an empty compare period. */
  compare: DayRange | undefined;
}

/** Sample size below which a value is marked `low` (period.py `MIN_N`). */
const MIN_N = 30;
/** Slots of daily_prog: kills by field · stage 1~5, mining by rarity. Names stay with the screen. */
const KILL_SLOTS = 6;
const MINE_SLOTS = 4;
/** daily_diff `scope` for every dungeon (period.py `DIFF_SCOPES[0]`). */
const ALL_DUNGEONS_SCOPE = '던전 전체';
const DIFF_METRICS: readonly DifficultyMetric[] = ['death', 'kill', 'ttk', 'hp'];

const byDungeon = <T>(make: (name: string) => T): Record<DungeonId, T> =>
  Object.fromEntries(DUNGEONS.map(({ id, name }) => [id, make(name)])) as Record<DungeonId, T>;

/** Groups by their key values, looked up with EMPTY_GROUP for a key with no rows. */
const lookup = (groups: Group[], cols: string[]): ((...key: (string | number)[]) => Group) => {
  const map = new Map(groups.map((g) => [cols.map((c) => g.key(c)).join('|'), g]));
  return (...key) => map.get(key.join('|')) ?? EMPTY_GROUP;
};

const sum = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);

export const buildOverview = (
  snapshot: DailySnapshot,
  { view }: OverviewArgs,
): OverviewResponse => {
  const { aggregator, meta } = snapshot;
  const period = periodOf(meta.days, view);
  const dis = dayIndexes(view);
  const days = dis.map((i) => meta.days[i] ?? '');

  // trend (home_trend): per day and dungeon, one grouped call per table instead of one per day.
  const byDayKind = [DAY_INDEX_KEY, 'kind'];
  const enc = lookup(
    aggregator.agg({ table: 'encd', days: view, by: byDayKind, sums: ['enc', 'deaths'] }),
    byDayKind,
  );
  const runs = lookup(
    aggregator.agg({ table: 'run', days: view, by: byDayKind, sums: ['n'] }),
    byDayKind,
  );
  const kinds = byDungeon((name): DungeonTrend => {
    const daily = dis.map((i) => enc(i, name));
    return {
      enc: daily.map((g) => g.n('enc')),
      runs: dis.map((i) => runs(i, name).n('n')),
      death: daily.map((g) => rate(g.n('deaths'), g.n('enc'))),
      deathN: daily.map((g) => [g.n('deaths'), g.n('enc')]),
    };
  });

  // progress (home_progress): a day without a row is all zeros.
  const prog = lookup(
    aggregator.agg({ table: 'prog', days: view, by: [DAY_INDEX_KEY], sums: ['kill', 'mine'] }),
    [DAY_INDEX_KEY],
  );

  // play (home_play): run types over the whole view.
  const play = lookup(aggregator.agg({ table: 'run', days: view, by: ['kind'], sums: ['c'] }), [
    'kind',
  ]);
  const nd = dis.length;

  return {
    dataVersion: snapshot.dataVersion,
    period,
    trend: {
      days,
      kinds,
      events: meta.patches
        .filter(({ date }) => date >= period.from && date <= period.to)
        .map(({ date, label }) => ({ date, label })),
    },
    progress: {
      days,
      kill: dis.map((i) => vectorOr(prog(i).v('kill'), KILL_SLOTS)),
      mine: dis.map((i) => vectorOr(prog(i).v('mine'), MINE_SLOTS)),
    },
    play: {
      kinds: byDungeon((name): DungeonPlay => {
        const c = vectorOr(play(name).v('c'), 4);
        const classified = c.slice(0, 3);
        return {
          pct: pctVec(classified),
          n: c,
          classifiedPerDay: perDay(sum(classified), nd),
          shortPerDay: perDay(c[3] ?? 0, nd),
        };
      }),
    },
  };
};

/** The four difficulty values and their sample sizes (period.py `diff_vals`). */
const diffValues = (g: Group): Record<DifficultyMetric, [number | null, number]> => {
  const ttk = g.hist('ttk');
  return {
    death: [rate(g.n('deaths'), g.n('enc')), g.n('enc')],
    kill: [rate(g.n('kills'), g.n('enc')), g.n('enc')],
    // Durations are stored in tenths of a second.
    ttk: [median(ttk, 10), ttk.total()],
    hp: [rate(g.n('hpSum'), g.n('hpN')), g.n('hpN')],
  };
};

export const buildDifficulty = (
  snapshot: DailySnapshot,
  { view, compare }: DifficultyArgs,
): DifficultyResponse => {
  const { aggregator, meta } = snapshot;
  const sums = ['enc', 'deaths', 'kills', 'hpSum', 'hpN'];
  const scopeOf = (range: DayRange | undefined): ((scope: string) => Group) =>
    lookup(aggregator.agg({ table: 'diff', days: range, by: ['scope'], sums }), ['scope']);
  const viewOf = scopeOf(view);
  const compareOf = scopeOf(compare);

  const row = (id: DifficultyRow['scope'], scope: string): DifficultyRow => {
    const a = diffValues(viewOf(scope));
    const b = diffValues(compareOf(scope));
    const cells = Object.fromEntries(
      DIFF_METRICS.map((metric): [DifficultyMetric, DifficultyCell] => {
        const [v, nv] = a[metric];
        const [c, nc] = b[metric];
        return [
          metric,
          {
            view: v,
            cmp: c,
            nView: nv,
            nCmp: nc,
            diff: v !== null && c !== null && c !== 0 ? r4((100 * (v - c)) / c) : null,
            low: nv < MIN_N || nc < MIN_N,
          },
        ];
      }),
    ) as Record<DifficultyMetric, DifficultyCell>;
    return { scope: id, cells };
  };

  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(meta.days, view),
    compare: compare === undefined ? null : periodOf(meta.days, compare),
    rows: [row('all', ALL_DUNGEONS_SCOPE), ...DUNGEONS.map(({ id, name }) => row(id, name))],
  };
};
