import { MIN_SAMPLE_N } from '../common/criteria.js';
import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DAY_INDEX_KEY } from '../daily/daily-tables.js';
import { compareFields, dayIndexes, dayWindow, periodOf } from '../daily/period.js';
import { DUNGEON_STAGES, DUNGEONS } from '../daily/places.js';
import { lookup, median, pctVec, perDay, rate, sum, vectorOr } from '../daily/values.js';
import { type Cond, type DayRange, EMPTY_GROUP, type Group } from '../lib/range-agg/index.js';
import type {
  DeathMap,
  DungeonDeathsCompare,
  DungeonDeathsResponse,
  DungeonFlowCompare,
  DungeonFlowResponse,
  DungeonId,
  DungeonMonsterRow,
  DungeonMonsterValues,
  DungeonMonstersResponse,
  DungeonPlayersCompare,
  DungeonPlayersResponse,
  DungeonTrendResponse,
  DungeonTrendSeries,
  Scope,
  StageBar,
  StageRunType,
} from '../types/screen-api.js';

/**
 * The dungeon screen (period.py / period.js `dungeon`), one function per card. Each card computes
 * only what it returns. The args objects hold every value the result depends on besides the
 * snapshot, so they can serve as cache keys (SCREEN_API_GUIDE.md 5장 「캐시와 버전」).
 */

export interface DungeonTrendArgs {
  dungeon: DungeonId;
  /** 0 = every stage, else 2~5. */
  stage: number;
  /** The view; the axis extends it back to 7 days. */
  view: DayRange;
  /** The compare period B (its own days, not extended); undefined = none. */
  compare: DayRange | undefined;
}

export interface DungeonCardArgs {
  dungeon: DungeonId;
  scope: Scope;
  /** The card's days: the view, or every day for `scope=all`. */
  days: DayRange;
  /** The compare period B; undefined when it is empty or `scope=all`. */
  compare: DayRange | undefined;
}

export interface DungeonStageArgs extends DungeonCardArgs {
  /** 0 = every stage, else 2~5. */
  stage: number;
}

export interface DungeonDeathsArgs extends DungeonStageArgs {
  /** The map's stage when `stage` is 0 (period.py `polar_stage`); undefined otherwise. */
  mapStage: number | undefined;
}

/** The trend axis is at least this many days (period.py `padded7`). */
const TREND_MIN_DAYS = 7;
/** Cells of one polar layer: 5 rings × 12 directions; the last ring starts at 48. */
const POLAR_CELLS = 60;
const OUTER_RING_FROM = 48;
const POLAR_LAYERS = [0, 1, 2];
/** Slots of run `c` (three run types + short runs) and `pm` (sankey links). */
const RUN_TYPE_SLOTS = 4;
const SANKEY_POST = 4;
const SUMMON_ROLE = 'summon';

const kindOf = (dungeon: DungeonId): string =>
  DUNGEONS.find(({ id }) => id === dungeon)?.name ?? '';

/** The `where` of one dungeon, and of one stage when `stage` is not 0. */
const dungeonWhere = (kind: string, stage: number): Cond[] => [
  { col: 'kind', op: 'eq', value: kind },
  ...(stage ? [{ col: 'stage', op: 'eq', value: stage } as const] : []),
];

/**
 * The `run` table summed for every stage (stage 0) and per stage, as period.py `dg_rows` (one
 * grouped call instead of one per stage). `stages` gives the rows' order: 0, 2, 3, 4, 5.
 */
const runByStage = (
  snapshot: DailySnapshot,
  kind: string,
  days: DayRange,
  sums: string[],
): { at: (stage: number) => Group; stages: number[] } => {
  const where = dungeonWhere(kind, 0);
  const total = snapshot.aggregator.agg({ table: 'run', days, where, by: [], sums })[0];
  const perStage = lookup(
    snapshot.aggregator.agg({ table: 'run', days, where, by: ['stage'], sums }),
    ['stage'],
  );
  return {
    at: (stage) => (stage ? perStage(stage) : (total ?? EMPTY_GROUP)),
    stages: [0, ...DUNGEON_STAGES],
  };
};

/**
 * period.py `bar`: shares of a bucket vector, its daily average and total. `n`·`low` are the API's
 * additions (SCREEN_API_GUIDE.md 7장 「기준 구현과 일부러 다르게 하는 곳」).
 */
const bar = (stage: number, v: readonly number[], nd: number): StageBar => {
  const n = sum(v);
  return { stage, pct: pctVec(v), nPerDay: perDay(n, nd), n, low: n < MIN_SAMPLE_N };
};

/** Daily counts over `axis` (period.py `recent`). */
const trendSeries = (
  snapshot: DailySnapshot,
  where: Cond[],
  axis: DayRange,
): DungeonTrendSeries => {
  const { aggregator, meta } = snapshot;
  const byDay = [DAY_INDEX_KEY];
  const enc = lookup(
    aggregator.agg({ table: 'encd', days: axis, where, by: byDay, sums: ['enc', 'deaths'] }),
    byDay,
  );
  const runs = lookup(
    aggregator.agg({ table: 'run', days: axis, where, by: byDay, sums: ['n'] }),
    byDay,
  );
  const dis = dayIndexes(axis);
  const days = dis.map((i) => meta.days[i] ?? '');
  const from = days[0] ?? '';
  const to = days[days.length - 1] ?? '';
  return {
    days,
    enc: dis.map((i) => enc(i).n('enc')),
    runs: dis.map((i) => runs(i).n('n')),
    death: dis.map((i) => rate(enc(i).n('deaths'), enc(i).n('enc'))),
    deathN: dis.map((i) => [enc(i).n('deaths'), enc(i).n('enc')]),
    events: meta.patches
      .filter(({ date }) => date >= from && date <= to)
      .map(({ date, label }) => ({ date, label })),
  };
};

export const buildDungeonTrend = (
  snapshot: DailySnapshot,
  { dungeon, stage, view, compare }: DungeonTrendArgs,
): DungeonTrendResponse => {
  const { meta } = snapshot;
  const where = dungeonWhere(kindOf(dungeon), stage);
  const axis = dayWindow(view.hi, Math.max(view.hi - view.lo + 1, TREND_MIN_DAYS));
  const { days, ...series } = trendSeries(snapshot, where, axis);
  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(meta.days, view),
    days,
    viewFrom: meta.days[view.lo] ?? '',
    ...series,
    // B's own days only (Day 1 = its first day), so the screen lines it up with the view's days.
    ...compareFields(meta.days, compare, (range) => trendSeries(snapshot, where, range)),
  };
};

const playersOf = (
  snapshot: DailySnapshot,
  kind: string,
  days: DayRange,
): DungeonPlayersCompare => {
  const nd = days.hi - days.lo + 1;
  const { at, stages } = runByStage(snapshot, kind, days, ['lb', 'ab']);
  return {
    level: stages.map((s) => bar(s, at(s).v('lb'), nd)),
    armor: stages.map((s) => bar(s, at(s).v('ab'), nd)),
  };
};

export const buildDungeonPlayers = (
  snapshot: DailySnapshot,
  { dungeon, scope, days, compare }: DungeonCardArgs,
): DungeonPlayersResponse => {
  const kind = kindOf(dungeon);
  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(snapshot.meta.days, days),
    scope,
    ...playersOf(snapshot, kind, days),
    ...compareFields(snapshot.meta.days, compare, (range) => playersOf(snapshot, kind, range)),
  };
};

const flowOf = (
  snapshot: DailySnapshot,
  kind: string,
  days: DayRange,
  stage: number,
): DungeonFlowCompare => {
  const nd = days.hi - days.lo + 1;
  const { at, stages } = runByStage(snapshot, kind, days, ['n', 'nf', 'c', 'eb', 'pm', 'tf', 'tg']);

  const runType = stages.map((s): StageRunType => {
    const c = vectorOr(at(s).v('c'), RUN_TYPE_SLOTS);
    const classified = c.slice(0, 3);
    const n = sum(c);
    return {
      stage: s,
      pct: pctVec(classified),
      nPerDay: perDay(sum(classified), nd),
      shortPerDay: perDay(c[3] ?? 0, nd),
      n,
      low: n < MIN_SAMPLE_N,
    };
  });

  // Sankey of the chosen stage (or every stage): pm = [straight][post 4] + [after mining][post 4].
  const a = at(stage);
  const pm = vectorOr(a.v('pm'), 2 * SANKEY_POST);
  const pmAt = (i: number): number => pm[i] ?? 0;
  const posts = Array.from({ length: SANKEY_POST }, (_, b) => b);
  const pre = [sum(pm.slice(0, SANKEY_POST)), sum(pm.slice(SANKEY_POST)), a.n('nf')];
  const post = posts.map((b) => pmAt(b) + pmAt(SANKEY_POST + b));
  const entry = a.n('n');

  return {
    runType,
    encPerRun: stages.map((s) => bar(s, at(s).v('eb'), nd)),
    sankey: {
      entry,
      pre,
      post,
      links: [0, 1].map((i) => posts.map((b) => pmAt(i * SANKEY_POST + b))),
      perDay: {
        entry: perDay(entry, nd),
        pre: pre.map((x) => perDay(x, nd)),
        post: post.map((x) => perDay(x, nd)),
      },
      foughtShare: rate((pre[0] ?? 0) + (pre[1] ?? 0), entry),
    },
    toFirst: stages.map((s) => bar(s, at(s).v('tf'), nd)),
    toNext: stages.map((s) => bar(s, at(s).v('tg'), nd)),
  };
};

export const buildDungeonFlow = (
  snapshot: DailySnapshot,
  { dungeon, scope, days, stage, compare }: DungeonStageArgs,
): DungeonFlowResponse => {
  const kind = kindOf(dungeon);
  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(snapshot.meta.days, days),
    scope,
    ...flowOf(snapshot, kind, days, stage),
    ...compareFields(snapshot.meta.days, compare, (range) => flowOf(snapshot, kind, range, stage)),
  };
};

/**
 * Deaths and the map over `days`. `shown` fixes the map's stage; undefined = pick it: the chosen
 * stage, else the map stage asked for, else the stage with the most movement records (ties: the
 * lowest stage, as period.py `max` over (moves, -stage)).
 */
const deathsOf = (
  snapshot: DailySnapshot,
  kind: string,
  days: DayRange,
  pick: { stage: number; mapStage: number | undefined },
  shown?: number,
): DungeonDeathsCompare => {
  const { at, stages } = runByStage(snapshot, kind, days, ['n', 'died']);
  const cellsBy = ['stage', 'layer'];
  const cells = lookup(
    snapshot.aggregator.agg({
      table: 'polar',
      days,
      where: dungeonWhere(kind, 0),
      by: cellsBy,
      sums: ['cells'],
    }),
    cellsBy,
  );
  const stageShown =
    shown ??
    (pick.stage ||
      pick.mapStage ||
      DUNGEON_STAGES.reduce((best, s) =>
        sum(cells(s, 0).v('cells')) > sum(cells(best, 0).v('cells')) ? s : best,
      ));
  const layers = POLAR_LAYERS.map((layer) =>
    vectorOr(cells(stageShown, layer).v('cells'), POLAR_CELLS),
  );
  const map: DeathMap = {
    stage: stageShown,
    layers,
    totals: layers.map((l) => sum(l)),
    outer: layers.map((l) => sum(l.slice(OUTER_RING_FROM))),
  };
  return {
    deathRuns: stages.map((s) => {
      const died = at(s).n('died');
      const n = at(s).n('n');
      return { stage: s, rate: rate(died, n), died, n };
    }),
    map,
  };
};

export const buildDungeonDeaths = (
  snapshot: DailySnapshot,
  { dungeon, scope, days, stage, mapStage, compare }: DungeonDeathsArgs,
): DungeonDeathsResponse => {
  const kind = kindOf(dungeon);
  const view = deathsOf(snapshot, kind, days, { stage, mapStage });
  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(snapshot.meta.days, days),
    scope,
    ...view,
    // B's map shows the view's stage, so the two maps compare the same place.
    ...compareFields(snapshot.meta.days, compare, (range) =>
      deathsOf(snapshot, kind, range, { stage, mapStage }, view.map.stage),
    ),
  };
};

/** One monster's values over `nd` days (a monster without encounters gives zeros and nulls). */
const monsterValues = (g: Group, nd: number): DungeonMonsterValues & { enc: number } => {
  const enc = g.n('enc');
  return {
    enc,
    encPerDay: perDay(enc, nd),
    death100: rate(g.n('deaths'), enc),
    // Durations are stored in tenths of a second.
    ttk: median(g.hist('ttk'), 10),
    hp: rate(g.n('hpSum'), g.n('hpN')),
    level: median(g.hist('lvl')),
    low: enc < MIN_SAMPLE_N,
  };
};

/** The `mon` table per monster at the dungeon's places '<dungeon>|<stage>' (every stage or one). */
const monsterGroups = (
  snapshot: DailySnapshot,
  kind: string,
  stage: number,
  days: DayRange,
): Group[] =>
  snapshot.aggregator.agg({
    table: 'mon',
    days,
    where: [
      {
        col: 'place',
        op: 'in',
        values: (stage ? [stage] : DUNGEON_STAGES).map((s) => `${kind}|${s}`),
      },
    ],
    by: ['monster'],
    sums: ['enc', 'deaths', 'hpSum', 'hpN'],
    // The reference's order (first row met), so the stable sort below breaks ties the same way.
    ordered: true,
  });

export const buildDungeonMonsters = (
  snapshot: DailySnapshot,
  { dungeon, scope, days, stage, compare }: DungeonStageArgs,
): DungeonMonstersResponse => {
  const { meta } = snapshot;
  const nd = days.hi - days.lo + 1;
  const kind = kindOf(dungeon);
  const rows = monsterGroups(snapshot, kind, stage, days)
    .map((g) => ({ g, id: String(g.key('monster')) }))
    .filter(({ id }) => meta.monsters.get(id)?.role !== SUMMON_ROLE)
    .map(({ g, id }): DungeonMonsterRow & { enc: number } => {
      const info = meta.monsters.get(id);
      return {
        monster: id,
        name: info?.name ?? id,
        role: info?.role ?? null,
        grade: info?.grade ?? null,
        ...monsterValues(g, nd),
      };
    })
    // Array.prototype.sort is stable: equal counts keep the reference's order.
    .sort((x, y) => y.enc - x.enc)
    .map(({ enc: _enc, ...row }) => row);

  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(meta.days, days),
    scope,
    rows,
    // B per row of the view, matched by monster id: same order, same length.
    ...compareFields(meta.days, compare, (range) => {
      const b = lookup(monsterGroups(snapshot, kind, stage, range), ['monster']);
      const nb = range.hi - range.lo + 1;
      return {
        rows: rows.map(({ monster }) => {
          const { encPerDay, death100, ttk, hp, level, low } = monsterValues(b(monster), nb);
          return { monster, encPerDay, death100, ttk, hp, level, low };
        }),
      };
    }),
  };
};
