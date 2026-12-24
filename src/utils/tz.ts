import * as chrono from 'chrono-node';
import { formatInTimeZone } from 'date-fns-tz';
import { DateParseError } from '../errors/index.js';

/**
 * Format a Date as YYYY-MM-DD in the given IANA timezone.
 * Wraps date-fns-tz so callers don't depend on a specific format string or locale.
 */
export function formatYMDInTimezone(date: Date | number, timezone: string): string {
  return formatInTimeZone(date, timezone, 'yyyy-MM-dd');
}

/** Get today's date as YYYY-MM-DD in the given IANA timezone. */
export function getTodayInTimezone(timezone: string): string {
  return formatYMDInTimezone(new Date(), timezone);
}

/**
 * The local date (YYYY-MM-DD) of a UTC timestamp under a fixed offset such as
 * Whoop's `timezone_offset`: the offset in force when the event happened,
 * wherever the athlete is now.
 * @param timestamp - ISO 8601 timestamp.
 * @param offset - `Z`, `±HH:MM`, or `±HHMM`.
 * @throws Error when the offset can't be read.
 */
export function formatYMDFromOffset(timestamp: string, offset: string): string {
  return new Date(new Date(timestamp).getTime() + parseFixedOffsetMs(offset)).toISOString().slice(0, 10);
}

function parseFixedOffsetMs(offset: string): number {
  if (offset === 'Z') return 0;
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(offset);
  if (!match) throw new Error(`Unrecognized fixed timezone offset: ${offset}`);
  const sign = match[1] === '-' ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3])) * 60 * 1000;
}

/**
 * Add a (possibly negative) number of days to a YYYY-MM-DD string.
 * Operates on UTC components only, so the result is independent of the JS runtime's timezone.
 */
export function addDaysToYMD(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  date.setUTCDate(date.getUTCDate() + days);
  return ymdFromUTC(date);
}

/**
 * A queried date range, as reported back in range-tool responses.
 * Every range tool uses this one shape so clients can read period metadata
 * the same way everywhere.
 */
export interface Period {
  /** First date in the range (YYYY-MM-DD before response date formatting) */
  start_date: string;
  /** Last date in the range, inclusive */
  end_date: string;
  /** Number of calendar days in the range, inclusive of both ends */
  days: number;
}

/**
 * Build the standard `period` object for an inclusive YYYY-MM-DD range.
 * Uses UTC calendar arithmetic, so the result doesn't depend on the runtime tz.
 */
export function buildPeriod(startDate: string, endDate: string): Period {
  const [ys, ms, ds] = startDate.split('-').map(Number);
  const [ye, me, de] = endDate.split('-').map(Number);
  const days = Math.round((Date.UTC(ye, me - 1, de) - Date.UTC(ys, ms - 1, ds)) / 86_400_000) + 1;
  return { start_date: startDate, end_date: endDate, days };
}

/**
 * Add (or subtract) a number of calendar months to a YYYY-MM-DD string.
 * A day the target month doesn't have becomes its last one (Jan 31 + 1 month -> Feb 28).
 */
export function addMonthsToYMD(ymd: string, months: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m + months, 0)).getUTCDate();
  return ymdFromUTC(new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))));
}

/**
 * Whether a UTC timestamp falls within [startYMD, endYMD] (inclusive)
 * when interpreted in the given timezone.
 */
export function isTimestampInLocalDateRange(
  timestamp: string | number | Date,
  startYMD: string,
  endYMD: string,
  timezone: string
): boolean {
  const localYMD = formatYMDInTimezone(new Date(timestamp), timezone);
  return localYMD >= startYMD && localYMD <= endYMD;
}

/**
 * Parse a natural language date string into YYYY-MM-DD,
 * using the given IANA timezone for relative date calculations.
 *
 * Order of attempts:
 * 1. ISO YYYY-MM-DD pass-through.
 * 2. Common relative offsets (today/yesterday/tomorrow/N days|weeks|months ago/in N ...) —
 *    computed against today-in-timezone using UTC arithmetic.
 * 3. chrono-node fallback for absolute or named dates ("December 25", "next wednesday").
 */
export function parseDateStringInTimezone(
  input: string,
  timezone: string,
  parameterName: string = 'date',
  options: { preferPast?: boolean } = {}
): string {
  const normalized = input.trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    if (!isValidYMD(normalized)) throw new DateParseError(input, parameterName);
    return normalized;
  }

  const todayYMD = getTodayInTimezone(timezone);

  const offset = tryParseOffset(normalized, todayYMD);
  if (offset !== null) return offset;

  const c = parseWithChrono(normalized, todayYMD);
  if (c) {
    const date = ymd(c.get('year')!, c.get('month')!, c.get('day')!);
    if (!options.preferPast || date <= todayYMD) return date;
    // chrono takes the nearest one, so "March 1" asked in December is next
    // March, and "Friday" asked on a Thursday is tomorrow. A range that looks
    // back means the one that has passed.
    if (c.isCertain('month') && !c.isCertain('year')) return ymd(c.get('year')! - 1, c.get('month')!, c.get('day')!);
    if (c.isCertain('weekday') && !c.isCertain('day') && !/\bnext\b/i.test(normalized)) return addDaysToYMD(date, -7);
    return date;
  }

  throw new DateParseError(input, parameterName);
}

/**
 * chrono's reading of a date in words, as calendar components. The reference
 * is noon of `todayYMD` on a UTC clock, whatever timezone the server runs in.
 * Read the components rather than chrono's instant: converting it back
 * through a timezone can shift the day.
 */
function parseWithChrono(input: string, todayYMD: string): chrono.ParsedComponents | null {
  const [y, m, d] = todayYMD.split('-').map(Number);
  const reference = { instant: new Date(Date.UTC(y, m - 1, d, 12)), timezone: 0 };
  return chrono.parse(input, reference)[0]?.start ?? null;
}

const ISO_DATETIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * Parse a date that may carry a time of day, as local wall-clock time in the
 * athlete's timezone. Takes ISO datetimes, the form tool responses show
 * ("Sunday, December 27, 2026 at 6:30 AM MST"), and words ("tomorrow at 6am").
 * A time given with a UTC offset or another timezone is converted.
 *
 * @returns the date, and the time (HH:MM:SS), or null when none was given.
 * @throws DateParseError when the date or the time can't be read.
 */
export function parseDateTimeInTimezone(
  input: string,
  timezone: string,
  parameterName: string = 'date'
): { date: string; time: string | null } {
  const normalized = input.trim();
  const inTimezone = (instant: Date) => ({
    date: formatYMDInTimezone(instant, timezone),
    time: formatInTimeZone(instant, timezone, 'HH:mm:ss'),
  });

  const iso = ISO_DATETIME.exec(normalized);
  if (iso) {
    const [, date, hours, minutes, seconds = '00', offset] = iso;
    if (!isValidYMD(date) || Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) {
      throw new DateParseError(input, parameterName);
    }
    const time = `${hours}:${minutes}:${seconds}`;
    if (!offset) return { date, time };
    const instant = new Date(Date.parse(`${date}T${time}Z`) - parseFixedOffsetMs(offset.toUpperCase()));
    return inTimezone(instant);
  }

  const todayYMD = getTodayInTimezone(timezone);
  const c = /^\d{4}-\d{2}-\d{2}$/.test(normalized) || tryParseOffset(normalized, todayYMD) !== null
    ? null
    : parseWithChrono(normalized, todayYMD);
  if (!c?.isCertain('hour')) {
    // A time chrono skipped over ("2026-12-27 25:99") is a mistake, not a date.
    if (/\d:\d/.test(normalized)) throw new DateParseError(input, parameterName);
    return { date: parseDateStringInTimezone(normalized, timezone, parameterName), time: null };
  }

  const pad = (value: number | null) => String(value ?? 0).padStart(2, '0');
  const date = ymd(c.get('year')!, c.get('month')!, c.get('day')!);
  const time = `${pad(c.get('hour'))}:${pad(c.get('minute'))}:${pad(c.get('second'))}`;
  const offsetMinutes = c.isCertain('timezoneOffset') ? c.get('timezoneOffset') : null;
  // An abbreviation can name several timezones (IST). When it's the one the
  // athlete's own times are shown with, it means theirs.
  if (offsetMinutes === null || normalized.endsWith(` ${timezoneAbbreviation(date, timezone)}`)) return { date, time };
  return inTimezone(new Date(Date.parse(`${date}T${time}Z`) - offsetMinutes * 60_000));
}

/** The timezone's abbreviation on a date, as `formatDateTimeHumanReadable` shows it ("MST", "GMT+1"). */
function timezoneAbbreviation(date: string, timezone: string): string | undefined {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'short' })
    .formatToParts(new Date(`${date}T12:00:00Z`))
    .find((part) => part.type === 'timeZoneName')?.value;
}

/**
 * Parse oldest/newest date parameters into a {startDate, endDate} range,
 * using the given timezone for relative date parsing.
 * If newest is omitted, defaults to today in the given timezone.
 */
export function parseDateRangeInTimezone(
  oldest: string,
  newest: string | undefined,
  timezone: string,
  limit?: RangeLimit,
  names: { oldest: string; newest: string } = { oldest: 'oldest', newest: 'newest' }
): { startDate: string; endDate: string } {
  // These ranges look back (newest defaults to today), so a date without a
  // year means the one that has passed.
  const startDate = parseDateStringInTimezone(oldest, timezone, names.oldest, { preferPast: true });
  const endDate = newest
    ? parseDateStringInTimezone(newest, timezone, names.newest, { preferPast: true })
    : getTodayInTimezone(timezone);
  assertRangeOrder(startDate, endDate, oldest, names);
  if (limit) assertRangeWithin(startDate, endDate, limit, oldest);
  return { startDate, endDate };
}

/** Throw when a range starts after it ends. */
export function assertRangeOrder(
  startDate: string,
  endDate: string,
  oldest = startDate,
  names: { oldest: string; newest: string } = { oldest: 'oldest', newest: 'newest' }
): void {
  if (startDate <= endDate) return;
  throw new DateParseError(
    oldest,
    names.oldest,
    `"${names.oldest}" (${startDate}) is after "${names.newest}" (${endDate}). Swap them, or move ${names.oldest} earlier.`
  );
}

/** The longest range a tool takes in one call, and what to suggest instead. */
export interface RangeLimit {
  maxDays: number;
  /** What to do instead, e.g. "Split it into shorter ranges." */
  instead: string;
}

/** Throw when a range is longer than a tool takes in one call. */
export function assertRangeWithin(startDate: string, endDate: string, limit: RangeLimit, oldest = startDate): void {
  const { days } = buildPeriod(startDate, endDate);
  if (days > limit.maxDays) {
    throw new DateParseError(
      oldest,
      'oldest',
      `That range is ${days} days; this tool covers at most ${limit.maxDays} per call. ${limit.instead}`
    );
  }
}

/** Whether a YYYY-MM-DD string names a real calendar day (not 2026-02-31). */
export function isValidYMD(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function ymd(year: number, month: number, day: number): string {
  return [String(year), String(month).padStart(2, '0'), String(day).padStart(2, '0')].join('-');
}

function ymdFromUTC(date: Date): string {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function tryParseOffset(input: string, todayYMD: string): string | null {
  const s = input.toLowerCase().trim();
  if (s === 'today') return todayYMD;
  if (s === 'yesterday') return addDaysToYMD(todayYMD, -1);
  if (s === 'tomorrow') return addDaysToYMD(todayYMD, 1);

  let m: RegExpMatchArray | null;
  if ((m = s.match(/^(\d+)\s+days?\s+ago$/))) return addDaysToYMD(todayYMD, -parseInt(m[1], 10));
  if ((m = s.match(/^in\s+(\d+)\s+days?$/))) return addDaysToYMD(todayYMD, parseInt(m[1], 10));
  if ((m = s.match(/^(\d+)\s+weeks?\s+ago$/))) return addDaysToYMD(todayYMD, -parseInt(m[1], 10) * 7);
  if ((m = s.match(/^in\s+(\d+)\s+weeks?$/))) return addDaysToYMD(todayYMD, parseInt(m[1], 10) * 7);
  if ((m = s.match(/^(\d+)\s+months?\s+ago$/))) return addMonthsToYMD(todayYMD, -parseInt(m[1], 10));
  if ((m = s.match(/^in\s+(\d+)\s+months?$/))) return addMonthsToYMD(todayYMD, parseInt(m[1], 10));
  return null;
}

/**
 * The longest range each date-range tool takes in one call, so one call can't
 * pull years of data. Activity history normalizes every activity in full;
 * Whoop is read in pages; totals come back as sums, so they reach furthest.
 */
export const RANGE_LIMITS = {
  activityHistory: {
    maxDays: 186,
    instead: 'Split it into shorter ranges, or use get_activity_totals (with group_by) for long-range volume.',
  },
  /** With comments, which take a request per activity. Fits an eight-week block. */
  activityComments: {
    maxDays: 56,
    instead: 'With include_comments, split it into shorter ranges, or leave include_comments out.',
  },
  upcoming: { maxDays: 366, instead: 'Split it into ranges of a year or less.' },
  dailyWhoop: { maxDays: 366, instead: 'Split it into ranges of a year or less.' },
  dailyIntervals: { maxDays: 731, instead: 'Split it into ranges of two years or less.' },
  totals: { maxDays: 1827, instead: 'Split it into ranges of five years or less.' },
} as const satisfies Record<string, RangeLimit>;
