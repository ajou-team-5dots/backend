/**
 * Response types of the screen API (SCREEN_API_GUIDE.md 5장). This file is the reference:
 * the frontend repository copies it. Dates are ISO `YYYY-MM-DD`; dungeons are `DungeonId`s.
 */

/** Dungeon keys. The Korean names ('숲' …) are given only by `/catalog` `dungeons[].name`. */
export type DungeonId = 'forest' | 'mountain' | 'mine' | 'nether';

/** Where a monster was fought: `field` (stage 0), `unknown` (stage 1), or a dungeon (2~5). */
export type Area = 'field' | 'unknown' | DungeonId;

export interface MonsterPlace {
  area: Area;
  stage: number;
}

/** A place with its encounters over all days (`/monsters/{monsterId}` `places`). */
export interface MonsterPlaceEnc extends MonsterPlace {
  enc: number;
}

export interface PatchEvent {
  /** YYYY-MM-DD */
  date: string;
  label: string;
}

/** The days a card actually added up (cut at the first day with data). */
export interface Period {
  /** YYYY-MM-DD */
  from: string;
  /** YYYY-MM-DD */
  to: string;
  days: number;
}

export interface CatalogDates {
  /** First day with data, YYYY-MM-DD. */
  from: string;
  /** Last day with data, YYYY-MM-DD. */
  to: string;
  /** Every day from `from` to `to`, oldest first, no gaps. */
  list: string[];
}

export interface CatalogDungeon {
  id: DungeonId;
  name: string;
  /** Stages 2~5. Stage 1 is left out: its dungeon kind is not known. */
  stages: number[];
}

export interface CatalogMonster {
  id: string;
  /** Korean name; the id when the monster has none. */
  name: string;
  /** mob | midboss | boss | summon, null when unknown. */
  role: string | null;
  /** weak | medium | strong | boss | summon, null when unknown. */
  grade: string | null;
  /** Places with 20 or more encounters over all days, most encounters first. */
  places: MonsterPlace[];
}

/** GET /catalog */
export interface CatalogResponse {
  dataVersion: string;
  dates: CatalogDates;
  /** Patches inside `dates`, oldest first. */
  patches: PatchEvent[];
  dungeons: CatalogDungeon[];
  /** Monsters with 30 or more encounters over all days, most encounters first. */
  monsters: CatalogMonster[];
}

/** One dungeon's daily series on the main trend card; one slot per day of `days`. */
export interface DungeonTrend {
  enc: number[];
  /** Runs (dungeon entries). */
  runs: number[];
  /** Deaths per 100 encounters, null on a day without encounters. */
  death: (number | null)[];
  /** [deaths, encounters] per day. */
  deathN: [number, number][];
}

export interface OverviewTrend {
  /** The view's days, YYYY-MM-DD. */
  days: string[];
  kinds: Record<DungeonId, DungeonTrend>;
  /** Patches inside `days`, oldest first. */
  events: PatchEvent[];
}

export interface OverviewProgress {
  days: string[];
  /** Kills per day: field · stage 1 · 2 · 3 · 4 · 5. */
  kill: number[][];
  /** Mining per day: common · uncommon · rare · unique. */
  mine: number[][];
}

export interface DungeonPlay {
  /** Run types: gathering · mixed · combat, in percent of classified runs; null when none. */
  pct: number[] | null;
  /** Runs: the three types + short runs. */
  n: number[];
  classifiedPerDay: number | null;
  shortPerDay: number | null;
}

/** GET /overview */
export interface OverviewResponse {
  dataVersion: string;
  period: Period;
  trend: OverviewTrend;
  progress: OverviewProgress;
  play: { kinds: Record<DungeonId, DungeonPlay> };
}

export type DifficultyMetric = 'death' | 'kill' | 'ttk' | 'hp';

export interface DifficultyCell {
  view: number | null;
  cmp: number | null;
  /** Sample sizes (encounters; solo kills for ttk; HP samples for hp). */
  nView: number;
  nCmp: number;
  /**
   * view − cmp (A − B) in the metric's unit: for `death` the difference in deaths per 100
   * encounters (%p), %p for `kill`, seconds for `ttk`, %p of max HP for `hp`. null when either is
   * missing.
   */
  diff: number | null;
  /** A sample below 30 on either side. */
  low: boolean;
}

export interface DifficultyRow {
  /** `all` = every dungeon (stages 1~5, unknown kind included). */
  scope: 'all' | DungeonId;
  cells: Record<DifficultyMetric, DifficultyCell>;
}

/** GET /overview/difficulty */
export interface DifficultyResponse {
  dataVersion: string;
  period: Period;
  /** The compare period B; null when it is empty (the default B is not all in the data). */
  comparePeriod: Period | null;
  /**
   * The same as `comparePeriod`.
   * @deprecated Use `comparePeriod`, the name the other cards use. Kept for the current screens.
   */
  compare: Period | null;
  rows: DifficultyRow[];
}

/** Which days a card adds up: the view (`to`·`days`) or every day with data. */
export type Scope = 'period' | 'all';

/**
 * The compare period B on the dungeon and monster cards (SCREEN_API_GUIDE.md 5장 「비교 기간」):
 * `comparePeriod` = B's dates, `compare` = the card's core values over B, in the same shape as the
 * view's. Both are set or both are null (B empty or the card uses `scope=all`), so checking one
 * narrows the other.
 */
export type Compared<T> =
  { comparePeriod: Period; compare: T } | { comparePeriod: null; compare: null };

/** Daily counts of one dungeon (or one of its stages); one slot per day of `days`. */
export interface DungeonTrendSeries {
  /** YYYY-MM-DD */
  days: string[];
  enc: number[];
  /** Runs (dungeon entries). */
  runs: number[];
  /** Deaths per 100 encounters, null on a day without encounters. */
  death: (number | null)[];
  /** [deaths, encounters] per day. */
  deathN: [number, number][];
  /** Patches inside `days`, oldest first. */
  events: PatchEvent[];
}

/**
 * GET /dungeons/{dungeonId}/trend. The axis `days` is the view, extended back to 7 days when shorter
 * (cut at the first day). `period` is the view itself. `compare` covers B's own days only (not
 * extended): Day N of B is `compare.days[N - 1]`, Day N of the view is the N-th day from `viewFrom`.
 */
export interface DungeonTrendBase extends DungeonTrendSeries {
  dataVersion: string;
  period: Period;
  /** First day of the view (the axis may start earlier). */
  viewFrom: string;
}

export type DungeonTrendResponse = DungeonTrendBase & Compared<DungeonTrendSeries>;

/** One stage's bar: shares of a bucket vector. `stage` 0 = every stage. */
export interface StageBar {
  stage: number;
  /** Shares in percent, null when the vector is all zeros. */
  pct: number[] | null;
  /** Daily average of the vector's total. */
  nPerDay: number | null;
  /** The vector's total. */
  n: number;
  /** `n` below 30. */
  low: boolean;
}

export interface DungeonPlayersCompare {
  /** Levels: 1–49 · 50–79 · 80–99 · 100 · 101+. */
  level: StageBar[];
  /** Armor: none · some · all six slots. */
  armor: StageBar[];
}

/** GET /dungeons/{dungeonId}/players: rows for every stage (0) and stages 2~5. */
export interface DungeonPlayersBase extends DungeonPlayersCompare {
  dataVersion: string;
  period: Period;
  scope: Scope;
}

export type DungeonPlayersResponse = DungeonPlayersBase & Compared<DungeonPlayersCompare>;

export interface StageRunType {
  stage: number;
  /** Gathering · mixed · combat, in percent of classified runs; null when none. */
  pct: number[] | null;
  /** Classified runs per day. */
  nPerDay: number | null;
  /** Short (unclassified) runs per day. */
  shortPerDay: number | null;
  /** Runs: classified + short. */
  n: number;
  /** `n` below 30. */
  low: boolean;
}

export interface DungeonSankey {
  /** Runs. */
  entry: number;
  /** Fought straight away · fought after mining · never fought. */
  pre: number[];
  /** After the first fight: mining · next fight · leave · death. */
  post: number[];
  /** links[pre][post] for the two fighting `pre` slots. */
  links: number[][];
  perDay: { entry: number | null; pre: (number | null)[]; post: (number | null)[] };
  /** Share of runs that fought, in percent. */
  foughtShare: number | null;
}

export interface DungeonFlowCompare {
  runType: StageRunType[];
  /** Encounters per run: 1–5 · 6–20 · 21–50 · 51+. */
  encPerRun: StageBar[];
  /** For the chosen stage (or every stage). */
  sankey: DungeonSankey;
  /** Time to the first fight: ≤30 s · 30 s–1 min · 1–3 min · >3 min. */
  toFirst: StageBar[];
  /** Time to the next fight: 10–30 s · 30 s–1 min · 1–3 min · >3 min · none. */
  toNext: StageBar[];
}

/** GET /dungeons/{dungeonId}/flow. Stage rows: every stage (0) and stages 2~5. */
export interface DungeonFlowBase extends DungeonFlowCompare {
  dataVersion: string;
  period: Period;
  scope: Scope;
}

export type DungeonFlowResponse = DungeonFlowBase & Compared<DungeonFlowCompare>;

export interface StageDeathRuns {
  stage: number;
  /** Runs with a death per 100 runs, null without runs. */
  rate: number | null;
  died: number;
  n: number;
}

export interface DeathMap {
  /** The one stage the map shows. */
  stage: number;
  /** Layers: movement · encounter start · death; cells = ring × 12 + direction. */
  layers: number[][];
  /** Per layer. */
  totals: number[];
  /** Per layer: the outermost ring (384+ blocks). */
  outer: number[];
}

export interface DungeonDeathsCompare {
  /** Every stage (0) and stages 2~5. */
  deathRuns: StageDeathRuns[];
  map: DeathMap;
}

/** GET /dungeons/{dungeonId}/deaths. B's map shows the view's `map.stage`. */
export interface DungeonDeathsBase extends DungeonDeathsCompare {
  dataVersion: string;
  period: Period;
  scope: Scope;
}

export type DungeonDeathsResponse = DungeonDeathsBase & Compared<DungeonDeathsCompare>;

/** One monster's values in a dungeon over a period. */
export interface DungeonMonsterValues {
  encPerDay: number | null;
  /** Deaths per 100 encounters. */
  death100: number | null;
  /** Median solo time to kill (s). */
  ttk: number | null;
  /** HP lost per encounter, percent of max HP. */
  hp: number | null;
  /** Median player level. */
  level: number | null;
  /** Fewer than 30 encounters. */
  low: boolean;
}

export interface DungeonMonsterRow extends DungeonMonsterValues {
  monster: string;
  /** Korean name; the id when the monster has none. */
  name: string;
  role: string | null;
  grade: string | null;
}

/** A view row's values over B; zeros and nulls (`low: true`) when it was not met in B. */
export interface DungeonMonsterCompareRow extends DungeonMonsterValues {
  monster: string;
}

export interface DungeonMonstersCompare {
  /** One per row of the view, in the same order (matched by `monster`). */
  rows: DungeonMonsterCompareRow[];
}

/** GET /dungeons/{dungeonId}/monsters: boss summons left out, most encounters first. */
export interface DungeonMonstersBase {
  dataVersion: string;
  period: Period;
  scope: Scope;
  rows: DungeonMonsterRow[];
}

export type DungeonMonstersResponse = DungeonMonstersBase & Compared<DungeonMonstersCompare>;

/** Codex settings (`mart.meta_codex`); null when the codex has no value. */
export interface MonsterCodex {
  maxHp: number | null;
  attackDamage: number | null;
  /** Seconds between attacks. */
  attackInterval: number | null;
  /** Blocks. */
  attackRange: number | null;
  detectionRange: number | null;
  pursuitRange: number | null;
  movementSpeed: number | null;
}

export interface MonsterDrop {
  name: string;
  rarity: string;
  /** Drop chance per kill. */
  p: number;
  /** Count when it drops. */
  q: number;
}

/** GET /monsters/{monsterId}: the basic info card. No period: it is always every day. */
export interface MonsterInfoResponse {
  dataVersion: string;
  id: string;
  /** Korean name; the id when the monster has none. */
  name: string;
  /** mob | midboss | boss | summon, null when unknown. */
  role: string | null;
  /** weak | medium | strong | boss | summon, null when unknown. */
  grade: string | null;
  codex: MonsterCodex;
  /** In the codex order; items never seen in the logs are left out. */
  drops: MonsterDrop[];
  /** Places with 20 or more encounters over all days, most encounters first. */
  places: MonsterPlaceEnc[];
}

/** The monster's key numbers over the view, whatever the card's `scope`. */
export interface MonsterSummary {
  encPerDay: number | null;
  enc: number;
  deaths: number;
  kills: number;
  /** Player deaths per 100 encounters. */
  death100: number | null;
  /** Kills per 100 encounters. */
  killRate: number | null;
}

export interface MonsterDay {
  enc: number;
  deaths: number;
  kills: number;
  /** Player deaths per 100 encounters, null on a day without encounters. */
  death: number | null;
}

/** Daily encounters and deaths: the view, extended back to 7 days when shorter. */
export interface MonsterDaily {
  /** The axis, YYYY-MM-DD. */
  days: string[];
  /** First day of the view (the axis may start earlier). */
  viewFrom: string;
  /** One per day of `days`. */
  day: MonsterDay[];
  /** Patches inside `days`, oldest first. */
  events: PatchEvent[];
}

export interface DurationGroup {
  /** Encounters in the group. */
  n: number;
  /** Share of all encounters, in percent. */
  share: number | null;
  /** Median duration (s). */
  median: number | null;
  /** <1 s · 1–2 · 2–3 · 3–5 · 5–10 · 10–20 · 20–30 · 30–60 · >60 s, in percent; null when none. */
  pct: number[] | null;
}

export interface MonsterDuration {
  killed: DurationGroup;
  unkilled: DurationGroup;
}

/**
 * How unkilled encounters ended: death · left the dungeon · out of range · fought another monster
 * · stayed near · no position. Not the order they are judged in.
 */
export interface UnkilledEnd {
  n: number[];
  /** In percent; null when there are none. */
  pct: number[] | null;
}

/**
 * The outcomes card over B. `daily` covers B's own days only (not extended to 7, `viewFrom` = its
 * first day): Day N of B is `daily.days[N - 1]`. There is no `summary`: the KPIs are the view's.
 */
export interface MonsterOutcomesCompare {
  daily: MonsterDaily;
  duration: MonsterDuration;
  unkilledEnd: UnkilledEnd;
}

/**
 * GET /monsters/{monsterId}/outcomes. `summary` and `daily` always use the view, so `period` is
 * the view; `scope` applies to `duration` and `unkilledEnd` only.
 */
export interface MonsterOutcomesBase {
  dataVersion: string;
  period: Period;
  scope: Scope;
  summary: MonsterSummary;
  daily: MonsterDaily;
  duration: MonsterDuration;
  unkilledEnd: UnkilledEnd;
}

export type MonsterOutcomesResponse = MonsterOutcomesBase & Compared<MonsterOutcomesCompare>;

/** Who the monster is compared with: the same grade (role and grade) or the same place. */
export type Peers = 'grade' | 'area';

/** The values of one monster at one place. */
export interface MonsterUnitValues {
  enc: number;
  encPerDay: number | null;
  death100: number | null;
  killRate: number | null;
  /** Median solo time to kill (s). */
  ttk: number | null;
  /** Median player level. */
  level: number | null;
}

export type ComparisonMetricName = 'encPerDay' | 'death100' | 'killRate' | 'ttk' | 'level';

export interface ComparisonMetric {
  /** Over the compared units. */
  min: number;
  max: number;
  mean: number;
  /** This monster's value. */
  me: number;
  /** (me − mean) ÷ mean × 100, null when the mean is 0. */
  vsMean: number | null;
}

/**
 * GET /monsters/{monsterId}/comparison. Units are monster × dungeon stage with 30 or more
 * encounters (boss summons, the field and the unknown kind left out).
 */
export interface MonsterComparisonResponse {
  dataVersion: string;
  period: Period;
  scope: Scope;
  peers: Peers;
  /** The place compared at: for `peers=grade` always `meArea`·`meStage`. */
  compareArea: Area | null;
  compareStage: number | null;
  /**
   * Where this monster's values come from: the place asked for, or for every place the dungeon
   * stage with the most encounters. null when it has none or its key has no API shape
   * (SCREEN_API_GUIDE.md 5장).
   */
  meArea: Area | null;
  meStage: number | null;
  /** Units compared with. */
  units: number;
  me: MonsterUnitValues;
  /** null when there is nothing to compare with or this monster has no value. */
  metrics: Record<ComparisonMetricName, ComparisonMetric | null>;
}

/** Readiness axis: weapon tier, level band or armor tier. */
export type ReadinessBy = 'weapon' | 'level' | 'armor';

export interface ReadinessBand {
  /**
   * The slot: weapon none · wood · stone · iron · gold · diamond · netherite; level 1–49 · 50–79 ·
   * 80–99 · 100 · 101+; armor none · leather · iron · gold · diamond · netherite.
   */
  band: number;
  enc: number;
  encPerDay: number | null;
  /** Distinct players; null below 5 (and without encounters). */
  players: number | null;
  death100: number | null;
  killRate: number | null;
  /** Median encounter duration (s). */
  dur: number | null;
  /** Fewer than 30 encounters or fewer than 5 players. */
  low: boolean;
}

/** The whole card's days without bands. */
export interface ReadinessOverall {
  encPerDay: number | null;
  death100: number | null;
  killRate: number | null;
  dur: number | null;
}

export interface MonsterReadinessCompare {
  /** Every slot of `by`, in slot order. */
  bands: ReadinessBand[];
}

/**
 * GET /monsters/{monsterId}/readiness. B gives its bands only: the reference line is the view's
 * `overall`.
 */
export interface MonsterReadinessBase extends MonsterReadinessCompare {
  dataVersion: string;
  period: Period;
  scope: Scope;
  by: ReadinessBy;
  overall: ReadinessOverall;
}

export type MonsterReadinessResponse = MonsterReadinessBase & Compared<MonsterReadinessCompare>;

/** The usual values: medians over same-grade monsters' abilities with 30+ uses and hits. */
export interface AbilityBench {
  /** Abilities the medians are over. */
  n: number;
  /** Whether they are of the same kind (3 or more), else every kind. */
  same: boolean;
  hitRate: number | null;
  pct: number | null;
}

export interface MonsterAbilityRow {
  ability: string;
  name: string;
  /** The ability kind's Korean name, '' when unknown. */
  kind: string;
  use: number;
  /** Share of this monster's uses, in percent. */
  useShare: number | null;
  /** Share of this monster's damage, in percent. */
  dmgShare: number | null;
  /** Uses that hit, in percent. */
  hitRate: number | null;
  /** Damage of one hit (one cast on one player, all its strikes), percent of max HP; mean. */
  pct: number | null;
  /** Damage of one strike, percent of max HP; mean. */
  pct1: number | null;
  /** Hits: casts × players hit. */
  hit: number;
  /** Hits of two or more strikes, in percent. */
  multiShare: number | null;
  /** Strikes per hit. */
  evPerHit: number | null;
  bench: AbilityBench;
}

export interface MonsterAbilitiesCompare {
  /**
   * One per row of the view, in the same order (matched by `ability`), with B's own `bench`. An
   * ability not used in B has `use: 0`, `hit: 0` and null `hitRate`·`pct`·`pct1`·`multiShare`·
   * `evPerHit`; its `useShare`·`dmgShare` are shares of B's totals (0, or null when B has none).
   */
  rows: MonsterAbilityRow[];
}

/** GET /monsters/{monsterId}/abilities: largest damage share first, then most uses. */
export interface MonsterAbilitiesBase {
  dataVersion: string;
  period: Period;
  scope: Scope;
  rows: MonsterAbilityRow[];
}

export type MonsterAbilitiesResponse = MonsterAbilitiesBase & Compared<MonsterAbilitiesCompare>;
