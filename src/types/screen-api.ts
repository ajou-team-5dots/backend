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
