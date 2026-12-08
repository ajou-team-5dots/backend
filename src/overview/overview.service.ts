import { Injectable } from '@nestjs/common';

import { DailyStore } from '../daily/daily-store.service.js';
import { dayIndexOf, dayWindow, previousWindow } from '../daily/period.js';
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
   * GET /overview/difficulty. Without `compareTo`·`compareDays` the compare period is the same
   * length just before the view (period.py `prev_window`), which is empty at the first day.
   */
  difficulty({ to, days, compareTo, compareDays }: DifficultyQueryDto): DifficultyResponse {
    const snapshot = this.daily.current();
    const end = dayIndexOf(snapshot, 'to', to);
    const compare =
      compareTo !== undefined && compareDays !== undefined
        ? dayWindow(dayIndexOf(snapshot, 'compareTo', compareTo), compareDays)
        : previousWindow(end, days);
    return buildDifficulty(snapshot, { view: dayWindow(end, days), compare });
  }
}
