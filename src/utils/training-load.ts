import { addDaysToYMD } from './tz.js';
import { normalizeActivityTypeToSport } from './workout-utils.js';
import type { DailyTrainingLoad, PlannedWorkout, WeeklyTrainingLoad } from '../types/index.js';

/** CTL and ATL time constants, in days, as Intervals.icu uses them. */
const CTL_DAYS = 42;
const ATL_DAYS = 7;

const round1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Sums planned load per day from planned workouts. Workouts without an
 * expected TSS add nothing and are counted in `unknown`. `ends` gives the
 * last day each sport has load on, so a projection that falls because a
 * sport isn't planned further doesn't read as lost fitness.
 */
export function plannedLoadByDay(workouts: PlannedWorkout[]): {
  load: Map<string, number>;
  counts: Map<string, number>;
  unknown: number;
  ends: { sport: string; date: string }[];
} {
  const load = new Map<string, number>();
  const counts = new Map<string, number>();
  const lastDay = new Map<string, string>();
  let unknown = 0;
  for (const w of workouts) {
    const day = w.scheduled_for.slice(0, 10);
    counts.set(day, (counts.get(day) ?? 0) + 1);
    if (w.expected_tss == null) {
      unknown++;
      continue;
    }
    load.set(day, (load.get(day) ?? 0) + w.expected_tss);
    if (w.expected_tss > 0) {
      const sport = normalizeActivityTypeToSport(w.sport ?? 'Other');
      if (day > (lastDay.get(sport) ?? '')) lastDay.set(sport, day);
    }
  }
  const ends = [...lastDay].map(([sport, date]) => ({ sport, date })).sort((a, b) => a.sport.localeCompare(b.sport));
  return { load, counts, unknown, ends };
}

/**
 * Projects CTL and ATL forward one day at a time from `seed` (the last
 * actual day), applying each day's planned load with the same exponential
 * update Intervals.icu uses: `x += (load - x) * (1 - e^(-1/τ))`.
 * Returns one row per day from the day after the seed through `endDate`.
 */
export function projectTrainingLoad(
  seed: { date: string; ctl: number; atl: number },
  plannedLoad: Map<string, number>,
  endDate: string
): DailyTrainingLoad[] {
  const kCtl = 1 - Math.exp(-1 / CTL_DAYS);
  const kAtl = 1 - Math.exp(-1 / ATL_DAYS);
  const rows: DailyTrainingLoad[] = [];
  let { ctl, atl } = seed;
  for (let day = addDaysToYMD(seed.date, 1); day <= endDate; day = addDaysToYMD(day, 1)) {
    const load = plannedLoad.get(day) ?? 0;
    ctl += (load - ctl) * kCtl;
    atl += (load - atl) * kAtl;
    rows.push({
      date: day,
      ctl: round1(ctl),
      atl: round1(atl),
      tsb: round1(ctl - atl),
      planned_load: Math.round(load),
      projected: true,
    });
  }
  return rows;
}

/** Monday of the ISO week containing `date` (YYYY-MM-DD). */
export function weekStart(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDaysToYMD(date, -((dow + 6) % 7));
}

/**
 * Daily rows with estimated FTPs only on the first day and the days they
 * change: they stay the same for weeks, so repeating them is most of a long
 * range's text.
 */
export function eftpChangesOnly(data: DailyTrainingLoad[]): DailyTrainingLoad[] {
  let last: string | undefined;
  return data.map((day) => {
    if (!day.eftp) return day;
    const current = JSON.stringify(day.eftp);
    if (current !== last) {
      last = current;
      return day;
    }
    const { eftp: _eftp, ...rest } = day;
    return rest;
  });
}

/**
 * Rolls daily rows up into Monday-to-Sunday weeks. Each week reports the
 * values on its last day in the series, the change in CTL since the end of
 * the previous week (or since the first day, for the first week), the summed
 * load, and whether any of its days are projected.
 */
export function groupTrainingLoadByWeek(data: DailyTrainingLoad[]): WeeklyTrainingLoad[] {
  const weeks: WeeklyTrainingLoad[] = [];
  let current: { start: string; days: DailyTrainingLoad[] } | null = null;
  const flush = (): void => {
    if (!current) return;
    const days = current.days;
    const last = days[days.length - 1];
    const previous = weeks[weeks.length - 1];
    const baseCtl = previous ? previous.ctl : days[0].ctl;
    const load = days.reduce((sum, d) => sum + (d.projected ? d.planned_load ?? 0 : d.ctl_load ?? 0), 0);
    const eftp = [...days].reverse().find((d) => d.eftp)?.eftp;
    weeks.push({
      week_start: current.start,
      end_date: last.date,
      ctl: last.ctl,
      atl: last.atl,
      tsb: last.tsb,
      ctl_change: round1(last.ctl - baseCtl),
      load: Math.round(load),
      ...(days.some((d) => d.projected) ? { projected: true } : {}),
      ...(eftp ? { eftp } : {}),
    });
  };
  for (const day of data) {
    const start = weekStart(day.date);
    if (!current || current.start !== start) {
      flush();
      current = { start, days: [] };
    }
    current.days.push(day);
  }
  flush();
  return weeks;
}
