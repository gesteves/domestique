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

/**
 * Pairs each day's planned workouts with the workouts completed that day,
 * matching by sport in order of start time. A planned workout with no match
 * is `missed` if its day is past, `today` if it is today, and `upcoming`
 * otherwise; a completed workout with no plan is marked `planned: false`.
 */
export function pairPlannedWithCompleted(
  start: string,
  end: string,
  today: string,
  planned: PlannedWorkout[],
  completed: NormalizedWorkout[]
): PeriodReviewDay[] {
  const days: PeriodReviewDay[] = [];
  for (let date = start; date <= end; date = addDaysToYMD(date, 1)) {
    const dayPlanned = planned
      .filter((p) => p.scheduled_for.slice(0, 10) === date)
      .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
    const dayCompleted = completed
      .filter((c) => c.start_time.slice(0, 10) === date)
      .sort((a, b) => a.start_time.localeCompare(b.start_time));
    const used = new Set<string>();

    const plannedOut = dayPlanned.map((p) => {
      const match = dayCompleted.find((c) => !used.has(c.id) && c.activity_type != null && c.activity_type === p.sport);
      if (match) used.add(match.id);
      const status = match ? 'completed' : date < today ? 'missed' : date === today ? 'today' : 'upcoming';
      return {
        name: p.name,
        ...(p.sport ? { sport: p.sport } : {}),
        source: p.source,
        ...(p.expected_tss != null ? { expected_load: Math.round(p.expected_tss) } : {}),
        ...(p.expected_duration ? { expected_duration: p.expected_duration } : {}),
        status,
        ...(match ? { activity_id: match.id } : {}),
      } as PeriodReviewDay['planned'][number];
    });

    const completedOut = dayCompleted.map((c) => ({
      id: c.id,
      ...(c.name ? { name: c.name } : {}),
      ...(c.activity_type ? { sport: c.activity_type } : {}),
      ...(c.duration ? { duration: c.duration } : {}),
      ...(c.tss != null ? { load: Math.round(c.tss) } : {}),
      planned: used.has(c.id),
    }));

    days.push({ date, planned: plannedOut, completed: completedOut });
  }
  return days;
}
