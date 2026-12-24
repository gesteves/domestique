import { parseDurationToSeconds } from './format-units.js';
import { addDaysToYMD } from './tz.js';
import type { NormalizedWorkout, PeriodReviewDay, PlannedWorkout } from '../types/index.js';

export type ReviewPeriod = 'week' | 'month' | 'year';

const pad = (n: number): string => n.toString().padStart(2, '0');

/** Number of days in a month (1-12). */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * The calendar week (Monday to Sunday), month or year containing `date`.
 */
export function periodRange(kind: ReviewPeriod, date: string): { start: string; end: string } {
  const [y, m] = date.split('-').map(Number);
  if (kind === 'year') return { start: `${y}-01-01`, end: `${y}-12-31` };
  if (kind === 'month') {
    return { start: `${y}-${pad(m)}-01`, end: `${y}-${pad(m)}-${pad(daysInMonth(y, m))}` };
  }
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const start = addDaysToYMD(date, -((dow + 6) % 7));
  return { start, end: addDaysToYMD(start, 6) };
}

/** The period before the one starting on `start`. */
export function previousPeriodRange(kind: ReviewPeriod, start: string): { start: string; end: string } {
  return periodRange(kind, addDaysToYMD(start, -1));
}

/**
 * The same period a year earlier: the week 52 weeks before (so it also runs
 * Monday to Sunday), or the same month of the previous year. Years have no
 * separate year-earlier comparison, since that is the previous period.
 */
export function yearEarlierRange(kind: ReviewPeriod, start: string): { start: string; end: string } | null {
  if (kind === 'year') return null;
  if (kind === 'week') return periodRange('week', addDaysToYMD(start, -364));
  const [y, m] = start.split('-').map(Number);
  return periodRange('month', `${y - 1}-${pad(m)}-01`);
}

/**
 * Truncates a range to its first `days` days (at least one), so an
 * in-progress period can be compared with the same stretch of another.
 */
export function firstDays(range: { start: string; end: string }, days: number): { start: string; end: string } {
  const end = addDaysToYMD(range.start, Math.max(days, 1) - 1);
  return { start: range.start, end: end < range.end ? end : range.end };
}

/** Days from `start` to `end`, inclusive. */
export function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
}

/** A workout done for less than this share of its plan counts as partial. */
const PARTIAL_BELOW = 0.8;

/** A workout name as space-separated words, keeping variants ("Boarstone +1", "Polar Bear -3") distinct. */
function nameWords(name: string | undefined): string {
  const plain = (name ?? '').normalize('NFKD').replace(/[\p{M}'’]/gu, '').toLowerCase();
  return (plain.match(/[+-]?\d+|[\p{L}\p{N}]+/gu) ?? []).join(' ');
}

/** A duration in seconds; undefined when missing or zero. */
function seconds(duration: string | undefined): number | undefined {
  return (duration && parseDurationToSeconds(duration)) || undefined;
}

/**
 * How long a completed workout took, to compare with its plan. Moving time,
 * except for swims: their plans count the rests, which moving time leaves out.
 */
function comparableSeconds(c: NormalizedWorkout): number | undefined {
  if (c.activity_type === 'Swimming' && c.end_time) {
    const elapsed = (Date.parse(c.end_time) - Date.parse(c.start_time)) / 1000;
    if (elapsed > 0) return elapsed;
  }
  return seconds(c.duration);
}

/**
 * Matches one day's planned workouts with its completed ones, each used once.
 * An activity named after a planned workout ("Zwift - TrainerRoad: Hannan")
 * goes to it first, the longest name winning; what's left pairs by sport. Ties
 * go to the closest duration, then to the order in the day.
 */
function matchDay(planned: PlannedWorkout[], completed: NormalizedWorkout[]): Map<PlannedWorkout, NormalizedWorkout> {
  const pairs = planned.flatMap((p) => {
    const names = [p.name, ...(p.also_planned_in ?? []).map((copy) => copy.name)].map(nameWords).filter(Boolean);
    const expected = seconds(p.expected_duration);
    return completed.flatMap((c) => {
      const sameSport = c.activity_type != null && c.activity_type === p.sport;
      // An unknown sport on either side doesn't rule out a match by name.
      const mayMatchName = sameSport || !c.activity_type || !p.sport;
      const activityName = ` ${nameWords(c.name)} `;
      const nameLength = mayMatchName
        ? Math.max(0, ...names.filter((name) => activityName.includes(` ${name} `)).map((name) => name.length))
        : 0;
      if (!nameLength && !sameSport) return [];
      const actual = comparableSeconds(c);
      const gap = expected && actual ? Math.abs(expected - actual) : Number.MAX_SAFE_INTEGER;
      return [{ p, c, nameLength, gap }];
    });
  });
  // The sort is stable, so equal pairs stay in the order of the day.
  pairs.sort((a, b) => b.nameLength - a.nameLength || a.gap - b.gap);

  const matches = new Map<PlannedWorkout, NormalizedWorkout>();
  const used = new Set<NormalizedWorkout>();
  for (const { p, c } of pairs) {
    if (matches.has(p) || used.has(c)) continue;
    matches.set(p, c);
    used.add(c);
  }
  return matches;
}

/** Whether a workout was cut short: judged by duration, or by load when either duration is unknown. */
function isPartial(p: PlannedWorkout, c: NormalizedWorkout): boolean {
  const expected = seconds(p.expected_duration);
  const actual = comparableSeconds(c);
  if (expected && actual) return actual < expected * PARTIAL_BELOW;
  return p.expected_tss != null && c.tss != null && c.tss < p.expected_tss * PARTIAL_BELOW;
}

/**
 * Pairs each day's planned workouts with the workouts completed that day (see
 * `matchDay`). A paired workout is `completed`, or `partial` if it was cut
 * short. One with no match is `missed` if its day is past, `today` if it is
 * today, and `upcoming` otherwise; a completed workout with no plan is marked
 * `planned: false`.
 */
export function pairPlannedWithCompleted(
  start: string,
  end: string,
  today: string,
  planned: PlannedWorkout[],
  completed: NormalizedWorkout[] | null
): PeriodReviewDay[] {
  const days: PeriodReviewDay[] = [];
  for (let date = start; date <= end; date = addDaysToYMD(date, 1)) {
    const dayPlanned = planned
      .filter((p) => p.scheduled_for.slice(0, 10) === date)
      .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
    const dayCompleted = (completed ?? [])
      .filter((c) => (c.local_start_time ?? c.start_time).slice(0, 10) === date)
      .sort((a, b) => a.start_time.localeCompare(b.start_time));
    const matches = matchDay(dayPlanned, dayCompleted);
    const matched = new Set(matches.values());

    const plannedOut = dayPlanned.map((p): PeriodReviewDay['planned'][number] => {
      const match = matches.get(p);
      const unmatchedStatus = date > today ? 'upcoming' : !completed ? 'unknown' : date < today ? 'missed' : 'today';
      return {
        name: p.name,
        ...(p.sport ? { sport: p.sport } : {}),
        source: p.source,
        ...(p.expected_tss != null ? { expected_load: Math.round(p.expected_tss) } : {}),
        ...(match?.tss != null ? { actual_load: Math.round(match.tss) } : {}),
        ...(p.expected_duration ? { expected_duration: p.expected_duration } : {}),
        ...(match?.duration ? { actual_duration: match.duration } : {}),
        status: match ? (isPartial(p, match) ? 'partial' : 'completed') : unmatchedStatus,
        ...(match ? { activity_id: match.id } : {}),
      };
    });

    const completedOut = dayCompleted.map((c) => ({
      id: c.id,
      ...(c.name ? { name: c.name } : {}),
      ...(c.activity_type ? { sport: c.activity_type } : {}),
      ...(c.duration ? { duration: c.duration } : {}),
      ...(c.tss != null ? { load: Math.round(c.tss) } : {}),
      ...(c.coach_rating ? { coach_rating: c.coach_rating } : {}),
      planned: matched.has(c),
    }));

    days.push({ date, planned: plannedOut, completed: completedOut });
  }
  return days;
}
