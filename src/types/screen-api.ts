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
  /** (view − cmp) ÷ cmp × 100, null when either is missing or cmp is 0. */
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
  /** null when the compare period is empty (nothing before the view). */
  compare: Period | null;
  rows: DifficultyRow[];
}

/** Which days a card adds up: the view (`to`·`days`) or every day with data. */
export type Scope = 'period' | 'all';

/**
 * GET /dungeons/{dungeonId}/trend. The axis is the view, extended back to 7 days when shorter
 * (cut at the first day). `period` is the view itself.
 */
export interface DungeonTrendResponse {
  dataVersion: string;
  period: Period;
  /** The axis, YYYY-MM-DD. */
  days: string[];
  /** First day of the view (the axis may start earlier). */
  viewFrom: string;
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

/** GET /dungeons/{dungeonId}/players: rows for every stage (0) and stages 2~5. */
export interface DungeonPlayersResponse {
  dataVersion: string;
  period: Period;
  scope: Scope;
  /** Levels: 1–49 · 50–79 · 80–99 · 100 · 101+. */
  level: StageBar[];
  /** Armor: none · some · all six slots. */
  armor: StageBar[];
}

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

/** GET /dungeons/{dungeonId}/flow. Stage rows: every stage (0) and stages 2~5. */
export interface DungeonFlowResponse {
  dataVersion: string;
  period: Period;
  scope: Scope;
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

/** GET /dungeons/{dungeonId}/deaths */
export interface DungeonDeathsResponse {
  dataVersion: string;
  period: Period;
  scope: Scope;
  /** Every stage (0) and stages 2~5. */
  deathRuns: StageDeathRuns[];
  map: DeathMap;
}

export interface DungeonMonsterRow {
  monster: string;
  /** Korean name; the id when the monster has none. */
  name: string;
  role: string | null;
  grade: string | null;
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

/** GET /dungeons/{dungeonId}/monsters: boss summons left out, most encounters first. */
export interface DungeonMonstersResponse {
  dataVersion: string;
  period: Period;
  scope: Scope;
  rows: DungeonMonsterRow[];
}
