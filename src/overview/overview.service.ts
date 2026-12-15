import { Injectable } from '@nestjs/common';

import { DailyStore } from '../daily/daily-store.service.js';
import { dayIndexOf, dayWindow, resolveCompare } from '../daily/period.js';
import type { DifficultyResponse, OverviewResponse } from '../types/screen-api.js';

import type { DifficultyQueryDto, OverviewQueryDto } from './dto/overview-query.dto.js';
import { buildDifficulty, buildOverview } from './overview-calc.js';

@Injectable()
export class OverviewService {
  constructor(private readonly daily: DailyStore) {}

  /** GET /overview. One snapshot for the whole request. */
  overview({ to, days }: OverviewQueryDto): OverviewResponse {
    const snapshot = this.daily.current();
    const view = dayWindow(dayIndexOf(snapshot, 'to', to), days);
    return buildOverview(snapshot, { view });
  }

  /**
   * GET /overview/difficulty. The compare period follows the screen API's rule (resolveCompare):
   * without `compareTo`·`compareDays` the same length just before the view, empty when that is not
   * all in the data.
   */
  difficulty({ to, days, ...compare }: DifficultyQueryDto): DifficultyResponse {
    const snapshot = this.daily.current();
    const end = dayIndexOf(snapshot, 'to', to);
    return buildDifficulty(snapshot, {
      view: dayWindow(end, days),
      compare: resolveCompare(snapshot, end, days, compare),
    });
  }
}
