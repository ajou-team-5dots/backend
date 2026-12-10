import { Injectable, Logger } from '@nestjs/common';

import { MIN_MONSTER_ENC } from '../common/criteria.js';
import { deepFreeze } from '../common/deep-freeze.js';
import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { DUNGEON_STAGES, DUNGEONS, monsterPlaceList } from '../daily/places.js';
import type { CatalogMonster, CatalogResponse } from '../types/screen-api.js';

interface MonsterTotal {
  enc: number;
  /** Encounters per place, in first-seen order (ties keep this order, as in the reference). */
  places: Map<string, number>;
}

/**
 * Encounters per monster and place over all days, in the order the reference export_web.py meets
 * them (a loop over the `mon` rows): `ordered` keeps that order, so sorting by count leaves ties
 * as the reference does.
 */
const monsterTotals = (snapshot: DailySnapshot): Map<string, MonsterTotal> => {
  const totals = new Map<string, MonsterTotal>();
  const groups = snapshot.aggregator.agg({
    table: 'mon',
    days: { lo: 0, hi: snapshot.meta.days.length - 1 },
    by: ['monster', 'place'],
    sums: ['enc'],
    ordered: true,
  });
  groups.forEach((group) => {
    const monster = String(group.key('monster'));
    const enc = group.n('enc');
    const total = totals.get(monster) ?? { enc: 0, places: new Map<string, number>() };
    total.enc += enc;
    total.places.set(String(group.key('place')), enc);
    totals.set(monster, total);
  });
  return totals;
};

interface BuiltCatalog {
  catalog: CatalogResponse;
  /** Places left out of `monsters[].places` because the API cannot name them. */
  droppedPlaces: number;
}

/** The `/catalog` response for one snapshot and how many places it left out. */
const buildCatalogCounted = (snapshot: DailySnapshot): BuiltCatalog => {
  const { meta } = snapshot;
  let droppedPlaces = 0;
  const from = meta.days[0] ?? '';
  const to = meta.days[meta.days.length - 1] ?? '';

  const monsters: CatalogMonster[] = [...monsterTotals(snapshot)]
    .filter(([, total]) => total.enc >= MIN_MONSTER_ENC)
    .sort(([, a], [, b]) => b.enc - a.enc)
    .map(([id, total]) => {
      const info = meta.monsters.get(id);
      const { places, dropped } = monsterPlaceList(total.places);
      droppedPlaces += dropped;
      return {
        id,
        name: info?.name ?? id,
        role: info?.role ?? null,
        grade: info?.grade ?? null,
        // The same places as `/monsters/{monsterId}`, without the counts.
        places: places.map(({ area, stage }) => ({ area, stage })),
      };
    });

  const catalog: CatalogResponse = {
    dataVersion: snapshot.dataVersion,
    dates: { from, to, list: [...meta.days] },
    // ISO dates compare as text; meta.patches is already oldest first.
    patches: meta.patches
      .filter(({ date }) => date >= from && date <= to)
      .map(({ date, label }) => ({ date, label })),
    dungeons: DUNGEONS.map(({ id, name }) => ({ id, name, stages: [...DUNGEON_STAGES] })),
    monsters,
  };
  return { catalog, droppedPlaces };
};

/** The `/catalog` response for one snapshot (SCREEN_API_GUIDE.md 5장 `GET /catalog`). */
export const buildCatalog = (snapshot: DailySnapshot): CatalogResponse =>
  buildCatalogCounted(snapshot).catalog;

@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);

  /** One catalog per snapshot: it depends on nothing but the snapshot. */
  private readonly built = new WeakMap<DailySnapshot, CatalogResponse>();

  constructor(private readonly daily: DailyStore) {}

  get(): CatalogResponse {
    const snapshot = this.daily.current();
    const cached = this.built.get(snapshot);
    if (cached !== undefined) {
      return cached;
    }
    const { catalog: built, droppedPlaces } = buildCatalogCounted(snapshot);
    if (droppedPlaces > 0) {
      // The count only: monster ids and place keys stay out of the log.
      this.logger.warn(`API 모양으로 바꿀 수 없어 목록에서 뺀 장소 ${droppedPlaces}개`);
    }
    // Every request gets this same object: frozen, so no caller can change it for the next one.
    const catalog = deepFreeze(built);
    this.built.set(snapshot, catalog);
    return catalog;
  }
}
