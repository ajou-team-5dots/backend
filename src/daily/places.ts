import { MIN_PLACE_ENC } from '../common/criteria.js';
import type { DungeonId, MonsterPlace, MonsterPlaceEnc } from '../types/screen-api.js';

/** A dungeon's API id and its name in the data (`kind` in the daily tables). */
export interface Dungeon {
  id: DungeonId;
  name: string;
}

/** The four dungeons in the reference order (period.py `KINDS`), with their names in the data. */
export const DUNGEONS: readonly Dungeon[] = [
  { id: 'forest', name: '숲' },
  { id: 'mountain', name: '바위산' },
  { id: 'mine', name: '광산' },
  { id: 'nether', name: '네더' },
];

/** Dungeon stages a screen can pick (period.py `STAGES`). */
export const DUNGEON_STAGES: readonly number[] = [2, 3, 4, 5];

const FIELD = '필드';
/** The field's place key (stage 0). */
export const FIELD_PLACE = `${FIELD}|0`;
/** Dungeon runs whose kind is unknown; the data starts the place with this text. */
export const UNKNOWN_PREFIX = '종류 모름';

const DUNGEON_ID_BY_NAME = new Map(DUNGEONS.map(({ id, name }) => [name, id]));

/**
 * A `place` key of the daily tables ('필드|0', '종류 모름|1', '숲|3', …) as `{ area, stage }`.
 * null for anything else (a stage that does not fit its area, an unknown dungeon name), so no
 * place reaches a response in a shape the API does not define.
 */
export const placeToArea = (place: string): MonsterPlace | null => {
  const bar = place.lastIndexOf('|');
  const kind = place.slice(0, bar);
  const stageText = place.slice(bar + 1);
  if (bar < 0 || !/^\d$/.test(stageText)) {
    return null;
  }
  const stage = Number(stageText);
  if (kind === FIELD) {
    return stage === 0 ? { area: 'field', stage } : null;
  }
  if (kind.startsWith(UNKNOWN_PREFIX)) {
    return stage === 1 ? { area: 'unknown', stage } : null;
  }
  const id = DUNGEON_ID_BY_NAME.get(kind);
  return id !== undefined && DUNGEON_STAGES.includes(stage) ? { area: id, stage } : null;
};

/** Two places are the same when both are given and match. */
export const samePlace = (a: MonsterPlace | null, b: MonsterPlace | null): boolean =>
  a !== null && b !== null && a.area === b.area && a.stage === b.stage;

interface PlaceList {
  places: MonsterPlaceEnc[];
  /** Places with enough encounters that the API cannot name (e.g. '필드|3'), left out. */
  dropped: number;
}

/**
 * A monster's places with MIN_PLACE_ENC or more encounters, most first (export_web.py `places`),
 * from encounters per place key in first-seen order: equal counts keep that order. Shared by
 * `/catalog` and `/monsters/{monsterId}`.
 */
export const monsterPlaceList = (places: ReadonlyMap<string, number>): PlaceList => {
  const out: MonsterPlaceEnc[] = [];
  let dropped = 0;
  // Array.prototype.sort is stable: equal counts keep their first-seen order.
  [...places]
    .filter(([, enc]) => enc >= MIN_PLACE_ENC)
    .sort(([, a], [, b]) => b - a)
    .forEach(([place, enc]) => {
      // A place the API cannot name is left out rather than sent in an undefined shape.
      const area = placeToArea(place);
      if (area === null) {
        dropped += 1;
      } else {
        out.push({ ...area, enc });
      }
    });
  return { places: out, dropped };
};
