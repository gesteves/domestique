import { addDaysToYMD } from './tz.js';

/**
 * Intervals.icu stores a calendar entry's end as the moment it ends, so an
 * all-day entry ends at midnight on the day after its last day: a note for
 * December 14 has `end_date_local: "2026-12-15T00:00:00"`. Domestique's tools
 * take and return the last day itself, so convert at both ends.
 */

/** The last day (YYYY-MM-DD) an Intervals.icu calendar entry covers. */
export function lastDayOfEvent(startLocal: string, endLocal?: string | null): string {
  const startDay = startLocal.slice(0, 10);
  if (!endLocal) return startDay;

  const endDay = endLocal.slice(0, 10);
  if (endDay <= startDay) return startDay;

  const time = endLocal.slice(11);
  const endsAtMidnight = time === '' || /^00:00(:00)?/.test(time);
  return endsAtMidnight ? addDaysToYMD(endDay, -1) : endDay;
}

/** The `end_date_local` of an all-day entry whose last day is `lastDay` (YYYY-MM-DD). */
export function eventEndForLastDay(lastDay: string): string {
  return `${addDaysToYMD(lastDay, 1)}T00:00:00`;
}
