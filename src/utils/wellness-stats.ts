/**
 * Wellness averages and spread over a date range, from Intervals.icu's totals
 * endpoint. Used for the 42-day readiness baseline and wellness-trend summaries.
 */
import type { IntervalsClient, IntervalsTotalsStats } from '../clients/intervals.js';
import type { WellnessStatsSummary, WellnessMetricStats } from '../types/index.js';
import { formatDuration, formatHR, formatHRV } from './format-units.js';
import { addDaysToYMD } from './tz.js';

/** Days in the readiness baseline, matching the CTL time constant. */
export const BASELINE_DAYS = 42;

const FIELDS = ['hrv', 'restingHR', 'sleepSecs'] as const;

/** The baseline window: the 42 days before `today`. */
export function baselineRange(today: string): { oldest: string; newest: string } {
  return { oldest: addDaysToYMD(today, -BASELINE_DAYS), newest: addDaysToYMD(today, -1) };
}

function metric(
  stats: IntervalsTotalsStats | undefined,
  format: (value: number) => string
): WellnessMetricStats | undefined {
  if (!stats?.count || typeof stats.avg !== 'number' || !Number.isFinite(stats.avg)) return undefined;
  return {
    average: format(stats.avg),
    ...(typeof stats.stddev === 'number' && Number.isFinite(stats.stddev) ? { stddev: format(stats.stddev) } : {}),
    days: stats.count,
  };
}

/**
 * Average and population standard deviation of HRV, resting HR and sleep over
 * [oldest, newest]. Returns null when none of them has data.
 */
export async function fetchWellnessStats(
  intervals: IntervalsClient,
  oldest: string,
  newest: string
): Promise<WellnessStatsSummary | null> {
  const response = await intervals.getTotals({
    oldest,
    newest,
    groupBy: 'all',
    wellnessFields: [...FIELDS],
  });
  const wellness = response?.totals?.wellness ?? {};
  const hrv = metric(wellness.hrv, formatHRV);
  const restingHr = metric(wellness.restingHR, formatHR);
  const sleep = metric(wellness.sleepSecs, formatDuration);
  if (!hrv && !restingHr && !sleep) return null;
  return {
    start_date: oldest,
    end_date: newest,
    ...(hrv ? { hrv } : {}),
    ...(restingHr ? { resting_hr: restingHr } : {}),
    ...(sleep ? { sleep } : {}),
  };
}
