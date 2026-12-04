/**
 * range-agg: add up daily tables over any day range, in memory, fast.
 * Framework-free and dependency-free: everything public is exported here. See README.md.
 */
export { HIST_VALUE_MAX, HIST_VALUE_MIN, RangeAggregator } from './aggregator.js';
export {
  type AggSpec,
  type Cell,
  type Cond,
  type DailyTable,
  type DayRange,
  EMPTY_GROUP,
  type Group,
  type Hist,
  type IndexStats,
  type KeyValue,
  type MeasureKind,
  NO_HIST,
} from './types.js';
