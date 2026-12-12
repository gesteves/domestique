/**
 * Aerobic efficiency math for `get_efficiency_trends` and `compare_workouts`:
 * which sessions are steady enough to compare, the efficiency factor per
 * sport, and weekly and per-environment trends. Works on unformatted
 * {@link ActivityMetrics}; the tools format the results.
 */
import type { ActivityMetrics } from '../types/index.js';
import { addDaysToYMD } from './tz.js';

export type EfficiencySport = 'cycling' | 'running';
export type Environment = 'indoor' | 'outdoor';

/** A steady session's intensity factor is at most this. */
export const STEADY_MAX_INTENSITY = 0.8;
/** A steady ride's variability index (NP / average power) is at most this. */
export const STEADY_MAX_VARIABILITY_INDEX = 1.05;
/** A steady session lasts at least this long, in seconds. */
export const STEADY_MIN_SECONDS: Record<EfficiencySport, number> = {
  cycling: 45 * 60,
  running: 30 * 60,
};
/**
 * When Intervals.icu has no intensity factor for a session, it counts as
 * steady when its average heart rate is at most this share of LTHR.
 */
export const STEADY_MAX_HR_FRACTION_OF_LTHR = 0.87;

/** What the steady filter keeps, in words, for the tool response. */
export function steadyCriteria(sport: EfficiencySport): string {
  const minutes = STEADY_MIN_SECONDS[sport] / 60;
  const base =
    `Not a race, at least ${minutes} minutes, and intensity factor at most ${STEADY_MAX_INTENSITY.toFixed(2)} ` +
    `(or, without one, average heart rate at most ${Math.round(STEADY_MAX_HR_FRACTION_OF_LTHR * 100)}% of LTHR)`;
  return sport === 'cycling'
    ? `${base}, and variability index at most ${STEADY_MAX_VARIABILITY_INDEX.toFixed(2)}`
    : base;
}

/** Whether a session is steady and aerobic enough for its efficiency to be compared with others. */
export function isSteadySession(m: ActivityMetrics, sport: EfficiencySport): boolean {
  if (m.is_race) return false;
  if ((m.moving_time ?? 0) < STEADY_MIN_SECONDS[sport]) return false;
  if (m.intensity != null) {
    if (m.intensity > STEADY_MAX_INTENSITY) return false;
  } else if (m.average_hr != null && m.lthr) {
    if (m.average_hr / m.lthr > STEADY_MAX_HR_FRACTION_OF_LTHR) return false;
  } else {
    return false;
  }
  if (sport === 'cycling' && (m.variability_index == null || m.variability_index > STEADY_MAX_VARIABILITY_INDEX)) {
    return false;
  }
  return true;
}

/**
 * Running efficiency factor: gradient-adjusted speed (else average speed) in
 * meters per minute, per heartbeat. Higher is better, as for cycling EF.
 */
export function runningEfficiencyFactor(m: ActivityMetrics): number | undefined {
  const speed = m.gap || m.average_speed;
  if (!speed || !m.average_hr) return undefined;
  return (speed * 60) / m.average_hr;
}

/** A session's efficiency factor: NP / HR for rides, speed / HR for runs. */
export function efficiencyFactor(m: ActivityMetrics, sport: EfficiencySport): number | undefined {
  const ef = sport === 'cycling' ? m.efficiency_factor : runningEfficiencyFactor(m);
  return ef != null && ef > 0 && Number.isFinite(ef) ? ef : undefined;
}

export interface EfficiencyPoint {
  date: string;
  environment: Environment;
  efficiency_factor: number;
  decoupling?: number;
}

export interface WeeklyEfficiency {
  /** Monday of the week, YYYY-MM-DD */
  week_start: string;
  environment: Environment;
  sessions: number;
  efficiency_factor: number;
  decoupling?: number;
}

export interface EnvironmentSummary {
  environment: Environment;
  sessions: number;
  efficiency_factor: number;
  first_half_efficiency_factor?: number;
  second_half_efficiency_factor?: number;
  /** Second half vs. first half, in percent */
  change_percent?: number;
  /** Least-squares change in efficiency factor per 28 days */
  slope_per_4_weeks?: number;
  decoupling?: number;
}

const DAY_MS = 86_400_000;

function ymdToUTC(ymd: string): number {
  const [y, m, d] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Monday of the ISO week a date falls in. */
export function isoWeekStart(ymd: string): string {
  const day = new Date(ymdToUTC(ymd)).getUTCDay(); // 0 = Sunday
  return addDaysToYMD(ymd, -((day + 6) % 7));
}

function mean(values: number[]): number | undefined {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}

/**
 * Least-squares slope of y over x.
 * @returns undefined with fewer than three points or no spread in x.
 */
export function leastSquaresSlope(points: Array<{ x: number; y: number }>): number | undefined {
  if (points.length < 3) return undefined;
  const mx = mean(points.map((p) => p.x))!;
  const my = mean(points.map((p) => p.y))!;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den === 0 ? undefined : num / den;
}

function decouplingMean(points: EfficiencyPoint[]): number | undefined {
  return mean(points.map((p) => p.decoupling).filter((d): d is number => d != null));
}

/** Weekly averages, one entry per week and environment, oldest first. */
export function weeklyEfficiency(points: EfficiencyPoint[]): WeeklyEfficiency[] {
  const buckets = new Map<string, EfficiencyPoint[]>();
  for (const p of points) {
    const key = `${isoWeekStart(p.date)}|${p.environment}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.push(p);
    else buckets.set(key, [p]);
  }
  return [...buckets.entries()]
    .map(([key, bucket]) => {
      const [week_start, environment] = key.split('|') as [string, Environment];
      return {
        week_start,
        environment,
        sessions: bucket.length,
        efficiency_factor: mean(bucket.map((p) => p.efficiency_factor))!,
        decoupling: decouplingMean(bucket),
      };
    })
    .sort((a, b) => a.week_start.localeCompare(b.week_start) || a.environment.localeCompare(b.environment));
}

/**
 * The trend over the range, separately indoors and outdoors (indoor heat
 * raises heart rate, so mixing them skews the factor): the mean, the first
 * half of the range against the second, and the least-squares slope.
 */
export function summarizeEfficiency(
  points: EfficiencyPoint[],
  startDate: string,
  endDate: string
): EnvironmentSummary[] {
  const start = ymdToUTC(startDate);
  const days = Math.round((ymdToUTC(endDate) - start) / DAY_MS) + 1;
  const midpoint = addDaysToYMD(startDate, Math.floor(days / 2));

  const summaries: EnvironmentSummary[] = [];
  for (const environment of ['indoor', 'outdoor'] as const) {
    const group = points.filter((p) => p.environment === environment);
    if (group.length === 0) continue;
    const firstHalf = mean(group.filter((p) => p.date < midpoint).map((p) => p.efficiency_factor));
    const secondHalf = mean(group.filter((p) => p.date >= midpoint).map((p) => p.efficiency_factor));
    const slopePerDay = leastSquaresSlope(
      group.map((p) => ({ x: (ymdToUTC(p.date) - start) / DAY_MS, y: p.efficiency_factor }))
    );
    const bothHalves = firstHalf !== undefined && secondHalf !== undefined;
    summaries.push({
      environment,
      sessions: group.length,
      efficiency_factor: mean(group.map((p) => p.efficiency_factor))!,
      first_half_efficiency_factor: bothHalves ? firstHalf : undefined,
      second_half_efficiency_factor: bothHalves ? secondHalf : undefined,
      change_percent: bothHalves ? ((secondHalf - firstHalf) / firstHalf) * 100 : undefined,
      slope_per_4_weeks: slopePerDay !== undefined ? slopePerDay * 28 : undefined,
      decoupling: decouplingMean(group),
    });
  }
  return summaries;
}
