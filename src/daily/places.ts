import type { DungeonId, MonsterPlace } from '../types/screen-api.js';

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
/** Dungeon runs whose kind is unknown; the data starts the place with this text. */
const UNKNOWN_PREFIX = '종류 모름';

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
