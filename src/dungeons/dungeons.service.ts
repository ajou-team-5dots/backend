import { Injectable, NotFoundException } from '@nestjs/common';

import type { DailySnapshot } from '../daily/daily-snapshot.js';
import { DailyStore } from '../daily/daily-store.service.js';
import { dayIndexOf, dayWindow } from '../daily/period.js';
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

/** The view, from `to` (must be a day with data) and `days`. */
const viewOf = (snapshot: DailySnapshot, to: string, days: number): DayRange =>
  dayWindow(dayIndexOf(snapshot, 'to', to), days);

@Injectable()
export class DungeonsService {
  constructor(private readonly daily: DailyStore) {}

  /** GET /dungeons/{dungeonId}/trend. Always the view (no `scope`). */
  trend(dungeonId: string, { to, days, stage }: DungeonTrendQueryDto): DungeonTrendResponse {
    const dungeon = dungeonOf(dungeonId);
    const snapshot = this.daily.current();
    return buildDungeonTrend(snapshot, {
      dungeon,
      stage: stage ?? 0,
      view: viewOf(snapshot, to, days),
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
   * The dungeon and the card's days. `to` is checked against the data even for `scope=all`, so a
   * bad date is a 400 whatever the scope.
   */
  private card(
    snapshot: DailySnapshot,
    dungeonId: string,
    { to, days, scope }: { to: string; days: number; scope: Scope },
  ): DungeonCardArgs {
    const dungeon = dungeonOf(dungeonId);
    const view = viewOf(snapshot, to, days);
    return {
      dungeon,
      scope,
      days: scope === 'all' ? { lo: 0, hi: snapshot.meta.days.length - 1 } : view,
    };
  }
}
