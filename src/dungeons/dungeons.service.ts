import { Injectable, NotFoundException } from '@nestjs/common';

import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { type CompareQuery, dayIndexOf, dayWindow, resolveCompare } from '../daily/period.js';
import { DUNGEONS } from '../daily/places.js';
import type { DayRange } from '../lib/range-agg/index.js';
import type {
  DungeonDeathsResponse,
  DungeonFlowResponse,
  DungeonId,
  DungeonMonstersResponse,
  DungeonPlayersResponse,
  DungeonTrendResponse,
  Scope,
} from '../types/screen-api.js';

import type {
  DungeonDeathsQueryDto,
  DungeonPlayersQueryDto,
  DungeonStageQueryDto,
  DungeonTrendQueryDto,
} from './dto/dungeon-query.dto.js';
import {
  buildDungeonDeaths,
  buildDungeonFlow,
  buildDungeonMonsters,
  buildDungeonPlayers,
  buildDungeonTrend,
  type DungeonCardArgs,
} from './dungeon-calc.js';

/** A known dungeon id, or a 404 that does not repeat the value. */
const dungeonOf = (dungeonId: string): DungeonId => {
  const dungeon = DUNGEONS.find(({ id }) => id === dungeonId);
  if (!dungeon) {
    throw new NotFoundException('없는 던전: dungeonId');
  }
  return dungeon.id;
};

interface PeriodQuery extends CompareQuery {
  to: string;
  days: number;
}

interface CardQuery extends PeriodQuery {
  scope: Scope;
}

interface Periods {
  view: DayRange;
  /** undefined = an empty B. */
  compare: DayRange | undefined;
}

/**
 * The view, from `to` (must be a day with data) and `days`, and the compare period B
 * (resolveCompare: a B that breaks the rules is a 400).
 */
const periodsOf = (
  snapshot: DailySnapshot,
  { to, days, compareTo, compareDays }: PeriodQuery,
): Periods => {
  const end = dayIndexOf(snapshot, 'to', to);
  return {
    view: dayWindow(end, days),
    compare: resolveCompare(snapshot, end, days, { compareTo, compareDays }),
  };
};

@Injectable()
export class DungeonsService {
  constructor(private readonly daily: DailyStore) {}

  /** GET /dungeons/{dungeonId}/trend. Always the view (no `scope`). */
  trend(dungeonId: string, query: DungeonTrendQueryDto): DungeonTrendResponse {
    const dungeon = dungeonOf(dungeonId);
    const snapshot = this.daily.current();
    return buildDungeonTrend(snapshot, {
      dungeon,
      stage: query.stage ?? 0,
      ...periodsOf(snapshot, query),
    });
  }

  /** GET /dungeons/{dungeonId}/players */
  players(dungeonId: string, query: DungeonPlayersQueryDto): DungeonPlayersResponse {
    const snapshot = this.daily.current();
    return buildDungeonPlayers(snapshot, this.card(snapshot, dungeonId, query));
  }

  /** GET /dungeons/{dungeonId}/flow */
  flow(dungeonId: string, query: DungeonStageQueryDto): DungeonFlowResponse {
    const snapshot = this.daily.current();
    return buildDungeonFlow(snapshot, {
      ...this.card(snapshot, dungeonId, query),
      stage: query.stage ?? 0,
    });
  }

  /** GET /dungeons/{dungeonId}/deaths. `mapStage` only counts without `stage`. */
  deaths(dungeonId: string, query: DungeonDeathsQueryDto): DungeonDeathsResponse {
    const snapshot = this.daily.current();
    const stage = query.stage ?? 0;
    return buildDungeonDeaths(snapshot, {
      ...this.card(snapshot, dungeonId, query),
      stage,
      mapStage: stage ? undefined : query.mapStage,
    });
  }

  /** GET /dungeons/{dungeonId}/monsters */
  monsters(dungeonId: string, query: DungeonStageQueryDto): DungeonMonstersResponse {
    const snapshot = this.daily.current();
    return buildDungeonMonsters(snapshot, {
      ...this.card(snapshot, dungeonId, query),
      stage: query.stage ?? 0,
    });
  }

  /**
   * The dungeon, the card's days and B. `to` and B are checked against the data even for
   * `scope=all`, so a bad date is a 400 whatever the scope; `scope=all` is never compared.
   */
  private card(snapshot: DailySnapshot, dungeonId: string, query: CardQuery): DungeonCardArgs {
    const dungeon = dungeonOf(dungeonId);
    const { view, compare } = periodsOf(snapshot, query);
    const all = query.scope === 'all';
    return {
      dungeon,
      scope: query.scope,
      days: all ? { lo: 0, hi: snapshot.meta.days.length - 1 } : view,
      compare: all ? undefined : compare,
    };
  }
}
