import { Injectable } from '@nestjs/common';

import { MIN_MONSTER_ENC, MIN_PLACE_ENC } from '../common/criteria.js';
import { deepFreeze } from '../common/deep-freeze.js';
import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { DUNGEON_STAGES, DUNGEONS, placeToArea } from '../daily/places.js';
import type { CatalogMonster, CatalogResponse, MonsterPlace } from '../types/screen-api.js';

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

/** Places with MIN_PLACE_ENC or more encounters, most first. Shared with `/monsters/{id}`. */
export const monsterPlaces = (places: ReadonlyMap<string, number>): MonsterPlace[] =>
  // Array.prototype.sort is stable: equal counts keep their first-seen order.
  [...places]
    .filter(([, enc]) => enc >= MIN_PLACE_ENC)
    .sort(([, a], [, b]) => b - a)
    .map(([place]) => placeToArea(place))
    // A place the API cannot name is left out rather than sent in an undefined shape.
    .filter((place): place is MonsterPlace => place !== null);

/** The `/catalog` response for one snapshot (SCREEN_API_GUIDE.md 5장 `GET /catalog`). */
export const buildCatalog = (snapshot: DailySnapshot): CatalogResponse => {
  const { meta } = snapshot;
  const from = meta.days[0] ?? '';
  const to = meta.days[meta.days.length - 1] ?? '';

  const monsters: CatalogMonster[] = [...monsterTotals(snapshot)]
    .filter(([, total]) => total.enc >= MIN_MONSTER_ENC)
    .sort(([, a], [, b]) => b.enc - a.enc)
    .map(([id, total]) => {
      const info = meta.monsters.get(id);
      return {
        id,
        name: info?.name ?? id,
        role: info?.role ?? null,
        grade: info?.grade ?? null,
        places: monsterPlaces(total.places),
      };
    });

  return {
    dataVersion: snapshot.dataVersion,
    dates: { from, to, list: [...meta.days] },
    // ISO dates compare as text; meta.patches is already oldest first.
    patches: meta.patches
      .filter(({ date }) => date >= from && date <= to)
      .map(({ date, label }) => ({ date, label })),
    dungeons: DUNGEONS.map(({ id, name }) => ({ id, name, stages: [...DUNGEON_STAGES] })),
    monsters,
  };
};

@Injectable()
export class CatalogService {
  /** One catalog per snapshot: it depends on nothing but the snapshot. */
  private readonly built = new WeakMap<DailySnapshot, CatalogResponse>();

  constructor(private readonly daily: DailyStore) {}

  get(): CatalogResponse {
    const snapshot = this.daily.current();
    const cached = this.built.get(snapshot);
    if (cached !== undefined) {
      return cached;
    }
    // Every request gets this same object: frozen, so no caller can change it for the next one.
    const catalog = deepFreeze(buildCatalog(snapshot));
    this.built.set(snapshot, catalog);
    return catalog;
  }
}
