import { Injectable, NotFoundException } from '@nestjs/common';

import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { type CompareQuery, dayIndexOf, dayWindow, resolveCompare } from '../daily/period.js';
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
  /** Day index of `to`. */
  end: number;
}

type CardQuery = Pick<MonsterComparisonQueryDto, 'to' | 'days' | 'scope' | 'area' | 'stage'>;

/**
 * The compare period B of a card (resolveCompare: a B that breaks the rules is a 400). It is
 * checked even for `scope=all`, so a bad B is a 400 whatever the scope; `scope=all` is never
 * compared.
 */
const compareOf = (
  snapshot: DailySnapshot,
  { args, end }: Card,
  query: CompareQuery & { days: number },
): DayRange | undefined => {
  const compare = resolveCompare(snapshot, end, query.days, query);
  return args.scope === 'all' ? undefined : compare;
};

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
    const card = this.card(snapshot, monsterId, query);
    return buildMonsterOutcomes(snapshot, {
      ...card.args,
      view: card.view,
      compare: compareOf(snapshot, card, query),
    });
  }

  /**
   * GET /monsters/{monsterId}/comparison. `peers=area` compares at the place asked for, else at
   * this monster's own (period.py `cmp_place or me_place`); `peers=grade` ignores the compare place.
   */
  comparison(monsterId: string, query: MonsterComparisonQueryDto): MonsterComparisonResponse {
    const snapshot = this.daily.current();
    const { args } = this.card(snapshot, monsterId, query);
    const { peers, compareArea, compareStage } = query;
    const comparePlace =
      compareArea !== undefined && compareStage !== undefined
        ? { area: compareArea, stage: compareStage }
        : undefined;
    return buildMonsterComparison(snapshot, { ...args, peers, comparePlace });
  }

  /** GET /monsters/{monsterId}/readiness */
  readiness(monsterId: string, query: MonsterReadinessQueryDto): MonsterReadinessResponse {
    const snapshot = this.daily.current();
    const card = this.card(snapshot, monsterId, query);
    return buildMonsterReadiness(snapshot, {
      ...card.args,
      by: query.by,
      compare: compareOf(snapshot, card, query),
    });
  }

  /** GET /monsters/{monsterId}/abilities */
  abilities(monsterId: string, query: MonsterCardQueryDto): MonsterAbilitiesResponse {
    const snapshot = this.daily.current();
    const card = this.card(snapshot, monsterId, query);
    return buildMonsterAbilities(snapshot, {
      ...card.args,
      compare: compareOf(snapshot, card, query),
    });
  }

  /**
   * The monster, the place and the card's days, plus the view. `to` is checked against the data
   * even for `scope=all`, so a bad date is a 400 whatever the scope.
   */
  private card(
    snapshot: DailySnapshot,
    monsterId: string,
    { to, days, scope, area, stage }: CardQuery,
  ): Card {
    const monster = monsterOf(snapshot, monsterId);
    const end = dayIndexOf(snapshot, 'to', to);
    const view = dayWindow(end, days);
    return {
      args: {
        monster,
        place: area !== undefined && stage !== undefined ? { area, stage } : undefined,
        scope,
        days: scope === 'all' ? { lo: 0, hi: snapshot.meta.days.length - 1 } : view,
      },
      view,
      end,
    };
  }
}
