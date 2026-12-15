import { MIN_BAND_PLAYERS, MIN_SAMPLE_N } from '../common/criteria.js';
import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DAY_INDEX_KEY } from '../daily/daily-tables.js';
import { compareFields, dayIndexes, dayWindow, periodOf } from '../daily/period.js';
import {
  FIELD_PLACE,
  monsterPlaceList,
  placeToArea,
  samePlace,
  UNKNOWN_PREFIX,
} from '../daily/places.js';
import { lookup, median, pctVec, perDay, r4, rate, sum, vectorOr } from '../daily/values.js';
import { type Cond, type DayRange, EMPTY_GROUP, type Group } from '../lib/range-agg/index.js';
import type {
  AbilityBench,
  ComparisonMetric,
  ComparisonMetricName,
  MonsterAbilitiesCompare,
  MonsterAbilitiesResponse,
  MonsterAbilityRow,
  MonsterCodex,
  MonsterComparisonResponse,
  MonsterDaily,
  MonsterInfoResponse,
  MonsterOutcomesCompare,
  MonsterOutcomesResponse,
  MonsterPlace,
  MonsterReadinessCompare,
  MonsterReadinessResponse,
  MonsterUnitValues,
  Peers,
  ReadinessBy,
  Scope,
} from '../types/screen-api.js';

/**
 * The monster screen (period.py / period.js `monster`, export_web.py for the info card), one
 * function per card. Each card computes only what it returns. The args objects hold every value
 * the result depends on besides the snapshot, so they can serve as cache keys
 * (SCREEN_API_GUIDE.md 5장 「캐시와 버전」).
 */

export interface MonsterInfoArgs {
  monster: string;
}

export interface MonsterCardArgs {
  monster: string;
  /** undefined = every place (period.py `'전체'`). */
  place: MonsterPlace | undefined;
  scope: Scope;
  /** The card's days: the view, or every day for `scope=all`. */
  days: DayRange;
}

/** The outcomes, readiness and abilities cards, which compare with B. */
export interface MonsterComparedArgs extends MonsterCardArgs {
  /** The compare period B; undefined when it is empty or `scope=all`. */
  compare: DayRange | undefined;
}

export interface MonsterOutcomesArgs extends MonsterComparedArgs {
  /** The view: `summary` and `daily` always use it, whatever the scope. */
  view: DayRange;
}

export interface MonsterComparisonArgs extends MonsterCardArgs {
  peers: Peers;
  /**
   * The compare place asked for (`compareArea`·`compareStage`, period.py `cmp_place`); undefined =
   * this monster's own. Only `peers=area` uses it.
   */
  comparePlace: MonsterPlace | undefined;
}

export interface MonsterReadinessArgs extends MonsterComparedArgs {
  by: ReadinessBy;
}

/** The daily axis is at least this many days (period.py `padded7`). */
const DAILY_MIN_DAYS = 7;
/** Slots of `c11` (how unkilled encounters ended). */
const UNKILLED_END_SLOTS = 6;
/** The bench uses abilities of the same kind when there are at least this many. */
const BENCH_MIN_SAME = 3;
const SUMMON_ROLE = 'summon';
/** The `monb` dimension and its slot count per readiness axis (period.py `dim`, `nb`). */
const READINESS_DIMS: Readonly<Record<ReadinessBy, { dim: string; slots: number }>> = {
  weapon: { dim: 'wi', slots: 7 },
  level: { dim: 'lb', slots: 5 },
  armor: { dim: 'at', slots: 6 },
};
const COMPARISON_METRICS: readonly ComparisonMetricName[] = [
  'encPerDay',
  'death100',
  'killRate',
  'ttk',
  'level',
];
/** Boss abilities keep the name given in the build (period.py `BOSS_AB`). */
const BOSS_ABILITY = /^(stormcrest|cindermaw|cragheart|elderroot)/;
/**
 * Ability name by id suffix, in period.py `SUFM` order: the first match wins, so `_blink_strike`
 * comes before `_blink`.
 */
const SKILL_SUFFIXES: readonly [suffix: string, name: string][] = [
  ['blink_strike', '순간이동 일격'],
  ['heavy_slam', '강한 내려찍기'],
  ['special', '특수 공격'],
  ['combo', '연속 공격'],
  ['blink', '순간이동'],
  ['slam', '내려찍기'],
  ['dash', '돌진'],
  ['explosion', '자폭'],
  ['flash', '순간이동 공격'],
  ['bolt', '투사체'],
];

const dayCount = (days: DayRange): number => days.hi - days.lo + 1;

const allDays = (snapshot: DailySnapshot): DayRange => ({
  lo: 0,
  hi: snapshot.meta.days.length - 1,
});

/**
 * The place keys of a table that are this place: one key in the data ('숲|3', '필드|0',
 * '종류 모름|1'), none when nothing was ever there (the card is then all zeros, not a 404).
 */
const placeKeys = (snapshot: DailySnapshot, table: string, place: MonsterPlace): string[] =>
  [...snapshot.aggregator.keyValues(table, 'place')].filter((key) =>
    samePlace(placeToArea(key), place),
  );

/** This monster at one place, or at every place (period.py `mon_unit` and the cards' `where`). */
const monsterWhere = (
  snapshot: DailySnapshot,
  table: string,
  monster: string,
  place: MonsterPlace | undefined,
): Cond[] => {
  const where: Cond[] = [{ col: 'monster', op: 'eq', value: monster }];
  if (place) {
    where.push({ col: 'place', op: 'in', values: placeKeys(snapshot, table, place) });
  }
  return where;
};

/** One total of the `mon` table (period.py `one`). */
const monTotal = (snapshot: DailySnapshot, days: DayRange, where: Cond[], sums: string[]): Group =>
  snapshot.aggregator.agg({ table: 'mon', days, where, by: [], sums })[0] ?? EMPTY_GROUP;

/** period.py `unit_metrics`. */
const unitValues = (g: Group, nd: number): MonsterUnitValues => {
  const enc = g.n('enc');
  return {
    enc,
    encPerDay: perDay(enc, nd),
    death100: rate(g.n('deaths'), enc),
    killRate: rate(g.n('kills'), enc),
    // Durations are stored in tenths of a second.
    ttk: median(g.hist('ttk'), 10),
    level: median(g.hist('lvl')),
  };
};

type GradeKey = readonly [role: string | null, grade: string | null];

/** period.py `grade_key`: (role, grade), both null for a monster without meta. */
const gradeOf = (snapshot: DailySnapshot, monster: string): GradeKey => {
  const info = snapshot.meta.monsters.get(monster);
  return [info?.role ?? null, info?.grade ?? null];
};

const sameGrade = (a: GradeKey, b: GradeKey): boolean => a[0] === b[0] && a[1] === b[1];

/**
 * Other monsters of the same grade (period.py `grade_key(info, x) == gk`, itself left out). A
 * monster without meta has no grade, so when this monster has none either, every monster outside
 * the meta matches too: the meta monsters of other grades are left out instead.
 */
const sameGradeWhere = (snapshot: DailySnapshot, monster: string): Cond[] => {
  const mine = gradeOf(snapshot, monster);
  const known = [...snapshot.meta.monsters.keys()];
  const noGrade = mine[0] === null && mine[1] === null;
  return [
    noGrade
      ? {
          col: 'monster',
          op: 'notIn',
          values: known.filter((id) => !sameGrade(gradeOf(snapshot, id), mine)),
        }
      : {
          col: 'monster',
          op: 'in',
          values: known.filter((id) => sameGrade(gradeOf(snapshot, id), mine)),
        },
    { col: 'monster', op: 'ne', value: monster },
  ];
};

/** Median of a list (period.py `bench` `med`), nulls left out; null when empty. Rounded. */
const listMedian = (xs: readonly (number | null)[]): number | null => {
  const s = xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
  if (!s.length) {
    return null;
  }
  const mid = Math.floor(s.length / 2);
  return r4(s.length % 2 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2);
};

/** period.py `skill_name`. */
const skillName = (ability: string, label: string | undefined, kind: string): string => {
  if (BOSS_ABILITY.test(ability)) {
    return label ?? ability;
  }
  const suffix = SKILL_SUFFIXES.find(([key]) => ability.endsWith(`_${key}`));
  if (suffix) {
    return suffix[1];
  }
  return kind || (label ?? ability);
};

export const buildMonsterInfo = (
  snapshot: DailySnapshot,
  { monster }: MonsterInfoArgs,
): MonsterInfoResponse => {
  const { meta } = snapshot;
  const info = meta.monsters.get(monster);
  const codex = meta.codex.get(monster);
  // export_web.py's seven settings; a NULL in the view was left out when it was read.
  const setting = (key: keyof MonsterCodex): number | null => {
    const value = codex?.[key];
    return typeof value === 'number' ? value : null;
  };
  // Encounters per place over every day, in the order export_web.py meets them (its loop over the
  // `mon` rows), so equal counts keep that order.
  const groups = snapshot.aggregator.agg({
    table: 'mon',
    days: allDays(snapshot),
    where: [{ col: 'monster', op: 'eq', value: monster }],
    by: ['place'],
    sums: ['enc'],
    ordered: true,
  });
  const encByPlace = new Map(groups.map((g) => [String(g.key('place')), g.n('enc')]));
  return {
    dataVersion: snapshot.dataVersion,
    id: monster,
    name: info?.name ?? monster,
    role: info?.role ?? null,
    grade: info?.grade ?? null,
    codex: {
      maxHp: setting('maxHp'),
      attackDamage: setting('attackDamage'),
      attackInterval: setting('attackInterval'),
      attackRange: setting('attackRange'),
      detectionRange: setting('detectionRange'),
      pursuitRange: setting('pursuitRange'),
      movementSpeed: setting('movementSpeed'),
    },
    drops: (meta.drops.get(monster)?.items ?? []).map(({ name, rarity, p, q }) => ({
      name,
      rarity,
      p,
      q,
    })),
    places: monsterPlaceList(encByPlace).places,
  };
};

const OUTCOME_SUMS = ['enc', 'deaths', 'kills', 'tbK', 'tbU', 'c11'];

/** Daily encounters, deaths and kills over `axis`; `viewFrom` = the first day of the period. */
const dailyOf = (
  snapshot: DailySnapshot,
  where: Cond[],
  axis: DayRange,
  viewFrom: number,
): MonsterDaily => {
  const { meta } = snapshot;
  const byDay = [DAY_INDEX_KEY];
  const perDayGroup = lookup(
    snapshot.aggregator.agg({
      table: 'mon',
      days: axis,
      where,
      by: byDay,
      sums: ['enc', 'deaths', 'kills'],
    }),
    byDay,
  );
  const dis = dayIndexes(axis);
  const axisDays = dis.map((i) => meta.days[i] ?? '');
  const from = axisDays[0] ?? '';
  const to = axisDays[axisDays.length - 1] ?? '';
  return {
    days: axisDays,
    viewFrom: meta.days[viewFrom] ?? '',
    day: dis.map((i) => {
      const g = perDayGroup(i);
      return {
        enc: g.n('enc'),
        deaths: g.n('deaths'),
        kills: g.n('kills'),
        death: rate(g.n('deaths'), g.n('enc')),
      };
    }),
    events: meta.patches
      .filter(({ date }) => date >= from && date <= to)
      .map(({ date, label }) => ({ date, label })),
  };
};

/** Durations and how unkilled encounters ended, from one total of OUTCOME_SUMS. */
const endingsOf = (a: Group): Omit<MonsterOutcomesCompare, 'daily'> => {
  const enc = a.n('enc');
  const kills = a.n('kills');
  const unkilled = enc - kills;
  const c11 = a.v('c11');
  return {
    duration: {
      killed: {
        n: kills,
        share: rate(kills, enc),
        median: median(a.hist('durK'), 10),
        pct: pctVec(a.v('tbK')),
      },
      unkilled: {
        n: unkilled,
        share: rate(unkilled, enc),
        median: median(a.hist('durU'), 10),
        pct: pctVec(a.v('tbU')),
      },
    },
    unkilledEnd: { n: vectorOr(c11, UNKILLED_END_SLOTS), pct: pctVec(c11) },
  };
};

export const buildMonsterOutcomes = (
  snapshot: DailySnapshot,
  { monster, place, scope, days, view, compare }: MonsterOutcomesArgs,
): MonsterOutcomesResponse => {
  const { meta } = snapshot;
  const where = monsterWhere(snapshot, 'mon', monster, place);
  const v = monTotal(snapshot, view, where, OUTCOME_SUMS);
  const a =
    days.lo === view.lo && days.hi === view.hi ? v : monTotal(snapshot, days, where, OUTCOME_SUMS);
  const nv = dayCount(view);

  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(meta.days, view),
    scope,
    summary: {
      encPerDay: perDay(v.n('enc'), nv),
      enc: v.n('enc'),
      deaths: v.n('deaths'),
      kills: v.n('kills'),
      death100: rate(v.n('deaths'), v.n('enc')),
      killRate: rate(v.n('kills'), v.n('enc')),
    },
    daily: dailyOf(snapshot, where, dayWindow(view.hi, Math.max(nv, DAILY_MIN_DAYS)), view.lo),
    ...endingsOf(a),
    // `summary` (the KPIs) is the view's only. B's daily covers its own days (not extended).
    ...compareFields(meta.days, compare, (range) => ({
      daily: dailyOf(snapshot, where, range, range.lo),
      ...endingsOf(monTotal(snapshot, range, where, OUTCOME_SUMS)),
    })),
  };
};

/**
 * period.py `U`: monster × place over the days, without the field and the unknown kind, in the
 * reference's order (`ordered`: ties of this monster's places and the sum behind the mean). Units
 * under 30 encounters never count, so they are left out here, except this monster's own places
 * (`orKey`), which still decide its place and values.
 */
const comparisonUnits = (snapshot: DailySnapshot, monster: string, days: DayRange): Group[] =>
  snapshot.aggregator.agg({
    table: 'mon',
    days,
    where: [
      { col: 'place', op: 'ne', value: FIELD_PLACE },
      { col: 'place', op: 'notPrefix', value: UNKNOWN_PREFIX },
    ],
    by: ['monster', 'place'],
    sums: ['enc', 'deaths', 'kills'],
    having: { min: { enc: MIN_SAMPLE_N }, orKey: { col: 'monster', value: monster } },
    ordered: true,
  });

/** This monster's unit with the most encounters; the first of a tie, as period.py `max`. */
const busiestUnit = (units: readonly Group[], monster: string): Group | undefined =>
  units.reduce<Group | undefined>(
    (best, g) =>
      g.key('monster') === monster && (best === undefined || g.n('enc') > best.n('enc')) ? g : best,
    undefined,
  );

export const buildMonsterComparison = (
  snapshot: DailySnapshot,
  { monster, place, scope, days, peers, comparePlace }: MonsterComparisonArgs,
): MonsterComparisonResponse => {
  const { meta } = snapshot;
  const nd = dayCount(days);
  const units = comparisonUnits(snapshot, monster, days);
  const best = place ? undefined : busiestUnit(units, monster);
  const bestKey = best ? String(best.key('place')) : undefined;
  // period.py `me_place`: the place asked for, or for every place the busiest unit's; null when it
  // has none or its key has no API shape.
  const mePlace = place ?? (bestKey === undefined ? null : placeToArea(bestKey));
  /** A unit at `at`, or with every place at the busiest unit's key as it is (period.py `p == …`). */
  const atPlace = (g: Group, at: MonsterPlace | undefined): boolean =>
    at
      ? samePlace(placeToArea(String(g.key('place'))), at)
      : bestKey !== undefined && g.key('place') === bestKey;
  const isMe = (g: Group): boolean => g.key('monster') === monster && atPlace(g, place);
  // period.py `cmp_place or me_place`. Without a compare place it filters by the raw key, so a key
  // with no API shape still finds its units; the response then shows a null place.
  const compareAt = comparePlace ?? place;
  const mine = gradeOf(snapshot, monster);

  const compared = units
    .filter((g) => {
      const other = String(g.key('monster'));
      if (meta.monsters.get(other)?.role === SUMMON_ROLE || g.n('enc') < MIN_SAMPLE_N || isMe(g)) {
        return false;
      }
      return peers === 'grade'
        ? sameGrade(gradeOf(snapshot, other), mine)
        : other !== monster && atPlace(g, compareAt);
    })
    .map((g) => unitValues(g, nd));
  // Compared as a unit too: for every place, the busiest unit's values.
  const me = unitValues(
    best ??
      monTotal(snapshot, days, monsterWhere(snapshot, 'mon', monster, place), [
        'enc',
        'deaths',
        'kills',
      ]),
    nd,
  );

  const metrics = Object.fromEntries(
    COMPARISON_METRICS.map((name): [ComparisonMetricName, ComparisonMetric | null] => {
      const values = compared.map((u) => u[name]).filter((x): x is number => x !== null);
      const value = me[name];
      if (!values.length || value === null) {
        return [name, null];
      }
      // Added in unit order, as period.py `sum`.
      const mean = sum(values) / values.length;
      return [
        name,
        {
          min: r4(Math.min(...values)),
          max: r4(Math.max(...values)),
          mean: r4(mean),
          me: value,
          vsMean: mean ? r4((100 * (value - mean)) / mean) : null,
        },
      ];
    }),
  ) as Record<ComparisonMetricName, ComparisonMetric | null>;

  // `peers=grade` compares across places: the place shown is this monster's own.
  const shown = peers === 'grade' ? mePlace : (comparePlace ?? mePlace);
  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(meta.days, days),
    scope,
    peers,
    compareArea: shown?.area ?? null,
    compareStage: shown?.stage ?? null,
    meArea: mePlace?.area ?? null,
    meStage: mePlace?.stage ?? null,
    units: compared.length,
    me,
    metrics,
  };
};

/** Every slot of a readiness axis over `days`. */
const bandsOf = (
  snapshot: DailySnapshot,
  { monster, place, by }: Pick<MonsterReadinessArgs, 'monster' | 'place' | 'by'>,
  days: DayRange,
): MonsterReadinessCompare => {
  const nd = dayCount(days);
  const { dim, slots } = READINESS_DIMS[by];
  const band = lookup(
    snapshot.aggregator.agg({
      table: 'monb',
      days,
      where: [
        ...monsterWhere(snapshot, 'monb', monster, place),
        { col: 'dim', op: 'eq', value: dim },
      ],
      by: ['band'],
      sums: ['enc', 'kills', 'deaths'],
      distinct: ['pl'],
    }),
    ['band'],
  );
  return {
    bands: Array.from({ length: slots }, (_, b) => {
      const g = band(b);
      const enc = g.n('enc');
      const people = g.distinct('pl');
      // Too few players to show a count: a sample marker (`low`), not masking, so the band's
      // other values stay (SCREEN_API_GUIDE.md 5장·7장; period.py shows the count).
      const players = people >= MIN_BAND_PLAYERS ? people : null;
      return {
        band: b,
        enc,
        encPerDay: perDay(enc, nd),
        players,
        death100: rate(g.n('deaths'), enc),
        killRate: rate(g.n('kills'), enc),
        dur: median(g.hist('dur'), 10),
        low: enc < MIN_SAMPLE_N || players === null,
      };
    }),
  };
};

export const buildMonsterReadiness = (
  snapshot: DailySnapshot,
  args: MonsterReadinessArgs,
): MonsterReadinessResponse => {
  const { monster, place, scope, days, by, compare } = args;
  const nd = dayCount(days);
  const a = monTotal(snapshot, days, monsterWhere(snapshot, 'mon', monster, place), [
    'enc',
    'deaths',
    'kills',
  ]);
  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(snapshot.meta.days, days),
    scope,
    by,
    ...bandsOf(snapshot, args, days),
    // The reference line stays the view's `overall`: B gives its bands only.
    overall: {
      encPerDay: perDay(a.n('enc'), nd),
      death100: rate(a.n('deaths'), a.n('enc')),
      killRate: rate(a.n('kills'), a.n('enc')),
      dur: median(a.hist('durK', 'durU'), 10),
    },
    ...compareFields(snapshot.meta.days, compare, (range) => bandsOf(snapshot, args, range)),
  };
};

interface AbilityTable {
  /** This monster's abilities, in the reference's order. */
  groups: Group[];
  /** The row of one ability from its group (EMPTY_GROUP when not used in these days). */
  rowOf: (ability: string, g: Group) => MonsterAbilityRow;
}

/**
 * This monster's abilities over `days` (in the reference's order) and the row of one of them,
 * with the bench of that period (medians over same-grade monsters' abilities). An ability not
 * used in these days gives a row of zeros and nulls.
 */
// Exported for the spec, which checks the bench and shares of a B row against it.
export const abilityTable = (
  snapshot: DailySnapshot,
  { monster, place }: Pick<MonsterCardArgs, 'monster' | 'place'>,
  days: DayRange,
): AbilityTable => {
  const { aggregator, meta } = snapshot;
  const groups = aggregator.agg({
    table: 'atk',
    days,
    where: monsterWhere(snapshot, 'atk', monster, place),
    by: ['ability'],
    sums: ['use', 'hitUse', 'hit', 'multi', 'ev', 'pctSum', 'pct1Sum', 'dmg'],
    // The reference's order, so the stable sort below breaks ties the same way.
    ordered: true,
  });
  // Damage without a cast counts in the total too (period.py adds every ability).
  const totalUse = sum(groups.map((g) => g.n('use')));
  const totalDmg = sum(groups.map((g) => g.n('dmg')));
  const kindOf = (ability: string): string => meta.abilities.get(ability)?.kindKo ?? '';

  // Same-grade monsters' abilities with enough uses and hits, for the bench.
  const peerRows = aggregator
    .agg({
      table: 'atk',
      days,
      where: sameGradeWhere(snapshot, monster),
      by: ['monster', 'ability'],
      sums: ['use', 'hitUse', 'hit', 'pctSum'],
      having: { min: { use: MIN_SAMPLE_N, hit: MIN_SAMPLE_N } },
    })
    .map((g) => ({
      kind: kindOf(String(g.key('ability'))),
      hitRate: rate(g.n('hitUse'), g.n('use')),
      pct: r4(g.n('pctSum') / g.n('hit')),
    }));
  const benches = new Map<string, AbilityBench>();
  const benchOf = (kind: string): AbilityBench => {
    let bench = benches.get(kind);
    if (!bench) {
      const same = peerRows.filter((p) => p.kind === kind);
      const src = same.length >= BENCH_MIN_SAME ? same : peerRows;
      bench = {
        n: src.length,
        same: same.length >= BENCH_MIN_SAME,
        hitRate: listMedian(src.map((p) => p.hitRate)),
        pct: listMedian(src.map((p) => p.pct)),
      };
      benches.set(kind, bench);
    }
    return { ...bench };
  };

  const rowOf = (ability: string, g: Group): MonsterAbilityRow => {
    const kind = kindOf(ability);
    const hit = g.n('hit');
    const per = (measure: string): number | null => (hit ? r4(g.n(measure) / hit) : null);
    return {
      ability,
      name: skillName(ability, meta.abilities.get(ability)?.label, kind),
      kind,
      use: g.n('use'),
      useShare: rate(g.n('use'), totalUse),
      dmgShare: rate(g.n('dmg'), totalDmg),
      hitRate: rate(g.n('hitUse'), g.n('use')),
      pct: per('pctSum'),
      pct1: per('pct1Sum'),
      hit,
      multiShare: rate(g.n('multi'), hit),
      evPerHit: per('ev'),
      bench: benchOf(kind),
    };
  };
  return { groups, rowOf };
};

export const buildMonsterAbilities = (
  snapshot: DailySnapshot,
  args: MonsterComparedArgs,
): MonsterAbilitiesResponse => {
  const { scope, days, compare } = args;
  const { groups, rowOf } = abilityTable(snapshot, args, days);
  const rows = groups
    // period.py skips abilities never cast (damage only).
    .filter((g) => g.n('use') !== 0)
    .map((g) => rowOf(String(g.key('ability')), g))
    // Array.prototype.sort is stable: equal shares and uses keep the reference's order.
    .sort((x, y) => (y.dmgShare ?? 0) - (x.dmgShare ?? 0) || y.use - x.use);

  return {
    dataVersion: snapshot.dataVersion,
    period: periodOf(snapshot.meta.days, days),
    scope,
    rows,
    // B per row of the view, matched by ability id, with B's own bench.
    ...compareFields(snapshot.meta.days, compare, (range): MonsterAbilitiesCompare => {
      const b = abilityTable(snapshot, args, range);
      const byAbility = lookup(b.groups, ['ability']);
      return { rows: rows.map(({ ability }) => b.rowOf(ability, byAbility(ability))) };
    }),
  };
};
