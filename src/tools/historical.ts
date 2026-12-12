import { ToolInputError } from '../errors/index.js';
import { logWarn } from '../utils/logger.js';
import { IntervalsClient, type IntervalsTotalsRow, type AthleteCurveInfo } from '../clients/intervals.js';
import { WhoopClient } from '../clients/whoop.js';
import { TrainerRoadClient } from '../clients/trainerroad.js';
import { parseDateStringInTimezone, parseDateRangeInTimezone, getTodayInTimezone, addDaysToYMD, buildPeriod, type Period } from '../utils/tz.js';
import { enrichWorkoutsWithWhoop, fetchAndMergePlannedWorkouts, matchWhoopActivity, normalizeActivityTypeToSport, sportToActivityType, withZoneTimesOnly } from '../utils/workout-utils.js';
import { groupTrainingLoadByWeek, plannedLoadByDay, projectTrainingLoad } from '../utils/training-load.js';
import { mergeAnnotations } from '../utils/annotation-utils.js';
import { areActivityTypesCompatible, normalizeActivityType } from '../utils/activity-matcher.js';
import {
  efficiencyFactor,
  isSteadySession,
  steadyCriteria,
  summarizeEfficiency,
  weeklyEfficiency,
  type EfficiencyPoint,
} from '../utils/efficiency.js';
import { stripWorkoutVariant, workoutBaseName, workoutMatchKey } from '../utils/workout-name.js';
import {
  averageNumbers,
  buildComparedWorkout,
  comparisonKind,
  comparisonNumbers,
  formatDeltas,
  COMPARE_DEFAULT_LIMIT,
  COMPARE_DEFAULT_LOOKBACK_DAYS,
  COMPARE_MAX_LIMIT,
  COMPARE_MAX_LISTED_INTERVALS,
} from '../utils/workout-comparison.js';
import { fetchWellnessStats } from '../utils/wellness-stats.js';
import { mergeRaces } from '../utils/race-utils.js';
import {
  daysBetween,
  firstDays,
  pairPlannedWithCompleted,
  periodRange,
  previousPeriodRange,
  yearEarlierRange,
  type ReviewPeriod,
} from '../utils/period-review.js';
import {
  availableChannels,
  buildBuckets,
  buildChannelOutputs,
  resolveStreamWindow,
  sampleRange,
  DEFAULT_STREAM_CHANNELS,
  DEFAULT_STREAM_POINTS,
  MAX_EVERY_SECOND_WINDOW_SECONDS,
  MAX_STREAM_POINTS,
  STREAM_TYPE_BY_CHANNEL,
} from '../utils/streams.js';
import {
  parseDurationToHours,
  parseDurationToSeconds,
  formatLargeDuration,
  formatDurationLabel,
  formatPercent,
  formatHRV,
  formatDuration,
  formatSignedDuration,
  formatCalories,
  formatEnergyKJ,
  formatPower,
  formatHR,
  formatDistance,
  formatLength,
  formatPace,
  formatWeight,
  roundTo,
  withUnit,
  formatSignedChange,
} from '../utils/format-units.js';
import type {
  ActivityMetrics,
  CompareWorkoutsResponse,
  EfficiencySession,
  EfficiencyTrendsResponse,
  TrainingLoadTrends,
  WorkoutWithWhoop,
  NormalizedWorkout,
  PowerCurvesResponse,
  PowerBest,
  PowerCurveSummary,
  PowerCurveComparison,
  ActivityPowerCurve,
  PaceCurvesResponse,
  PaceBest,
  PaceCurveSummary,
  PaceCurveComparison,
  ActivityPaceCurve,
  HRCurvesResponse,
  HRBest,
  HRCurveSummary,
  HRCurveComparison,
  ActivityHRCurve,
  WellnessTrends,
  WhoopRecoveryTrendEntry,
  ActivityTotalsResponse,
  ZoneTotalEntry,
  SportTotals,
  Annotation,
  ActivityType,
  ActivityStreamsResponse,
  ActivityPowerHR,
  WorkoutInterval,
  WellnessAverages,
  ActivityTotalsRow,
  PeriodReview,
  PeriodTotalsComparison,
  Race,
  TrainingPhase,
} from '../types/index.js';
import type {
  GetActivityHistoryInput,
  GetRecoveryTrendsInput,
  GetActivityTotalsInput,
  GetActivityStreamsInput,
  GetWorkoutDetailsInput,
  GetEfficiencyTrendsInput,
  CompareWorkoutsInput,
} from './types.js';
/** Internal per-distance best with the raw time, before unit formatting. */
interface RawPaceBest {
  time_seconds: number;
  pace: string;
  activity_id: string;
  date: string;
}
type RawPaceCurveSummary = { [K in keyof PaceCurveSummary]: RawPaceBest | null };

/** Aggregate recovery statistics over a period. */
interface RecoverySummary {
  avg_recovery?: string;
  min_recovery?: string;
  max_recovery?: string;
  avg_hrv?: string;
  avg_sleep_duration?: string;
  avg_time_in_bed?: string;
}

/** Sort workouts oldest → newest by start time (parsed, so mixed UTC offsets compare correctly). */
function sortChronologically<T extends { start_time?: string }>(workouts: T[]): T[] {
  const ts = (w: T) => (w.start_time ? new Date(w.start_time).getTime() : 0);
  return [...workouts].sort((a, b) => ts(a) - ts(b));
}

/** Accumulated time in a named zone, plus its position in the zone list. */
interface ZoneAccumulator {
  seconds: number;
  /** Lowest index this zone name appeared at; used to sort zones by intensity. */
  order: number;
}

/**
 * Add one activity's per-zone times into a running total keyed by zone name.
 * The zone's array index is kept so totals come out in intensity order
 * regardless of how the zones are named.
 */
function addZoneTimes(
  acc: Map<string, ZoneAccumulator>,
  zones: Array<{ name?: string; time_in_zone?: string }>
): void {
  zones.forEach((zone, index) => {
    if (!zone.name || !zone.time_in_zone) return;
    const seconds = parseDurationToSeconds(zone.time_in_zone);
    const existing = acc.get(zone.name);
    if (existing) {
      existing.seconds += seconds;
      existing.order = Math.min(existing.order, index);
    } else {
      acc.set(zone.name, { seconds, order: index });
    }
  });
}

/** Summable stats for a set of activities, in canonical units. */
/** Headline figures used to compare periods. */
type HeadlineTotals = ScalarActivityStats & { activities: number };

interface ScalarActivityStats {
  durationSeconds: number;
  distanceKm: number;
  climbingM: number;
  load: number;
  kcal: number;
  workKj: number;
  coastingSeconds: number;
}

/** Activity fields requested from GET /athlete/{id}/totals. */
const TOTALS_ACTIVITY_FIELDS = [
  'moving_time',
  'distance',
  'total_elevation_gain',
  'icu_training_load',
  'calories',
  'icu_joules',
  'coasting_time',
];

/** Wellness fields averaged by GET /athlete/{id}/totals. */
const TOTALS_WELLNESS_FIELDS = ['sleepSecs', 'hrv', 'restingHR', 'weight'];

/** Averages of the main wellness metrics over a period, in the athlete's units. */
function formatWellnessAverages(
  wellness: IntervalsTotalsRow['wellness']
): WellnessAverages | undefined {
  if (!wellness) return undefined;
  const avg = (field: string): number | undefined => {
    const stats = wellness[field];
    return stats?.count && typeof stats.avg === 'number' && Number.isFinite(stats.avg) ? stats.avg : undefined;
  };
  const sleep = avg('sleepSecs');
  const hrv = avg('hrv');
  const rhr = avg('restingHR');
  const weight = avg('weight');
  const result: WellnessAverages = {
    ...(sleep !== undefined ? { average_sleep: formatDuration(sleep) } : {}),
    ...(hrv !== undefined ? { average_hrv: formatHRV(hrv) } : {}),
    ...(rhr !== undefined ? { average_resting_hr: formatHR(rhr) } : {}),
    ...(weight !== undefined ? { average_weight: formatWeight(weight) } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Intervals.icu activity type passed as the totals `type` for each sport. The
 * API widens it to the athlete's sport-settings group containing that type
 * (e.g. Ride also covers VirtualRide), so the activity counts are compared
 * before the totals are used. 'Other' has no equivalent group.
 */
const TOTALS_TYPE_BY_ACTIVITY_TYPE: Partial<Record<ActivityType, string>> = {
  Cycling: 'Ride',
  Running: 'Run',
  Swimming: 'Swim',
  Hiking: 'Hike',
  Rowing: 'Rowing',
  Strength: 'WeightTraining',
  Skiing: 'NordicSki',
};

/**
 * Replace each stat with Intervals.icu's total for the same field, where the
 * totals row has one. Fields it lacks keep the activity-list sum.
 */
function applyIntervalsTotals(stats: ScalarActivityStats, row: IntervalsTotalsRow | null): ScalarActivityStats {
  const result: ScalarActivityStats = {
    durationSeconds: stats.durationSeconds,
    distanceKm: stats.distanceKm,
    climbingM: stats.climbingM,
    load: stats.load,
    kcal: stats.kcal,
    workKj: stats.workKj,
    coastingSeconds: stats.coastingSeconds,
  };
  if (!row?.activity) return result;
  const total = (field: string): number | undefined => {
    const value = row.activity?.[field]?.total;
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  };
  const movingTime = total('moving_time');
  const distanceM = total('distance');
  const climbing = total('total_elevation_gain');
  const load = total('icu_training_load');
  const calories = total('calories');
  const joules = total('icu_joules');
  const coasting = total('coasting_time');
  if (movingTime !== undefined) result.durationSeconds = movingTime;
  if (distanceM !== undefined) result.distanceKm = distanceM / 1000;
  if (climbing !== undefined) result.climbingM = climbing;
  if (load !== undefined) result.load = load;
  if (calories !== undefined) result.kcal = calories;
  if (joules !== undefined) result.workKj = joules / 1000;
  if (coasting !== undefined) result.coastingSeconds = coasting;
  return result;
}

/** Sum per-sport stats into whole-range stats. */
function sumScalarStats(stats: ScalarActivityStats[]): ScalarActivityStats {
  return stats.reduce<ScalarActivityStats>(
    (acc, s) => ({
      durationSeconds: acc.durationSeconds + s.durationSeconds,
      distanceKm: acc.distanceKm + s.distanceKm,
      climbingM: acc.climbingM + s.climbingM,
      load: acc.load + s.load,
      kcal: acc.kcal + s.kcal,
      workKj: acc.workKj + s.workKj,
      coastingSeconds: acc.coastingSeconds + s.coastingSeconds,
    }),
    { durationSeconds: 0, distanceKm: 0, climbingM: 0, load: 0, kcal: 0, workKj: 0, coastingSeconds: 0 }
  );
}

/** Activities whose detail the API withholds (e.g. Strava imports). */
function countUnavailable(activities: NormalizedWorkout[]): number {
  return activities.filter((a) => a.unavailable).length;
}

/** Which season a curve tool covers, as Intervals.icu defines seasons. */
type CurveSeason = 'current' | 'previous';

/** Readable names for the models Intervals.icu fits to best-effort curves. */
const CURVE_MODEL_LABELS: Record<string, string> = {
  MS_2P: 'Monod-Scherrer (2-parameter)',
  MORTON_3P: 'Morton (3-parameter)',
  FFT_CURVES: 'FFT curves',
  ECP: 'Extended CP',
  CS: 'Critical speed',
};

export class HistoricalTools {
  constructor(
    private intervals: IntervalsClient,
    private whoop: WhoopClient | null,
    private trainerroad: TrainerRoadClient | null = null
  ) {}

  /**
   * Get past activity history with flexible date ranges, including matched Whoop data.
   * Returns completed workouts plus calendar annotations (sickness, injury, holiday, note)
   * overlapping the queried range, so volume changes can be interpreted.
   *
   * History is workouts-only — past races are not surfaced. The optional `type` filter
   * is accepted for API symmetry with the today's/upcoming activity tools; when set to
   * `'races'` workouts are zeroed out (annotations are still returned).
   */
  async getActivityHistory(
    params: GetActivityHistoryInput
  ): Promise<{ period: Period; workouts: WorkoutWithWhoop[]; annotations: Annotation[] }> {
    const { timezone, startDate, endDate } = await this.resolvePastRange(params.oldest, params.newest, 'get_activity_history');

    // Fetch Intervals.icu activities and annotations (from both calendars) in parallel.
    // Use skipExpensiveCalls since historical queries can return many activities
    // and per-activity API calls (heat zones, notes) would cause rate limiting.
    const [rawWorkouts, intervalsAnnotations, trainerroadAnnotations, trainerroadPhaseStarts] = await Promise.all([
      this.intervals.getActivities(startDate, endDate, params.sport, {
        skipExpensiveCalls: true,
      }),
      this.intervals.getAnnotations(startDate, endDate).catch((e) => {
        logWarn('HistoricalTools', 'Error fetching Intervals.icu annotations for activity history', e);
        return [] as Annotation[];
      }),
      this.trainerroad
        ? this.trainerroad.getAnnotations(startDate, endDate, timezone).catch((e) => {
            logWarn('HistoricalTools', 'Error fetching TrainerRoad annotations for activity history', e);
            return [] as Annotation[];
          })
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getTrainingPhaseStarts(startDate, endDate).catch((e) => {
            logWarn('HistoricalTools', 'Error fetching TrainerRoad phase starts for activity history', e);
            return [] as Annotation[];
          })
        : Promise.resolve([] as Annotation[]),
    ]);

    const annotations = mergeAnnotations(intervalsAnnotations, [
      ...trainerroadAnnotations,
      ...trainerroadPhaseStarts,
    ]);
    const workouts = params.type === 'races'
      ? []
      : sortChronologically(await enrichWorkoutsWithWhoop(rawWorkouts, this.whoop, startDate, endDate))
          .map(withZoneTimesOnly);
    return { period: buildPeriod(startDate, endDate), workouts, annotations };
  }

  /**
   * Get recovery trends over time.
   * Returns entries with nested sleep and recovery objects.
   */
  async getRecoveryTrends(
    params: GetRecoveryTrendsInput
  ): Promise<{
    period: Period;
    summary: RecoverySummary;
    data: WhoopRecoveryTrendEntry[];
  }> {
    // Use athlete's timezone for date parsing
    const timezone = await this.intervals.getAthleteTimezone();
    const { startDate, endDate } = parseDateRangeInTimezone(params.oldest, params.newest, timezone);
    const period = buildPeriod(startDate, endDate);

    if (!this.whoop) {
      return { period, summary: {}, data: [] };
    }

    const entries = await this.whoop.getRecoveries(startDate, endDate);
    // Oldest → newest, like every other time series. Dates are YYYY-MM-DD
    // here (formatting happens later), so a string compare is a date compare.
    const data = [...entries].sort((a, b) => a.date.localeCompare(b.date));

    return { period, summary: this.calculateRecoverySummary(data), data };
  }

  private calculateRecoverySummary(data: WhoopRecoveryTrendEntry[]): RecoverySummary {
    if (data.length === 0) {
      return {};
    }

    // Parse the formatted strings back to numbers for aggregation, then re-format.
    const recoveryScores = data.map((d) => parseFloat(d.recovery.recovery_score));
    const hrvValues = data.map((d) => parseFloat(d.recovery.hrv_rmssd));
    const inBedHours = data.map((d) => parseDurationToHours(d.sleep.sleep_summary.total_in_bed_time));
    // Actual sleep = light + slow wave + REM (excludes awake and no-data time).
    const asleepHours = data.map((d) => {
      const ss = d.sleep.sleep_summary;
      return (
        parseDurationToHours(ss.total_light_sleep_time) +
        parseDurationToHours(ss.total_slow_wave_sleep_time) +
        parseDurationToHours(ss.total_rem_sleep_time)
      );
    });

    return {
      avg_recovery: formatPercent(this.average(recoveryScores)),
      min_recovery: formatPercent(Math.min(...recoveryScores)),
      max_recovery: formatPercent(Math.max(...recoveryScores)),
      avg_hrv: formatHRV(this.average(hrvValues)),
      avg_sleep_duration: formatDuration(this.averageExact(asleepHours) * 3600),
      avg_time_in_bed: formatDuration(this.averageExact(inBedHours) * 3600),
    };
  }

  /** Unrounded mean, for durations where rounding to 0.1 h would lose minutes. */
  private averageExact(values: number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((a, b) => a + b, 0) / values.length;
  }

  private average(values: number[]): number {
    if (values.length === 0) return 0;
    return Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10;
  }

  // ============================================
  // Wellness Trends
  // ============================================

  /**
   * Get wellness trends over a date range
   */
  async getWellnessTrends(params: {
    oldest: string;
    newest?: string;
  }): Promise<WellnessTrends> {
    // Use athlete's timezone for date parsing
    const timezone = await this.intervals.getAthleteTimezone();
    const { startDate, endDate } = parseDateRangeInTimezone(params.oldest, params.newest, timezone);

    const [trends, summary] = await Promise.all([
      this.intervals.getWellnessTrends(startDate, endDate),
      fetchWellnessStats(this.intervals, startDate, endDate).catch((error) => {
        logWarn('HistoricalTools', "Couldn't fetch the wellness summary", error);
        return null;
      }),
    ]);
    return summary ? { ...trends, summary } : trends;
  }

  // ============================================
  // Training Load Trends
  // ============================================

  /**
   * Get training load trends (CTL/ATL/TSB) with ACWR analysis
   */
  async getTrainingLoadTrends(params: {
    oldest: string;
    newest?: string;
    granularity?: 'day' | 'week';
  }): Promise<TrainingLoadTrends> {
    const timezone = await this.intervals.getAthleteTimezone();
    const { startDate, endDate } = parseDateRangeInTimezone(params.oldest, params.newest, timezone);
    const today = getTodayInTimezone(timezone);

    let result: TrainingLoadTrends;
    if (endDate <= today) {
      result = await this.intervals.getTrainingLoadTrends(startDate, endDate);
    } else {
      // Actual values through today (also the seed for a range that starts in
      // the future), then a projection from planned workouts.
      const actualStart = startDate <= today ? startDate : today;
      const tomorrow = addDaysToYMD(today, 1);
      const [actual, planned] = await Promise.all([
        this.intervals.getTrainingLoadTrends(actualStart, today),
        fetchAndMergePlannedWorkouts(this.intervals, this.trainerroad, tomorrow, endDate, timezone),
      ]);
      const actualData = actual.data ?? [];
      const seed = actualData[actualData.length - 1];
      result = { ...actual, period: buildPeriod(startDate, endDate) };
      if (seed) {
        const { load, unknown } = plannedLoadByDay(planned);
        const projected = projectTrainingLoad(seed, load, endDate);
        const last = projected[projected.length - 1];
        result.data = [...actualData, ...projected].filter((d) => d.date >= startDate);
        if (last) {
          result.projection = {
            start_date: tomorrow,
            end_date: endDate,
            planned_workouts: planned.length,
            planned_load: Math.round([...load.values()].reduce((a, b) => a + b, 0)),
            workouts_without_load: unknown,
            end_ctl: last.ctl,
            end_atl: last.atl,
            end_tsb: last.tsb,
          };
        }
      } else {
        logWarn('HistoricalTools', 'No training load through today to project from');
      }
    }

    if (params.granularity === 'week') {
      const { data, ...rest } = result;
      return { ...rest, weeks: groupTrainingLoadByWeek(data ?? []) };
    }
    return result;
  }

  // ============================================
  // Workout Details
  // ============================================

  /**
   * Get full details for a single workout.
   * Returns comprehensive data including power model estimates, interval summary,
   * Z2 metrics, compliance, matched Whoop strain data, and all other available metrics.
   */
  async getWorkoutDetails(activityId: string): Promise<WorkoutWithWhoop> {
    const workout = await this.intervals.getActivity(activityId);
    const workoutDate = workout.start_time.split('T')[0];
    const [enriched] = await enrichWorkoutsWithWhoop([workout], this.whoop, workoutDate, workoutDate);
    return enriched;
  }

  /**
   * get_workout_details: the workout, plus stats for a section of it when a
   * window is given and Intervals.icu's power vs. HR analysis when asked.
   */
  async getWorkoutDetailsResponse(params: GetWorkoutDetailsInput): Promise<{
    workout: WorkoutWithWhoop;
    segment?: WorkoutInterval;
    power_hr?: ActivityPowerHR;
  }> {
    const workout = await this.getWorkoutDetails(params.activity_id);
    const hasWindow = params.from_minute != null || params.to_minute != null || params.last_minutes != null;
    const [segment, powerHr] = await Promise.all([
      hasWindow
        ? this.intervals.getActivitySegment(params.activity_id, params)
        : Promise.resolve(undefined),
      params.include_power_hr
        ? this.intervals.getActivityPowerVsHR(params.activity_id, workout.activity_type ?? '')
        : Promise.resolve(undefined),
    ]);
    return {
      workout,
      ...(segment ? { segment } : {}),
      ...(powerHr ? { power_hr: powerHr } : {}),
    };
  }

  // ============================================
  // Activity streams
  // ============================================

  /**
   * Recorded per-sample data for one activity, for a window of it, averaged
   * into at most `points` points (or one point per sample for short windows
   * with `every_second`), in the athlete's units.
   */
  async getActivityStreams(params: GetActivityStreamsInput): Promise<ActivityStreamsResponse> {
    const meta = await this.intervals.getActivityStreamMetadata(params.activity_id);
    if (meta.unavailable_reason) {
      throw new ToolInputError(`Streams aren't available for this activity: ${meta.unavailable_reason}`);
    }
    const activityType = meta.type ?? '';
    const available = availableChannels(meta.stream_types);
    const requested = params.channels?.length ? Array.from(new Set(params.channels)) : DEFAULT_STREAM_CHANNELS;
    const channels = requested.filter((c) => available.includes(c));
    const unavailable = params.channels?.length ? requested.filter((c) => !available.includes(c)) : [];

    const streams = await this.intervals.getActivityStreams(
      params.activity_id,
      channels.map((c) => STREAM_TYPE_BY_CHANNEL[c])
    );
    const timeData = streams.find((s) => s.type === 'time')?.data;
    const time = (timeData ?? []).filter((t): t is number => typeof t === 'number');
    if (time.length === 0 || time.length !== (timeData?.length ?? 0)) {
      throw new ToolInputError('This activity has no recorded time stream, so its streams can\'t be read.');
    }

    const { start, end } = resolveStreamWindow(time[time.length - 1], params);
    const range = sampleRange(time, start, end);
    if (!range) {
      throw new ToolInputError('No samples were recorded in that window.');
    }
    const windowSeconds = end - start;
    if (params.every_second && windowSeconds > MAX_EVERY_SECOND_WINDOW_SECONDS) {
      throw new ToolInputError(
        `every_second is limited to windows of ${MAX_EVERY_SECOND_WINDOW_SECONDS / 60} minutes or less; narrow the window or use points.`
      );
    }
    const points = params.every_second
      ? range.last - range.first + 1
      : Math.min(params.points ?? DEFAULT_STREAM_POINTS, MAX_STREAM_POINTS);
    const buckets = buildBuckets(range.first, range.last, points);

    const outputs = [
      { name: 'elapsed_time', unit: 's', values: buckets.map(([from]) => time[from]) },
      ...channels.flatMap((channel) => {
        const stream = streams.find((s) => s.type === STREAM_TYPE_BY_CHANNEL[channel]);
        return stream ? buildChannelOutputs(channel, stream, buckets, activityType) : [];
      }),
    ];

    return {
      activity_id: params.activity_id,
      activity_type: meta.type ? normalizeActivityType(meta.type) : undefined,
      name: meta.name,
      window: {
        start: formatDuration(start),
        end: formatDuration(end),
        duration: formatDuration(windowSeconds),
      },
      points: buckets.length,
      point_interval: withUnit(buckets.length > 0 ? windowSeconds / buckets.length : 0, 's', 1),
      channels: outputs,
      available_channels: available,
      ...(unavailable.length > 0 ? { unavailable_channels: unavailable } : {}),
    };
  }

  // ============================================
  // Performance Curves
  // ============================================

  // Default durations for power and HR curves (in seconds)
  private readonly DEFAULT_POWER_DURATIONS = [5, 30, 60, 300, 1200, 3600, 7200];
  private readonly DEFAULT_HR_DURATIONS = [5, 30, 60, 300, 1200, 3600, 7200];

  // Default distances for pace curves (in meters)
  private readonly DEFAULT_RUNNING_DISTANCES = [400, 1000, 1609, 5000, 10000, 21097, 42195];
  private readonly DEFAULT_SWIMMING_DISTANCES = [100, 200, 400, 800, 1500, 1900, 3800];

  /**
   * Format distance in meters to human-readable label
   */
  private formatDistanceLabel(meters: number): string {
    // Special labels for common distances (with fuzzy matching for API variations)
    if (meters >= 1600 && meters <= 1620) return 'mile';
    if (meters >= 21000 && meters <= 21200) return 'half_marathon';
    if (meters >= 42000 && meters <= 42300) return 'marathon';
    if (meters >= 1850 && meters <= 1950) return 'half_iron_swim';
    if (meters >= 3750 && meters <= 3850) return 'iron_swim';
    // Generic formatting
    if (meters >= 1000) {
      const km = meters / 1000;
      if (Number.isInteger(km)) return `${km}km`;
      return `${km.toFixed(1)}km`;
    }
    return `${meters}m`;
  }

  /**
   * Get power curves for cycling activities with summary statistics.
   * Analyzes best power at various durations (5s, 30s, 1min, 5min, 20min, 60min).
   * Optionally compare to a previous time period.
   */
  async getPowerCurve(params: {
    oldest?: string;
    newest?: string;
    season?: CurveSeason;
    durations?: number[];
    compare_to_oldest?: string;
    compare_to_newest?: string;
  }): Promise<PowerCurvesResponse> {
    const timezone = await this.intervals.getAthleteTimezone();
    const { startDate, endDate, curve } = await this.resolveCurveRange(params, timezone, 'power', 'Ride');

    const durations = params.durations || this.DEFAULT_POWER_DURATIONS;

    // Fetch current period data
    const { durations: apiDurations, activities } = await this.intervals.getPowerCurves(
      startDate,
      endDate,
      'Ride', // Cycling only for power curves
      durations
    );

    // Calculate summary for key durations
    const summary = this.calculatePowerSummary(activities, apiDurations);

    const modelCurve = curve ?? (await this.fetchCurveModels('power', startDate, endDate, 'Ride'));
    const models = (modelCurve?.power_models ?? [])
      .filter((m) => m.criticalPower != null || m.ftp != null)
      .map((m) => ({
        model: (m.type && CURVE_MODEL_LABELS[m.type]) || m.type || 'unknown',
        ...(m.criticalPower != null ? { critical_power: formatPower(m.criticalPower) } : {}),
        ...(m.wPrime != null ? { w_prime: formatEnergyKJ(m.wPrime / 1000) } : {}),
        ...(m.pMax != null ? { pmax: formatPower(m.pMax) } : {}),
        ...(m.ftp != null ? { ftp: formatPower(m.ftp) } : {}),
      }));

    const response: PowerCurvesResponse = {
      period: buildPeriod(startDate, endDate),
      ...(params.season ? { season: params.season } : {}),
      sport: 'cycling',
      activity_count: activities.length,
      durations_analyzed: apiDurations.map((d) => formatDurationLabel(d)),
      summary,
      ...(models.length > 0 ? { models } : {}),
      comparison: null,
    };

    // If comparison period provided, calculate comparison
    if (params.compare_to_oldest && params.compare_to_newest) {
      const compareStart = parseDateStringInTimezone(params.compare_to_oldest, timezone, 'compare_to_oldest');
      const compareEnd = parseDateStringInTimezone(params.compare_to_newest, timezone, 'compare_to_newest');

      const { durations: compareDurations, activities: compareActivities } =
        await this.intervals.getPowerCurves(
          compareStart,
          compareEnd,
          'Ride',
          durations
        );

      const compareSummary = this.calculatePowerSummary(compareActivities, compareDurations);

      response.comparison = {
        previous_period: buildPeriod(compareStart, compareEnd),
        previous_activity_count: compareActivities.length,
        changes: this.calculatePowerComparison(summary, compareSummary, apiDurations),
      };
    }

    return response;
  }

  /**
   * Resolve a curve tool's date range: the athlete's current or previous
   * season (as Intervals.icu defines it, clamped to today), or oldest/newest.
   * For a season, also returns that curve's fitted models.
   */
  private async resolveCurveRange(
    params: { oldest?: string; newest?: string; season?: CurveSeason },
    timezone: string,
    kind: 'power' | 'pace' | 'hr',
    type: string,
    gap?: boolean
  ): Promise<{ startDate: string; endDate: string; curve?: AthleteCurveInfo }> {
    if (params.season) {
      const curve = await this.intervals.getAthleteCurve(kind, params.season === 'current' ? 's0' : 's1', type, { gap });
      if (!curve?.start_date || !curve.end_date) {
        throw new ToolInputError(
          `Intervals.icu has no ${params.season} season for this athlete. Pass oldest/newest instead.`
        );
      }
      const today = getTodayInTimezone(timezone);
      return {
        startDate: curve.start_date,
        endDate: curve.end_date > today ? today : curve.end_date,
        curve,
      };
    }
    if (!params.oldest) {
      throw new ToolInputError('Pass oldest (a start date) or season.');
    }
    return parseDateRangeInTimezone(params.oldest, params.newest, timezone);
  }

  /**
   * Fetch the models Intervals.icu fits to the athlete's best-effort curve
   * over a date range. Best-effort: logs and returns null on failure.
   */
  private async fetchCurveModels(
    kind: 'power' | 'pace',
    startDate: string,
    endDate: string,
    type: string,
    gap?: boolean
  ): Promise<AthleteCurveInfo | null> {
    try {
      return await this.intervals.getAthleteCurve(kind, `r.${startDate}.${endDate}`, type, { gap });
    } catch (error) {
      logWarn('HistoricalTools', `Couldn't fetch the ${kind} curve model fit`, error);
      return null;
    }
  }

  /**
   * Calculate power curve summary - best values at key durations
   */
  private calculatePowerSummary(
    activities: ActivityPowerCurve[],
    durations: number[]
  ): PowerCurveSummary {
    const targetDurations: { [key: string]: number } = {
      best_5s: 5,
      best_30s: 30,
      best_1min: 60,
      best_5min: 300,
      best_20min: 1200,
      best_60min: 3600,
      best_2hr: 7200,
    };

    const bests: Partial<Record<keyof PowerCurveSummary, PowerBest | null>> = {};

    for (const [key, targetSecs] of Object.entries(targetDurations)) {
      const idx = durations.indexOf(targetSecs);
      if (idx === -1) {
        bests[key as keyof PowerCurveSummary] = null;
        continue;
      }

      type Candidate = {
        watts: number;
        watts_per_kg: number;
        activity_id: string;
        date: string;
      };
      let bestCandidate: Candidate | null = null;
      for (const activity of activities) {
        const point = activity.curve[idx];
        if (point && point.watts > 0 && (!bestCandidate || point.watts > bestCandidate.watts)) {
          bestCandidate = {
            watts: point.watts,
            watts_per_kg: point.watts_per_kg,
            activity_id: activity.activity_id,
            date: activity.date,
          };
        }
      }
      bests[key as keyof PowerCurveSummary] = bestCandidate
        ? {
            power: formatPower(bestCandidate.watts),
            power_to_weight: withUnit(bestCandidate.watts_per_kg, 'W/kg', 1),
            activity_id: bestCandidate.activity_id,
            date: bestCandidate.date,
          }
        : null;
    }

    // Estimate FTP as 95% of best 20min power. Read from the parsed numeric value
    // we kept on the candidate side; PowerBest.power is a formatted string.
    const best20min = bests.best_20min as PowerBest | null;
    const estimatedFtp = best20min ? formatPower(parseFloat(best20min.power) * 0.95) : null;

    return {
      best_5s: bests.best_5s ?? null,
      best_30s: bests.best_30s ?? null,
      best_1min: bests.best_1min ?? null,
      best_5min: bests.best_5min ?? null,
      best_20min: bests.best_20min ?? null,
      best_60min: bests.best_60min ?? null,
      best_2hr: bests.best_2hr ?? null,
      estimated_ftp: estimatedFtp,
    } as PowerCurveSummary;
  }

  /**
   * Calculate power comparison between current and previous periods
   */
  private calculatePowerComparison(
    current: PowerCurveSummary,
    previous: PowerCurveSummary,
    durations: number[]
  ): PowerCurveComparison[] {
    const comparisons: PowerCurveComparison[] = [];

    const keys: (keyof PowerCurveSummary)[] = [
      'best_5s',
      'best_30s',
      'best_1min',
      'best_5min',
      'best_20min',
      'best_60min',
      'best_2hr',
    ];

    for (const key of keys) {
      const currentBest = current[key] as PowerBest | null;
      const previousBest = previous[key] as PowerBest | null;

      if (!currentBest || !previousBest) continue;

      const currentWatts = parseFloat(currentBest.power);
      const previousWatts = parseFloat(previousBest.power);
      const changeWatts = currentWatts - previousWatts;
      const changePercent =
        previousWatts > 0
          ? Math.round((changeWatts / previousWatts) * 1000) / 10
          : 0;

      comparisons.push({
        duration_label: key.replace('best_', ''),
        current_power: formatPower(currentWatts),
        previous_power: formatPower(previousWatts),
        change_power: formatPower(changeWatts),
        change_percent: formatPercent(changePercent, 1),
        improved: changeWatts > 0,
      });
    }

    return comparisons;
  }

  /**
   * Get pace curves for running or swimming activities with summary statistics.
   * Analyzes best times at various distances.
   * Optionally compare to a previous time period.
   */
  async getPaceCurve(params: {
    oldest?: string;
    newest?: string;
    season?: CurveSeason;
    sport: 'running' | 'swimming';
    distances?: number[];
    gap?: boolean;
    compare_to_oldest?: string;
    compare_to_newest?: string;
  }): Promise<PaceCurvesResponse> {
    const timezone = await this.intervals.getAthleteTimezone();
    const isSwimming = params.sport === 'swimming';
    const type = isSwimming ? 'Swim' : 'Run';
    const { startDate, endDate, curve } = await this.resolveCurveRange(params, timezone, 'pace', type, params.gap);
    const defaultDistances = isSwimming
      ? this.DEFAULT_SWIMMING_DISTANCES
      : this.DEFAULT_RUNNING_DISTANCES;
    const distances = params.distances || defaultDistances;

    // Fetch current period data
    const { distances: apiDistances, gap_adjusted, activities } =
      await this.intervals.getPaceCurves(
        startDate,
        endDate,
        type,
        distances,
        params.gap
      );

    // Calculate summary for key distances
    const summary = this.calculatePaceSummary(activities, apiDistances, isSwimming);

    const modelCurve = curve ?? (await this.fetchCurveModels('pace', startDate, endDate, type, params.gap));
    const models = (modelCurve?.pace_models ?? [])
      .filter((m) => m.criticalSpeed != null && m.criticalSpeed > 0)
      .map((m) => ({
        model: (m.type && CURVE_MODEL_LABELS[m.type]) || m.type || 'unknown',
        critical_pace: formatPace(1000 / m.criticalSpeed!, isSwimming),
        ...(m.dPrime != null ? { d_prime: formatLength(m.dPrime) } : {}),
        ...(m.r2 != null ? { fit_r2: roundTo(m.r2, 3) } : {}),
      }));

    const response: PaceCurvesResponse = {
      period: buildPeriod(startDate, endDate),
      ...(params.season ? { season: params.season } : {}),
      sport: params.sport,
      gap_adjusted,
      activity_count: activities.length,
      distances_analyzed: apiDistances.map((d) => this.formatDistanceLabel(d)),
      summary: this.formatPaceSummary(summary),
      ...(models.length > 0 ? { models } : {}),
      comparison: null,
    };

    // If comparison period provided, calculate comparison
    if (params.compare_to_oldest && params.compare_to_newest) {
      const compareStart = parseDateStringInTimezone(params.compare_to_oldest, timezone, 'compare_to_oldest');
      const compareEnd = parseDateStringInTimezone(params.compare_to_newest, timezone, 'compare_to_newest');

      const { distances: compareDistances, activities: compareActivities } =
        await this.intervals.getPaceCurves(
          compareStart,
          compareEnd,
          type,
          distances,
          params.gap
        );

      const compareSummary = this.calculatePaceSummary(
        compareActivities,
        compareDistances,
        isSwimming
      );

      response.comparison = {
        previous_period: buildPeriod(compareStart, compareEnd),
        previous_activity_count: compareActivities.length,
        changes: this.calculatePaceComparison(summary, compareSummary, isSwimming),
      };
    }

    return response;
  }

  /**
   * Calculate pace curve summary - best values at key distances
   */
  private calculatePaceSummary(
    activities: ActivityPaceCurve[],
    distances: number[],
    isSwimming: boolean
  ): RawPaceCurveSummary {
    // Define target distances based on sport
    const targetDistances: { [key: string]: number } = isSwimming
      ? { best_100m: 100, best_200m: 200, best_400m: 400, best_800m: 800, best_1500m: 1500, best_half_iron_swim: 1900, best_iron_swim: 3800 }
      : { best_400m: 400, best_1km: 1000, best_mile: 1609, best_5km: 5000, best_10km: 10000, best_half_marathon: 21097, best_marathon: 42195 };

    // Only initialize fields relevant to the sport
    const bests: Partial<Record<keyof PaceCurveSummary, RawPaceBest | null>> = isSwimming
      ? {
          best_100m: null,
          best_200m: null,
          best_400m: null,
          best_800m: null,
          best_1500m: null,
          best_half_iron_swim: null,
          best_iron_swim: null,
        }
      : {
          best_400m: null,
          best_1km: null,
          best_mile: null,
          best_5km: null,
          best_10km: null,
          best_half_marathon: null,
          best_marathon: null,
        };

    for (const [key, targetMeters] of Object.entries(targetDistances)) {
      // Use fuzzy matching - API may return slightly different distances (e.g., 1600 vs 1609 for mile)
      const tolerance = targetMeters * 0.02; // 2% tolerance
      const idx = distances.findIndex((d) => Math.abs(d - targetMeters) <= tolerance);
      if (idx === -1) continue;

      let best: RawPaceBest | null = null;
      for (const activity of activities) {
        const point = activity.curve[idx];
        // For pace, lower time is better
        if (point && point.time_seconds > 0 && (!best || point.time_seconds < best.time_seconds)) {
          best = {
            time_seconds: point.time_seconds,
            pace: point.pace,
            activity_id: activity.activity_id,
            date: activity.date,
          };
        }
      }
      bests[key as keyof PaceCurveSummary] = best;
    }

    return bests as RawPaceCurveSummary;
  }

  /** Convert the raw (seconds-based) summary into the unit-in-value output shape. */
  private formatPaceSummary(raw: RawPaceCurveSummary): PaceCurveSummary {
    const out: Partial<Record<keyof PaceCurveSummary, PaceBest | null>> = {};
    for (const [key, best] of Object.entries(raw) as [keyof PaceCurveSummary, RawPaceBest | null][]) {
      out[key] = best
        ? { time: formatDuration(best.time_seconds), pace: best.pace, activity_id: best.activity_id, date: best.date }
        : null;
    }
    return out as PaceCurveSummary;
  }

  /**
   * Calculate pace comparison between current and previous periods
   */
  private calculatePaceComparison(
    current: RawPaceCurveSummary,
    previous: RawPaceCurveSummary,
    isSwimming: boolean
  ): PaceCurveComparison[] {
    const comparisons: PaceCurveComparison[] = [];

    const keys: (keyof PaceCurveSummary)[] = isSwimming
      ? ['best_100m', 'best_200m', 'best_400m', 'best_800m', 'best_1500m', 'best_half_iron_swim', 'best_iron_swim']
      : ['best_400m', 'best_1km', 'best_mile', 'best_5km', 'best_10km', 'best_half_marathon', 'best_marathon'];

    for (const key of keys) {
      const currentBest = current[key];
      const previousBest = previous[key];

      if (!currentBest || !previousBest) continue;

      // Negative change means faster (improvement)
      const changeSeconds = currentBest.time_seconds - previousBest.time_seconds;
      const changePercent =
        previousBest.time_seconds > 0
          ? Math.round((changeSeconds / previousBest.time_seconds) * 1000) / 10
          : 0;

      comparisons.push({
        distance_label: key.replace('best_', ''),
        current_time: formatDuration(currentBest.time_seconds),
        previous_time: formatDuration(previousBest.time_seconds),
        change_time: formatSignedDuration(changeSeconds),
        change_percent: formatPercent(changePercent, 1),
        improved: changeSeconds < 0, // Faster is better for pace
      });
    }

    return comparisons;
  }

  /**
   * Get HR curves for activities with summary statistics.
   * Analyzes max sustained HR at various durations (5s, 30s, 1min, 5min, 20min, 60min).
   * Works for all sports.
   * Optionally compare to a previous time period.
   */
  async getHRCurve(params: {
    oldest?: string;
    newest?: string;
    season?: CurveSeason;
    sport?: 'cycling' | 'running' | 'swimming';
    durations?: number[];
    compare_to_oldest?: string;
    compare_to_newest?: string;
  }): Promise<HRCurvesResponse> {
    const timezone = await this.intervals.getAthleteTimezone();
    const seasonType = params.sport === 'running' ? 'Run' : params.sport === 'swimming' ? 'Swim' : 'Ride';
    const { startDate, endDate } = await this.resolveCurveRange(params, timezone, 'hr', seasonType);

    const durations = params.durations || this.DEFAULT_HR_DURATIONS;

    // Map sport name to Intervals.icu type
    let type: string | undefined;
    if (params.sport === 'cycling') type = 'Ride';
    else if (params.sport === 'running') type = 'Run';
    else if (params.sport === 'swimming') type = 'Swim';

    // Fetch current period data
    const { durations: apiDurations, activities } = await this.intervals.getHRCurves(
      startDate,
      endDate,
      type,
      durations
    );

    // Calculate summary for key durations
    const summary = this.calculateHRSummary(activities, apiDurations);

    const response: HRCurvesResponse = {
      period: buildPeriod(startDate, endDate),
      ...(params.season ? { season: params.season } : {}),
      sport: params.sport || null,
      activity_count: activities.length,
      durations_analyzed: apiDurations.map((d) => formatDurationLabel(d)),
      summary,
      comparison: null,
    };

    // If comparison period provided, calculate comparison
    if (params.compare_to_oldest && params.compare_to_newest) {
      const compareStart = parseDateStringInTimezone(params.compare_to_oldest, timezone, 'compare_to_oldest');
      const compareEnd = parseDateStringInTimezone(params.compare_to_newest, timezone, 'compare_to_newest');

      const { durations: compareDurations, activities: compareActivities } =
        await this.intervals.getHRCurves(compareStart, compareEnd, type, durations);

      const compareSummary = this.calculateHRSummary(compareActivities, compareDurations);

      response.comparison = {
        previous_period: buildPeriod(compareStart, compareEnd),
        previous_activity_count: compareActivities.length,
        changes: this.calculateHRComparison(summary, compareSummary),
      };
    }

    return response;
  }

  /**
   * Calculate HR curve summary - max values at key durations
   */
  private calculateHRSummary(
    activities: ActivityHRCurve[],
    durations: number[]
  ): HRCurveSummary {
    const targetDurations: { [key: string]: number } = {
      max_5s: 5,
      max_30s: 30,
      max_1min: 60,
      max_5min: 300,
      max_20min: 1200,
      max_60min: 3600,
      max_2hr: 7200,
    };

    const bests: Partial<Record<keyof HRCurveSummary, HRBest | null>> = {};

    for (const [key, targetSecs] of Object.entries(targetDurations)) {
      const idx = durations.indexOf(targetSecs);
      if (idx === -1) {
        bests[key as keyof HRCurveSummary] = null;
        continue;
      }

      type Candidate = { bpm: number; activity_id: string; date: string };
      let bestCandidate: Candidate | null = null;
      for (const activity of activities) {
        const point = activity.curve[idx];
        if (point && point.bpm > 0 && (!bestCandidate || point.bpm > bestCandidate.bpm)) {
          bestCandidate = {
            bpm: point.bpm,
            activity_id: activity.activity_id,
            date: activity.date,
          };
        }
      }
      bests[key as keyof HRCurveSummary] = bestCandidate
        ? {
            hr: formatHR(bestCandidate.bpm),
            activity_id: bestCandidate.activity_id,
            date: bestCandidate.date,
          }
        : null;
    }

    return {
      max_5s: bests.max_5s ?? null,
      max_30s: bests.max_30s ?? null,
      max_1min: bests.max_1min ?? null,
      max_5min: bests.max_5min ?? null,
      max_20min: bests.max_20min ?? null,
      max_60min: bests.max_60min ?? null,
      max_2hr: bests.max_2hr ?? null,
    } as HRCurveSummary;
  }

  /**
   * Calculate HR comparison between current and previous periods
   */
  private calculateHRComparison(
    current: HRCurveSummary,
    previous: HRCurveSummary
  ): HRCurveComparison[] {
    const comparisons: HRCurveComparison[] = [];

    const keys: (keyof HRCurveSummary)[] = [
      'max_5s',
      'max_30s',
      'max_1min',
      'max_5min',
      'max_20min',
      'max_60min',
      'max_2hr',
    ];

    for (const key of keys) {
      const currentBest = current[key];
      const previousBest = previous[key];

      if (!currentBest || !previousBest) continue;

      const currentBpm = parseFloat(currentBest.hr);
      const previousBpm = parseFloat(previousBest.hr);
      const changeBpm = currentBpm - previousBpm;
      const changePercent =
        previousBpm > 0
          ? Math.round((changeBpm / previousBpm) * 1000) / 10
          : 0;

      comparisons.push({
        duration_label: key.replace('max_', ''),
        current_hr: formatHR(currentBpm),
        previous_hr: formatHR(previousBpm),
        change_hr: formatHR(changeBpm),
        change_percent: formatPercent(changePercent, 1),
      });
    }

    return comparisons;
  }

  // ============================================
  // Activity Totals
  // ============================================

  /**
   * Parse a date range of past days in the athlete's timezone, ending
   * yesterday by default. Rejects any range that *includes* today, not just
   * ranges that start or end on it (e.g. "7 days ago" → "tomorrow").
   */
  private async resolvePastRange(
    oldest: string,
    newest: string | undefined,
    toolName: string
  ): Promise<{ timezone: string; startDate: string; endDate: string }> {
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const startDate = parseDateStringInTimezone(oldest, timezone, 'oldest');
    const endDate = newest
      ? parseDateStringInTimezone(newest, timezone, 'newest')
      : addDaysToYMD(today, -1);

    const touchesToday = startDate === today || endDate === today;
    const spansToday = startDate < today && endDate > today;
    if (touchesToday || spansToday) {
      throw new ToolInputError(
        `${toolName} cannot be used for today's date (${today}); ` +
        `end the range yesterday at the latest, and use get_todays_summary or get_todays_activities for today's data.`
      );
    }
    return { timezone, startDate, endDate };
  }

  /**
   * Aerobic efficiency over a range: efficiency factor (NP / HR for rides,
   * speed / HR for runs) and decoupling per session, weekly, and as a trend,
   * kept apart indoors and outdoors. By default only steady sessions count,
   * since intervals and races aren't comparable.
   */
  async getEfficiencyTrends(params: GetEfficiencyTrendsInput): Promise<EfficiencyTrendsResponse> {
    const { startDate, endDate } = await this.resolvePastRange(params.oldest, params.newest, 'get_efficiency_trends');
    const sport = params.sport;
    const steadyOnly = params.steady_only ?? true;

    const metrics = await this.intervals.getActivityMetrics(startDate, endDate, sport);
    const withData = metrics
      .map((m) => ({ m, ef: efficiencyFactor(m, sport) }))
      .filter((x): x is { m: ActivityMetrics; ef: number } => x.ef !== undefined)
      .sort((a, b) => a.m.start_time.localeCompare(b.m.start_time));
    const kept = steadyOnly ? withData.filter(({ m }) => isSteadySession(m, sport)) : withData;

    const points: EfficiencyPoint[] = kept.map(({ m, ef }) => ({
      date: m.date,
      environment: m.is_indoor ? 'indoor' : 'outdoor',
      efficiency_factor: ef,
      decoupling: m.decoupling,
    }));

    const sessions: EfficiencySession[] = kept.map(({ m, ef }) => ({
      id: m.id,
      date: m.date,
      name: m.name,
      environment: m.is_indoor ? 'indoor' : 'outdoor',
      duration: m.moving_time != null ? formatDuration(m.moving_time) : undefined,
      intensity_factor: roundTo(m.intensity, 2),
      efficiency_factor: roundTo(ef, 2),
      hr_decoupling: m.decoupling != null ? formatPercent(m.decoupling, 1) : undefined,
      average_heart_rate: m.average_hr != null ? formatHR(m.average_hr) : undefined,
      ...(sport === 'cycling'
        ? {
            normalized_power: m.normalized_power != null ? formatPower(m.normalized_power) : undefined,
            average_power: m.average_power != null ? formatPower(m.average_power) : undefined,
            power_hr_z2: roundTo(m.power_hr_z2, 2),
          }
        : {
            pace: m.average_speed ? formatPace(1000 / m.average_speed, false) : undefined,
            gap: m.gap ? formatPace(1000 / m.gap, false) : undefined,
          }),
    }));

    return {
      period: buildPeriod(startDate, endDate),
      sport,
      steady_only: steadyOnly,
      criteria: steadyOnly ? steadyCriteria(sport) : undefined,
      sessions_with_data: withData.length,
      sessions,
      weekly: weeklyEfficiency(points).map((w) => ({
        week_start: w.week_start,
        environment: w.environment,
        sessions: w.sessions,
        efficiency_factor: roundTo(w.efficiency_factor, 2),
        hr_decoupling: w.decoupling != null ? formatPercent(w.decoupling, 1) : undefined,
      })),
      summary: summarizeEfficiency(points, startDate, endDate).map((s) => ({
        environment: s.environment,
        sessions: s.sessions,
        efficiency_factor: roundTo(s.efficiency_factor, 2),
        first_half_efficiency_factor: roundTo(s.first_half_efficiency_factor, 2),
        second_half_efficiency_factor: roundTo(s.second_half_efficiency_factor, 2),
        change: s.change_percent != null ? `${formatSignedChange(s.change_percent, '', 1)}%` : undefined,
        slope_per_4_weeks: roundTo(s.slope_per_4_weeks, 3),
        hr_decoupling: s.decoupling != null ? formatPercent(s.decoupling, 1) : undefined,
      })),
    };
  }

  /**
   * One workout next to earlier executions of the same workout, found by
   * name (TrainerRoad's, with the platform prefix Zwift or Rouvy adds
   * stripped), with WORK interval averages and the change against the last
   * execution and against the average of all of them.
   */
  async compareWorkouts(params: CompareWorkoutsInput): Promise<CompareWorkoutsResponse> {
    const lookbackDays = params.lookback_days ?? COMPARE_DEFAULT_LOOKBACK_DAYS;
    const limit = Math.min(Math.max(params.limit ?? COMPARE_DEFAULT_LIMIT, 1), COMPARE_MAX_LIMIT);
    const includeVariants = params.include_variants ?? false;

    const target = await this.intervals.getActivityMetricsById(params.activity_id);
    if (!target) {
      throw new ToolInputError(
        `Activity ${params.activity_id} was imported from Strava, so its data isn't available to compare.`
      );
    }
    if (!target.name) {
      throw new ToolInputError(`Activity ${params.activity_id} has no name, so there's no workout to look for.`);
    }

    const baseName = workoutBaseName(target.name);
    const query = includeVariants ? stripWorkoutVariant(baseName) : baseName;
    const key = workoutMatchKey(target.name, { includeVariants });
    const cutoff = addDaysToYMD(target.date, -lookbackDays);
    const targetStart = Date.parse(target.start_time);

    const candidates = await this.intervals.searchActivities(query);
    const previous = candidates
      .filter((c) =>
        c.id !== target.id &&
        c.name !== undefined &&
        workoutMatchKey(c.name, { includeVariants }) === key &&
        areActivityTypesCompatible(c.activity_type, target.activity_type) &&
        Date.parse(c.start_time) < targetStart &&
        c.date >= cutoff
      )
      .sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time))
      .slice(0, limit);

    const all = [target, ...previous];
    const [workIntervals, whoop] = await Promise.all([
      Promise.all(
        all.map((m) =>
          this.intervals.getWorkIntervalMetrics(m.id).catch((error) => {
            logWarn('HistoricalTools', `Error fetching intervals for activity ${m.id} to compare`, error);
            return null;
          })
        )
      ),
      this.whoopStrainByActivity(all),
    ]);

    const kind = comparisonKind(target);
    const targetCount = workIntervals[0]?.length ?? 0;
    const listIntervals = (count: number) => count > 0 && count <= COMPARE_MAX_LISTED_INTERVALS;
    const anyPreviousSameCount = workIntervals.slice(1).some((w) => w?.length === targetCount);

    const rows = all.map((m, i) => {
      const work = workIntervals[i];
      const sameCount = i === 0 ? anyPreviousSameCount : work?.length === targetCount;
      return buildComparedWorkout(m, kind, work, whoop.strain.get(m.id), sameCount && listIntervals(targetCount));
    });

    // WORK interval averages are only comparable when Intervals.icu split
    // both executions into the same number of intervals.
    const numbers = all.map((m, i) =>
      comparisonNumbers(m, kind, i === 0 || workIntervals[i]?.length === targetCount ? workIntervals[i] : null)
    );
    const deltas = previous.length > 0
      ? {
          vs_last: formatDeltas(numbers[0], numbers[1], kind),
          vs_average: formatDeltas(numbers[0], averageNumbers(numbers.slice(1)), kind),
        }
      : undefined;

    return {
      workout: query,
      include_variants: includeVariants,
      lookback_days: lookbackDays,
      target: rows[0],
      previous: rows.slice(1),
      deltas,
      whoop_unavailable: whoop.unavailable || undefined,
    };
  }

  /**
   * Whoop strain for each activity, matched by start time, fetching Whoop
   * workouts one day at a time so a long lookback doesn't page through a
   * year of them.
   */
  private async whoopStrainByActivity(
    activities: ActivityMetrics[]
  ): Promise<{ strain: Map<string, number>; unavailable: boolean }> {
    const strain = new Map<string, number>();
    const whoop = this.whoop;
    if (!whoop) return { strain, unavailable: false };

    const byDate = new Map<string, ActivityMetrics[]>();
    for (const a of activities) {
      const list = byDate.get(a.date);
      if (list) list.push(a);
      else byDate.set(a.date, [a]);
    }

    let unavailable = false;
    await Promise.all(
      [...byDate.entries()].map(async ([date, list]) => {
        try {
          const whoopWorkouts = await whoop.getWorkouts(date, date);
          for (const a of list) {
            const match = matchWhoopActivity(
              { id: a.id, start_time: a.start_time, activity_type: a.activity_type, source: 'intervals.icu' },
              whoopWorkouts
            );
            if (match) strain.set(a.id, match.strain_score);
          }
        } catch (error) {
          logWarn('HistoricalTools', `Error fetching Whoop workouts for ${date} to compare`, error);
          unavailable = true;
        }
      })
    );
    return { strain, unavailable };
  }

  /**
   * get_period_review: a calendar week, month or year in one call — totals by
   * sport, comparisons with the previous period and the same period a year
   * earlier, fitness change, wellness averages, races, phases and calendar
   * annotations, plus (for a week) planned vs. completed per day, including
   * TrainerRoad planned workouts.
   */
  async getPeriodReview(params: { period: ReviewPeriod; date?: string }): Promise<PeriodReview> {
    const kind = params.period;
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const anchor = parseDateStringInTimezone(params.date ?? 'today', timezone, 'oldest');
    const { start, end } = periodRange(kind, anchor);
    const hasPast = start <= today;
    const completedEnd = end < today ? end : today;
    const elapsedDays = hasPast ? daysBetween(start, completedEnd) : 0;
    const inProgress = start <= today && end > today;

    // Comparison ranges cover the same number of days as the reviewed period
    // has had so far.
    const previous = previousPeriodRange(kind, start);
    const yearEarlier = yearEarlierRange(kind, start);
    const comparisonRange = (range: { start: string; end: string }) =>
      inProgress ? firstDays(range, elapsedDays) : range;

    const warn = <T>(what: string, fallback: T) => (e: unknown): T => {
      logWarn('HistoricalTools', `Error fetching ${what} for period review`, e);
      return fallback;
    };

    const [
      totals,
      headline,
      previousHeadline,
      yearEarlierHeadline,
      load,
      intervalsAnnotations,
      trainerroadAnnotations,
      trainerroadPhaseStarts,
      trainingPhase,
      intervalsRaces,
      trainerroadRaces,
      planned,
      completed,
    ] = await Promise.all([
      hasPast
        ? this.getActivityTotals({ oldest: start, newest: completedEnd, group_by: kind === 'week' ? undefined : 'week' })
            .catch(warn('activity totals', null))
        : Promise.resolve(null),
      hasPast ? this.fetchHeadlineTotals(start, completedEnd) : Promise.resolve(null),
      hasPast ? this.fetchHeadlineTotals(comparisonRange(previous).start, comparisonRange(previous).end) : Promise.resolve(null),
      hasPast && yearEarlier
        ? this.fetchHeadlineTotals(comparisonRange(yearEarlier).start, comparisonRange(yearEarlier).end)
        : Promise.resolve(null),
      hasPast
        ? this.intervals.getTrainingLoadTrends(start, completedEnd).catch(warn('training load', null))
        : Promise.resolve(null),
      this.intervals.getAnnotations(start, end).catch(warn('Intervals.icu annotations', [] as Annotation[])),
      this.trainerroad
        ? this.trainerroad.getAnnotations(start, end, timezone).catch(warn('TrainerRoad annotations', [] as Annotation[]))
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getTrainingPhaseStarts(start, end).catch(warn('TrainerRoad phase starts', [] as Annotation[]))
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getCurrentTrainingPhase(completedEnd < start ? start : completedEnd)
            .catch(warn('training phase', null as TrainingPhase | null))
        : Promise.resolve(null as TrainingPhase | null),
      this.intervals.getRaces(start, end).catch(warn('Intervals.icu races', [] as Race[])),
      this.trainerroad
        ? this.trainerroad.getUpcomingRaces(timezone).catch(warn('TrainerRoad races', [] as Race[]))
        : Promise.resolve([] as Race[]),
      kind === 'week'
        ? fetchAndMergePlannedWorkouts(this.intervals, this.trainerroad, start, end, timezone)
        : Promise.resolve([]),
      kind === 'week' && hasPast
        ? this.intervals.getActivities(start, completedEnd, undefined, { skipExpensiveCalls: true })
            .catch(warn('activities', [] as NormalizedWorkout[]))
        : Promise.resolve([] as NormalizedWorkout[]),
    ]);

    const compare = (
      other: { range: { start: string; end: string }; stats: HeadlineTotals } | null
    ): PeriodTotalsComparison | undefined => {
      if (!other || !headline) return undefined;
      const cur = headline.stats;
      const prev = other.stats;
      const distanceDelta = cur.distanceKm - prev.distanceKm;
      return {
        start_date: other.range.start,
        end_date: other.range.end,
        activities: prev.activities,
        duration: formatLargeDuration(prev.durationSeconds),
        distance: formatDistance(prev.distanceKm, false),
        load: Math.round(prev.load),
        change: {
          activities: cur.activities - prev.activities,
          duration: formatSignedDuration(cur.durationSeconds - prev.durationSeconds),
          distance: `${distanceDelta < 0 ? '-' : '+'}${formatDistance(Math.abs(distanceDelta), false)}`,
          load: Math.round(cur.load - prev.load),
        },
      };
    };
    const previousPeriod = compare(previousHeadline);
    const sameLastYear = compare(yearEarlierHeadline);

    const loadData = load?.data ?? [];
    const first = loadData[0];
    const last = loadData[loadData.length - 1];

    const review: PeriodReview = {
      period: buildPeriod(start, end),
      kind,
      ...(inProgress ? { in_progress: true } : {}),
      ...(totals
        ? {
            totals: totals.totals,
            by_sport: totals.by_sport,
            ...(totals.wellness ? { wellness: totals.wellness } : {}),
            ...(totals.rows ? { weeks: totals.rows } : {}),
          }
        : {}),
      ...(previousPeriod || sameLastYear
        ? {
            compared_to: {
              ...(previousPeriod ? { previous_period: previousPeriod } : {}),
              ...(sameLastYear ? { same_period_last_year: sameLastYear } : {}),
            },
          }
        : {}),
      ...(first && last && load
        ? {
            fitness: {
              start_ctl: first.ctl,
              end_ctl: last.ctl,
              ctl_change: roundTo(last.ctl - first.ctl, 1) ?? 0,
              end_atl: last.atl,
              end_tsb: last.tsb,
              peak_ctl: load.summary.peak_ctl,
              peak_ctl_date: load.summary.peak_ctl_date,
            },
          }
        : {}),
      races: mergeRaces(intervalsRaces, trainerroadRaces).filter((race) => {
        const ymd = race.scheduled_for.slice(0, 10);
        return ymd >= start && ymd <= end;
      }),
      annotations: mergeAnnotations(intervalsAnnotations, [...trainerroadAnnotations, ...trainerroadPhaseStarts]),
      training_phase: trainingPhase,
    };
    if (kind === 'week') {
      review.days = pairPlannedWithCompleted(start, end, today, planned, completed);
    }
    return review;
  }

  /**
   * Activity count, time, distance and load for a range from Intervals.icu's
   * totals (which include Strava imports). Null if the call fails.
   */
  private async fetchHeadlineTotals(
    start: string,
    end: string
  ): Promise<{ range: { start: string; end: string }; stats: HeadlineTotals } | null> {
    try {
      const response = await this.intervals.getTotals({
        oldest: start,
        newest: end,
        groupBy: 'all',
        activityFields: TOTALS_ACTIVITY_FIELDS,
      });
      const row = response?.totals ?? null;
      const zero: ScalarActivityStats = { durationSeconds: 0, distanceKm: 0, climbingM: 0, load: 0, kcal: 0, workKj: 0, coastingSeconds: 0 };
      const stats = applyIntervalsTotals(zero, row);
      return {
        range: { start, end },
        stats: { ...stats, activities: row?.activities ?? 0 },
      };
    } catch (error) {
      logWarn('HistoricalTools', `Couldn't fetch Intervals.icu totals for ${start} to ${end}`, error);
      return null;
    }
  }

  /**
   * Get aggregated activity totals over a date range.
   *
   * Counts, time, distance, climbing, load, calories, work and coasting come
   * from Intervals.icu's own totals, which include activities imported from
   * Strava (the API withholds their detail, so summing the activity list
   * counts them as zero). Zone distributions and Sweet Spot time still come
   * from the activity list, so they leave those activities out; the response
   * says how many. Falls back to summing the activity list wherever the
   * totals can't be fetched or don't cover the same activities.
   */
  async getActivityTotals(params: GetActivityTotalsInput): Promise<ActivityTotalsResponse> {
    const timezone = await this.intervals.getAthleteTimezone();
    const { startDate, endDate } = parseDateRangeInTimezone(params.oldest, params.newest, timezone);

    // Fetch activities with skipExpensiveCalls to avoid per-activity API calls
    // but still get normalized zone data with proper names
    const activities = await this.intervals.getActivities(startDate, endDate, undefined, {
      skipExpensiveCalls: true,
    });

    // Filter by sports if specified
    const filteredActivities = params.sports
      ? activities.filter((a) => {
          if (!a.activity_type) return false;
          const sport = normalizeActivityTypeToSport(a.activity_type);
          return params.sports!.includes(sport as typeof params.sports extends (infer T)[] ? T : never);
        })
      : activities;

    // Calculate period stats
    const uniqueDates = new Set(
      filteredActivities.map((a) => a.start_time.split('T')[0])
    );
    const activeDays = uniqueDates.size;

    const sportGroups = this.groupActivitiesBySport(filteredActivities);
    const sportEntries = Array.from(sportGroups.entries());

    // Intervals.icu totals: one call for the whole range (only when every
    // sport is included) plus one per sport that maps to an Intervals.icu type.
    const [overallRow, ...sportRows] = await Promise.all([
      params.sports || filteredActivities.length === 0
        ? Promise.resolve(null)
        : this.fetchIntervalsTotalsRow(startDate, endDate, filteredActivities.length),
      ...sportEntries.map(([sport, sportActivities]) => {
        const activityType = sportToActivityType(sport);
        const type = activityType ? TOTALS_TYPE_BY_ACTIVITY_TYPE[activityType] : undefined;
        return type
          ? this.fetchIntervalsTotalsRow(startDate, endDate, sportActivities.length, type)
          : Promise.resolve(null);
      }),
    ]);

    const bySport: { [sport: string]: SportTotals } = {};
    const sportStats: ScalarActivityStats[] = [];
    sportEntries.forEach(([sport, sportActivities], i) => {
      const stats = this.accumulateActivityStats(sportActivities);
      const scalars = applyIntervalsTotals(stats, sportRows[i]);
      sportStats.push(scalars);
      bySport[sport] = this.buildSportTotals(sport, sportActivities, stats, scalars);
    });

    // Whole-range totals from Intervals.icu when available; otherwise the sum
    // of the per-sport totals (which already used Intervals.icu where they could).
    const overallScalars = overallRow
      ? applyIntervalsTotals(sumScalarStats(sportStats), overallRow)
      : sumScalarStats(sportStats);

    const sportTypes = params.sports
      ? params.sports.flatMap((sport) => {
          const activityType = sportToActivityType(sport);
          const type = activityType ? TOTALS_TYPE_BY_ACTIVITY_TYPE[activityType] : undefined;
          return type ? [type] : [];
        })
      : null;
    const breakdown = await this.fetchTotalsBreakdown(startDate, endDate, params.group_by, sportTypes);

    return {
      period: {
        ...buildPeriod(startDate, endDate),
        active_days: activeDays,
      },
      totals: this.buildOverallTotals(filteredActivities, overallScalars),
      by_sport: bySport,
      ...(breakdown.wellness ? { wellness: breakdown.wellness } : {}),
      ...(breakdown.rows ? { rows: breakdown.rows } : {}),
    };
  }

  /**
   * Wellness averages for the range and, with `groupBy`, one row per week,
   * month or year, from Intervals.icu's totals (which include Strava imports).
   * With a sports filter, row activity figures are summed over one call per
   * sport-settings group. Best-effort: logs and returns nothing on failure.
   */
  private async fetchTotalsBreakdown(
    startDate: string,
    endDate: string,
    groupBy: 'week' | 'month' | 'year' | undefined,
    sportTypes: string[] | null
  ): Promise<{ wellness?: WellnessAverages; rows?: ActivityTotalsRow[] }> {
    try {
      const [base, ...perType] = await Promise.all([
        this.intervals.getTotals({
          oldest: startDate,
          newest: endDate,
          groupBy: groupBy ?? 'all',
          activityFields: groupBy && !sportTypes ? TOTALS_ACTIVITY_FIELDS : [],
          wellnessFields: TOTALS_WELLNESS_FIELDS,
        }),
        ...(groupBy && sportTypes
          ? sportTypes.map((type) =>
              this.intervals.getTotals({
                oldest: startDate,
                newest: endDate,
                groupBy,
                activityFields: TOTALS_ACTIVITY_FIELDS,
                type,
              })
            )
          : []),
      ]);
      const wellness = formatWellnessAverages(base?.totals?.wellness);
      if (!groupBy) return { wellness };

      // Activity figures per row date: from the base call, or summed per sport.
      const activitySources = sportTypes ? perType : [base];
      const byDate = new Map<string, { activities: number; stats: ScalarActivityStats }>();
      for (const response of activitySources) {
        for (const row of response?.rows ?? []) {
          if (!row.date) continue;
          const zero: ScalarActivityStats = { durationSeconds: 0, distanceKm: 0, climbingM: 0, load: 0, kcal: 0, workKj: 0, coastingSeconds: 0 };
          const entry = byDate.get(row.date) ?? { activities: 0, stats: zero };
          entry.activities += row.activities ?? 0;
          entry.stats = sumScalarStats([entry.stats, applyIntervalsTotals(zero, row)]);
          byDate.set(row.date, entry);
        }
      }
      const wellnessByDate = new Map((base?.rows ?? []).filter((r) => r.date).map((r) => [r.date!, r.wellness]));
      const dates = Array.from(new Set([...byDate.keys(), ...wellnessByDate.keys()])).sort();
      const rows: ActivityTotalsRow[] = dates.map((date) => {
        const entry = byDate.get(date);
        const stats = entry?.stats;
        const rowWellness = formatWellnessAverages(wellnessByDate.get(date));
        return {
          start_date: date,
          activities: entry?.activities ?? 0,
          duration: formatLargeDuration(stats?.durationSeconds ?? 0),
          distance: formatDistance(stats?.distanceKm ?? 0, false),
          ...(stats && stats.climbingM > 0 ? { climbing: formatLength(stats.climbingM) } : {}),
          load: Math.round(stats?.load ?? 0),
          ...(rowWellness ? { wellness: rowWellness } : {}),
        };
      });
      return { wellness, rows };
    } catch (error) {
      logWarn('HistoricalTools', "Couldn't fetch Intervals.icu totals breakdown", error);
      return {};
    }
  }

  /**
   * Fetch Intervals.icu's totals for the range (optionally one sport-settings
   * group). Returns null, so the caller sums the activity list instead, when
   * the call fails or its activity count differs from the list's: a mismatch
   * means the sport-settings group and Domestique's sport don't cover the
   * same activities.
   */
  private async fetchIntervalsTotalsRow(
    startDate: string,
    endDate: string,
    expectedActivities: number,
    type?: string
  ): Promise<IntervalsTotalsRow | null> {
    const label = type ? `${type} totals` : 'totals';
    try {
      const response = await this.intervals.getTotals({
        oldest: startDate,
        newest: endDate,
        groupBy: 'all',
        activityFields: TOTALS_ACTIVITY_FIELDS,
        type,
      });
      const row = response?.totals;
      if (!row) return null;
      if (row.activities !== expectedActivities) {
        logWarn(
          'HistoricalTools',
          `Intervals.icu ${label} cover ${row.activities ?? 0} activities, the activity list has ${expectedActivities}; summing the list instead`
        );
        return null;
      }
      return row;
    } catch (error) {
      logWarn('HistoricalTools', `Couldn't fetch Intervals.icu ${label}; summing the activity list instead`, error);
      return null;
    }
  }

  /** Group activities by lowercase sport; activities without a type go to 'other'. */
  private groupActivitiesBySport(activities: NormalizedWorkout[]): Map<string, NormalizedWorkout[]> {
    const groups: Map<string, NormalizedWorkout[]> = new Map();
    for (const activity of activities) {
      const sport = activity.activity_type
        ? normalizeActivityTypeToSport(activity.activity_type)
        : 'other';
      if (!groups.has(sport)) groups.set(sport, []);
      groups.get(sport)!.push(activity);
    }
    return groups;
  }

  /**
   * Accumulate stats from a list of activities into raw totals.
   */
  private accumulateActivityStats(activities: NormalizedWorkout[]): ScalarActivityStats & {
    hrZoneSeconds: Map<string, ZoneAccumulator>;
    powerZoneSeconds: Map<string, ZoneAccumulator>;
    paceZoneSeconds: Map<string, ZoneAccumulator>;
    sweetSpotSeconds: number;
  } {
    let durationSeconds = 0;
    let distanceKm = 0;
    let climbingM = 0;
    let load = 0;
    let kcal = 0;
    let workKj = 0;
    let coastingSeconds = 0;
    const hrZoneSeconds: Map<string, ZoneAccumulator> = new Map();
    const powerZoneSeconds: Map<string, ZoneAccumulator> = new Map();
    const paceZoneSeconds: Map<string, ZoneAccumulator> = new Map();
    let sweetSpotSeconds = 0;

    for (const activity of activities) {
      if (activity.duration) {
        durationSeconds += parseDurationToSeconds(activity.duration);
      }

      if (activity.distance) {
        // Activities arrive with units already applied per athlete preference
        // (km/mi for non-swim, m/yd for swim). Normalize back to km for the
        // running totals, then re-format on the output side.
        const distMatch = activity.distance.match(/^([\d.]+)\s*(km|mi|m|yd)$/);
        if (distMatch) {
          const value = parseFloat(distMatch[1]);
          switch (distMatch[2]) {
            case 'km': distanceKm += value; break;
            case 'mi': distanceKm += value * 1.609344; break;
            case 'm': distanceKm += value / 1000; break;
            case 'yd': distanceKm += value * 0.0009144; break;
          }
        }
      }

      if (activity.elevation_gain) {
        // Elevation may arrive in meters (metric) or feet (imperial).
        const elevMatch = activity.elevation_gain.match(/^([\d.]+)\s*(m|ft)$/);
        if (elevMatch) {
          const value = parseFloat(elevMatch[1]);
          climbingM += elevMatch[2] === 'ft' ? value / 3.2808399 : value;
        }
      }

      if (activity.tss) {
        load += activity.tss;
      }

      if (activity.calories) {
        // Formatted as e.g. "650 kcal"; parse the number back for summing,
        // like the duration/work fields below.
        const value = parseFloat(activity.calories);
        if (Number.isFinite(value)) kcal += value;
      }

      if (activity.work) {
        workKj += parseFloat(activity.work);
      }

      if (activity.coasting_time) {
        coastingSeconds += parseDurationToSeconds(activity.coasting_time);
      }

      if (activity.hr_zones) {
        addZoneTimes(hrZoneSeconds, activity.hr_zones);
      }

      if (activity.power_zones) {
        addZoneTimes(powerZoneSeconds, activity.power_zones);
      }

      if (activity.pace_zones) {
        addZoneTimes(paceZoneSeconds, activity.pace_zones);
      }

      if (activity.sweet_spot_time) {
        sweetSpotSeconds += parseDurationToSeconds(activity.sweet_spot_time);
      }
    }

    return { durationSeconds, distanceKm, climbingM, load, kcal, workKj, coastingSeconds, hrZoneSeconds, powerZoneSeconds, paceZoneSeconds, sweetSpotSeconds };
  }

  /** Build the top-level totals. Zone breakdowns live per sport. */
  private buildOverallTotals(
    activities: NormalizedWorkout[],
    stats: ScalarActivityStats
  ): ActivityTotalsResponse['totals'] {
    const result: ActivityTotalsResponse['totals'] = {
      activities: activities.length,
      duration: formatLargeDuration(stats.durationSeconds),
      distance: formatDistance(stats.distanceKm, false),
      load: Math.round(stats.load),
      calories: formatCalories(stats.kcal),
      coasting: formatLargeDuration(stats.coastingSeconds),
    };

    if (stats.climbingM > 0) {
      result.climbing = formatLength(stats.climbingM);
    }
    if (stats.workKj > 0) {
      result.work = formatEnergyKJ(stats.workKj);
    }
    const withoutZones = countUnavailable(activities);
    if (withoutZones > 0) {
      result.activities_without_zones = withoutZones;
    }

    return result;
  }

  /** Build one sport's totals: scalar sums plus zone distributions. */
  private buildSportTotals(
    sport: string,
    activities: NormalizedWorkout[],
    zoneStats: ReturnType<HistoricalTools['accumulateActivityStats']>,
    stats: ScalarActivityStats
  ): SportTotals {
    // Swim totals are aggregated across varied pools (and possibly open
    // water), so pool-intrinsic units don't apply — fall back to the
    // athlete's measurement preference.
    const isSwim = sport === 'swimming';

    const hrZones = this.calculateZonePercentages(zoneStats.hrZoneSeconds);
    const powerZones = this.calculateZonePercentages(zoneStats.powerZoneSeconds);
    const paceZones = this.calculateZonePercentages(zoneStats.paceZoneSeconds);

    const sportTotals: SportTotals = {
      activities: activities.length,
      duration: formatLargeDuration(stats.durationSeconds),
      distance: formatDistance(stats.distanceKm, isSwim),
      load: Math.round(stats.load),
      calories: formatCalories(stats.kcal),
      zones: {},
    };

    if (stats.climbingM > 0) {
      sportTotals.climbing = formatLength(stats.climbingM);
    }
    if (stats.workKj > 0) {
      sportTotals.work = formatEnergyKJ(stats.workKj);
    }

    // Add coasting only for cycling
    if (sport === 'cycling' && stats.coastingSeconds > 0) {
      sportTotals.coasting = formatLargeDuration(stats.coastingSeconds);
    }
    if (zoneStats.sweetSpotSeconds > 0) {
      sportTotals.sweet_spot_time = formatLargeDuration(zoneStats.sweetSpotSeconds);
    }

    if (hrZones.length > 0) {
      sportTotals.zones.heart_rate = hrZones;
    }
    if (powerZones.length > 0) {
      sportTotals.zones.power = powerZones;
    }
    if (paceZones.length > 0) {
      sportTotals.zones.pace = paceZones;
    }
    const withoutZones = countUnavailable(activities);
    if (withoutZones > 0) {
      sportTotals.activities_without_zones = withoutZones;
    }

    return sportTotals;
  }

  /**
   * Calculate zone percentages from accumulated zone times, ordered by each
   * zone's position in the athlete's zone list (lowest intensity first).
   */
  private calculateZonePercentages(zoneSeconds: Map<string, ZoneAccumulator>): ZoneTotalEntry[] {
    const entries = Array.from(zoneSeconds.entries());
    const totalSeconds = entries.reduce((sum, [, z]) => sum + z.seconds, 0);

    return entries
      .sort(([, a], [, b]) => a.order - b.order)
      .map(([name, z]) => ({
        name,
        time: formatLargeDuration(z.seconds),
        percentage: formatPercent(totalSeconds > 0 ? (z.seconds / totalSeconds) * 100 : 0, 1),
      }));
  }

}
