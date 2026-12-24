import { formatYMDInTimezone } from './tz.js';

/** Half a day: from falling asleep to about the middle of the day that follows. */
const HALF_DAY_MS = 12 * 60 * 60 * 1000;

/**
 * The local date (YYYY-MM-DD) a Whoop cycle covers. A cycle runs from falling
 * asleep to falling asleep again, so it belongs to the day the athlete woke up
 * to: the date half a day after it started. Neither end can be used as it is,
 * since bedtime may fall on either side of midnight. The cycle in progress is
 * dated the same way: it's still yesterday's for someone up past midnight.
 */
export function whoopCycleDate(cycle: { start: string }, timezone: string): string {
  return formatYMDInTimezone(Date.parse(cycle.start) + HALF_DAY_MS, timezone);
}
