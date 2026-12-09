import { Injectable, NotFoundException } from '@nestjs/common';

import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { dayIndexOf, dayWindow } from '../daily/period.js';
import type { DayRange } from '../lib/range-agg/index.js';
import type {
  MonsterAbilitiesResponse,
  MonsterComparisonResponse,
  MonsterInfoResponse,
  MonsterOutcomesResponse,
  MonsterReadinessResponse,
} from '../types/screen-api.js';

import type {
  MonsterCardQueryDto,
  MonsterComparisonQueryDto,
  MonsterReadinessQueryDto,
} from './dto/monster-query.dto.js';
import {
  buildMonsterAbilities,
  buildMonsterComparison,
  buildMonsterInfo,
  buildMonsterOutcomes,
  buildMonsterReadiness,
  comparisonPlaceOf,
  type MonsterCardArgs,
} from './monster-calc.js';

/**
 * A known monster id, or a 404 that does not repeat the value. Known = in `mart.daily_mon` on any
 * day or in `mart.meta_monsters`, not only the `/catalog` list (30+ encounters).
 */
const monsterOf = (snapshot: DailySnapshot, monsterId: string): string => {
  if (
    !snapshot.meta.monsters.has(monsterId) &&
    !snapshot.aggregator.keyValues('mon', 'monster').has(monsterId)
  ) {
    throw new NotFoundException('없는 몬스터: monsterId');
  }
  return monsterId;
};

interface Card {
  args: MonsterCardArgs;
  view: DayRange;
}

@Injectable()
export class MonstersService {
  constructor(private readonly daily: DailyStore) {}

  /** GET /monsters/{monsterId}. Every day, no period. */
  info(monsterId: string): MonsterInfoResponse {
    const snapshot = this.daily.current();
    return buildMonsterInfo(snapshot, { monster: monsterOf(snapshot, monsterId) });
  }

  /** GET /monsters/{monsterId}/outcomes. `summary` and `daily` always use the view. */
  outcomes(monsterId: string, query: MonsterCardQueryDto): MonsterOutcomesResponse {
    const snapshot = this.daily.current();
    const { args, view } = this.card(snapshot, monsterId, query);
    return buildMonsterOutcomes(snapshot, { ...args, view });
  }

  /**
   * GET /monsters/{monsterId}/comparison. `peers=area` compares at the place asked for, else at
   * this monster's own (period.py `cmp_place or me_place`); `peers=grade` ignores the compare place.
   */
  comparison(monsterId: string, query: MonsterComparisonQueryDto): MonsterComparisonResponse {
    const snapshot = this.daily.current();
    const { args } = this.card(snapshot, monsterId, query);
    const { peers, compareArea, compareStage } = query;
    let comparePlace = null;
    if (peers === 'area') {
      comparePlace =
        compareArea !== undefined && compareStage !== undefined
          ? { area: compareArea, stage: compareStage }
          : comparisonPlaceOf(snapshot, args);
    }
    return buildMonsterComparison(snapshot, { ...args, peers, comparePlace });
  }

  /** GET /monsters/{monsterId}/readiness */
  readiness(monsterId: string, query: MonsterReadinessQueryDto): MonsterReadinessResponse {
    const snapshot = this.daily.current();
    const { args } = this.card(snapshot, monsterId, query);
    return buildMonsterReadiness(snapshot, { ...args, by: query.by });
  }

  /** GET /monsters/{monsterId}/abilities */
  abilities(monsterId: string, query: MonsterCardQueryDto): MonsterAbilitiesResponse {
    const snapshot = this.daily.current();
    return buildMonsterAbilities(snapshot, this.card(snapshot, monsterId, query).args);
  }

  /**
   * The monster, the place and the card's days, plus the view. `to` is checked against the data
   * even for `scope=all`, so a bad date is a 400 whatever the scope.
   */
  private card(
    snapshot: DailySnapshot,
    monsterId: string,
    { to, days, scope, area, stage }: MonsterCardQueryDto,
  ): Card {
    const monster = monsterOf(snapshot, monsterId);
    const view = dayWindow(dayIndexOf(snapshot, 'to', to), days);
    return {
      args: {
        monster,
        place: area !== undefined && stage !== undefined ? { area, stage } : undefined,
        scope,
        days: scope === 'all' ? { lo: 0, hi: snapshot.meta.days.length - 1 } : view,
      },
      view,
    };
  }
}
