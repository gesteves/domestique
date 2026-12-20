import { ToolInputError } from '../errors/index.js';
import { logWarn } from '../utils/logger.js';
import { baselineRange, fetchWellnessStats } from '../utils/wellness-stats.js';
import { IntervalsClient } from '../clients/intervals.js';
import type { GarminClient } from '../clients/garmin.js';
import { WhoopClient } from '../clients/whoop.js';
import { TrainerRoadClient } from '../clients/trainerroad.js';
import { GoogleWeatherClient } from '../clients/google-weather.js';
import { GoogleAirQualityClient } from '../clients/google-air-quality.js';
import { GooglePollenClient } from '../clients/google-pollen.js';
import { GoogleElevationClient } from '../clients/google-elevation.js';
import { GoogleGeocodingClient } from '../clients/google-geocoding.js';
import { GoogleTimezoneClient } from '../clients/google-timezone.js';
import { fromZonedTime } from 'date-fns-tz';
import { parseDateRangeInTimezone, getTodayInTimezone, parseDateStringInTimezone, addDaysToYMD, buildPeriod, type Period } from '../utils/tz.js';
import { getCurrentTimeInTimezone } from '../utils/date-formatting.js';
import { DOMESTIQUE_TAG, enrichCompletedWorkouts, fetchAndMergePlannedWorkouts, withZoneTimesOnly } from '../utils/workout-utils.js';
import { mergeAnnotations } from '../utils/annotation-utils.js';
import { mergeRaces } from '../utils/race-utils.js';
import { strideAnnotationsOrEmpty, strideRacesOrEmpty } from '../utils/stride-reads.js';
import type { StrideClient } from '../clients/stride.js';
import { assembleLocationForecast, assembleFutureLocationForecast, compactLocationForecast, dailyForecastSummary } from '../utils/weather.js';
import type {
  StrainData,
  AthleteProfile,
  DailySummary,
  SportSettingsResponse,
  TodaysCompletedWorkoutsResponse,
  TodaysPlannedWorkoutsResponse,
  PlannedWorkout,
  TodaysActivitiesResponse,
  ForecastResponse,
  LocationForecast,
  Race,
  Annotation,
  TrainingPhase,
  CompactLocationForecast,
  DataStatus,
  TodaysOverview,
  TodaysWorkouts,
  PlanDayWeather,
} from '../types/index.js';
import type { GetStrainHistoryInput, GetTodaysActivitiesInput } from './types.js';

/**
 * Number of calendar days the Google Weather daily forecast covers, counting
 * today (today through today+9). Valid day offsets are 0..MAX_FORECAST_DAYS-1.
 */
const MAX_FORECAST_DAYS = 10;
/** Last valid day offset from today. */
const MAX_FORECAST_OFFSET = MAX_FORECAST_DAYS - 1;
/** Maximum days the Pollen API forecast covers. */
const MAX_POLLEN_FORECAST_DAYS = 5;
/** Maximum hours the Air Quality hourly forecast covers. */
const MAX_AIR_QUALITY_FORECAST_HOURS = 96;
/** Maximum hours the Weather hourly forecast covers (also the API's pageSize cap). */
const MAX_WEATHER_HOURLY_FORECAST_HOURS = 240;

/** Days between two YYYY-MM-DD strings (UTC arithmetic; result independent of runtime tz). */
function daysBetweenYMD(start: string, end: string): number {
  const [ys, ms, ds] = start.split('-').map(Number);
  const [ye, me, de] = end.split('-').map(Number);
  return Math.round((Date.UTC(ye, me - 1, de) - Date.UTC(ys, ms - 1, ds)) / 86400000);
}

/**
 * Number of hourly forecast entries to request from "now" so that the response
 * covers the entire target local date in the given timezone. `targetDate` is
 * YYYY-MM-DD interpreted in `timezone`; we need hours from `now` up to (but
 * not including) the start of the next local day in `timezone`. Capped at the
 * Weather API's 240-hour limit.
 */
function hoursNeededToCoverDate(now: Date, targetDate: string, timezone: string): number {
  const endOfDayUtc = fromZonedTime(`${addDaysToYMD(targetDate, 1)}T00:00:00`, timezone);
  const ms = endOfDayUtc.getTime() - now.getTime();
  if (ms <= 0) return 1;
  const hours = Math.ceil(ms / 3_600_000);
  return Math.min(hours, MAX_WEATHER_HOURLY_FORECAST_HOURS);
}

export class CurrentTools {
  constructor(
    private intervals: IntervalsClient,
    private whoop: WhoopClient | null,
    private trainerroad: TrainerRoadClient | null,
    private googleWeather: GoogleWeatherClient | null = null,
    private googleAirQuality: GoogleAirQualityClient | null = null,
    private googlePollen: GooglePollenClient | null = null,
    private googleElevation: GoogleElevationClient | null = null,
    private googleGeocoding: GoogleGeocodingClient | null = null,
    private googleTimezone: GoogleTimezoneClient | null = null,
    private garmin: GarminClient | null = null,
    private stride: StrideClient | null = null
  ) {}

  /**
   * Resolve a base location list (label/lat/lng) into a list with each
   * location's IANA timezone attached. Falls back to `fallbackTimezone` when
   * the Time Zone client is missing or a per-location lookup fails — better
   * to surface a forecast in the wrong tz than to fail the whole request.
   */
  private async resolveLocationTimezones(
    locations: { label: string; latitude: number; longitude: number }[],
    fallbackTimezone: string
  ): Promise<{ label: string; latitude: number; longitude: number; timezone: string }[]> {
    const tzClient = this.googleTimezone;
    if (!tzClient) {
      return locations.map((loc) => ({ ...loc, timezone: fallbackTimezone }));
    }
    return Promise.all(
      locations.map(async (loc) => {
        try {
          const timezone = await tzClient.getTimezone(loc.latitude, loc.longitude);
          return { ...loc, timezone };
        } catch (e) {
          logWarn('CurrentTools', `Error resolving timezone for "${loc.label}"`, e);
          return { ...loc, timezone: fallbackTimezone };
        }
      })
    );
  }

  /**
   * Run an async fetch and swallow any error, returning `undefined` and logging.
   * Used to fan out the per-API forecast fetches so a single API failure (AQ
   * 4xx, weather alert outage, etc.) doesn't take down the whole forecast.
   */
  private async safeFetch<T>(
    label: string,
    what: string,
    fn: () => Promise<T>
  ): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      logWarn('CurrentTools', `Error fetching ${what} for "${label}"`, e);
      return undefined;
    }
  }

  /**
   * Build today's per-location weather forecast for every enabled Intervals.icu
   * weather location. Returns [] when Google Weather is not configured or there
   * are no enabled locations. Used by `getTodaysSummary`'s embedded forecast.
   */
  private async buildForecasts(
    fallbackTimezone: string,
    now: Date
  ): Promise<LocationForecast[]> {
    if (!this.googleWeather) return [];

    let enabled: Awaited<ReturnType<IntervalsClient['getEnabledWeatherLocations']>>;
    try {
      enabled = await this.intervals.getEnabledWeatherLocations();
    } catch (e) {
      logWarn('CurrentTools', 'Error fetching weather config from Intervals.icu', e);
      return [];
    }

    const withTz = await this.resolveLocationTimezones(
      enabled.map((loc) => ({
        label: loc.label,
        latitude: loc.latitude,
        longitude: loc.longitude,
      })),
      fallbackTimezone
    );

    const results = await Promise.all(
      withTz.map((loc) => this.buildOneTodayForecast(loc, now))
    );
    return results.filter((r): r is LocationForecast => r !== null);
  }

  /**
   * Fetch all data for a single location and assemble today's forecast for it,
   * using the location's local timezone for date filtering and per-location
   * datetime formatting. Per-API failures are isolated and logged.
   */
  private async buildOneTodayForecast(
    loc: { label: string; latitude: number; longitude: number; timezone: string },
    now: Date
  ): Promise<LocationForecast | null> {
    if (!this.googleWeather) return null;
    const gw = this.googleWeather;
    const aq = this.googleAirQuality;
    const pollen = this.googlePollen;
    const elev = this.googleElevation;
    // 24h covers the "rest of today" hourly window the weather forecast
    // surfaces; the AQ API computes the window from its own "now."
    const aqHours = 24;

    try {
      const [current, hourly, alerts, daily, currentAq, hourlyAq, pollenForecast, elevation] = await Promise.all([
        this.safeFetch(loc.label, 'current conditions', () => gw.getCurrentConditions(loc.latitude, loc.longitude)),
        this.safeFetch(loc.label, 'hourly forecast', () => gw.getHourlyForecast(loc.latitude, loc.longitude)),
        this.safeFetch(loc.label, 'weather alerts', () => gw.getWeatherAlerts(loc.latitude, loc.longitude)),
        this.safeFetch(loc.label, 'daily forecast', () => gw.getDailyForecast(loc.latitude, loc.longitude)),
        aq
          ? this.safeFetch(loc.label, 'current air quality', () => aq.getCurrentAirQuality(loc.latitude, loc.longitude))
          : Promise.resolve(undefined),
        aq
          ? this.safeFetch(loc.label, 'hourly air quality', () =>
              aq.getHourlyAirQualityForecast(loc.latitude, loc.longitude, aqHours)
            )
          : Promise.resolve(undefined),
        pollen
          ? this.safeFetch(loc.label, 'pollen forecast', () => pollen.getPollenForecast(loc.latitude, loc.longitude, 1))
          : Promise.resolve(undefined),
        elev
          ? this.safeFetch(loc.label, 'elevation', () => elev.getElevation(loc.latitude, loc.longitude))
          : Promise.resolve(undefined),
      ]);
      return assembleLocationForecast(
        loc.label,
        loc.latitude,
        loc.longitude,
        current,
        hourly,
        alerts,
        loc.timezone,
        now,
        currentAq,
        hourlyAq,
        pollenForecast,
        daily,
        elevation
      );
    } catch (e) {
      logWarn('CurrentTools', `Error fetching forecast for "${loc.label}"`, e);
      return null;
    }
  }

  /**
   * Fetch all data for a single location and assemble a future-date forecast
   * for it. The Pollen and Air Quality calls are gated on their respective
   * forecast windows. Per-API failures are isolated and logged.
   */
  private async buildOneFutureForecast(
    loc: { label: string; latitude: number; longitude: number; timezone: string },
    today: string,
    targetDate: string
  ): Promise<LocationForecast | null> {
    if (!this.googleWeather) return null;
    const dayOffset = daysBetweenYMD(today, targetDate);
    const fetchPollen = this.googlePollen && dayOffset >= 0 && dayOffset < MAX_POLLEN_FORECAST_DAYS;
    // The AQ hourly endpoint returns the next N hours from "now" (max 96).
    // To cover all hours of the target date, the date must be no further than
    // (96h / 24h) - 1 = 3 days out: at the latest "now" the 96h window still
    // reaches the end of today+3.
    const fetchAirQuality = this.googleAirQuality && dayOffset >= 0 && dayOffset <= 3;

    const gw = this.googleWeather;
    const aq = this.googleAirQuality;
    const pollen = this.googlePollen;
    const elev = this.googleElevation;

    // The Weather and Air Quality hourly endpoints both return entries from
    // "now" forward. Default Weather pageSize is 24 and AQ caps at 96h — both
    // would truncate or reject when the target date is well in the future.
    // Compute the smallest window that covers the target local day for each.
    const now = new Date();
    const hoursToCoverDate = hoursNeededToCoverDate(now, targetDate, loc.timezone);
    const aqHoursNeeded = Math.min(hoursToCoverDate, MAX_AIR_QUALITY_FORECAST_HOURS);

    try {
      const [hourly, daily, alerts, hourlyAq, pollenForecast, elevation] = await Promise.all([
        this.safeFetch(loc.label, 'hourly forecast', () =>
          gw.getHourlyForecast(loc.latitude, loc.longitude, hoursToCoverDate)
        ),
        this.safeFetch(loc.label, 'daily forecast', () => gw.getDailyForecast(loc.latitude, loc.longitude)),
        this.safeFetch(loc.label, 'weather alerts', () => gw.getWeatherAlerts(loc.latitude, loc.longitude)),
        fetchAirQuality && aq
          ? this.safeFetch(loc.label, 'hourly air quality', () =>
              aq.getHourlyAirQualityForecast(loc.latitude, loc.longitude, aqHoursNeeded)
            )
          : Promise.resolve(undefined),
        fetchPollen && pollen
          ? this.safeFetch(loc.label, 'pollen forecast', () =>
              pollen.getPollenForecast(loc.latitude, loc.longitude, dayOffset + 1)
            )
          : Promise.resolve(undefined),
        elev
          ? this.safeFetch(loc.label, 'elevation', () => elev.getElevation(loc.latitude, loc.longitude))
          : Promise.resolve(undefined),
      ]);
      return assembleFutureLocationForecast(
        loc.label,
        loc.latitude,
        loc.longitude,
        targetDate,
        hourly,
        daily,
        loc.timezone,
        hourlyAq,
        pollenForecast,
        elevation,
        alerts
      );
    } catch (e) {
      logWarn('CurrentTools', `Error fetching forecast for "${loc.label}"`, e);
      return null;
    }
  }

  /**
   * Get the weather forecast for a date and (optionally) a location. Defaults
   * to today and the user's configured weather locations.
   *
   * Each location is forecast in **its own** timezone — so "today" and
   * "tomorrow" mean the location's day, hourly entries are filtered to the
   * location's local date, and per-location datetime fields are formatted in
   * the location's tz. The top-level `current_time` stays in the athlete's
   * timezone.
   *
   * Date input accepts ISO YYYY-MM-DD or natural-language strings (e.g.,
   * "tomorrow", "in 3 days"). The resolved date must be within today through
   * today+9 in each location's tz. A location whose own calendar puts the
   * date outside that window is skipped (the rest are still returned); the
   * call fails only if every location is out of range.
   */
  async getWeatherForecast(args: { date?: string; location?: string } = {}): Promise<ForecastResponse> {
    const athleteTimezone = await this.intervals.getAthleteTimezone();
    const currentDateTime = getCurrentTimeInTimezone(athleteTimezone);

    if (!this.googleWeather) {
      return { current_time: currentDateTime, forecasts: [] };
    }

    // Upfront sanity check on `args.date` using the athlete's tz, so a clearly
    // out-of-range date fails fast before we incur location/geocoding/timezone
    // calls. Per-location validation runs again later in each location's tz.
    if (args.date) {
      const todayInAthleteTz = getTodayInTimezone(athleteTimezone);
      const targetInAthleteTz = parseDateStringInTimezone(args.date, athleteTimezone, 'date');
      const offset = daysBetweenYMD(todayInAthleteTz, targetInAthleteTz);
      if (offset < 0 || offset > MAX_FORECAST_OFFSET) {
        const maxDate = addDaysToYMD(todayInAthleteTz, MAX_FORECAST_OFFSET);
        throw new ToolInputError(
          `Forecast date ${targetInAthleteTz} is outside the supported window (${todayInAthleteTz} through ${maxDate}). The forecast covers today through ${MAX_FORECAST_OFFSET} days from today.`
        );
      }
    }

    let baseLocations: { label: string; latitude: number; longitude: number }[];
    if (args.location) {
      if (!this.googleGeocoding) {
        throw new ToolInputError(
          "Free-text location lookup is not available. Omit the `location` argument to use the user's configured weather locations."
        );
      }
      const resolved = await this.googleGeocoding.geocode(args.location);
      baseLocations = [
        {
          label: resolved.formattedAddress,
          latitude: resolved.latitude,
          longitude: resolved.longitude,
        },
      ];
    } else {
      try {
        const enabled = await this.intervals.getEnabledWeatherLocations();
        baseLocations = enabled.map((loc) => ({
          label: loc.label,
          latitude: loc.latitude,
          longitude: loc.longitude,
        }));
      } catch (e) {
        logWarn('CurrentTools', 'Error fetching weather config from Intervals.icu', e);
        return { current_time: currentDateTime, forecasts: [] };
      }
    }

    if (baseLocations.length === 0) {
      return { current_time: currentDateTime, forecasts: [] };
    }

    const locations = await this.resolveLocationTimezones(baseLocations, athleteTimezone);
    const now = new Date();

    // Per-location: parse `args.date` (or default "today") in the location's
    // own tz, validate against the location's [today, today+9] window, and
    // dispatch to the today or future builder. A location whose own calendar
    // puts the date out of range is skipped rather than failing every
    // location's forecast; we only throw if all of them are out of range.
    const outOfRange: Error[] = [];
    const results = await Promise.all(
      locations.map(async (loc) => {
        const todayInLoc = getTodayInTimezone(loc.timezone);
        const targetDate = args.date
          ? parseDateStringInTimezone(args.date, loc.timezone, 'date')
          : todayInLoc;
        const dayOffset = daysBetweenYMD(todayInLoc, targetDate);
        if (dayOffset < 0 || dayOffset > MAX_FORECAST_OFFSET) {
          const maxDate = addDaysToYMD(todayInLoc, MAX_FORECAST_OFFSET);
          const error = new Error(
            `Forecast date ${targetDate} is outside the supported window (${todayInLoc} through ${maxDate}) for "${loc.label}". The forecast covers today through ${MAX_FORECAST_OFFSET} days from today.`
          );
          logWarn('CurrentTools', `Skipping forecast for "${loc.label}"`, error);
          outOfRange.push(error);
          return null;
        }
        return dayOffset === 0
          ? this.buildOneTodayForecast(loc, now)
          : this.buildOneFutureForecast(loc, todayInLoc, targetDate);
      })
    );

    const forecasts = results.filter((r): r is LocationForecast => r !== null);
    if (forecasts.length === 0 && outOfRange.length === locations.length) {
      throw outOfRange[0];
    }
    return { current_time: currentDateTime, forecasts };
  }

  /**
   * Get today's completed workouts from Intervals.icu with matched Whoop data
   * and current date/time in user's timezone.
   *
   * Pass `skipExpensiveCalls: true` to get summary-shape workouts only —
   * useful when the caller doesn't want the per-activity API calls for
   * intervals, notes, weather, etc.
   */
  async getTodaysCompletedWorkouts(opts?: { skipExpensiveCalls?: boolean }): Promise<TodaysCompletedWorkoutsResponse> {
    // Use athlete's timezone to determine "today" and get current date/time
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const currentDateTime = getCurrentTimeInTimezone(timezone);

    // Fetch Intervals.icu activities
    const workouts = await this.intervals.getActivities(
      today,
      today,
      undefined,
      opts?.skipExpensiveCalls ? { skipExpensiveCalls: true } : undefined
    );

    // Enrich with matched Whoop strain and Garmin Training Effect
    const enrichedWorkouts = await enrichCompletedWorkouts(
      workouts,
      { whoop: this.whoop, garmin: this.garmin },
      today,
      today,
      { garminDetail: !opts?.skipExpensiveCalls }
    );

    return {
      current_time: currentDateTime,
      workouts: enrichedWorkouts,
    };
  }

  /**
   * Get strain history from Whoop for a date range
   */
  async getStrainHistory(params: GetStrainHistoryInput): Promise<{ period: Period; strain: StrainData[] }> {
    // Use athlete's timezone for date parsing
    const timezone = await this.intervals.getAthleteTimezone();
    const { startDate, endDate } = parseDateRangeInTimezone(params.oldest, params.newest, timezone);
    const period = buildPeriod(startDate, endDate);

    if (!this.whoop) {
      return { period, strain: [] };
    }

    const strain = await this.whoop.getStrainData(startDate, endDate);
    // Oldest → newest; dates are still YYYY-MM-DD at this point.
    return { period, strain: [...strain].sort((a, b) => a.date.localeCompare(b.date)) };
  }

  /**
   * Get today's planned workouts from both TrainerRoad and Intervals.icu
   * with current date/time in user's timezone.
   * Returns a single merged array, preferring TrainerRoad for duplicates (has more detail).
   */
  async getTodaysPlannedWorkouts(): Promise<TodaysPlannedWorkoutsResponse> {
    // Use athlete's timezone to determine "today" and get current date/time
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const currentDateTime = getCurrentTimeInTimezone(timezone);

    // Fetch, merge, and deduplicate from every source
    const { workouts, unavailable_sources } = await fetchAndMergePlannedWorkouts(
      this.intervals,
      this.trainerroad,
      today,
      today,
      timezone,
      this.stride
    );

    return {
      current_time: currentDateTime,
      workouts: await this.withStrideSteps(workouts),
      ...(unavailable_sources.length > 0 ? { unavailable_sources } : {}),
    };
  }

  /**
   * Add the prescribed steps to today's Stride sessions. Best effort: a
   * session whose workout can't be read is returned without them.
   */
  private async withStrideSteps(workouts: PlannedWorkout[]): Promise<PlannedWorkout[]> {
    const stride = this.stride;
    if (!stride) return workouts;
    return Promise.all(
      workouts.map(async (workout) => {
        if (workout.source !== 'stride') return workout;
        try {
          const steps = await stride.getPlannedSteps(workout.id);
          return steps ? { ...workout, steps } : workout;
        } catch (e) {
          logWarn('CurrentTools', `Error fetching the steps of Stride session ${workout.id}`, e);
          return workout;
        }
      })
    );
  }

  /**
   * Today's race (a single race, if any) merged across sources: Intervals.icu
   * provides single-discipline races with native A/B/C priority; TrainerRoad
   * provides triathlons. Each source is fetched independently and degrades to
   * no race on failure, and the synchronous merge is guarded too, so a single
   * upstream (or merge) error never rejects the calling tool. Shared by
   * getTodaysSummary and getTodaysActivities so both report the same race.
   */
  private async getTodaysRace(timezone: string, today: string): Promise<Race | null> {
    try {
      const [icuRaces, trRaces, strideRaces] = await Promise.all([
        this.intervals.getRaces(today, today).catch((e) => {
          logWarn('CurrentTools', 'Error fetching Intervals.icu races for today', e);
          return [] as Race[];
        }),
        this.trainerroad
          ? this.trainerroad.getUpcomingRaces(timezone).catch((e) => {
              logWarn('CurrentTools', 'Error fetching TrainerRoad races for today', e);
              return [] as Race[];
            })
          : Promise.resolve([] as Race[]),
        strideRacesOrEmpty(this.stride, today, today, timezone, 'CurrentTools'),
      ]);
      return (
        mergeRaces(icuRaces, trRaces, strideRaces).find((race) =>
          race.scheduled_for.startsWith(today)
        ) ?? null
      );
    } catch (e) {
      logWarn('CurrentTools', "Error resolving today's race", e);
      return null;
    }
  }

  /**
   * Shared core of both today tools: the overview (phase, races, annotations,
   * workout totals) and the planned/completed workout lists. `fullDetail`
   * controls whether completed workouts carry intervals/notes/weather (the
   * activities tool) or the lighter list shape (the summary). Fetch failures
   * are recorded in `status` instead of being silently dropped.
   */
  private async buildTodaysActivities(
    timezone: string,
    today: string,
    opts: { fullDetail: boolean; type?: 'workouts' | 'races'; status: DataStatus }
  ): Promise<{ overview: TodaysOverview; workouts: TodaysWorkouts }> {
    const { fullDetail, type, status } = opts;
    const failed = (key: string, what: string) => (e: unknown) => {
      logWarn('CurrentTools', `Error fetching ${what} for today`, e);
      status[key] = 'fetch_failed';
      return null;
    };

    const [completedResponse, plannedResponse, intervalsAnnotations, trainerroadAnnotations, trainerroadPhaseStarts, trainingPhase, todaysRace, strideAnnotations] = await Promise.all([
      this.getTodaysCompletedWorkouts(fullDetail ? undefined : { skipExpensiveCalls: true })
        .catch(failed('completed_workouts', 'completed workouts')),
      this.getTodaysPlannedWorkouts().catch(failed('planned_workouts', 'planned workouts')),
      this.intervals.getAnnotations(today, today).catch((e) => {
        logWarn('CurrentTools', 'Error fetching Intervals.icu annotations for today', e);
        return [] as Annotation[];
      }),
      this.trainerroad
        ? this.trainerroad.getAnnotations(today, today, timezone).catch((e) => {
            logWarn('CurrentTools', 'Error fetching TrainerRoad annotations for today', e);
            return [] as Annotation[];
          })
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getTrainingPhaseStarts(today, today).catch((e) => {
            logWarn('CurrentTools', 'Error fetching TrainerRoad phase starts for today', e);
            return [] as Annotation[];
          })
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getCurrentTrainingPhase(today).catch((e) => {
            logWarn('CurrentTools', 'Error fetching current training phase for today', e);
            return null as TrainingPhase | null;
          })
        : Promise.resolve(null as TrainingPhase | null),
      this.getTodaysRace(timezone, today),
      strideAnnotationsOrEmpty(this.stride, today, today, 'CurrentTools'),
    ]);

    const annotations = mergeAnnotations(intervalsAnnotations, [
      ...trainerroadAnnotations,
      ...trainerroadPhaseStarts,
      ...strideAnnotations,
    ]);

    const completedAll = completedResponse?.workouts ?? [];
    const completed = type === 'races'
      ? []
      : fullDetail ? completedAll : completedAll.map(withZoneTimesOnly);
    const planned = type === 'races' ? [] : plannedResponse?.workouts ?? [];
    if (plannedResponse?.unavailable_sources?.length) status.planned_workouts = 'fetch_failed';
    const races: Race[] = type === 'workouts' ? [] : (todaysRace ? [todaysRace] : []);

    const tssCompleted = completed.reduce((sum, w) => sum + (w.tss || 0), 0);
    const tssPlanned = planned.reduce((sum, w) => sum + (w.expected_tss || 0), 0);
    const plannedWithoutTss = planned.filter((w) => w.expected_tss == null).length;

    return {
      overview: {
        training_phase: trainingPhase,
        races,
        annotations,
        workouts: {
          planned: planned.length,
          completed: completed.length,
          tss_planned: Math.round(tssPlanned),
          tss_completed: Math.round(tssCompleted),
          planned_without_tss: plannedWithoutTss > 0 ? plannedWithoutTss : undefined,
        },
      },
      workouts: { planned, completed },
    };
  }

  /**
   * Get today's activities — overview (phase, races, annotations, totals) and
   * planned/completed workouts, with full per-activity detail on completed
   * workouts. Pass `type` to filter to a single event type ('workouts' or 'races').
   */
  async getTodaysActivities(params: GetTodaysActivitiesInput = {}): Promise<TodaysActivitiesResponse> {
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const status: DataStatus = {};

    const { overview, workouts } = await this.buildTodaysActivities(timezone, today, {
      fullDetail: true,
      type: params.type,
      status,
    });

    return {
      current_time: getCurrentTimeInTimezone(timezone),
      overview,
      workouts,
      data_status: Object.keys(status).length > 0 ? status : undefined,
    };
  }

  /**
   * Get athlete profile including unit preferences, age, location, and (when
   * Whoop is connected) Whoop's body measurements. Sport-specific settings
   * are retrieved via getSportSettings().
   */
  async getAthleteProfile(): Promise<AthleteProfile> {
    const optional = <T>(what: string, fetchIt: () => Promise<T>): Promise<T | null> =>
      Promise.resolve()
        .then(fetchIt)
        .catch((e) => {
          logWarn('CurrentTools', `Error fetching ${what} for athlete profile`, e);
          return null;
        });
    const whoop = this.whoop;
    const garmin = this.garmin;
    const [profile, whoopBody, seasons, gear, wellnessFields, garminVO2max] = await Promise.all([
      this.intervals.getAthleteProfile(),
      whoop ? optional('Whoop body measurements', () => whoop.getBodyMeasurements()) : Promise.resolve(null),
      optional('seasons', () => this.intervals.getSeasons()),
      optional('gear', () => this.intervals.getGear()),
      optional('custom wellness fields', () => this.intervals.getWellnessCustomFields()),
      garmin
        ? optional('Garmin VO2max', async () =>
            garmin.getLatestVO2max(getTodayInTimezone(await this.intervals.getAthleteTimezone()))
          )
        : Promise.resolve(null),
    ]);
    return {
      ...profile,
      ...(whoopBody ? { whoop_body_measurements: whoopBody } : {}),
      ...(garminVO2max && Object.keys(garminVO2max).length > 0 ? { garmin_vo2max: garminVO2max } : {}),
      ...(seasons?.length ? { seasons } : {}),
      ...(gear?.length ? { gear } : {}),
      ...(wellnessFields?.length
        ? { custom_wellness_fields: wellnessFields.map((f) => ({ name: f.name, ...(f.units ? { units: f.units } : {}) })) }
        : {}),
    };
  }

  /**
   * Get sport-specific settings (FTP, zones, etc.) for one or more sports.
   * Returns an object keyed by sport name. Each requested sport is present
   * (null when the athlete has no settings for that sport); unrequested
   * sports are absent. Omit `sports` to fetch all three.
   */
  async getSportSettings(
    sports?: ('cycling' | 'running' | 'swimming')[]
  ): Promise<Partial<Record<'cycling' | 'running' | 'swimming', { types: string[]; settings: unknown } | null>>> {
    const requested = sports ?? ['cycling', 'running', 'swimming'];
    const results = await Promise.all(
      requested.map((sport) => this.intervals.getSportSettingsForSport(sport))
    );
    const out: Partial<Record<'cycling' | 'running' | 'swimming', { types: string[]; settings: unknown } | null>> = {};
    requested.forEach((sport, i) => {
      const r = results[i];
      out[sport] = r ? { types: r.types, settings: r.settings } : null;
    });
    return out;
  }

  /**
   * Get a complete summary of today, grouped by question: overview (what's on
   * today), readiness (recovery, sleep, wellness), load (CTL/ATL/TSB and Whoop
   * strain), the workouts, and a compact weather forecast. Completed workouts
   * use the list shape; get_todays_activities / get_workout_details carry the
   * full per-activity detail.
   */
  async getTodaysSummary(): Promise<DailySummary> {
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const status: DataStatus = {};

    /**
     * Resolve a nullable section, recording why it's missing: not configured,
     * fetch failed, or the source had nothing for today.
     */
    const track = async <T>(key: string, configured: boolean, fetch: () => Promise<T | null>): Promise<T | null> => {
      if (!configured) {
        status[key] = 'not_configured';
        return null;
      }
      try {
        const value = await fetch();
        if (value == null) status[key] = 'no_data';
        return value;
      } catch (e) {
        logWarn('CurrentTools', `Error fetching ${key} for daily summary`, e);
        status[key] = 'fetch_failed';
        return null;
      }
    };

    // One Whoop call yields both recovery and last night's sleep; report each
    // half's status separately.
    const whoopToday = (async () => {
      if (!this.whoop) {
        status.whoop_recovery = status.whoop_sleep = 'not_configured';
        return null;
      }
      try {
        const { recovery, sleep } = await this.whoop.getTodayRecovery();
        if (recovery == null) status.whoop_recovery = 'no_data';
        if (sleep == null) status.whoop_sleep = 'no_data';
        return recovery == null && sleep == null ? null : { recovery, sleep };
      } catch (e) {
        logWarn('CurrentTools', 'Error fetching Whoop recovery for daily summary', e);
        status.whoop_recovery = status.whoop_sleep = 'fetch_failed';
        return null;
      }
    })();

    const whoop = this.whoop;
    const { oldest: baselineOldest, newest: baselineNewest } = baselineRange(today);
    const [activities, whoopReadiness, strain, fitness, wellness, baseline, forecasts] = await Promise.all([
      this.buildTodaysActivities(timezone, today, { fullDetail: false, status }),
      whoopToday,
      track('whoop_strain', whoop !== null, () => whoop!.getTodayStrain()),
      track('fitness', true, () => this.intervals.getTodayFitness()),
      track('wellness', true, () => this.intervals.getTodayWellness()),
      track('wellness_baseline', true, () => fetchWellnessStats(this.intervals, baselineOldest, baselineNewest)),
      this.buildTodaysWeather(timezone, status),
    ]);

    return {
      current_time: getCurrentTimeInTimezone(timezone),
      overview: activities.overview,
      readiness: {
        whoop: whoopReadiness,
        wellness,
        baseline,
      },
      load: {
        fitness,
        whoop_strain: strain,
      },
      workouts: activities.workouts,
      weather: forecasts,
      data_status: Object.keys(status).length > 0 ? status : undefined,
    };
  }

  /**
   * Daily forecast summaries for the given dates at the athlete's weather
   * locations, using one daily-forecast call per location. Dates outside the
   * forecast window (today through today+9) are skipped. Returns [] when
   * Google Weather isn't configured or nothing could be fetched.
   */
  async getPlanWeather(dates: string[]): Promise<PlanDayWeather[]> {
    if (!this.googleWeather || dates.length === 0) return [];
    const gw = this.googleWeather;
    const timezone = await this.intervals.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const lastForecastDay = addDaysToYMD(today, MAX_FORECAST_OFFSET);
    const inWindow = [...new Set(dates)].filter((d) => d >= today && d <= lastForecastDay).sort();
    if (inWindow.length === 0) return [];

    let enabled: Awaited<ReturnType<IntervalsClient['getEnabledWeatherLocations']>>;
    try {
      enabled = await this.intervals.getEnabledWeatherLocations();
    } catch (e) {
      logWarn('CurrentTools', 'Error fetching weather config from Intervals.icu', e);
      return [];
    }
    const locations = await this.resolveLocationTimezones(
      enabled.map((loc) => ({ label: loc.label, latitude: loc.latitude, longitude: loc.longitude })),
      timezone
    );
    const dailies = await Promise.all(
      locations.map((loc) =>
        this.safeFetch(loc.label, 'daily forecast', () => gw.getDailyForecast(loc.latitude, loc.longitude))
      )
    );

    return inWindow.flatMap((date) => {
      const perLocation = locations.flatMap((loc, i) => {
        const summary = dailyForecastSummary(dailies[i], date, loc.timezone);
        if (!summary) return [];
        const rest = { ...summary };
        delete rest.moon_events;
        return [{ location: loc.label, ...rest }];
      });
      return perLocation.length > 0 ? [{ date, locations: perLocation }] : [];
    });
  }

  /** Today's compact forecasts for the configured locations, recording why weather is missing. */
  private async buildTodaysWeather(timezone: string, status: DataStatus): Promise<CompactLocationForecast[]> {
    if (!this.googleWeather) {
      status.weather = 'not_configured';
      return [];
    }
    try {
      const forecasts = await this.buildForecasts(timezone, new Date());
      if (forecasts.length === 0) status.weather = 'no_data';
      return forecasts.map(compactLocationForecast);
    } catch (e) {
      logWarn('CurrentTools', 'Error building forecast for daily summary', e);
      status.weather = 'fetch_failed';
      return [];
    }
  }
}
