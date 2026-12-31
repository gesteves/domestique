import type {
  NormalizedWorkout,
  FitnessMetrics,
  PlannedWorkout,
  Annotation,
  AnnotationCategory,
  NoteAuthor,
  TrainingAvailability,
  IntervalsConfig,
  DailyTrainingLoad,
  TrainingLoadTrends,
  TrainingLoadSummary,
  CTLTrend,
  ACWRStatus,
  AthleteProfile,
  SportSettings,
  SportSettingsResponse,
  GearItem,
  WeeklyTarget,
  UnitPreferences,
  UnitSystem,
  WeightUnit,
  TemperatureUnit,
  WindUnit,
  PrecipitationUnit,
  HeightUnit,
  HRZone,
  PowerZone,
  PaceZone,
  ZoneTime,
  WorkoutInterval,
  IntervalGroup,
  ZwiftSegmentEffort,
  WorkoutIntervalsResponse,
  ActivityDetail,
  WorkoutNote,
  WorkoutNotesResponse,
  PowerCurvePoint,
  ActivityPowerCurve,
  PaceCurvePoint,
  ActivityPaceCurve,
  HRCurvePoint,
  ActivityHRCurve,
  WellnessData,
  DailyWellness,
  WellnessTrends,
  ActivityType,
  ActivityIntervalInput,
  WeatherLocation,
  Race,
  RacePriority,
  ActivityPowerHR,
} from '../types/index.js';
import { normalizeActivityType } from '../utils/activity-matcher.js';
import { mirroredTrainerRoadUid, normalizeActivityTypeToSport } from '../utils/workout-utils.js';
import {
  formatDuration,
  formatDistance,
  formatLargeDuration,
  formatDurationLabel,
  formatSpeed,
  formatPace,
  isSwimmingActivity,
  formatPower,
  formatHR,
  formatPercent,
  formatTemperature,
  formatWeight,
  formatStride,
  formatLength,
  formatEnergy,
  formatEnergyKJ,
  isStepLikeActivity,
  isErgActivity,
  roundTo,
  formatMass,
  formatHRV,
  formatVO2max,
  formatBP,
  withUnit,
  formatCalories,
  formatPoolLength,
  formatStrokeLength,
  formatRpe,
  formatCoachTick,
  formatFeel,
  formatSoreness,
  formatFatigue,
  formatMood,
  formatMotivation,
  formatInjury,
  formatSleepQuality,
  formatStress,
  formatHydration,
} from '../utils/format-units.js';
import { getTodayInTimezone, addDaysToYMD, buildPeriod } from '../utils/tz.js';
import { formatToISO8601WithTimezone, localStringToISO8601WithTimezone } from '../utils/date-formatting.js';
import {
  calculateHeatMetrics,
  parseHeatStrainStreams,
} from '../utils/heat-zones.js';
import {
  calculateTemperatureMetrics,
  parseTemperatureStreams,
} from '../utils/temperature-metrics.js';
import { calculateDynamicsMetrics, DYNAMICS_STREAM_TYPES, type DynamicsMetrics } from '../utils/dynamics-metrics.js';

/** The streams behind the per-interval heat, temperature and by-third values. */
const INTERVAL_STREAM_TYPES = ['heat_strain_index', 'temp', 'watts', 'heartrate', 'cadence', 'velocity_smooth'] as const;
/** Streams as the heat and temperature parsers read them. */
type StreamPoints = Parameters<typeof parseHeatStrainStreams>[0];
import { IntervalsApiError, ToolInputError, type ErrorContext } from '../errors/index.js';
import { normalizeAthleteId } from '../utils/athlete-id.js';
import { httpRequestJson, httpRequestVoid, type HttpRequestOptions } from './http.js';
import { logApiCall, logWarn } from '../utils/logger.js';
import { WHOOP_FIELD_CODES } from '../webhooks/whoop-fields.js';
import { memoize } from '../utils/memo.js';
import { nullNonFinite } from '../utils/non-finite.js';
import { resolveStreamWindow, type RawActivityStream } from '../utils/streams.js';
import { averageErgPower, withErgStats } from '../utils/erg-stats.js';
import { formatRecordedCadence } from '../utils/recorded-cadence.js';
import { formatAveragePace, intervalProgression } from '../utils/interval-progression.js';
import { zwiftSegmentEfforts } from '../utils/zwift-segments.js';
import { virtualApp } from '../utils/virtual-apps.js';
import { isZwift } from '../utils/zwift-worlds.js';
import { lastDayOfEvent } from '../utils/event-dates.js';
import { mondayOf } from '../utils/calendar-events.js';
import { subDays, format, parseISO } from 'date-fns';
import { fromZonedTime } from 'date-fns-tz';

const INTERVALS_API_BASE = 'https://intervals.icu/api/v1';

// Intervals.icu API uses uppercase category and training_availability values.
// Domestique normalizes both to sentence case in tool responses.
const ANNOTATION_API_CATEGORIES = ['SICK', 'INJURED', 'HOLIDAY', 'NOTE', 'SEASON_START'] as const;
type AnnotationApiCategory = (typeof ANNOTATION_API_CATEGORIES)[number];
const ANNOTATION_CATEGORY_MAP: Record<AnnotationApiCategory, AnnotationCategory> = {
  SICK: 'Sick',
  INJURED: 'Injured',
  HOLIDAY: 'Holiday',
  NOTE: 'Note',
  SEASON_START: 'SeasonStart',
};
const TRAINING_AVAILABILITY_MAP: Record<string, TrainingAvailability> = {
  NORMAL: 'Normal',
  LIMITED: 'Limited',
  UNAVAILABLE: 'Unavailable',
};
/**
 * How far before a range getAnnotations looks for annotations still running
 * into it: a long injury or illness note can start months before.
 */
const ANNOTATION_LOOKBACK_DAYS = 365;

// Race categories on Intervals.icu — first-class A/B/C priority is encoded in
// the `category` enum on the event itself.
const RACE_API_CATEGORIES = ['RACE_A', 'RACE_B', 'RACE_C'] as const;
type RaceApiCategory = (typeof RACE_API_CATEGORIES)[number];
const RACE_PRIORITY_MAP: Record<RaceApiCategory, RacePriority> = {
  RACE_A: 'A',
  RACE_B: 'B',
  RACE_C: 'C',
};

const WIND_UNIT_MAP: Record<'KMH' | 'MPS' | 'KNOTS' | 'MPH' | 'BFT', WindUnit> = {
  KMH: 'kmh',
  MPS: 'mps',
  KNOTS: 'knots',
  MPH: 'mph',
  BFT: 'bft',
};

const intervalsHttpErrorBuilders = {
  toHttpError: (status: number, context: ErrorContext, body: string | undefined) =>
    IntervalsApiError.fromHttpStatus(status, context, body),
  toNetworkError: (context: ErrorContext, err?: Error) =>
    IntervalsApiError.networkError(context, err),
};

/** Request JSON from Intervals.icu, with its non-finite numbers ("NaN") read as missing. */
async function intervalsRequestJson<T>(opts: HttpRequestOptions): Promise<T> {
  return nullNonFinite(await httpRequestJson<T>(opts));
}

// Athlete data from root /athlete/{id} endpoint
// Note: /profile endpoint has nested { athlete: { ... } } structure, but root endpoint is flat
interface IntervalsAthleteData {
  id: string;
  name?: string;
  city?: string;
  state?: string;
  country?: string;
  timezone?: string;
  sex?: string;
  // Unit preferences (only available at root endpoint, not /profile)
  measurement_preference?: 'meters' | 'feet'; // "meters" = metric, "feet" = imperial
  weight_pref_lb?: boolean; // true = use pounds for weight regardless of measurement_preference
  fahrenheit?: boolean; // true = use Fahrenheit regardless of measurement_preference
  wind_speed?: 'KMH' | 'MPS' | 'KNOTS' | 'MPH' | 'BFT'; // wind speed unit override
  rain?: 'MM' | 'INCHES'; // precipitation unit override
  height_units?: 'CM' | 'FEET'; // athlete physical-stature height unit override
  // Date of birth (only available at root endpoint, not /profile)
  icu_date_of_birth?: string; // ISO date (YYYY-MM-DD)
  // Per-provider wellness key configuration: which wellness fields each
  // connected platform is configured to feed into Intervals.icu. Each entry is
  // an API field name (e.g., "restingHR", "hrv", "sleepSecs"). Used to attach
  // a `sources` map to wellness records.
  icu_garmin_wellness_keys?: string[];
  whoop_wellness_keys?: string[];
  oura_wellness_keys?: string[];
}

// Profile endpoint returns nested structure (used for timezone caching)
interface IntervalsAthleteProfile {
  athlete: {
    id: string;
    timezone?: string;
  };
}

// Weather forecast configuration from /athlete/{id}/weather-config endpoint
export interface IntervalsWeatherForecastLocation {
  enabled: boolean;
  id: number;
  label: string;
  lat: number;
  lon: number;
  /** Free-form location string from Intervals.icu, e.g. "San Francisco,California,US" */
  location: string;
  provider?: string;
}

interface IntervalsWeatherConfig {
  forecasts?: IntervalsWeatherForecastLocation[];
}

// Sport settings from /sport-settings endpoint
/** Count, sum, mean and population standard deviation of one field over a group. */
export interface IntervalsTotalsStats {
  count?: number;
  total?: number;
  avg?: number;
  stddev?: number;
}

/** One group (or the whole range) from GET /athlete/{id}/totals. */
export interface IntervalsTotalsRow {
  date?: string;
  activities?: number;
  activity?: Record<string, IntervalsTotalsStats>;
  wellness?: Record<string, IntervalsTotalsStats>;
}

/** Response of GET /athlete/{id}/totals. */
export interface IntervalsTotals {
  unknownActivityFields?: string[];
  unknownWellnessFields?: string[];
  oldest?: string;
  newest?: string;
  groupBy?: 'day' | 'week' | 'month' | 'year' | 'all';
  rows?: IntervalsTotalsRow[];
  totals?: IntervalsTotalsRow;
}

/** A custom item (chart, custom field, etc.) from GET /athlete/{id}/custom-item. */
interface IntervalsCustomItem {
  id?: number;
  type?: string; // e.g. ACTIVITY_FIELD, INPUT_FIELD (wellness), INTERVAL_FIELD
  name?: string;
  description?: string;
  content?: { code?: unknown; units?: unknown; [key: string]: unknown };
}

/** A custom field definition, keyed by its code in API payloads. */
export interface CustomFieldDefinition {
  code: string;
  name: string;
  units?: string;
}

/**
 * Activity custom fields Domestique already emits under their own names
 * (FORM swim scores, the Zwift route and world), or works out itself (`CarbIntakeRate`, which goes stale
 * when carbs are added after the upload); left out of `custom_fields`.
 */
const MAPPED_ACTIVITY_CUSTOM_FIELDS = new Set([
  'FormScore',
  'FormHeadPitch',
  'FormPeakHeadRoll',
  'FormTimeToNeutral',
  'FormSetPacing',
  'FormIntervalPacing',
  'Location',
  'CarbIntakeRate',
]);

/** Text from a custom field. Athletes define these themselves, so it may hold another type. */
function customText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

/** Carbs eaten per hour, e.g. "75 g/h"; undefined when the intake or duration isn't recorded. */
function formatCarbIntakeRate(grams: number | null | undefined, seconds: number | null | undefined): string | undefined {
  if (grams == null || !seconds) return undefined;
  return `${Math.round(grams / (seconds / 3600))} g/h`;
}

/** Response of GET /activity/{id}/power-vs-hr (fields used here). */
interface IntervalsPowerVsHRPlot {
  bucketSize?: number;
  warmup?: number;
  cooldown?: number;
  elapsedTime?: number;
  hrLag?: number;
  powerHr?: number;
  powerHrFirst?: number;
  powerHrSecond?: number;
  decoupling?: number;
  powerHrZ2?: number;
  avgCadenceZ2?: number;
}

/** A curve from GET /athlete/{id}/{power,pace,hr}-curves (fields used here). */
interface IntervalsAthleteCurve {
  id?: string;
  start_date_local?: string;
  end_date_local?: string;
  /** Power and HR curves: the duration of each point, in seconds. */
  secs?: number[];
  /** Pace curves: the distance of each point, in meters. */
  distance?: number[];
  /** Watts, bpm, or (pace) seconds taken to cover the distance. */
  values?: number[];
  /** The activity each point's best came from. */
  activity_id?: string[];
  powerModels?: Array<{
    type?: string;
    criticalPower?: number;
    wPrime?: number;
    pMax?: number;
    ftp?: number;
  }>;
  paceModels?: Array<{
    type?: string;
    criticalSpeed?: number;
    dPrime?: number;
    r2?: number;
  }>;
}

/** The date range and fitted models of one athlete curve, and its points when asked for. */
export interface AthleteCurveInfo {
  start_date?: string;
  end_date?: string;
  power_models: NonNullable<IntervalsAthleteCurve['powerModels']>;
  pace_models: NonNullable<IntervalsAthleteCurve['paceModels']>;
  points?: AthleteCurvePoints;
}

/**
 * Every point of an athlete curve, aligned by index: `x` is the duration in
 * seconds (power, HR) or the distance in meters (pace); `y` the best watts,
 * bpm, or seconds taken to cover the distance.
 */
export interface AthleteCurvePoints {
  x: number[];
  y: number[];
  activity_ids: string[];
}

/** The thresholds of one Intervals.icu sport profile, as stored. */
export interface SportProfileThresholds {
  id: number;
  /** Activity types the profile covers, e.g. Ride, VirtualRide. */
  types: string[];
  ftp?: number;
  indoor_ftp?: number;
  lthr?: number;
  max_hr?: number;
  /** Threshold speed, in m/s. */
  threshold_pace?: number;
}

/** Sports whose settings the tools read and change. */
export type SettingsSport = 'cycling' | 'running' | 'swimming';

/** The Intervals.icu activity types that stand for each sport in its sport settings. */
const SETTINGS_SPORT_TYPES: Record<SettingsSport, string[]> = {
  cycling: ['Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide'],
  running: ['Run', 'VirtualRun', 'TrailRun'],
  swimming: ['Swim', 'OpenWaterSwim'],
};

interface IntervalsSportSettings {
  id: number;
  athlete_id: string;
  types: string[];
  ftp?: number;
  indoor_ftp?: number;
  sweet_spot_min?: number | null;
  sweet_spot_max?: number | null;
  lthr?: number;
  max_hr?: number;
  hr_zones?: number[];
  hr_zone_names?: string[];
  power_zones?: number[];
  power_zone_names?: string[];
  threshold_pace?: number;
  pace_units?: string;
  pace_zones?: number[];
  pace_zone_names?: string[];
  load_order?: string;
  warmup_time?: number;
  cooldown_time?: number;
  w_prime?: number;
  p_max?: number;
}

/** Gear item from GET /athlete/{id}/gear. */
interface IntervalsGear {
  id?: string;
  type?: string;
  name?: string;
  distance?: number; // meters
  time?: number; // seconds
  activities?: number;
  retired?: string | null;
  component?: boolean;
}

// Zone time entry from Intervals.icu
interface IntervalsZoneTime {
  id: string; // e.g., "Z1", "Z2", "SS"
  secs: number;
}

interface IntervalsActivity {
  /** The athlete the activity belongs to, e.g. `i12345`. */
  icu_athlete_id?: string;
  id: string;
  start_date_local: string;
  start_date: string; // UTC timestamp with Z suffix
  /** Where the activity took place, e.g. `Europe/Madrid`: the zone of start_date_local. */
  timezone?: string;
  type?: string;
  name?: string;
  description?: string;
  moving_time?: number;
  elapsed_time?: number;
  icu_recording_time?: number; // Total recording time in seconds
  distance?: number;
  icu_training_load?: number;
  icu_intensity?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  total_elevation_gain?: number;
  calories?: number;
  pace?: number;

  // Speed metrics
  average_speed?: number; // m/s
  max_speed?: number;

  // Coasting
  coasting_time?: number; // seconds

  // Training load & feel
  rpe?: number;
  icu_rpe?: number; // Intervals.icu RPE (may differ from rpe)
  feel?: number;
  coach_tick?: number | null; // Coach's rating: 1 (WTF?) to 5 (Amazing)

  // Activity context flags
  trainer?: boolean;
  commute?: boolean;
  race?: boolean;

  // Zone thresholds used for this activity
  icu_hr_zones?: number[]; // HR zone boundaries
  icu_power_zones?: number[]; // Power zone boundaries (% of FTP)
  pace_zones?: number[]; // Pace zone boundaries

  // Sweet spot boundaries (from single activity endpoint)
  icu_sweet_spot_min?: number;
  icu_sweet_spot_max?: number;

  // Threshold pace for this activity
  threshold_pace?: number; // Speed in m/s (needs conversion based on pace_units)
  // Not actually returned for activities (see normalizeActivity, which reads
  // pace_units from the matching sport settings instead). Kept optional.
  pace_units?: string; // "MINS_KM", "SECS_100M", etc.

  // Time in zones
  icu_zone_times?: IntervalsZoneTime[]; // Power zone times with zone IDs
  icu_hr_zone_times?: number[]; // Seconds per HR zone
  pace_zone_times?: number[]; // Seconds per pace zone

  // Advanced power metrics
  icu_joules_above_ftp?: number;
  icu_max_wbal_depletion?: number; // Largest W' balance drop, in joules
  polarization_index?: number;

  // Elevation lost (descent)
  total_elevation_loss?: number;

  // Equipment and labels
  gear?: { id?: string; name?: string; distance?: number; primary?: boolean };
  tags?: string[];

  // Gradient adjusted pace & stride
  gap?: number; // gradient adjusted speed (m/s)
  average_stride?: number; // meters per stride

  // Altitude
  average_altitude?: number;
  min_altitude?: number;
  max_altitude?: number;

  // Temperature
  average_temp?: number;
  min_temp?: number;
  max_temp?: number;

  // Session metrics
  session_rpe?: number;
  strain_score?: number; // Intervals.icu strain score (XSS-like)

  // Device info
  device_name?: string;
  power_meter?: string;

  // Classification
  workout_doc?: {
    class?: string;
  };

  // HR metrics
  hrrc?: number;
  trimp?: number;

  // Power efficiency (API returns both prefixed and non-prefixed depending on endpoint)
  variability_index?: number;
  icu_variability_index?: number;
  decoupling?: number;
  efficiency_factor?: number;
  icu_efficiency_factor?: number;

  // Fitness at activity time (API returns both prefixed and non-prefixed depending on endpoint)
  ctl?: number;
  atl?: number;
  icu_ctl?: number;
  icu_atl?: number;

  // Cadence
  average_cadence?: number;
  max_cadence?: number;

  // Thresholds for this activity
  icu_ftp?: number;
  icu_eftp?: number;
  icu_pm_ftp?: number; // activity-derived eFTP from power model
  lthr?: number; // Lactate threshold HR at time of activity
  athlete_max_hr?: number; // Max HR setting at time of activity

  // Power model estimates (from single activity endpoint)
  icu_pm_cp?: number; // Critical Power from power model
  icu_pm_w_prime?: number; // W' from power model
  icu_pm_p_max?: number; // Pmax from power model
  icu_pm_ftp_secs?: number; // Duration for modeled FTP
  icu_pm_ftp_watts?: number; // Modeled FTP watts

  // Rolling fitness estimates (from single activity endpoint)
  icu_rolling_cp?: number | null;
  icu_rolling_w_prime?: number;
  icu_rolling_p_max?: number;
  icu_rolling_ftp?: number;
  icu_rolling_ftp_delta?: number;

  // Energy (API returns both prefixed and non-prefixed depending on endpoint)
  joules?: number;
  icu_joules?: number;
  carbs_used?: number;
  carbs_ingested?: number;

  // Power metrics (API returns both prefixed and non-prefixed depending on endpoint)
  weighted_avg_watts?: number;
  icu_weighted_avg_watts?: number;
  average_watts?: number;
  icu_average_watts?: number;

  // Athlete metrics at time of activity
  icu_weight?: number; // Weight in kg
  icu_resting_hr?: number; // Resting HR

  // Source information
  source?: string; // e.g., "Zwift", "Garmin", etc.
  oauth_client_name?: string; // App that uploaded it, when source is OAUTH_CLIENT (e.g., "ROUVY")
  external_id?: string; // External ID from the source platform (e.g., Garmin, Zwift)
  strava_id?: string; // Strava activity ID if synced from Strava

  // API availability note (present when activity data is not available)
  _note?: string; // e.g., "STRAVA activities are not available via the API"

  // Stream types available for this activity
  stream_types?: string[]; // e.g., ["time", "watts", "heartrate", "temp", "heat_strain_index"]
  avg_lr_balance?: number | null; // right leg's share of power, as recorded in the FIT file

  // Interval summary (from single activity endpoint)
  interval_summary?: string[]; // e.g., ["2x 5m 133w", "3x 10m 202w"]

  // Load breakdown by metric (from single activity endpoint)
  power_load?: number;
  hr_load?: number;
  pace_load?: number | null;
  hr_load_type?: string; // e.g., "HRSS"
  pace_load_type?: string | null;

  // Z2 metrics (from single activity endpoint)
  icu_power_hr_z2?: number; // Power/HR ratio in Z2
  icu_power_hr_z2_mins?: number; // Minutes in Z2 for this calculation
  icu_cadence_z2?: number; // Average cadence in Z2

  // Compliance (from single activity endpoint)
  compliance?: number; // Workout compliance percentage (0-100)

  // Swim-specific (from single activity endpoint)
  pool_length?: number; // Pool length in meters (e.g., 22.86 for a 25yd pool)
  lengths?: number; // Number of pool lengths swum

  // FORM Goggles efficiency scores (swim-specific custom fields manually entered from the FORM app).
  // All are unitless 0-100 scores; higher is better. Custom-field names use PascalCase per Intervals.icu convention.
  FormScore?: number; // Overall efficiency: speed, distance per stroke, height, surface-only swimming
  FormHeadPitch?: number; // Head pitch — peaks near a 30-37° angle
  FormPeakHeadRoll?: number; // Side-to-side head rotation when breathing — lower angles score higher
  FormTimeToNeutral?: number; // Time spent returning head to neutral after inhaling, vs the swimmer's 5-swim average
  FormSetPacing?: number; // Pacing consistency within a set
  FormIntervalPacing?: number; // Pacing consistency within an interval

  // Where the activity took place, in the world or in Zwift (custom field)
  Location?: unknown; // e.g. "Boise, Idaho" or "Chili Pepper in Watopia"
}

interface IntervalsWellness {
  id: string; // Date in YYYY-MM-DD format (used as primary key)
  /** Intervals.icu's estimated FTP, W' and Pmax per sport on this day */
  sportInfo?: Array<{ type?: string; eftp?: number | null; wPrime?: number | null; pMax?: number | null }> | null;
  ctl: number;
  atl: number;
  rampRate?: number;
  ctlLoad?: number; // Weighted contribution to CTL from this day's training
  atlLoad?: number; // Weighted contribution to ATL from this day's training
  weight?: number; // Weight in kilograms

  // Heart rate and HRV
  restingHR?: number;
  hrv?: number; // rMSSD in milliseconds
  hrvSDNN?: number; // SDNN in milliseconds

  // Menstrual cycle
  menstrualPhase?: string;
  menstrualPhasePredicted?: string;

  // Nutrition
  kcalConsumed?: number;
  carbohydrates?: number; // grams
  protein?: number; // grams
  fatTotal?: number; // grams

  // Sleep
  sleepSecs?: number;
  sleepScore?: number;
  sleepQuality?: number; // 1=GREAT, 2=GOOD, 3=AVG, 4=POOR
  avgSleepingHR?: number;

  // Subjective metrics (1-4 scale)
  soreness?: number; // 1=LOW, 2=AVG, 3=HIGH, 4=EXTREME
  fatigue?: number; // 1=LOW, 2=AVG, 3=HIGH, 4=EXTREME
  stress?: number; // 1=LOW, 2=AVG, 3=HIGH, 4=EXTREME
  mood?: number; // 1=GREAT, 2=GOOD, 3=OK, 4=GRUMPY
  motivation?: number; // 1=EXTREME, 2=HIGH, 3=AVG, 4=LOW
  injury?: number; // 1=NONE, 2=NIGGLE, 3=POOR, 4=INJURED
  hydration?: number; // 1=GOOD, 2=OK, 3=POOR, 4=BAD

  // Vitals
  spO2?: number;
  systolic?: number;
  diastolic?: number;
  hydrationVolume?: number;
  respiration?: number;

  // Readiness and body composition
  readiness?: number;
  baevskySI?: number;
  bloodGlucose?: number;
  lactate?: number;
  bodyFat?: number;
  abdomen?: number;
  vo2max?: number;

  // Activity and notes
  steps?: number;
  comments?: string;

  // Custom metrics
  CoreHeatAdaptationScore?: number;
}

/**
 * Maps Intervals.icu wellness API field names (as they appear in
 * `IntervalsWellness` and in the `*_wellness_keys` configuration arrays on
 * the athlete root endpoint) to the snake_case output keys we emit in
 * `WellnessFields`. Used to label each wellness field with its configured
 * provider (garmin/whoop/oura) via `attachWellnessSources`.
 *
 * Identity entries are kept for clarity and to make the surface explicit when
 * adding new fields. Keys that already match (e.g., `weight`, `soreness`) need
 * no entry — the helper falls back to the API key as-is for those.
 */
const WELLNESS_API_TO_OUTPUT_KEY: Record<string, string> = {
  restingHR: 'resting_hr',
  hrvSDNN: 'hrv_sdnn',
  menstrualPhase: 'menstrual_phase',
  menstrualPhasePredicted: 'menstrual_phase_predicted',
  kcalConsumed: 'calories_consumed',
  carbohydrates: 'carbs',
  fatTotal: 'fat_total',
  sleepSecs: 'sleep_duration',
  sleepScore: 'sleep_score',
  sleepQuality: 'sleep_quality',
  avgSleepingHR: 'avg_sleeping_hr',
  spO2: 'spo2',
  hydrationVolume: 'hydration_volume',
  baevskySI: 'baevsky_si',
  bloodGlucose: 'blood_glucose',
  bodyFat: 'body_fat',
  // Diastolic isn't an emitted output field on its own — both sides combine
  // into `blood_pressure`. Map both API keys to the same output for sourcing.
  systolic: 'blood_pressure',
  diastolic: 'blood_pressure',
  CoreHeatAdaptationScore: 'heat_adaptation_score',
};

/**
 * Values of custom fields on a raw activity or wellness record, by display
 * name. Numbers are rounded and carry the field's units when it has them.
 */
function customFieldValues(
  raw: Record<string, unknown>,
  codes: string[],
  definitions: CustomFieldDefinition[]
): Array<{ name: string; value: string | number | boolean }> | undefined {
  const byCode = new Map(definitions.map((d) => [d.code, d]));
  const fields: Array<{ name: string; value: string | number | boolean }> = [];
  for (const code of codes) {
    const definition = byCode.get(code);
    const value = raw[code];
    if (!definition) continue;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      const rounded = roundTo(value, 2) ?? value;
      fields.push({ name: definition.name, value: definition.units ? `${rounded} ${definition.units}` : rounded });
    } else if (typeof value === 'string' || typeof value === 'boolean') {
      if (value === '') continue;
      fields.push({ name: definition.name, value });
    }
  }
  return fields.length > 0 ? fields : undefined;
}

interface IntervalsEvent {
  id: number;
  indoor?: boolean | null;
  uid?: string;
  /** The athlete ID of whoever created it, kept when someone else edits it. */
  created_by_id?: string | number | null;
  /** When anything about it last changed, in UTC. There is no creation time. */
  updated?: string | null;
  for_week?: boolean | null;
  load_target?: number | null;
  time_target?: number | null;
  distance_target?: number | null;
  start_date_local: string;
  end_date_local?: string;
  name: string;
  description?: string;
  type: string;
  category?: string;
  icu_training_load?: number;
  icu_intensity?: number;
  moving_time?: number;
  tags?: string[];
  external_id?: string;
  training_availability?: string;
  distance?: number;
  // Intervals.icu parses structured workout syntax out of `description` into
  // this field. `workout_doc.description` is the prose-only prefix.
  workout_doc?: IntervalsParsedWorkoutDoc | null;
}

/** A calendar note as written, with inclusive local dates (YYYY-MM-DD). */
export interface IntervalsNote {
  id: string;
  external_id?: string;
  name: string;
  description?: string;
  start_date: string;
  end_date: string;
  updated?: string;
}

/**
 * A planned workout's syntax as Intervals.icu parsed it: the prose prefix,
 * the steps (a repeat is a step with `reps` and its own `steps`), and the
 * planned duration (seconds) and distance (meters). See
 * `src/utils/workout-check.ts`.
 */
export interface IntervalsParsedWorkoutDoc {
  description?: string;
  steps?: IntervalsParsedWorkoutStep[];
  duration?: number;
  distance?: number;
}

export interface IntervalsParsedWorkoutStep {
  reps?: number;
  text?: string;
  steps?: IntervalsParsedWorkoutStep[];
  duration?: number;
  distance?: number;
  pace?: unknown;
  power?: unknown;
  hr?: unknown;
}

/** The parsed-workout fields Intervals.icu returns with a saved event. */
interface IntervalsEventPlan {
  moving_time?: number | null;
  distance?: number | null;
  icu_training_load?: number | null;
  workout_doc?: IntervalsParsedWorkoutDoc | null;
}

/**
 * Input for creating an event in Intervals.icu.
 */
export interface CreateEventInput {
  /** Event name */
  name: string;
  /** Description/notes - can include structured workout syntax */
  description?: string;
  /** Event type (e.g., "Run", "Ride"). Required for WORKOUT events; omit for annotations. */
  type?: string;
  /** Category */
  category: 'WORKOUT' | 'NOTE' | 'RACE' | 'OTHER' | 'SICK' | 'INJURED' | 'HOLIDAY' | 'SEASON_START' | 'TARGET' | 'RACE_A' | 'RACE_B' | 'RACE_C';
  /** Start date in YYYY-MM-DD or datetime format */
  start_date_local: string;
  /** End date in YYYY-MM-DD or datetime format (for multi-day annotations) */
  end_date_local?: string;
  /** Duration in seconds */
  moving_time?: number;
  /** Training load (TSS) */
  icu_training_load?: number;
  /** Tags for tracking */
  tags?: string[];
  /** External ID for linking to source (e.g., TrainerRoad UID) */
  external_id?: string;
  /** Training availability for sick/injured/holiday entries */
  training_availability?: 'NORMAL' | 'LIMITED' | 'UNAVAILABLE';
  /** Most training time available, in seconds, with limited availability */
  max_training_time?: number;
  /** Whether a note applies to the whole week */
  for_week?: boolean;
  /** Color on the calendar: a named Intervals.icu color or a hex color */
  color?: string;
  /** Weekly target load */
  load_target?: number;
  /** Weekly target time, in seconds */
  time_target?: number;
  /** Weekly target distance, in meters */
  distance_target?: number;
  /** Race distance, in meters */
  distance?: number;
  /** Planned carbohydrate intake, in grams per hour */
  carbs_per_hour?: number;
  /** Whether a planned workout is done indoors */
  indoor?: boolean;
}

/**
 * Response from event creation.
 */
export interface CreateEventResponse extends IntervalsEventPlan {
  id: number;
  uid: string;
  name: string;
  start_date_local: string;
  type: string;
  category: string;
  tags?: string[];
  external_id?: string;
  updated?: string;
}

/**
 * Input for updating an event in Intervals.icu.
 * All fields are optional - only provided fields will be updated.
 */
export interface UpdateEventInput {
  /** Event name */
  name?: string;
  /** Description/notes - can include structured workout syntax */
  description?: string;
  /** Event type (e.g., "Run", "Ride") */
  type?: string;
  /** Category */
  category?: 'WORKOUT' | 'NOTE' | 'RACE' | 'OTHER' | 'SICK' | 'INJURED' | 'HOLIDAY' | 'SEASON_START' | 'TARGET' | 'RACE_A' | 'RACE_B' | 'RACE_C';
  /** Start date in YYYY-MM-DD or datetime format */
  start_date_local?: string;
  /** End date in YYYY-MM-DD or datetime format (for multi-day annotations) */
  end_date_local?: string;
  /** Duration in seconds */
  moving_time?: number;
  /** Training load (TSS) */
  icu_training_load?: number;
  /** Tags for tracking */
  tags?: string[];
  /** External ID for linking to source (e.g., TrainerRoad UID) */
  external_id?: string;
}

/**
 * Response from event update.
 */
export interface UpdateEventResponse extends IntervalsEventPlan {
  id: number;
  uid: string;
  name: string;
  start_date_local: string;
  type: string;
  category: string;
  tags?: string[];
  external_id?: string;
  updated?: string;
}

// Raw interval from Intervals.icu API
interface IntervalsRawInterval {
    id: number;
  type: 'WORK' | 'RECOVERY';
  label?: string;
  group_id?: string;
  start_time: number;
  end_time: number;
  moving_time: number;
  distance: number;
  average_watts?: number;
  max_watts?: number;
  weighted_average_watts?: number;
  average_watts_kg?: number;
  zone?: number;
  intensity?: number;
  training_load?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  decoupling?: number;
  average_cadence?: number;
  average_stride?: number;
  average_speed?: number;
  total_elevation_gain?: number;
  average_gradient?: number;
  wbal_start?: number;
  wbal_end?: number;
  joules_above_ftp?: number;
}

// Raw interval group from Intervals.icu API
interface IntervalsRawGroup {
  id: string;
  count: number;
  average_watts?: number;
  average_heartrate?: number;
  average_cadence?: number;
  average_speed?: number;
  distance?: number;
  moving_time?: number;
  total_elevation_gain?: number;
}

// API response for activity intervals
interface IntervalsActivityIntervalsResponse {
  id: string;
  icu_intervals: IntervalsRawInterval[];
  icu_groups: IntervalsRawGroup[];
}

// Raw message/note from Intervals.icu API
interface IntervalsRawMessage {
  id: number;
  athlete_id: string;
  name: string;
  created: string;
  type: string;
  content: string;
  deleted: string | null;
  attachment_url?: string | null;
  attachment_mime_type?: string | null;
}

// ============================================
// Raw API response types for performance curves
// ============================================

interface RawActivityPowerCurve {
  id: string;
  start_date_local: string;
  weight: number;
  watts: number[];
}

interface RawPowerCurvesResponse {
  after_kj: number;
  secs: number[];
  curves: RawActivityPowerCurve[];
}

interface RawActivityPaceCurve {
  id: string;
  start_date_local: string;
  weight: number;
  secs: number[]; // Time to cover each distance
}

interface RawPaceCurvesResponse {
  distances: number[]; // meters
  gap: boolean;
  curves: RawActivityPaceCurve[];
}

interface RawActivityHRCurve {
  id: string;
  start_date_local: string;
  weight: number;
  bpm: number[];
}

interface RawHRCurvesResponse {
  secs: number[];
  curves: RawActivityHRCurve[];
}

/**
 * Distance each Intervals.icu `pace_units` value expresses a pace over.
 * `MINS_*` units render as m:ss; `SECS_*` units render sub-minute paces as
 * plain seconds (e.g. "45s/100m"), matching how Intervals.icu shows them.
 */
const PACE_UNIT_DISTANCES: Record<string, { meters: number; suffix: string; seconds: boolean }> = {
  MINS_KM: { meters: 1000, suffix: '/km', seconds: false },
  MINS_MILE: { meters: 1609.344, suffix: '/mi', seconds: false },
  SECS_100M: { meters: 100, suffix: '/100m', seconds: true },
  SECS_100Y: { meters: 91.44, suffix: '/100yd', seconds: true },
  SECS_250M: { meters: 250, suffix: '/250m', seconds: true },
  SECS_400M: { meters: 400, suffix: '/400m', seconds: true },
  SECS_500M: { meters: 500, suffix: '/500m', seconds: true },
};

/**
 * Format a speed (m/s, as Intervals.icu stores threshold pace) in the given
 * `pace_units`. For `NONE` or an unrecognized unit, the speed is shown as a
 * speed in the athlete's preferred units instead of a pace.
 */
export function formatPaceFromSpeed(speedMps: number, units: string): string {
  const unit = PACE_UNIT_DISTANCES[units];
  if (!unit || !(speedMps > 0)) {
    return formatSpeed(speedMps * 3.6);
  }
  // Round total seconds first so e.g. 299.6 s renders "5:00", not "4:60".
  const totalSeconds = Math.round(unit.meters / speedMps);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (unit.seconds && minutes === 0) {
    return `${seconds}s${unit.suffix}`;
  }
  return `${minutes}:${seconds.toString().padStart(2, '0')}${unit.suffix}`;
}

/**
 * Map elapsed seconds to a sample index in a `time` stream (ascending elapsed
 * seconds per sample): the first sample at or after `seconds`, clamped to the
 * last sample. Binary search, so it's cheap on multi-hour recordings.
 */
export function secondsToSampleIndex(time: number[], seconds: number): number {
  let lo = 0;
  let hi = time.length - 1;
  if (seconds >= time[hi]) return hi;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (time[mid] < seconds) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * How long athlete profile/settings lookups (timezone, sport settings, unit
 * preferences, wellness sources, weather locations) are cached.
 */
const ATHLETE_SETTINGS_TTL_MS = 15 * 60 * 1000;

/**
 * Intervals.icu's estimated FTP per sport from a wellness record's
 * `sportInfo`, keyed by Domestique sport name (e.g. cycling, running).
 */
export function estimatedFtpBySport(
  sportInfo: IntervalsWellness['sportInfo']
): Array<{ sport: string; eftp: string }> | undefined {
  const rows = (sportInfo ?? [])
    .filter((info) => info.type && info.eftp != null && info.eftp > 0)
    .map((info) => {
      const sport = normalizeActivityTypeToSport(normalizeActivityType(info.type!));
      return { sport: sport === 'other' ? info.type! : sport, eftp: formatPower(info.eftp!) };
    });
  return rows.length > 0 ? rows : undefined;
}

/**
 * When an activity started, in the athlete's timezone. `start_date` is the
 * true instant; `start_date_local` is the clock where it was recorded, which
 * is off by the time difference for an activity away from home (a ride in
 * Portland for an athlete in Denver), so it's only the fallback.
 */
function activityStartTime(activity: Pick<IntervalsActivity, 'start_date' | 'start_date_local'>, timezone: string): string {
  return activity.start_date
    ? formatToISO8601WithTimezone(activity.start_date, timezone)
    : localStringToISO8601WithTimezone(activity.start_date_local, timezone);
}

/**
 * The activity's start on the clock where it took place, when that differs
 * from {@link activityStartTime} (the athlete was travelling). Undefined at
 * home, or when Intervals.icu doesn't know the activity's time zone.
 */
function localStartTime(activity: Pick<IntervalsActivity, 'start_date' | 'start_date_local' | 'timezone'>, timezone: string): string | undefined {
  if (!activity.timezone || !activity.start_date_local || activity.timezone === timezone) return undefined;
  const local = localStringToISO8601WithTimezone(activity.start_date_local.slice(0, 19), activity.timezone);
  return local.slice(0, 19) === activityStartTime(activity, timezone).slice(0, 19) ? undefined : local;
}

/**
 * When an activity ended: its start plus its elapsed time (pauses included,
 * unlike `duration`, which is moving time), in the athlete's timezone with the
 * offset in force at that moment.
 * @returns undefined when Intervals.icu has no elapsed time for it.
 */
function activityEndTime(
  activity: Pick<IntervalsActivity, 'start_date' | 'start_date_local' | 'elapsed_time'>,
  timezone: string
): string | undefined {
  if (activity.elapsed_time == null) return undefined;
  const start = activity.start_date
    ? new Date(activity.start_date)
    : fromZonedTime(activity.start_date_local, timezone);
  if (Number.isNaN(start.getTime())) return undefined;
  return formatToISO8601WithTimezone(start.getTime() + activity.elapsed_time * 1000, timezone);
}

/**
 * An activity's summary, plus its Intervals.icu activity type as is (e.g.
 * "VirtualRide"): `activity_type` is the broad sport ("Cycling").
 */
export type OwnActivitySummary = NormalizedWorkout & {
  intervalsType: string | null;
  /**
   * RPE (the higher of `rpe` and `icu_rpe`, as shown) and feel (1 strong to
   * 5 weak) as stored, or null when unset.
   */
  effort: { rpe: number | null; feel: number | null };
};

/** The most results Intervals.icu returns for each kind of activity search. */
const MAX_TEXT_SEARCH_RESULTS = 200;
const MAX_INTERVAL_SEARCH_RESULTS = 100;

/** Intervals to look for: how long, how hard (% of threshold), and how many. */
export interface IntervalCriteria {
  minSeconds: number;
  maxSeconds: number;
  minIntensity: number;
  maxIntensity: number;
  minReps: number;
  maxReps?: number;
}

/** What to search activities for: text (or an exact `#tag`), or intervals. */
export type ActivitySearch = { query: string } | { intervals: IntervalCriteria };

export interface ActivitySearchMatches {
  /** Newest first, at most the limit asked for. */
  workouts: NormalizedWorkout[];
  /** Matches before the limit was applied. */
  totalMatches: number;
  /** Set when Intervals.icu's result cap may have left out matches before this day. */
  searchedBackTo?: string;
}

export class IntervalsClient {
  private config: IntervalsConfig;
  private authHeader: string;

  // Memoized fetchers for athlete profile/settings data. Each gives
  // single-flight + cache-on-success. This client outlives a request (each
  // athlete's ToolRegistry is cached), so values expire after ATHLETE_SETTINGS_TTL_MS
  // so edits in Intervals.icu (new FTP, zones, timezone, units, weather
  // locations) are picked up without a restart.
  /** The coach account's athlete ID, when Domestique has one for this athlete. */
  private coachIdGetter: (() => Promise<string>) | null = null;

  private fetchTimezone = this.buildTimezoneCache();
  /** The last timezone read, for when a refresh fails. */
  private lastTimezone: string | null = null;
  private buildTimezoneCache() {
    return memoize(async () => {
      const profile = await this.fetch<IntervalsAthleteProfile>('/profile');
      return profile.athlete.timezone ?? 'UTC';
    }, ATHLETE_SETTINGS_TTL_MS);
  }
  private fetchSportSettingsCached = this.buildSportSettingsCache();
  private buildSportSettingsCache() {
    return memoize(() => this.fetch<IntervalsSportSettings[]>('/sport-settings'), ATHLETE_SETTINGS_TTL_MS);
  }
  private fetchUnitPreferencesCached = memoize(async () => {
    const athlete = await this.fetch<IntervalsAthleteData>('');
    return this.computeUnitPreferences(
      athlete.measurement_preference,
      athlete.weight_pref_lb,
      athlete.fahrenheit,
      athlete.wind_speed,
      athlete.rain,
      athlete.height_units
    );
  }, ATHLETE_SETTINGS_TTL_MS);
  // Build a map from output wellness field name (e.g., "hrv", "sleep_duration")
  // to its configured provider ("garmin" | "whoop" | "oura"). Inferred from
  // the athlete's `*_wellness_keys` arrays on the root endpoint. Resolution
  // order on overlap (rare in practice — Intervals.icu's UI assigns each field
  // to one provider): whoop > garmin > oura, achieved by writing whoop last so
  // it wins.
  private fetchWellnessSourcesCached = memoize(async () => {
    const athlete = await this.fetch<IntervalsAthleteData>('');
    const sources: Record<string, 'garmin' | 'whoop' | 'oura'> = {};
    const assign = (apiKeys: string[] | undefined, source: 'garmin' | 'whoop' | 'oura') => {
      if (!apiKeys) return;
      for (const apiKey of apiKeys) {
        const outputKey = WELLNESS_API_TO_OUTPUT_KEY[apiKey] ?? apiKey;
        sources[outputKey] = source;
      }
    };
    assign(athlete.oura_wellness_keys, 'oura');
    assign(athlete.icu_garmin_wellness_keys, 'garmin');
    assign(athlete.whoop_wellness_keys, 'whoop');
    return sources;
  }, ATHLETE_SETTINGS_TTL_MS);
  private fetchWeatherConfigCached = this.buildWeatherConfigCache();
  private buildWeatherConfigCache() {
    return memoize(async () => {
      const response = await this.fetch<IntervalsWeatherConfig>('/weather-config');
      return response.forecasts ?? [];
    }, ATHLETE_SETTINGS_TTL_MS);
  }

  private fetchGearCached = memoize(
    () => this.fetch<IntervalsGear[]>('/gear', undefined, { operation: 'fetch gear' }),
    ATHLETE_SETTINGS_TTL_MS
  );

  private fetchCustomItemsCached = memoize(
    () => this.fetch<IntervalsCustomItem[]>('/custom-item'),
    ATHLETE_SETTINGS_TTL_MS
  );

  constructor(config: IntervalsConfig) {
    this.config = config;
    if (config.accessToken !== undefined) {
      // Sign-in mode: OAuth access token from signing in with Intervals.icu.
      this.authHeader = `Bearer ${config.accessToken}`;
    } else {
      // Single-user mode: personal API key as the password, with "API_KEY" as the username.
      const credentials = Buffer.from(`API_KEY:${config.apiKey}`).toString('base64');
      this.authHeader = `Basic ${credentials}`;
    }
  }

  /**
   * The athlete ID of the account the credentials belong to, which isn't
   * `config.athleteId` for a coach's key. Cached for good: a key never changes
   * accounts.
   */
  getKeyOwnerId = memoize(async (): Promise<string> => {
    logApiCall('Intervals', '/athlete/0');
    const owner = await intervalsRequestJson<{ id?: string | number }>({
      url: `${INTERVALS_API_BASE}/athlete/0`,
      headers: { Authorization: this.authHeader, Accept: 'application/json' },
      context: { operation: 'look up the account of an API key' },
      ...intervalsHttpErrorBuilders,
    });
    if (!owner?.id) throw new Error("Intervals.icu didn't say whose API key this is");
    return normalizeAthleteId(owner.id);
  });

  /** Tell the client how to recognize the notes and comments Domestique's coach account wrote. */
  setCoachIdGetter(getter: () => Promise<string>): void {
    this.coachIdGetter = getter;
  }

  /**
   * Who wrote each of these entries, by their author's athlete ID. When the
   * coach's ID can't be read, the coach's entries come back as `other`: never
   * as the athlete's.
   */
  private async resolveAuthors(ids: Array<string | number | null | undefined>): Promise<Array<NoteAuthor | undefined>> {
    const athleteId = normalizeAthleteId(this.config.athleteId);
    const authors = ids.map((id) => (id === undefined || id === null ? undefined : normalizeAthleteId(id)));
    let coachId: string | null = null;
    if (this.coachIdGetter && authors.some((id) => id !== undefined && id !== athleteId)) {
      try {
        coachId = await this.coachIdGetter();
      } catch (error) {
        logWarn('Intervals', "Couldn't look up the coach account, so its notes are labeled as someone else's", error);
      }
    }
    return authors.map((id) => {
      if (id === undefined) return undefined;
      if (id === athleteId) return 'athlete';
      return id === coachId ? 'coach' : 'other';
    });
  }

  /**
   * The athlete's IANA timezone, like {@link getAthleteTimezone} but with no
   * UTC fallback, for writes that a wrong date would corrupt.
   * @throws IntervalsApiError when the profile can't be read.
   */
  async getAthleteTimezoneStrict(): Promise<string> {
    return this.fetchTimezone();
  }

  /**
   * The thresholds of the sport profile {@link getSportSettingsForSport} reads,
   * fetched afresh (the cached copy can be 15 minutes old, too old for an
   * update that compares).
   * @returns null when the athlete has no profile for the sport
   */
  async getSportProfileThresholds(sport: SettingsSport): Promise<SportProfileThresholds | null> {
    this.fetchSportSettingsCached = this.buildSportSettingsCache();
    const profile = await this.findSportProfile(sport);
    if (!profile) return null;
    const { id, types, ftp, indoor_ftp, lthr, max_hr, threshold_pace } = profile;
    return { id, types, ftp, indoor_ftp, lthr, max_hr, threshold_pace };
  }

  /** The first sport profile that covers any of the sport's activity types. */
  private async findSportProfile(sport: SettingsSport): Promise<IntervalsSportSettings | undefined> {
    const activityTypes = SETTINGS_SPORT_TYPES[sport];
    const profiles = await this.getSportSettings();
    return profiles.find((profile) => profile.types.some((type) => activityTypes.includes(type)));
  }

  /**
   * Change thresholds on one sport profile. Only the fields given change.
   * PUT /api/v1/athlete/{id}/sport-settings/{profileId}
   * @param recalcHrZones Recalculate the HR zones from the new LTHR or max HR.
   */
  async updateSportProfileThresholds(
    profileId: number,
    fields: Partial<Omit<SportProfileThresholds, 'id' | 'types'>>,
    recalcHrZones: boolean
  ): Promise<void> {
    await this.putJson(
      `/sport-settings/${profileId}?recalcHrZones=${recalcHrZones}`,
      fields,
      { operation: 'update sport settings', resource: `sport settings ${profileId}` }
    );
    // Zones and thresholds the tools read come from here.
    this.fetchSportSettingsCached = this.buildSportSettingsCache();
  }

  /**
   * Get the athlete's timezone from their profile.
   * Cached after first successful fetch. On an error it's the last one known,
   * or UTC if there's none yet, and the next call tries again.
   */
  async getAthleteTimezone(): Promise<string> {
    try {
      this.lastTimezone = await this.fetchTimezone();
      return this.lastTimezone;
    } catch (error) {
      const fallback = this.lastTimezone ?? 'UTC';
      logWarn('Intervals', `Error fetching athlete timezone, using ${fallback}`, error);
      return fallback;
    }
  }

  /**
   * Get sport settings. Cached and single-flighted via memoize so concurrent
   * normalizeActivity calls share one HTTP request.
   */
  private getSportSettings(): Promise<IntervalsSportSettings[]> {
    return this.fetchSportSettingsCached();
  }

  /**
   * Compute unit preferences from raw API values.
   * @param measurementPreference - "meters" (metric) or "feet" (imperial); fallback for distance/speed/pace/elevation/stride
   * @param weightPrefLb - true = use pounds for weight regardless of measurement_preference
   * @param fahrenheit - true = use Fahrenheit regardless of measurement_preference
   * @param windSpeed - wind speed unit override; missing → follow system
   * @param rain - precipitation unit override; missing → follow system
   * @param heightUnits - athlete physical-stature height unit override; missing → follow system
   */
  private computeUnitPreferences(
    measurementPreference: 'meters' | 'feet' | undefined,
    weightPrefLb: boolean | undefined,
    fahrenheit: boolean | undefined,
    windSpeed?: 'KMH' | 'MPS' | 'KNOTS' | 'MPH' | 'BFT',
    rain?: 'MM' | 'INCHES',
    heightUnits?: 'CM' | 'FEET'
  ): UnitPreferences {
    const isMetric = measurementPreference !== 'feet';
    const system: UnitSystem = isMetric ? 'metric' : 'imperial';

    const weight: WeightUnit = weightPrefLb ? 'lb' : (isMetric ? 'kg' : 'lb');
    const temperature: TemperatureUnit = fahrenheit ? 'fahrenheit' : (isMetric ? 'celsius' : 'fahrenheit');

    const wind: WindUnit = windSpeed
      ? WIND_UNIT_MAP[windSpeed]
      : (isMetric ? 'kmh' : 'mph');
    const precipitation: PrecipitationUnit = rain
      ? (rain === 'INCHES' ? 'inches' : 'mm')
      : (isMetric ? 'mm' : 'inches');
    const height: HeightUnit = heightUnits
      ? (heightUnits === 'FEET' ? 'feet' : 'cm')
      : (isMetric ? 'cm' : 'feet');

    return { system, weight, temperature, wind, precipitation, height };
  }

  /**
   * Calculate age from date of birth.
   * @param dateOfBirth - ISO date string (YYYY-MM-DD)
   * @returns Age in years, or undefined if dateOfBirth is not provided
   */
  /** Age in whole years, as of today where the athlete is (not on the server's clock). */
  private calculateAge(dateOfBirth: string | undefined, timezone: string | undefined): number | undefined {
    const birth = dateOfBirth?.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!birth) {
      return undefined;
    }
    const [year, month, day] = getTodayInTimezone(timezone || 'UTC').split('-').map(Number);
    let age = year - Number(birth[1]);
    if (month < Number(birth[2]) || (month === Number(birth[2]) && day < Number(birth[3]))) {
      age--;
    }
    return age;
  }

  /**
   * Get the athlete's unit preferences.
   * Cached and single-flighted via memoize. Uses root athlete endpoint which
   * has the unit preference fields (the /profile endpoint does not).
   */
  getUnitPreferences(): Promise<UnitPreferences> {
    return this.fetchUnitPreferencesCached();
  }

  /**
   * Get the complete athlete profile.
   * Note: Sport-specific settings are now retrieved via getSportSettingsForSport().
   * Uses root athlete endpoint which has unit preferences and DOB.
   */
  async getAthleteProfile(): Promise<AthleteProfile> {
    // Use root endpoint (empty string) which has all fields including DOB and unit prefs
    const athlete = await this.fetch<IntervalsAthleteData>('');

    const unitPreferences = this.computeUnitPreferences(
      athlete.measurement_preference,
      athlete.weight_pref_lb,
      athlete.fahrenheit,
      athlete.wind_speed,
      athlete.rain,
      athlete.height_units
    );

    // Calculate age if date of birth is set
    const age = this.calculateAge(athlete.icu_date_of_birth, athlete.timezone);

    const result: AthleteProfile = {
      id: athlete.id,
      name: athlete.name,
      city: athlete.city,
      state: athlete.state,
      country: athlete.country,
      timezone: athlete.timezone,
      sex: athlete.sex,
      unit_preferences: unitPreferences,
    };

    // Only include date_of_birth and age if DOB is set
    if (athlete.icu_date_of_birth) {
      result.date_of_birth = athlete.icu_date_of_birth;
      result.age = age;
    }

    return result;
  }

  /**
   * Get the athlete's gear (bikes, shoes, etc.), excluding components, with
   * retired gear flagged. Distance and time are lifetime totals.
   */
  async getGear(): Promise<GearItem[]> {
    const gear = await this.fetchGearCached();
    return (gear ?? [])
      .filter((g) => !g.component && g.name)
      .map((g) => ({
        name: g.name!,
        ...(g.type ? { type: g.type } : {}),
        ...(g.distance ? { distance: formatDistance(g.distance / 1000, false) } : {}),
        ...(g.time ? { time: formatLargeDuration(g.time) } : {}),
        ...(g.activities != null ? { activities: g.activities } : {}),
        ...(g.retired ? { retired: true } : {}),
      }));
  }

  /**
   * Get the athlete's season start dates (SEASON_START calendar entries),
   * oldest first, from ten years back to a year ahead.
   */
  async getSeasons(): Promise<Array<{ name: string; start_date: string }>> {
    const timezone = await this.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const events = await this.fetch<IntervalsEvent[]>('/events', {
      oldest: addDaysToYMD(today, -3653),
      newest: addDaysToYMD(today, 366),
      category: 'SEASON_START',
    });
    return (events ?? [])
      .filter((e) => e.start_date_local)
      .map((e) => ({ name: e.name || 'Season', start_date: e.start_date_local.slice(0, 10) }))
      .sort((a, b) => a.start_date.localeCompare(b.start_date));
  }

  /**
   * Get the athlete's custom wellness fields (custom items of type
   * INPUT_FIELD) with the code they're stored under on wellness records.
   * Leaves out the Whoop sync's copies (see {@link WHOOP_FIELD_CODES}), so
   * the tools neither show nor write them.
   */
  async getWellnessCustomFields(): Promise<CustomFieldDefinition[]> {
    const items = await this.fetchCustomItemsCached();
    return items.flatMap((item) => {
      const code = item.content?.code;
      if (item.type !== 'INPUT_FIELD' || typeof code !== 'string' || !code || !item.name || WHOOP_FIELD_CODES.has(code)) return [];
      const units = item.content?.units;
      return [{ code, name: item.name, ...(typeof units === 'string' && units.trim() ? { units: units.trim() } : {}) }];
    });
  }

  /**
   * Whether the athlete has created a custom field. Memoized with the other
   * custom fields.
   * @param kind - `wellness` or `activity`.
   * @param code - The field's code, as API payloads key it.
   * @throws IntervalsApiError when the definitions can't be read.
   */
  async hasCustomField(kind: 'wellness' | 'activity', code: string): Promise<boolean> {
    const type = kind === 'wellness' ? 'INPUT_FIELD' : 'ACTIVITY_FIELD';
    const items = await this.fetchCustomItemsCached();
    return items.some((item) => item.type === type && item.content?.code === code);
  }

  /**
   * Create a private custom field. Needs the `SETTINGS:WRITE` scope: a token
   * without it gets a 403. Doesn't touch the memoized definitions, so build a
   * new client (or registry) to see the field.
   * @param kind - `wellness` (an INPUT_FIELD) or `activity` (an ACTIVITY_FIELD).
   * @param field - Name, description, and `content` with at least the `code`.
   * @throws IntervalsApiError when Intervals.icu refuses it.
   */
  async createCustomField(
    kind: 'wellness' | 'activity',
    field: { name: string; description: string; content: Record<string, unknown> }
  ): Promise<void> {
    await this.postJson('/custom-item', {
      type: kind === 'wellness' ? 'INPUT_FIELD' : 'ACTIVITY_FIELD',
      visibility: 'PRIVATE',
      name: field.name,
      description: field.description,
      content: field.content,
    }, { operation: 'create custom field', resource: String(field.content.code) });
  }

  /**
   * Get the athlete's custom activity fields (type ACTIVITY_FIELD) with the
   * code they're stored under on activities. Leaves out the Whoop sync's
   * copies (see {@link WHOOP_FIELD_CODES}), so the tools neither show nor
   * write them. Memoized; returns [] on error so activity normalization never
   * fails because of it.
   */
  async getActivityCustomFields(): Promise<CustomFieldDefinition[]> {
    try {
      const items = await this.fetchCustomItemsCached();
      return items.flatMap((item) => {
        const code = item.content?.code;
        if (item.type !== 'ACTIVITY_FIELD' || typeof code !== 'string' || !code || !item.name || WHOOP_FIELD_CODES.has(code)) return [];
        const units = item.content?.units;
        return [{ code, name: item.name, ...(typeof units === 'string' && units.trim() ? { units: units.trim() } : {}) }];
      });
    } catch (error) {
      logWarn('Intervals', 'Error fetching custom fields; activities will omit custom_fields', error);
      return [];
    }
  }

  /**
   * Get the athlete's enabled weather-forecast locations from Intervals.icu.
   * Memoized — locations rarely change. Returns only the locations the user has
   * marked enabled in their Intervals.icu weather settings.
   */
  async getEnabledWeatherLocations(): Promise<WeatherLocation[]> {
    const locations = await this.fetchWeatherConfigCached();
    return locations
      .filter((l) => l.enabled)
      .map((l) => ({
        id: l.id,
        label: l.label,
        latitude: l.lat,
        longitude: l.lon,
        location: l.location,
      }));
  }

  /**
   * Get sport settings for a specific sport.
   * @param sport - "cycling", "running", or "swimming"
   * @returns Sport settings, or null if not found
   */
  async getSportSettingsForSport(sport: SettingsSport): Promise<SportSettingsResponse | null> {
    const profile = await this.findSportProfile(sport);
    if (!profile) return null;
    return { sport, types: profile.types, settings: this.normalizeSportSettings(profile) };
  }

  /**
   * Find sport settings matching an activity type.
   * Returns the first matching sport settings or null if not found.
   */
  private findMatchingSportSettings(
    activityType: string | undefined,
    sportSettings: IntervalsSportSettings[]
  ): IntervalsSportSettings | null {
    if (!activityType) {
      return null;
    }

    // Normalize activity type for matching (e.g., "VirtualRide" → "Ride")
    const normalizedType = activityType.replace(/^Virtual/, '');

    for (const settings of sportSettings) {
      // Check if activity type matches any of the types in this sport setting
      if (settings.types.some((t) => t === activityType || t === normalizedType)) {
        return settings;
      }
    }

    return null;
  }

  /**
   * Normalize sport settings from Intervals.icu API format.
   */
  private normalizeSportSettings(settings: IntervalsSportSettings): SportSettings {
    const result: SportSettings = {
      types: settings.types,
    };

    // FTP
    if (settings.ftp) {
      result.ftp = formatPower(settings.ftp);
      // Only include indoor_ftp if different
      if (settings.indoor_ftp && settings.indoor_ftp !== settings.ftp) {
        result.indoor_ftp = formatPower(settings.indoor_ftp);
      }
    }

    // Sweet spot (% of FTP)
    if (settings.sweet_spot_min != null) {
      result.sweet_spot_min = formatPercent(settings.sweet_spot_min);
    }
    if (settings.sweet_spot_max != null) {
      result.sweet_spot_max = formatPercent(settings.sweet_spot_max);
    }

    // Heart rate thresholds
    if (settings.lthr) result.lthr = formatHR(settings.lthr);
    if (settings.max_hr) result.max_hr = formatHR(settings.max_hr);

    // HR zones
    if (settings.hr_zones && settings.hr_zone_names) {
      result.hr_zones = this.mergeHRZones(
        settings.hr_zones,
        settings.hr_zone_names,
        settings.max_hr
      );
    }

    // Threshold pace
    if (settings.threshold_pace && settings.pace_units) {
      // threshold_pace is stored as speed in m/s; display it as a pace.
      result.threshold_pace = this.formatPaceValue(settings.threshold_pace, settings.pace_units);
    }

    // Power zones
    if (settings.power_zones && settings.power_zone_names && settings.ftp) {
      result.power_zones = this.mergePowerZones(
        settings.power_zones,
        settings.power_zone_names,
        settings.ftp
      );
      // Indoor power zones if indoor FTP differs
      if (settings.indoor_ftp && settings.indoor_ftp !== settings.ftp) {
        result.indoor_power_zones = this.mergePowerZones(
          settings.power_zones,
          settings.power_zone_names,
          settings.indoor_ftp
        );
      }
    }

    // Model values, load priority and default warmup/cooldown
    if (settings.w_prime) result.w_prime = formatEnergyKJ(settings.w_prime / 1000);
    if (settings.p_max) result.pmax = formatPower(settings.p_max);
    if (settings.load_order) {
      const names: Record<string, string> = { POWER: 'power', HR: 'heart rate', PACE: 'pace' };
      result.load_priority = settings.load_order.split('_').map((part) => names[part] ?? part.toLowerCase());
    }
    if (settings.warmup_time) result.warmup = formatDuration(settings.warmup_time);
    if (settings.cooldown_time) result.cooldown = formatDuration(settings.cooldown_time);

    // Pace zones
    if (settings.pace_zones && settings.pace_zone_names && settings.threshold_pace && settings.pace_units) {
      result.pace_zones = this.mergePaceZones(
        settings.pace_zones,
        settings.pace_zone_names,
        settings.threshold_pace,
        settings.pace_units
      );
    }

    return result;
  }

  /**
   * Merge HR zone boundaries with names into structured zones.
   * HR zones array contains thresholds: [138, 154, 160, 171, 176, 181, 190]
   * Names array has one name per zone: ["Recovery", "Aerobic", ...]
   */
  private mergeHRZones(
    zones: number[],
    names: string[],
    maxHR?: number
  ): HRZone[] {
    const result: HRZone[] = [];

    for (let i = 0; i < names.length; i++) {
      const low = i === 0 ? 0 : zones[i - 1];
      const high = i < zones.length ? zones[i] : null;

      result.push({
        name: names[i],
        low_hr: formatHR(low),
        high_hr: high !== null ? formatHR(high) : null,
      });
    }

    return result;
  }

  /**
   * Merge power zone percentages with names and calculate absolute values.
   * Power zones array contains % of FTP: [55, 75, 90, 105, 120, 150, 999]
   */
  private mergePowerZones(
    zones: number[],
    names: string[],
    ftp: number
  ): PowerZone[] {
    const result: PowerZone[] = [];

    // More names than boundaries would read past the end; stop at the shorter.
    for (let i = 0; i < Math.min(names.length, zones.length); i++) {
      const lowPercent = i === 0 ? 0 : zones[i - 1];
      const highPercent = zones[i] >= 999 ? null : zones[i];

      result.push({
        name: names[i],
        low_pct: formatPercent(lowPercent),
        high_pct: highPercent !== null ? formatPercent(highPercent) : null,
        low_power: formatPower((lowPercent / 100) * ftp),
        high_power: highPercent ? formatPower((highPercent / 100) * ftp) : null,
      });
    }

    return result;
  }

  /**
   * Merge pace zone percentages with names and format human-readable paces.
   * Pace zones array contains % of threshold speed: [77.5, 87.7, 94.3, 100, 103.4, 111.5, 999]
   *
   * Higher percentage = FASTER (zone speed = threshold speed × percentage), so
   * the zone's lower bound is its slow pace and its upper bound its fast pace.
   *
   * Example with a 4:00/km threshold (4.167 m/s):
   * - 77.5% → 3.229 m/s = 5:10/km (slower)
   * - 100%  → 4.167 m/s = 4:00/km (threshold)
   * - 112%  → 4.667 m/s = 3:34/km (faster)
   *
   * @param thresholdSpeed - Threshold pace as stored by Intervals.icu (m/s)
   */
  private mergePaceZones(
    zones: number[],
    names: string[],
    thresholdSpeed: number,
    paceUnits: string
  ): PaceZone[] {
    const result: PaceZone[] = [];

    // More names than boundaries would read past the end; stop at the shorter.
    for (let i = 0; i < Math.min(names.length, zones.length); i++) {
      const lowPercent = i === 0 ? 0 : zones[i - 1];
      const highPercent = zones[i] >= 999 ? null : zones[i];

      // Zone speeds: lower % = slower (more time per distance)
      const slowSpeed = lowPercent > 0 ? thresholdSpeed * (lowPercent / 100) : null;
      const fastSpeed = highPercent ? thresholdSpeed * (highPercent / 100) : null;

      result.push({
        name: names[i],
        low_pct: formatPercent(lowPercent),
        high_pct: highPercent !== null ? formatPercent(highPercent) : null,
        slow_pace: slowSpeed ? this.formatPaceValue(slowSpeed, paceUnits) : null,
        fast_pace: fastSpeed ? this.formatPaceValue(fastSpeed, paceUnits) : null,
      });
    }

    return result;
  }

  /**
   * Format a speed as a pace in the athlete's chosen `pace_units`.
   * Intervals.icu stores threshold_pace (and pace-zone thresholds) as SPEED in
   * m/s for every sport; `pace_units` only says how to display it.
   */
  private formatPaceValue(speedMps: number, units: string): string {
    return formatPaceFromSpeed(speedMps, units);
  }

  /**
   * Normalize HR zones for an activity using zone boundaries from the activity
   * and zone names from sport settings.
   */
  private normalizeActivityHRZones(
    zoneBoundaries: number[] | undefined,
    zoneNames: string[] | undefined,
    maxHR: number | undefined,
    zoneTimes: number[] | undefined
  ): HRZone[] | undefined {
    if (!zoneBoundaries || !zoneNames) {
      return undefined;
    }

    const zones = this.mergeHRZones(zoneBoundaries, zoneNames, maxHR);

    // Merge in time data if available
    if (zoneTimes) {
      zones.forEach((zone, index) => {
        if (index < zoneTimes.length) {
          zone.time_in_zone = formatDuration(zoneTimes[index]);
        }
      });
    }

    return zones;
  }

  /**
   * Normalize power zones for an activity using zone boundaries from the activity
   * and zone names from sport settings.
   */
  private normalizeActivityPowerZones(
    zoneBoundaries: number[] | undefined,
    zoneNames: string[] | undefined,
    ftp: number | undefined,
    zoneTimes: ZoneTime[] | undefined
  ): PowerZone[] | undefined {
    if (!zoneBoundaries || !zoneNames || !ftp) {
      return undefined;
    }

    const zones = this.mergePowerZones(zoneBoundaries, zoneNames, ftp);

    // Merge in time data if available
    if (zoneTimes) {
      // Create a map of zone_id to seconds for quick lookup
      const timeMap = new Map(zoneTimes.map(zt => [zt.zone_id, zt.seconds]));

      zones.forEach((zone, index) => {
        // Zone IDs are typically "Z1", "Z2", etc.
        const zoneId = `Z${index + 1}`;
        const seconds = timeMap.get(zoneId);
        if (seconds !== undefined) {
          zone.time_in_zone = formatDuration(seconds);
        }
      });
    }

    return zones;
  }

  /**
   * Normalize pace zones for an activity using zone boundaries from the activity
   * and zone names from sport settings.
   */
  private normalizeActivityPaceZones(
    zoneBoundaries: number[] | undefined,
    zoneNames: string[] | undefined,
    thresholdSpeed: number | undefined,
    paceUnits: string | undefined,
    zoneTimes: number[] | undefined
  ): PaceZone[] | undefined {
    if (!zoneBoundaries || !zoneNames || !thresholdSpeed || !paceUnits) {
      return undefined;
    }

    const zones = this.mergePaceZones(zoneBoundaries, zoneNames, thresholdSpeed, paceUnits);

    // Merge in time data if available
    if (zoneTimes) {
      zones.forEach((zone, index) => {
        if (index < zoneTimes.length) {
          zone.time_in_zone = formatDuration(zoneTimes[index]);
        }
      });
    }

    return zones;
  }

  private async fetch<T>(
    endpoint: string,
    params?: Record<string, string>,
    context?: { operation: string; resource?: string }
  ): Promise<T> {
    logApiCall('Intervals', endpoint || '/');

    const url = new URL(`${INTERVALS_API_BASE}/athlete/${this.config.athleteId}${endpoint}`);
    if (params) {
      Object.entries(params).forEach(([key, value]) => {
        url.searchParams.set(key, value);
      });
    }

    const errorContext: ErrorContext = {
      ...(context ?? { operation: `fetch ${endpoint}` }),
      ...(params ? { parameters: params } : {}),
    };

    return intervalsRequestJson<T>({
      url: url.toString(),
      headers: {
        Authorization: this.authHeader,
        Accept: 'application/json',
      },
      context: errorContext,
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * Fetch from activity-specific endpoints (uses /activity/{id} instead of /athlete/{id})
   */
  private async fetchActivity<T>(
    activityId: string,
    endpoint: string,
    context?: { operation: string }
  ): Promise<T> {
    logApiCall('Intervals', `/activity/${activityId}${endpoint}`);

    const url = new URL(`${INTERVALS_API_BASE}/activity/${encodeURIComponent(activityId)}${endpoint}`);

    return intervalsRequestJson<T>({
      url: url.toString(),
      headers: {
        Authorization: this.authHeader,
        Accept: 'application/json',
      },
      context: {
        operation: context?.operation ?? `fetch activity ${endpoint}`,
        resource: `activity ${activityId}`,
      },
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * Get completed activities within a date range
   */
  async getActivities(
    startDate: string,
    endDate: string,
    sport?: string,
    options?: { skipExpensiveCalls?: boolean }
  ): Promise<NormalizedWorkout[]> {
    const activities = await this.fetch<IntervalsActivity[]>('/activities', {
      oldest: startDate,
      newest: endDate,
    });

    let filtered = activities;
    if (sport) {
      const normalizedSport = normalizeActivityType(sport);
      filtered = activities.filter(
        (a) => a.type && normalizeActivityType(a.type) === normalizedSport
      );
    }

    // Concurrent normalizeActivity calls share a single in-flight sport-settings
    // request via single-flight inside getSportSettings(); no pre-warm needed.
    return Promise.all(filtered.map((a) => this.normalizeActivity(a, options)));
  }

  /**
   * Search all of the athlete's activities by text or by interval structure,
   * newest first. Intervals.icu can't filter a search by sport, date or race,
   * so this fetches as many results as it allows and filters them here.
   */
  async searchActivities(
    search: ActivitySearch,
    filters: { sport?: string; oldest?: string; newest?: string; racesOnly?: boolean; limit: number }
  ): Promise<ActivitySearchMatches> {
    const byText = 'query' in search;
    const cap = byText ? MAX_TEXT_SEARCH_RESULTS : MAX_INTERVAL_SEARCH_RESULTS;
    const found = byText
      ? await this.fetch<IntervalsActivity[]>(
          '/activities/search-full',
          { q: search.query, limit: String(cap) },
          { operation: 'search activities' }
        )
      : await this.fetch<IntervalsActivity[]>(
          '/activities/interval-search',
          {
            minSecs: String(search.intervals.minSeconds),
            maxSecs: String(search.intervals.maxSeconds),
            minIntensity: String(search.intervals.minIntensity),
            maxIntensity: String(search.intervals.maxIntensity),
            minReps: String(search.intervals.minReps),
            ...(search.intervals.maxReps != null ? { maxReps: String(search.intervals.maxReps) } : {}),
            limit: String(cap),
          },
          { operation: 'search activities by interval' }
        );

    const day = (a: IntervalsActivity) => a.start_date_local.slice(0, 10);
    const newestFirst = [...found].sort((a, b) => b.start_date_local.localeCompare(a.start_date_local));
    const sport = filters.sport ? normalizeActivityType(filters.sport) : null;
    const matches = newestFirst.filter((a) => {
      const type = a.type ? normalizeActivityType(a.type) : null;
      // Intervals.icu searches a swim's intervals by heart rate, though it
      // shows their intensity from pace, so its matches would be wrong.
      if (!byText && type === 'Swimming') return false;
      return (
        (!sport || type === sport) &&
        (!filters.oldest || day(a) >= filters.oldest) &&
        (!filters.newest || day(a) <= filters.newest) &&
        (!filters.racesOnly || a.race === true)
      );
    });

    // A full page may have left out older activities, unless it already
    // reaches past the start of the range asked for.
    const last = newestFirst.at(-1);
    const reached = found.length >= cap && last ? day(last) : null;
    const incomplete = reached !== null && (!filters.oldest || reached >= filters.oldest);
    return {
      workouts: await Promise.all(
        matches.slice(0, filters.limit).map((a) => this.normalizeActivity(a, { skipExpensiveCalls: true }))
      ),
      totalMatches: matches.length,
      ...(incomplete ? { searchedBackTo: reached } : {}),
    };
  }

  /**
   * Get a single activity by ID with full details.
   * This fetches all available data including heat metrics, temperature, and notes.
   * Uses the /activity/{id} endpoint which returns more detailed data than the list endpoint.
   */
  async getActivity(activityId: string): Promise<NormalizedWorkout> {
    // Use fetchActivity which calls /activity/{id} endpoint (not /athlete/{id}/activities)
    const fetched = await this.fetchActivity<IntervalsActivity>(activityId, '');
    // The single-activity endpoint may not include the ID in the response — patch it
    // into a new object rather than mutating the API response.
    const activity = fetched.id ? fetched : { ...fetched, id: activityId };
    // Always fetch full details for single activity requests (skipExpensiveCalls: false)
    return await this.normalizeActivity(activity, { skipExpensiveCalls: false });
  }

  /**
   * Get a single activity by ID without the extra lookups `getActivity` makes
   * (notes, weather, heat): enough to know what and when it was.
   */
  async getActivitySummary(activityId: string): Promise<NormalizedWorkout> {
    const fetched = await this.fetchActivity<IntervalsActivity>(activityId, '');
    const activity = fetched.id ? fetched : { ...fetched, id: activityId };
    return await this.normalizeActivity(activity, { skipExpensiveCalls: true });
  }

  /**
   * Like {@link getActivitySummary}, but only for this athlete's own
   * activities: a token can also read the activities other athletes share
   * with it, so a webhook naming another athlete's activity is refused.
   * @returns null when the activity belongs to another athlete.
   */
  async getOwnActivitySummary(activityId: string): Promise<OwnActivitySummary | null> {
    const fetched = await this.fetchActivity<IntervalsActivity>(activityId, '');
    if (
      fetched.icu_athlete_id !== undefined &&
      normalizeAthleteId(fetched.icu_athlete_id) !== normalizeAthleteId(this.config.athleteId)
    ) {
      return null;
    }
    const activity = fetched.id ? fetched : { ...fetched, id: activityId };
    const workout = await this.normalizeActivity(activity, { skipExpensiveCalls: true });
    return {
      ...workout,
      intervalsType: activity.type || null,
      effort: { rpe: this.pickHighestRpe(activity.rpe, activity.icu_rpe) ?? null, feel: activity.feel ?? null },
    };
  }

  /**
   * Whether an activity is this athlete's own. A token can also reach
   * activities other athletes share with it (a coach's view), which the
   * write tools mustn't change.
   */
  async isOwnActivity(activityId: string): Promise<boolean> {
    const fetched = await this.fetchActivity<{ icu_athlete_id?: string | number }>(activityId, '', {
      operation: 'check the activity is the athlete\'s own',
    });
    return (
      fetched.icu_athlete_id === undefined ||
      normalizeAthleteId(String(fetched.icu_athlete_id)) === normalizeAthleteId(this.config.athleteId)
    );
  }

  /**
   * The ID of this athlete's most recent activity in the last `days` days,
   * skipping Strava imports (their data isn't in the API).
   * @returns null when there's none.
   */
  async getLatestActivityId(days = 90): Promise<string | null> {
    const now = new Date();
    const activities = await this.fetch<IntervalsActivity[]>('/activities', {
      oldest: format(subDays(now, days), 'yyyy-MM-dd'),
      // Tomorrow, so an activity from late today in a timezone ahead of the server's counts.
      newest: format(subDays(now, -1), 'yyyy-MM-dd'),
      limit: '20',
    });
    const latest = activities
      .filter((a) => a.id && !(a.source === 'STRAVA' && a._note !== undefined))
      .sort((a, b) => (b.start_date_local ?? '').localeCompare(a.start_date_local ?? ''))[0];
    return latest?.id ?? null;
  }

  /**
   * Get intervals for a specific activity.
   *
   * Pass `activityType` so cadence values use the correct unit (rpm for cycling,
   * spm for running/swimming) and `poolLengthM` so swim interval distances pick
   * the right unit (yards for SCY/LCY pools, meters otherwise). When
   * `activityType` is omitted, the activity is fetched once to look up its type
   * (and its pool length, if that was omitted too); a passed `activityType`
   * with no `poolLengthM` is trusted as-is.
   */
  async getActivityIntervals(
    activityId: string,
    activityType?: string,
    poolLengthM?: number
  ): Promise<WorkoutIntervalsResponse> {
    // The streams behind the per-interval heat, temperature and by-third
    // values, if the activity has them.
    const [response, streams] = await Promise.all([
      this.fetchActivity<IntervalsActivityIntervalsResponse>(activityId, '/intervals'),
      this.getActivityStreams(activityId, [...INTERVAL_STREAM_TYPES]).catch(() => [] as RawActivityStream[]),
    ]);

    // Only fetch the activity when the caller didn't tell us the type.
    // If the caller passed `activityType` but no `poolLengthM`, we trust them —
    // most non-swim activities have no pool length.
    let resolvedActivityType = activityType ?? '';
    let resolvedPoolLength = poolLengthM;
    if (!resolvedActivityType) {
      try {
        const activity = await this.fetchActivity<IntervalsActivity>(activityId, '');
        resolvedActivityType = activity.type ?? '';
        if (resolvedPoolLength === undefined) resolvedPoolLength = activity.pool_length ?? undefined;
      } catch (error) {
        // If we can't resolve the activity, cadence defaults to rpm and swim
        // distances default to meters.
      }
    }

    return { activity_id: activityId, ...this.buildIntervals(response, streams, resolvedActivityType, resolvedPoolLength) };
  }

  /** An activity's intervals and groups, with their heat, temperature and by-third values from its streams. */
  private buildIntervals(
    response: IntervalsActivityIntervalsResponse,
    streams: RawActivityStream[],
    activityType: string,
    poolLengthM: number | undefined
  ): Pick<WorkoutIntervalsResponse, 'intervals' | 'groups'> {
    const points = streams as StreamPoints;
    const heatStreamData = parseHeatStrainStreams(points);
    const tempStreamData = parseTemperatureStreams(points);
    const recorded = { intervals: response.icu_intervals || [], groups: response.icu_groups || [] };
    const { intervals, groups } = isErgActivity(activityType)
      ? withErgStats(recorded.intervals, recorded.groups, streams)
      : recorded;
    return {
      intervals: intervals.map((i) => ({
        ...this.normalizeInterval(i, activityType, poolLengthM, heatStreamData, tempStreamData),
        ...intervalProgression(streams, i.start_time, i.end_time, activityType),
      })),
      groups: groups.map((g) => this.normalizeIntervalGroup(g, activityType, poolLengthM)),
    };
  }

  /**
   * The parts of an activity that take calls of their own, read in parallel:
   * one streams call (heat, temperature, dynamics and the per-interval values
   * all come from it), its intervals, notes and, outdoors, weather. Each part
   * is best effort: an activity may not have one, which gives a 4xx, but one
   * that fails for another reason is reported as unavailable.
   */
  private async fetchActivityDetails(activity: IntervalsActivity, isIndoor: boolean): Promise<{
    heatMetrics: ReturnType<typeof calculateHeatMetrics> | null;
    tempMetrics: ReturnType<typeof calculateTemperatureMetrics> | null;
    dynamicsMetrics: DynamicsMetrics;
    notes?: WorkoutNote[];
    intervals?: WorkoutInterval[];
    intervalGroups?: IntervalGroup[];
    zwiftSegments?: ZwiftSegmentEffort[];
    weatherDescription?: string | null;
    /** Rowing and SkiErg only: average power, which Intervals.icu leaves out for them. */
    ergWatts?: number | null;
    notesUnavailable: boolean;
    unavailable: ActivityDetail[];
  }> {
    const unavailable: ActivityDetail[] = [];
    let notesUnavailable = false;
    /** Whether a part failed to load, rather than not existing for this activity. */
    const failed = (error: unknown) => !(error instanceof IntervalsApiError) || error.isRetryable;
    const none = <T>(detail: ActivityDetail, fallback: T) => (error: unknown): T => {
      if (failed(error)) unavailable.push(detail);
      return fallback;
    };
    const recorded = activity.stream_types ?? [];
    const dynamicsTypes = DYNAMICS_STREAM_TYPES.filter((t) => recorded.includes(t));
    const onZwift = recorded.includes('latlng') && (activity.source === 'ZWIFT' || isZwift({ device: activity.device_name }));
    const [streams, intervalsResponse, notes, weather] = await Promise.all([
      this.getActivityStreams(activity.id, [...INTERVAL_STREAM_TYPES, ...dynamicsTypes, ...(onZwift ? ['latlng', 'distance'] : [])]).catch(none('recorded_metrics', [] as RawActivityStream[])),
      this.fetchActivity<IntervalsActivityIntervalsResponse>(activity.id, '/intervals').catch(none('intervals', null)),
      this.getActivityNotes(activity.id).then(
        (r) => r.notes,
        (error: unknown) => {
          notesUnavailable = failed(error);
          return [] as WorkoutNote[];
        }
      ),
      isIndoor ? Promise.resolve(undefined) : this.getActivityWeather(activity.id).catch(none('weather', null)),
    ]);

    const points = streams as StreamPoints;
    const heat = recorded.includes('heat_strain_index') ? parseHeatStrainStreams(points) : null;
    const temp = recorded.includes('temp') ? parseTemperatureStreams(points) : null;
    let dynamicsMetrics: DynamicsMetrics = {};
    if (dynamicsTypes.length > 0) {
      try {
        dynamicsMetrics = calculateDynamicsMetrics(streams, activity.avg_lr_balance);
      } catch (error) {
        logWarn('Intervals', `Couldn't summarize dynamics streams for ${activity.id}`, error);
      }
    }
    let zwiftSegments: ZwiftSegmentEffort[] = [];
    if (onZwift) {
      try {
        zwiftSegments = zwiftSegmentEfforts(streams, activity.type ?? '');
      } catch (error) {
        logWarn('Intervals', `Couldn't match Zwift segments for ${activity.id}`, error);
      }
    }
    const built = intervalsResponse
      ? this.buildIntervals(intervalsResponse, streams, activity.type ?? '', activity.pool_length ?? undefined)
      : null;
    return {
      heatMetrics: heat ? calculateHeatMetrics(heat.time, heat.heat_strain_index) : null,
      tempMetrics: temp ? calculateTemperatureMetrics(temp.time, temp.temp) : null,
      dynamicsMetrics,
      notes: notes.length > 0 ? notes : undefined,
      intervals: built && built.intervals.length > 0 ? built.intervals : undefined,
      intervalGroups: built && built.groups.length > 0 ? built.groups : undefined,
      zwiftSegments: zwiftSegments.length > 0 ? zwiftSegments : undefined,
      weatherDescription: weather,
      ergWatts: isErgActivity(activity.type ?? '') ? averageErgPower(streams) : undefined,
      notesUnavailable,
      unavailable,
    };
  }

  /**
   * Get notes/messages for a specific activity
   */
  async getActivityNotes(activityId: string): Promise<WorkoutNotesResponse> {
    const messages = await this.fetchActivity<IntervalsRawMessage[]>(
      activityId,
      '/messages'
    );

    // Filter out deleted messages, normalize, and sort chronologically (oldest first)
    const kept = (messages || []).filter((m) => m.deleted === null);
    const authors = await this.resolveAuthors(kept.map((m) => m.athlete_id));
    const notes: WorkoutNote[] = kept
      .map((m, i) => ({
        id: String(m.id),
        author: m.name,
        athlete_id: m.athlete_id,
        written_by: authors[i],
        created: m.created,
        type: m.type,
        content: m.content,
        attachment_url: m.attachment_url ?? undefined,
        attachment_mime_type: m.attachment_mime_type ?? undefined,
      }))
      .sort((a, b) => new Date(a.created).getTime() - new Date(b.created).getTime());

    return {
      activity_id: activityId,
      notes,
    };
  }

  /**
   * Get weather summary for a specific activity.
   * Only relevant for outdoor activities.
   */
  async getActivityWeather(activityId: string): Promise<string | null> {
    const response = await this.fetchActivity<{ description?: string }>(activityId, '/weather-summary');
    // Drop the "-- Intervals icu --" line it starts with.
    return response.description?.replace(/^-- Intervals icu --\n/i, '').trim() ?? null;
  }

  /**
   * Normalize a raw interval from the API
   */
  private normalizeInterval(
    raw: IntervalsRawInterval,
    activityType: string,
    poolLengthM: number | undefined,
    heatStreamData: { time: number[]; heat_strain_index: number[] } | null = null,
    tempStreamData: { time: number[]; temp: number[] } | null = null
  ): WorkoutInterval {
    const distanceKm = raw.distance ? raw.distance / 1000 : undefined;
    const speedKph = raw.average_speed ? raw.average_speed * 3.6 : undefined;
    const elevationGain = raw.total_elevation_gain ? Math.round(raw.total_elevation_gain) : undefined;
    const isSwim = isSwimmingActivity(activityType);

    // Calculate heat metrics for this interval if heat data is available
    let heatMetrics:
      | {
          min_heat_strain_index: number;
          max_heat_strain_index: number;
          median_heat_strain_index: number;
          start_heat_strain_index: number;
          end_heat_strain_index: number;
        }
      | undefined;

    if (heatStreamData && heatStreamData.time.length > 0) {
      // Find indices in the stream data that fall within this interval's time range
      const intervalHSI: number[] = [];
      let startHSI: number | undefined;
      let endHSI: number | undefined;

      for (let i = 0; i < heatStreamData.time.length; i++) {
        const time = heatStreamData.time[i];
        const hsi: number | null = heatStreamData.heat_strain_index[i];
        if (hsi == null) continue; // A gap: nothing was recorded

        if (time >= raw.start_time && time <= raw.end_time) {
          intervalHSI.push(hsi);

          // Capture start HSI (first data point in interval)
          if (startHSI === undefined) {
            startHSI = hsi;
          }
          // Keep updating end HSI (will be last data point in interval)
          endHSI = hsi;
        }
      }

      // Only include metrics if we found data points in this interval
      if (intervalHSI.length > 0) {
        const minHSI = Math.min(...intervalHSI);
        const maxHSI = Math.max(...intervalHSI);

        // Calculate median HSI over non-zero samples only — see
        // calculateHeatMetrics in heat-zones.ts for the rationale. Falls back
        // to 0 when every sample in this interval was zero.
        const positiveHSI = intervalHSI.filter((v) => v > 0);
        let medianHSI = 0;
        if (positiveHSI.length > 0) {
          const sorted = positiveHSI.slice().sort((a, b) => a - b);
          const mid = Math.floor(sorted.length / 2);
          medianHSI = sorted.length % 2 === 0
            ? (sorted[mid - 1] + sorted[mid]) / 2
            : sorted[mid];
        }

        heatMetrics = {
          min_heat_strain_index: Math.round(minHSI * 10) / 10,
          max_heat_strain_index: Math.round(maxHSI * 10) / 10,
          median_heat_strain_index: Math.round(medianHSI * 10) / 10,
          start_heat_strain_index: startHSI !== undefined ? Math.round(startHSI * 10) / 10 : 0,
          end_heat_strain_index: endHSI !== undefined ? Math.round(endHSI * 10) / 10 : 0,
        };
      }
    }

    // Calculate temperature metrics for this interval if temperature data is available
    let tempMetrics:
      | {
          min_ambient_temperature: string;
          max_ambient_temperature: string;
          median_ambient_temperature: string;
          start_ambient_temperature: string;
          end_ambient_temperature: string;
        }
      | undefined;

    if (tempStreamData && tempStreamData.time.length > 0) {
      // Find indices in the stream data that fall within this interval's time range
      const intervalTemp: number[] = [];
      let startTemp: number | undefined;
      let endTemp: number | undefined;

      for (let i = 0; i < tempStreamData.time.length; i++) {
        const time = tempStreamData.time[i];
        const temp: number | null = tempStreamData.temp[i];
        if (temp == null) continue;

        if (time >= raw.start_time && time <= raw.end_time) {
          intervalTemp.push(temp);

          // Capture start temp (first data point in interval)
          if (startTemp === undefined) {
            startTemp = temp;
          }
          // Keep updating end temp (will be last data point in interval)
          endTemp = temp;
        }
      }

      // Only include metrics if we found data points in this interval
      if (intervalTemp.length > 0) {
        const minTemp = Math.min(...intervalTemp);
        const maxTemp = Math.max(...intervalTemp);

        // Calculate median (more robust to outliers)
        const sorted = [...intervalTemp].sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        const medianTemp = sorted.length % 2 === 0
          ? (sorted[mid - 1] + sorted[mid]) / 2
          : sorted[mid];

        tempMetrics = {
          min_ambient_temperature: formatTemperature(minTemp),
          max_ambient_temperature: formatTemperature(maxTemp),
          median_ambient_temperature: formatTemperature(medianTemp),
          start_ambient_temperature: formatTemperature(startTemp ?? 0),
          end_ambient_temperature: formatTemperature(endTemp ?? 0),
        };
      }
    }

    return {
      type: raw.type,
      label: raw.label,
      group_id: raw.group_id,
      start_offset: formatDuration(raw.start_time),
      duration: formatDuration(raw.moving_time),
      distance: distanceKm !== undefined ? formatDistance(distanceKm, isSwim, poolLengthM) : undefined,

      // Power
      average_power: raw.average_watts != null ? formatPower(raw.average_watts) : undefined,
      max_power: raw.max_watts != null ? formatPower(raw.max_watts) : undefined,
      normalized_power:
        raw.weighted_average_watts != null ? formatPower(raw.weighted_average_watts) : undefined,
      power_to_weight:
        raw.average_watts_kg != null ? withUnit(raw.average_watts_kg, 'W/kg', 1) : undefined,
      power_zone: raw.zone,
      intensity_factor: raw.intensity ? roundTo(raw.intensity / 100, 2) : undefined,
      interval_tss: raw.training_load ? Math.round(raw.training_load * 10) / 10 : undefined,

      // Heart rate
      average_hr: raw.average_heartrate ? formatHR(raw.average_heartrate) : undefined,
      max_hr: raw.max_heartrate ? formatHR(raw.max_heartrate) : undefined,
      hr_decoupling: raw.decoupling != null ? formatPercent(raw.decoupling, 1) : undefined,

      // Cadence/stride
      average_cadence:
        raw.average_cadence != null ? formatRecordedCadence(raw.average_cadence, activityType) : undefined,
      stride_length:
        raw.average_stride != null && isStepLikeActivity(activityType)
          ? (isSwim ? formatStrokeLength(raw.average_stride, poolLengthM) : formatStride(raw.average_stride))
          : undefined,

      // Speed (m/s → km/h)
      average_speed: speedKph != null ? formatSpeed(speedKph) : undefined,
      average_pace: formatAveragePace(raw.average_speed, activityType),

      // Elevation
      elevation_gain: elevationGain != null ? formatLength(elevationGain) : undefined,
      average_gradient: raw.average_gradient != null ? `${(raw.average_gradient * 100).toFixed(1)}%` : undefined,

      // W'bal
      wbal_start: raw.wbal_start != null ? formatEnergy(raw.wbal_start) : undefined,
      wbal_end: raw.wbal_end != null ? formatEnergy(raw.wbal_end) : undefined,
      energy_above_ftp:
        raw.joules_above_ftp != null ? formatEnergy(raw.joules_above_ftp) : undefined,

      // Heat metrics (only if heat data available for this interval)
      ...heatMetrics,

      // Temperature metrics (only if temperature data available for this interval)
      ...tempMetrics,
    };
  }

  /**
   * Normalize an interval group from the API
   */
  private normalizeIntervalGroup(
    raw: IntervalsRawGroup,
    activityType: string,
    poolLengthM: number | undefined
  ): IntervalGroup {
    const speedKph = raw.average_speed ? raw.average_speed * 3.6 : undefined;
    const distanceKm = raw.distance ? raw.distance / 1000 : undefined;
    const elevationGain = raw.total_elevation_gain ? Math.round(raw.total_elevation_gain) : undefined;
    const isSwim = isSwimmingActivity(activityType);

    return {
      id: raw.id,
      count: raw.count,
      average_power: raw.average_watts != null ? formatPower(raw.average_watts) : undefined,
      average_hr: raw.average_heartrate ? formatHR(raw.average_heartrate) : undefined,
      average_cadence:
        raw.average_cadence != null ? formatRecordedCadence(raw.average_cadence, activityType) : undefined,
      average_speed: speedKph != null ? formatSpeed(speedKph) : undefined,
      average_pace: formatAveragePace(raw.average_speed, activityType),
      distance: distanceKm != null ? formatDistance(distanceKm, isSwim, poolLengthM) : undefined,
      duration: raw.moving_time != null ? formatDuration(raw.moving_time) : undefined,
      elevation_gain: elevationGain != null ? formatLength(elevationGain) : undefined,
    };
  }

  /**
   * Get Intervals.icu's own totals of activity (and optionally wellness)
   * fields over a date range. Unlike summing the activities list, this
   * includes activities imported from Strava, whose detail the API withholds.
   *
   * @param params.oldest - Local date (YYYY-MM-DD) of the oldest data to include
   * @param params.newest - Local date (YYYY-MM-DD) of the newest data to include, inclusive
   * @param params.activityFields - Activity fields to total, e.g. moving_time, distance
   * @param params.wellnessFields - Wellness fields to total, e.g. restingHR, sleepSecs
   * @param params.groupBy - Row grouping; defaults to 'all' (one row for the range)
   * @param params.type - Intervals.icu activity type; selects the athlete's
   *   sport-settings group that contains it (e.g. 'Ride' also covers VirtualRide)
   */
  async getTotals(params: {
    oldest: string;
    newest: string;
    activityFields?: string[];
    wellnessFields?: string[];
    groupBy?: 'day' | 'week' | 'month' | 'year' | 'all';
    type?: string;
  }): Promise<IntervalsTotals> {
    const query: Record<string, string> = {
      oldest: params.oldest,
      newest: params.newest,
      groupBy: params.groupBy ?? 'all',
    };
    if (params.activityFields?.length) query.activityFields = params.activityFields.join(',');
    if (params.wellnessFields?.length) query.wellnessFields = params.wellnessFields.join(',');
    if (params.type) query.type = params.type;

    const totals = await this.fetch<IntervalsTotals>('/totals', query, {
      operation: 'fetch totals',
    });

    const unknown = [...(totals.unknownActivityFields ?? []), ...(totals.unknownWellnessFields ?? [])];
    if (unknown.length > 0) {
      logWarn('Intervals', `Totals ignored unknown fields: ${unknown.join(', ')}`);
    }
    return totals;
  }

  /**
   * Get fitness metrics (CTL/ATL/TSB) for a date range
   */
  async getFitnessMetrics(
    startDate: string,
    endDate: string
  ): Promise<FitnessMetrics[]> {
    const wellness = await this.fetch<IntervalsWellness[]>('/wellness', {
      oldest: startDate,
      newest: endDate,
    });

    return wellness.map((w) => ({
      date: w.id, // id is the date in YYYY-MM-DD format
      ctl: roundTo(w.ctl, 1),
      atl: roundTo(w.atl, 1),
      tsb: roundTo(w.ctl - w.atl, 1), // Training Stress Balance = CTL - ATL
      ramp_rate: roundTo(w.rampRate, 1),
      ctl_load: roundTo(w.ctlLoad),
      atl_load: roundTo(w.atlLoad),
    }));
  }

  /**
   * Get planned events/workouts from calendar
   */
  async getPlannedEvents(
    startDate: string,
    endDate: string
  ): Promise<PlannedWorkout[]> {
    const events = await this.fetch<IntervalsEvent[]>('/events', {
      oldest: startDate,
      newest: endDate,
      category: 'WORKOUT',
    });

    // Get timezone for date formatting
    const timezone = await this.getAthleteTimezone();

    return events.map((e) => this.normalizePlannedEvent(e, timezone));
  }

  /**
   * Get non-workout calendar annotations (SICK, INJURED, HOLIDAY, NOTE,
   * SEASON_START) whose
   * date span overlaps the given range. The Intervals.icu /events endpoint
   * filters strictly by start_date_local, so a multi-day annotation that began
   * before `rangeStart` would be missed by a naive query. Workaround: extend
   * `oldest` backward by a year and overlap-filter client-side.
   */
  async getAnnotations(rangeStart: string, rangeEnd: string): Promise<Annotation[]> {
    const lookbackStart = subDays(parseISO(rangeStart), ANNOTATION_LOOKBACK_DAYS);
    const oldest = format(lookbackStart, 'yyyy-MM-dd');

    const events = await this.fetch<IntervalsEvent[]>('/events', {
      oldest,
      newest: rangeEnd,
      category: ANNOTATION_API_CATEGORIES.join(','),
    });

    const overlapping = events.filter((e) => {
      const start = e.start_date_local?.slice(0, 10);
      if (!start) return false;
      return start <= rangeEnd && this.lastDayOfAnnotation(e) >= rangeStart;
    });
    const authors = await this.resolveAuthors(overlapping.map((e) => e.created_by_id));
    return overlapping
      .map((e, i) => this.normalizeAnnotation(e, authors[i]))
      .filter((a): a is Annotation => a !== null);
  }

  /**
   * Get weekly targets (TARGET calendar entries) for weeks overlapping the
   * range. A target's date is the first day of its week, so the query starts
   * six days early.
   */
  async getWeeklyTargets(rangeStart: string, rangeEnd: string): Promise<WeeklyTarget[]> {
    const events = await this.fetch<IntervalsEvent[]>('/events', {
      oldest: addDaysToYMD(rangeStart, -6),
      newest: rangeEnd,
      category: 'TARGET',
    });
    return (events ?? [])
      .filter((e) => e.start_date_local)
      .map((e) => {
        const sport = this.activityTypeToSport(e.type);
        return {
          // The numeric event id, which update/delete_calendar_event take.
          id: String(e.id),
          week_start: e.start_date_local.slice(0, 10),
          ...(e.name ? { name: e.name } : {}),
          ...(sport ? { sport } : {}),
          ...(e.load_target ? { load: e.load_target } : {}),
          ...(e.time_target ? { time: formatDuration(e.time_target) } : {}),
          ...(e.distance_target ? { distance: formatDistance(e.distance_target / 1000, sport === 'Swimming') } : {}),
        };
      })
      .sort((a, b) => a.week_start.localeCompare(b.week_start));
  }

  /**
   * Get races (priority A, B, or C) scheduled within the given range. ICU's
   * `category` field carries first-class race priority as `RACE_A`/`RACE_B`/
   * `RACE_C`, so we filter at the API level and map directly.
   *
   * Triathlons are not returned here — ICU has no native multi-leg
   * representation; those come from the TrainerRoad client.
   */
  async getRaces(rangeStart: string, rangeEnd: string): Promise<Race[]> {
    const events = await this.fetch<IntervalsEvent[]>('/events', {
      oldest: rangeStart,
      newest: rangeEnd,
      category: RACE_API_CATEGORIES.join(','),
    });

    const timezone = await this.getAthleteTimezone();

    const races = events
      .map((e) => this.normalizeRace(e, timezone))
      .filter((r): r is Race => r !== null);
    races.sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
    return races;
  }

  private normalizeRace(event: IntervalsEvent, timezone: string): Race | null {
    const apiCategory = event.category as RaceApiCategory | undefined;
    if (!apiCategory || !RACE_PRIORITY_MAP[apiCategory]) {
      return null;
    }
    if (!event.start_date_local) {
      return null;
    }
    return {
      // The numeric event id, which update/delete_calendar_event take.
      id: String(event.id),
      scheduled_for: localStringToISO8601WithTimezone(event.start_date_local, timezone),
      name: event.name,
      description: event.description,
      sport: this.activityTypeToSport(event.type) ?? 'Other',
      priority: RACE_PRIORITY_MAP[apiCategory],
    };
  }

  /** The calendar notes one account created that overlap a date range, in full. */
  async getNotesBy(authorId: string, rangeStart: string, rangeEnd: string): Promise<IntervalsNote[]> {
    const events = await this.fetch<IntervalsEvent[]>('/events', {
      // A note for the week is dated its Monday alone.
      oldest: addDaysToYMD(rangeStart, -6),
      newest: rangeEnd,
      category: 'NOTE',
    });
    return events
      .filter((e) => e.created_by_id != null && normalizeAthleteId(e.created_by_id) === authorId)
      .map((e) => ({
        id: String(e.id),
        external_id: e.external_id ?? undefined,
        name: e.name,
        description: e.description ?? undefined,
        start_date: e.start_date_local.slice(0, 10),
        end_date: this.lastDayOfAnnotation(e),
        updated: e.updated ?? undefined,
      }))
      .filter((note) => note.start_date <= rangeEnd && note.end_date >= rangeStart);
  }

  /**
   * The last day an annotation covers. Intervals.icu gives a note for the
   * whole week the dates of its first day alone, so it runs to that Sunday.
   */
  private lastDayOfAnnotation(event: IntervalsEvent): string {
    const lastDay = lastDayOfEvent(event.start_date_local, event.end_date_local);
    if (!event.for_week) return lastDay;
    const sunday = addDaysToYMD(mondayOf(event.start_date_local.slice(0, 10)), 6);
    return sunday > lastDay ? sunday : lastDay;
  }

  private normalizeAnnotation(event: IntervalsEvent, writtenBy: NoteAuthor | undefined): Annotation | null {
    const apiCategory = event.category as AnnotationApiCategory | undefined;
    if (!apiCategory || !ANNOTATION_CATEGORY_MAP[apiCategory]) {
      return null;
    }
    const start = event.start_date_local.slice(0, 10);
    const lastDay = this.lastDayOfAnnotation(event);
    const availability = event.training_availability
      ? TRAINING_AVAILABILITY_MAP[event.training_availability]
      : undefined;
    return {
      // The numeric event id, not `uid`: the update/delete tools pass this to
      // /events/{eventId}, which only accepts the numeric id.
      id: String(event.id),
      category: ANNOTATION_CATEGORY_MAP[apiCategory],
      name: event.name,
      // The coach's notes are long and many: a year's review would carry
      // dozens, so these come with their title only.
      description: writtenBy === 'coach' ? undefined : event.description,
      start_date: start,
      end_date: lastDay !== start ? lastDay : undefined,
      training_availability: availability,
      written_by: writtenBy,
    };
  }

  /**
   * Get today's fitness metrics using the athlete's timezone.
   */
  async getTodayFitness(): Promise<FitnessMetrics | null> {
    const timezone = await this.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);
    const metrics = await this.getFitnessMetrics(today, today);
    return metrics.length > 0 ? metrics[0] : null;
  }

  /**
   * Convert raw wellness data from API to WellnessData type.
   * Only includes fields that have non-null values.
   */
  private mapWellnessData(data: IntervalsWellness): WellnessData {
    const result: WellnessData = {};

    // Weight
    if (data.weight != null) {
      result.weight = formatWeight(data.weight);
    }

    // Heart rate and HRV
    if (data.restingHR != null) {
      result.resting_hr = formatHR(data.restingHR);
    }
    if (data.hrv != null) {
      result.hrv = formatHRV(data.hrv);
    }
    if (data.hrvSDNN != null) {
      result.hrv_sdnn = formatHRV(data.hrvSDNN);
    }

    // Menstrual cycle
    if (data.menstrualPhase != null) {
      result.menstrual_phase = data.menstrualPhase;
    }
    if (data.menstrualPhasePredicted != null) {
      result.menstrual_phase_predicted = data.menstrualPhasePredicted;
    }

    // Nutrition
    if (data.kcalConsumed != null) {
      result.calories_consumed = formatCalories(data.kcalConsumed);
    }
    if (data.carbohydrates != null) {
      result.carbs = withUnit(data.carbohydrates, 'g');
    }
    if (data.protein != null) {
      result.protein = withUnit(data.protein, 'g');
    }
    if (data.fatTotal != null) {
      result.fat_total = withUnit(data.fatTotal, 'g');
    }

    // Sleep
    if (data.sleepSecs != null) {
      result.sleep_duration = formatDuration(data.sleepSecs);
    }
    if (data.sleepScore != null) {
      result.sleep_score = data.sleepScore;
    }
    if (data.sleepQuality != null) {
      const formatted = formatSleepQuality(data.sleepQuality);
      if (formatted) result.sleep_quality = formatted;
    }
    if (data.avgSleepingHR != null) {
      result.avg_sleeping_hr = formatHR(data.avgSleepingHR);
    }

    // Subjective metrics (1-4 scale)
    if (data.soreness != null) {
      const formatted = formatSoreness(data.soreness);
      if (formatted) result.soreness = formatted;
    }
    if (data.fatigue != null) {
      const formatted = formatFatigue(data.fatigue);
      if (formatted) result.fatigue = formatted;
    }
    if (data.stress != null) {
      const formatted = formatStress(data.stress);
      if (formatted) result.stress = formatted;
    }
    if (data.mood != null) {
      const formatted = formatMood(data.mood);
      if (formatted) result.mood = formatted;
    }
    if (data.motivation != null) {
      const formatted = formatMotivation(data.motivation);
      if (formatted) result.motivation = formatted;
    }
    if (data.injury != null) {
      const formatted = formatInjury(data.injury);
      if (formatted) result.injury = formatted;
    }
    if (data.hydration != null) {
      const formatted = formatHydration(data.hydration);
      if (formatted) result.hydration = formatted;
    }

    // Vitals
    if (data.spO2 != null) {
      result.spo2 = formatPercent(data.spO2, 1);
    }
    if (data.systolic != null && data.diastolic != null) {
      result.blood_pressure = formatBP(data.systolic, data.diastolic);
    }
    if (data.hydrationVolume != null) {
      result.hydration_volume = withUnit(data.hydrationVolume, 'ml');
    }
    if (data.respiration != null) {
      result.respiration = withUnit(data.respiration, 'breaths/min', 1);
    }

    // Readiness and body composition
    if (data.readiness != null) {
      result.readiness = data.readiness;
    }
    if (data.baevskySI != null) {
      result.baevsky_si = data.baevskySI;
    }
    if (data.bloodGlucose != null) {
      result.blood_glucose = withUnit(data.bloodGlucose, 'mg/dL');
    }
    if (data.lactate != null) {
      result.lactate = withUnit(data.lactate, 'mmol/L', 1);
    }
    if (data.bodyFat != null) {
      result.body_fat = formatPercent(data.bodyFat, 1);
    }
    if (data.abdomen != null) {
      result.abdomen = withUnit(data.abdomen, 'cm', 1);
    }
    if (data.vo2max != null) {
      result.vo2max = formatVO2max(data.vo2max);
    }

    // Activity and notes
    if (data.steps != null) {
      result.steps = data.steps;
    }
    // Cleared comments can be stored as an empty string.
    if (data.comments?.trim()) {
      result.comments = data.comments;
    }

    // Custom metrics
    if (data.CoreHeatAdaptationScore != null) {
      result.heat_adaptation_score = formatPercent(data.CoreHeatAdaptationScore);
    }

    return result;
  }

  /**
   * Check if wellness data has any meaningful fields set.
   */
  private hasWellnessData(data: WellnessData): boolean {
    return Object.keys(data).length > 0;
  }

  /**
   * Attach a `sources` map to a wellness object, labeling each present output
   * field with its configured provider (garmin/whoop/oura). Mutates and
   * returns the input. Skips fields with no configured source (likely manual
   * entry); skips the entire `sources` field when no providers contribute.
   * The `date` key on `DailyWellness` is excluded since it's not a metric.
   */
  private async attachWellnessSources<T extends WellnessData>(wellness: T): Promise<T> {
    let sourceMap: Record<string, 'garmin' | 'whoop' | 'oura'>;
    try {
      sourceMap = await this.fetchWellnessSourcesCached();
    } catch (error) {
      // Source attribution is best-effort: never let a profile-fetch failure
      // sink the whole wellness call. Surface the wellness data without sources.
      logWarn('Intervals', 'Error fetching wellness source configuration', error);
      return wellness;
    }
    const sources: Record<string, string> = {};
    for (const key of Object.keys(wellness)) {
      if (key === 'date' || key === 'sources') continue;
      const source = sourceMap[key];
      if (source) sources[key] = source;
    }
    if (wellness.heat_adaptation_score != null && !sources.heat_adaptation_score) {
      sources.heat_adaptation_score = 'core body temperature sensor';
    }
    if (Object.keys(sources).length > 0) {
      wellness.sources = sources;
    }
    return wellness;
  }

  /**
   * Get today's wellness data using the athlete's timezone.
   * Uses the single-date endpoint which returns actual values.
   */
  async getTodayWellness(): Promise<WellnessData | null> {
    const timezone = await this.getAthleteTimezone();
    const today = getTodayInTimezone(timezone);

    try {
      // Use single-date endpoint - returns actual values, not null
      const data = await this.fetch<IntervalsWellness>(`/wellness/${today}`);
      const wellness = this.mapWellnessData(data);
      const customFields = await this.resolveWellnessCustomFields(data);
      if (customFields) wellness.custom_fields = customFields;
      if (!this.hasWellnessData(wellness)) return null;
      return await this.attachWellnessSources(wellness);
    } catch (error) {
      // A 404 means no record for today; anything else is a real failure,
      // which callers report as such rather than as an empty day.
      if (error instanceof IntervalsApiError && error.statusCode === 404) return null;
      throw error;
    }
  }

  /**
   * The raw wellness record for a date, as Intervals.icu stores it (custom
   * fields included). Errors propagate, so callers never mistake a failed
   * read for an empty record.
   */
  async getWellnessRecord(date: string): Promise<Record<string, unknown>> {
    return (await this.fetch<Record<string, unknown>>(`/wellness/${date}`)) ?? {};
  }

  /**
   * Update wellness fields for a specific date.
   * PUT /api/v1/athlete/{id}/wellness/{date}
   *
   * Only fields present in `updates` are changed; everything else on the
   * record is left intact.
   */
  async updateWellness(
    date: string,
    updates: Partial<IntervalsWellness> | Record<string, unknown>
  ): Promise<IntervalsWellness> {
    return this.putJson<IntervalsWellness>(
      `/wellness/${date}`,
      updates,
      { operation: 'update wellness', resource: `wellness ${date}` }
    );
  }

  /**
   * Get wellness trends for a date range.
   * Includes entries that have any wellness data, not just weight.
   */
  async getWellnessTrends(startDate: string, endDate: string): Promise<WellnessTrends> {
    const wellness = await this.fetch<IntervalsWellness[]>('/wellness', {
      oldest: startDate,
      newest: endDate,
    });

    // Map all entries and filter to only those with wellness data
    const withCustomFields = await Promise.all(
      wellness.map(async (w) => {
        const customFields = await this.resolveWellnessCustomFields(w);
        return {
          date: w.id,
          ...this.mapWellnessData(w),
          ...(customFields ? { custom_fields: customFields } : {}),
        };
      })
    );
    const mapped: DailyWellness[] = withCustomFields.filter((w) => Object.keys(w).length > 1); // More than just 'date'

    // Attach per-day source map. The provider-keys config is constant for the
    // range (one HTTP call, memoized), but the *present-fields* subset varies
    // per day, so build the per-day map individually.
    const data = await Promise.all(mapped.map((entry) => this.attachWellnessSources(entry)));

    return {
      period: buildPeriod(startDate, endDate),
      data,
    };
  }

  /**
   * Values of the athlete's custom activity fields on this activity, by
   * display name, leaving out the ones emitted under their own names. Custom
   * field codes are PascalCase while built-in fields are snake_case, so the
   * field definitions are only fetched when such a key is present.
   */
  private async resolveActivityCustomFields(
    activity: IntervalsActivity
  ): Promise<Array<{ name: string; value: string | number | boolean }> | undefined> {
    const raw = activity as unknown as Record<string, unknown>;
    const candidates = Object.keys(raw).filter(
      (key) => /^[A-Z][A-Za-z0-9]*$/.test(key) && !MAPPED_ACTIVITY_CUSTOM_FIELDS.has(key) && raw[key] != null
    );
    if (candidates.length === 0) return undefined;

    return customFieldValues(raw, candidates, await this.getActivityCustomFields());
  }

  /**
   * Values of the athlete's custom wellness fields on a wellness record, by
   * display name, leaving out the ones emitted under their own names.
   */
  private async resolveWellnessCustomFields(
    wellness: IntervalsWellness
  ): Promise<Array<{ name: string; value: string | number | boolean }> | undefined> {
    const raw = wellness as unknown as Record<string, unknown>;
    const candidates = Object.keys(raw).filter(
      (key) => /^[A-Z][A-Za-z0-9]*$/.test(key) && !(key in WELLNESS_API_TO_OUTPUT_KEY) && raw[key] != null
    );
    if (candidates.length === 0) return undefined;
    try {
      return customFieldValues(raw, candidates, await this.getWellnessCustomFields());
    } catch (error) {
      logWarn('Intervals', 'Error fetching custom wellness fields; wellness will omit custom_fields', error);
      return undefined;
    }
  }

  /**
   * The name of an activity's gear. Activities usually carry only the gear's
   * id, so the name comes from the athlete's gear list (cached).
   */
  private async resolveGearName(gear: IntervalsActivity['gear']): Promise<string | undefined> {
    if (!gear) return undefined;
    if (gear.name) return gear.name;
    if (!gear.id) return undefined;
    try {
      const list = await this.fetchGearCached();
      return (list ?? []).find((g) => g.id === gear.id)?.name || undefined;
    } catch (error) {
      logWarn('Intervals', 'Error fetching gear; activity will omit gear', error);
      return undefined;
    }
  }

  private async normalizeActivity(
    activity: IntervalsActivity,
    options?: { skipExpensiveCalls?: boolean }
  ): Promise<NormalizedWorkout> {
    // Check if this is a Strava-only workout that's not available via the API
    const isStravaOnly = activity.source === 'STRAVA' && activity._note !== undefined;

    if (isStravaOnly) {
      // Return minimal workout data for Strava-only activities
      // We only have basic metadata - no workout details are available
      const timezone = await this.getAthleteTimezone();
      return {
        id: activity.id,
        start_time: activityStartTime(activity, timezone),
        // The stub still carries the type and name, which is enough to bucket
        // it by sport (e.g. in activity totals).
        ...(activity.type ? { activity_type: normalizeActivityType(activity.type) } : {}),
        ...(activity.name ? { name: activity.name } : {}),
        source: 'strava',
        unavailable: true,
        unavailable_reason: activity._note || 'This workout data is not available via the API',
      } as NormalizedWorkout;
    }

    const app = virtualApp(activity);
    const isVirtual = activity.type?.toLowerCase().includes('virtual') || app === 'Zwift' || app === 'Rouvy';
    const isIndoor = activity.trainer === true || isVirtual;
    // Everything that takes a call, in parallel. The expensive details are
    // skipped for bulk operations like activity totals.
    const [sportSettings, gearName, timezone, customFields, details] = await Promise.all([
      this.getSportSettings(),
      this.resolveGearName(activity.gear),
      this.getAthleteTimezone(),
      this.resolveActivityCustomFields(activity),
      options?.skipExpensiveCalls ? Promise.resolve(null) : this.fetchActivityDetails(activity, isIndoor),
    ]);
    const matchingSport = this.findMatchingSportSettings(activity.type, sportSettings);

    // Calculate coasting percentage if we have both values
    const coastingPercentage =
      activity.coasting_time && activity.moving_time
        ? (activity.coasting_time / activity.moving_time) * 100
        : undefined;

    // Convert speed from m/s to km/h
    const avgSpeedKph = activity.average_speed
      ? activity.average_speed * 3.6
      : undefined;
    const maxSpeedKph = activity.max_speed
      ? activity.max_speed * 3.6
      : undefined;

    // GAP arrives as a gradient-adjusted *speed* in m/s (like every other
    // Intervals.icu pace field); invert it to sec/km for pace formatting.
    const gapSecPerKm = activity.gap ? 1000 / activity.gap : undefined;

    // Pool length (in meters) drives the unit choice for swim distances:
    // SCY/LCY pools (≈22.86m or ≈45.72m) emit yards, SCM/LCM and unknown emit meters.
    const poolLengthM = activity.pool_length ?? undefined;

    // Determine if this is a swimming activity for unit formatting
    const isSwim = activity.type ? isSwimmingActivity(activity.type) : false;

    // Calculate duration in seconds
    const durationSeconds = activity.moving_time ?? activity.elapsed_time ?? 0;

    // Calculate distance in km
    const distanceKm = activity.distance ? activity.distance / 1000 : undefined;

    // Normalize threshold pace if available
    // Note: pace_units is not returned by the API for activities, so we use sport settings
    let thresholdPaceHuman: string | undefined;
    let thresholdPaceValue: number | undefined;
    let paceUnits: string | undefined;
    if (activity.threshold_pace) {
      // Use pace_units from sport settings (API doesn't return it for activities)
      paceUnits = matchingSport?.pace_units;
      if (paceUnits) {
        // Keep the raw speed (m/s) for the zone math; format it for display.
        thresholdPaceValue = activity.threshold_pace;
        thresholdPaceHuman = this.formatPaceValue(thresholdPaceValue, paceUnits);
      }
    }

    // Normalize power zone times to our format
    const powerZoneTimes = activity.icu_zone_times?.map((zt) => ({
      zone_id: zt.id,
      seconds: zt.secs,
    }));

    // Normalize zones using sport settings zone names and merge in time data
    const hrZones = this.normalizeActivityHRZones(
      activity.icu_hr_zones,
      matchingSport?.hr_zone_names,
      matchingSport?.max_hr,
      activity.icu_hr_zone_times
    );
    const powerZones = this.normalizeActivityPowerZones(
      activity.icu_power_zones,
      matchingSport?.power_zone_names,
      activity.icu_ftp,
      powerZoneTimes
    );
    // Sweet Spot overlaps the Tempo/Threshold zones, so it's reported on its
    // own rather than as an extra power-zone entry (which would make the
    // zone times sum to more than the activity duration).
    const sweetSpotSeconds = activity.icu_zone_times?.find((zt) => zt.id === 'SS')?.secs;
    const paceZones = this.normalizeActivityPaceZones(
      activity.pace_zones,
      matchingSport?.pace_zone_names,
      thresholdPaceValue,
      paceUnits,
      activity.pace_zone_times
    );

    const heatMetrics = details?.heatMetrics ?? null;
    const tempMetrics = details?.tempMetrics ?? null;
    const dynamicsMetrics: DynamicsMetrics = details?.dynamicsMetrics ?? {};
    const notes = details?.notes;
    const intervals = details?.intervals;
    const intervalGroups = details?.intervalGroups;
    const weatherDescription = details?.weatherDescription;

    const activityType = activity.type ?? '';
    const normalizedPowerVal = activity.icu_weighted_avg_watts ?? activity.weighted_avg_watts;
    const averagePowerVal = activity.icu_average_watts ?? activity.average_watts ?? details?.ergWatts;
    const variabilityIndex = activity.icu_variability_index ?? activity.variability_index;
    const efficiencyFactor = activity.icu_efficiency_factor ?? activity.efficiency_factor;
    const ctlAtActivity = activity.icu_ctl ?? activity.ctl;
    const atlAtActivity = activity.icu_atl ?? activity.atl;
    const joulesTotal = activity.icu_joules ?? activity.joules;

    // Key order is reading order for the model: identity and headline
    // numbers first, then load, power, heart rate, pace, zones, conditions,
    // athlete context, and links last. `load` is not emitted separately: it is
    // the same icu_training_load value as `tss`.
    return {
      // Identity
      id: activity.id,
      start_time: activityStartTime(activity, timezone),
      local_start_time: localStartTime(activity, timezone),
      end_time: activityEndTime(activity, timezone),
      activity_type: activity.type ? normalizeActivityType(activity.type) : 'Other',
      name: activity.name,
      description: activity.description,
      // is_indoor: true if trainer flag is set, OR it was done in a virtual world
      is_indoor: isIndoor,
      virtual_app: isIndoor ? app : undefined,
      location: customText(activity.Location),
      // Only flag commutes/races; `false` on every other activity is noise.
      is_commute: activity.commute || undefined,
      is_race: activity.race || undefined,

      // Headline
      duration: formatDuration(durationSeconds),
      distance: distanceKm !== undefined ? formatDistance(distanceKm, isSwim, poolLengthM) : undefined,
      elevation_gain: activity.total_elevation_gain != null
        ? formatLength(activity.total_elevation_gain)
        : undefined,
      elevation_loss: activity.total_elevation_loss != null
        ? formatLength(activity.total_elevation_loss)
        : undefined,
      calories: activity.calories != null ? formatCalories(activity.calories) : undefined,

      // Load, intensity, and perceived effort
      tss: activity.icu_training_load,
      // icu_intensity comes back as a percentage (e.g. 73.45 means 73.45% =
      // IF 0.73), so divide by 100 to normalize to the decimal form everyone
      // else uses. Matches the per-interval normalization in normalizeInterval.
      intensity_factor: activity.icu_intensity != null ? roundTo(activity.icu_intensity / 100, 2) : undefined,
      power_load: activity.power_load,
      hr_load: activity.hr_load,
      pace_load: activity.pace_load ?? undefined,
      trimp: roundTo(activity.trimp),
      session_rpe: roundTo(activity.session_rpe),
      icu_strain_score: roundTo(activity.strain_score),
      rpe: (() => {
        const v = this.pickHighestRpe(activity.rpe, activity.icu_rpe);
        return v != null ? formatRpe(v) : undefined;
      })(),
      feel: activity.feel != null ? formatFeel(activity.feel) : undefined,
      coach_rating: activity.coach_tick != null ? formatCoachTick(activity.coach_tick) : undefined,
      compliance: activity.compliance != null ? formatPercent(activity.compliance) : undefined,
      interval_summary: activity.interval_summary,

      // Power (handle both API field naming conventions)
      normalized_power: normalizedPowerVal != null ? formatPower(normalizedPowerVal) : undefined,
      average_power: averagePowerVal != null ? formatPower(averagePowerVal) : undefined,
      variability_index: roundTo(variabilityIndex, 2),
      work: joulesTotal != null ? formatEnergyKJ(joulesTotal / 1000) : undefined,
      work_above_ftp:
        activity.icu_joules_above_ftp != null ? formatEnergyKJ(activity.icu_joules_above_ftp / 1000) : undefined,
      max_wbal_depletion:
        activity.icu_max_wbal_depletion != null ? formatEnergyKJ(activity.icu_max_wbal_depletion / 1000) : undefined,
      ftp: activity.icu_ftp != null ? formatPower(activity.icu_ftp) : undefined,
      eftp: activity.icu_eftp != null ? formatPower(activity.icu_eftp) : undefined,
      activity_eftp: activity.icu_pm_ftp != null ? formatPower(activity.icu_pm_ftp) : undefined,
      activity_cp: activity.icu_pm_cp != null ? formatPower(activity.icu_pm_cp) : undefined,
      w_prime: activity.icu_pm_w_prime != null ? formatEnergyKJ(activity.icu_pm_w_prime / 1000) : undefined,
      pmax: activity.icu_pm_p_max != null ? formatPower(activity.icu_pm_p_max) : undefined,
      polarization_index: roundTo(activity.polarization_index, 2),
      rolling_ftp: activity.icu_rolling_ftp != null ? formatPower(activity.icu_rolling_ftp) : undefined,
      rolling_ftp_delta:
        activity.icu_rolling_ftp_delta != null ? formatPower(activity.icu_rolling_ftp_delta) : undefined,
      coasting_time: activity.coasting_time != null
        ? formatDuration(activity.coasting_time)
        : undefined,
      coasting_percentage: coastingPercentage != null ? formatPercent(coastingPercentage, 1) : undefined,

      // Heart rate and aerobic efficiency
      average_heart_rate: activity.average_heartrate != null ? formatHR(activity.average_heartrate) : undefined,
      max_heart_rate: activity.max_heartrate != null ? formatHR(activity.max_heartrate) : undefined,
      lthr: activity.lthr != null ? formatHR(activity.lthr) : undefined,
      hrrc: activity.hrrc != null ? formatHR(activity.hrrc) : undefined,
      // Intervals.icu `decoupling` is aerobic (Pw:HR / Pa:HR) decoupling, as a percentage
      hr_decoupling: activity.decoupling != null ? formatPercent(activity.decoupling, 1) : undefined,
      efficiency_factor: roundTo(efficiencyFactor, 2),
      power_hr_z2: roundTo(activity.icu_power_hr_z2, 2),
      power_hr_z2_time:
        activity.icu_power_hr_z2_mins != null ? formatDuration(activity.icu_power_hr_z2_mins * 60) : undefined,
      cadence_z2:
        activity.icu_cadence_z2 != null ? formatRecordedCadence(activity.icu_cadence_z2, activityType) : undefined,

      // Speed, pace, cadence, stride
      average_speed: avgSpeedKph != null ? formatSpeed(avgSpeedKph) : undefined,
      max_speed: maxSpeedKph != null ? formatSpeed(maxSpeedKph) : undefined,
      // From the distance and moving time: `average_speed` counts pauses in the
      // recording, such as the rest between intervals.
      average_pace: isErgActivity(activityType) && activity.distance && activity.moving_time
        ? formatAveragePace(activity.distance / activity.moving_time, activityType)
        : undefined,
      gap: gapSecPerKm != null ? formatPace(gapSecPerKm, isSwim) : undefined,
      threshold_pace: thresholdPaceHuman,
      average_cadence:
        activity.average_cadence != null ? formatRecordedCadence(activity.average_cadence, activityType) : undefined,
      max_cadence:
        activity.max_cadence != null ? formatRecordedCadence(activity.max_cadence, activityType) : undefined,
      // For swims the value is per-stroke distance; the unit follows the pool.
      average_stride: activity.average_stride != null && isStepLikeActivity(activityType)
        ? (isSwim ? formatStrokeLength(activity.average_stride, poolLengthM) : formatStride(activity.average_stride))
        : undefined,

      // Swimming (pool swims) and FORM Goggles scores (0-100, higher is better)
      pool_length: poolLengthM != null ? formatPoolLength(poolLengthM) : undefined,
      lengths: activity.lengths,
      form_score: activity.FormScore,
      form_head_pitch: activity.FormHeadPitch,
      form_peak_head_roll: activity.FormPeakHeadRoll,
      form_time_to_neutral: activity.FormTimeToNeutral,
      form_set_pacing: activity.FormSetPacing,
      form_interval_pacing: activity.FormIntervalPacing,

      // The athlete's other custom activity fields, by display name
      custom_fields: customFields,

      // Zones (as of the activity) and heat strain
      hr_zones: hrZones,
      power_zones: powerZones,
      sweet_spot_time: powerZones && sweetSpotSeconds ? formatDuration(sweetSpotSeconds) : undefined,
      pace_zones: paceZones,
      heat_zones: heatMetrics?.zones,
      max_heat_strain_index: heatMetrics?.max_heat_strain_index,
      median_heat_strain_index: heatMetrics?.median_heat_strain_index,
      median_core_temperature: dynamicsMetrics.median_core_temperature,
      max_core_temperature: dynamicsMetrics.max_core_temperature,
      median_skin_temperature: dynamicsMetrics.median_skin_temperature,
      average_respiration_rate: dynamicsMetrics.average_respiration_rate,
      running_dynamics: dynamicsMetrics.running_dynamics,
      pedaling: dynamicsMetrics.pedaling,

      // Conditions: weather (outdoor, single-activity requests), ambient temperature, altitude
      weather_description: weatherDescription,
      min_ambient_temperature:
        tempMetrics?.min_ambient_temperature != null ? formatTemperature(tempMetrics.min_ambient_temperature) : undefined,
      max_ambient_temperature:
        tempMetrics?.max_ambient_temperature != null ? formatTemperature(tempMetrics.max_ambient_temperature) : undefined,
      median_ambient_temperature:
        tempMetrics?.median_ambient_temperature != null ? formatTemperature(tempMetrics.median_ambient_temperature) : undefined,
      start_ambient_temperature:
        tempMetrics?.start_ambient_temperature != null ? formatTemperature(tempMetrics.start_ambient_temperature) : undefined,
      end_ambient_temperature:
        tempMetrics?.end_ambient_temperature != null ? formatTemperature(tempMetrics.end_ambient_temperature) : undefined,
      average_altitude: activity.average_altitude != null ? formatLength(activity.average_altitude) : undefined,
      min_altitude: activity.min_altitude != null ? formatLength(activity.min_altitude) : undefined,
      max_altitude: activity.max_altitude != null ? formatLength(activity.max_altitude) : undefined,

      // Fueling
      carbs_used: activity.carbs_used != null ? formatMass(activity.carbs_used) : undefined,
      carbs_intake: activity.carbs_ingested != null ? formatMass(activity.carbs_ingested) : undefined,
      carb_intake_rate: formatCarbIntakeRate(activity.carbs_ingested, activity.elapsed_time ?? activity.moving_time),

      // Athlete state at the time of the activity
      ctl_at_activity: roundTo(ctlAtActivity, 1),
      atl_at_activity: roundTo(atlAtActivity, 1),
      tsb_at_activity:
        ctlAtActivity != null && atlAtActivity != null ? roundTo(ctlAtActivity - atlAtActivity, 1) : undefined,
      weight: activity.icu_weight != null ? formatWeight(activity.icu_weight) : undefined,
      resting_hr: activity.icu_resting_hr != null ? formatHR(activity.icu_resting_hr) : undefined,

      // Notes and detailed intervals (single-activity requests only)
      notes,
      ...(details?.notesUnavailable ? { notes_unavailable: true } : {}),
      ...(details?.unavailable.length ? { unavailable_details: details.unavailable } : {}),
      intervals,
      interval_groups: intervalGroups,
      zwift_segments: details?.zwiftSegments,

      // Equipment and labels
      gear: gearName,
      device: activity.device_name || undefined,
      tags: activity.tags?.length ? activity.tags : undefined,

      // Provenance and links
      source: 'intervals.icu',
      intervals_icu_url: `https://intervals.icu/activities/${activity.id}`,
      garmin_connect_url:
        activity.source === 'GARMIN_CONNECT' && activity.external_id
          ? `https://connect.garmin.com/modern/activity/${activity.external_id}`
          : undefined,
      zwift_url:
        activity.source === 'ZWIFT' && activity.external_id
          ? `https://www.zwift.com/activity/${activity.external_id}`
          : undefined,
      strava_url: activity.strava_id
        ? `https://www.strava.com/activities/${activity.strava_id}`
        : undefined,
    };
  }

  /**
   * Pick the highest RPE value from multiple sources.
   * Returns undefined if neither is present.
   */
  private pickHighestRpe(rpe?: number, icuRpe?: number): number | undefined {
    if (rpe !== undefined && icuRpe !== undefined) {
      return Math.max(rpe, icuRpe);
    }
    return icuRpe ?? rpe;
  }

  /**
   * Convert activity type to sport (ActivityType)
   * Uses normalizeActivityType for consistent mapping across platforms
   */
  private activityTypeToSport(type: string | undefined): ActivityType | undefined {
    if (!type) return undefined;
    const normalized = normalizeActivityType(type);
    // Return the normalized type (could be Cycling, Running, Swimming, Skiing, etc.)
    // Only return undefined if we truly can't determine the type
    return normalized === 'Other' ? undefined : normalized;
  }

  private normalizePlannedEvent(event: IntervalsEvent, timezone: string): PlannedWorkout {
    // Calculate duration in seconds
    const durationSeconds = event.moving_time;

    return {
      // The numeric event id, not `uid`: the update/delete tools pass this to
      // /events/{eventId}, which only accepts the numeric id.
      id: String(event.id),
      scheduled_for: localStringToISO8601WithTimezone(event.start_date_local, timezone),
      name: event.name,
      description: event.description,
      expected_tss: event.icu_training_load,
      // icu_intensity is a percentage (e.g. 85 = IF 0.85), as on activities;
      // normalize to the ratio TrainerRoad workouts use.
      expected_if: event.icu_intensity != null ? event.icu_intensity / 100 : undefined,
      expected_duration: durationSeconds != null
        ? formatDuration(durationSeconds)
        : undefined,
      sport: this.activityTypeToSport(event.type),
      source: 'intervals.icu',
      tags: event.tags,
      external_id: event.external_id,
      trainerroad_uid: mirroredTrainerRoadUid(event),
    };
  }

  // ============================================
  // Training Load Trends
  // ============================================

  /**
   * Get training load trends (CTL/ATL/TSB over time)
   * @param startDate - Start date (YYYY-MM-DD) of the analysis range
   * @param endDate - End date (YYYY-MM-DD) of the analysis range
   */
  async getTrainingLoadTrends(startDate: string, endDate: string): Promise<TrainingLoadTrends> {
    const wellness = await this.fetch<IntervalsWellness[]>('/wellness', {
      oldest: startDate,
      newest: endDate,
    });

    const data: DailyTrainingLoad[] = wellness.map((w) => {
      const eftp = estimatedFtpBySport(w.sportInfo);
      return {
        date: w.id, // id is the date in YYYY-MM-DD format
        ctl: w.ctl,
        atl: w.atl,
        tsb: w.ctl - w.atl,
        ramp_rate: w.rampRate,
        ctl_load: w.ctlLoad,
        atl_load: w.atlLoad,
        ...(eftp ? { eftp } : {}),
      };
    });

    // Calculate summary from unrounded values, then round the daily series
    const summary: TrainingLoadSummary = this.calculateTrainingLoadSummary(data);
    const latestEftp = [...data].reverse().find((d) => d.eftp)?.eftp;
    if (latestEftp) summary.current_eftp = latestEftp;
    const roundedData: DailyTrainingLoad[] = data.map((d) => ({
      ...d,
      ctl: roundTo(d.ctl, 1),
      atl: roundTo(d.atl, 1),
      tsb: roundTo(d.tsb, 1),
      ramp_rate: roundTo(d.ramp_rate, 1),
      ctl_load: roundTo(d.ctl_load),
      atl_load: roundTo(d.atl_load),
    }));

    return {
      period: buildPeriod(startDate, endDate),
      sport: 'all',
      summary,
      data: roundedData,
    };
  }

  private calculateTrainingLoadSummary(
    data: DailyTrainingLoad[]
  ): TrainingLoadSummary {
    if (data.length === 0) {
      return {
        current_ctl: 0,
        current_atl: 0,
        current_tsb: 0,
        ctl_trend: 'stable',
        avg_ramp_rate: 0,
        peak_ctl: 0,
        peak_ctl_date: '',
        acwr: 0,
        acwr_status: 'low_risk',
      };
    }

    const latest = data[data.length - 1];
    const currentCtl = latest.ctl;
    const currentAtl = latest.atl;
    const currentTsb = latest.tsb;

    // Calculate CTL trend (compare last 7 days vs previous 7)
    let ctlTrend: CTLTrend = 'stable';
    if (data.length >= 14) {
      const recent7 = data.slice(-7);
      const previous7 = data.slice(-14, -7);
      const recentAvg =
        recent7.reduce((sum, d) => sum + d.ctl, 0) / recent7.length;
      const previousAvg =
        previous7.reduce((sum, d) => sum + d.ctl, 0) / previous7.length;
      const diff = recentAvg - previousAvg;
      if (diff > 2) ctlTrend = 'increasing';
      else if (diff < -2) ctlTrend = 'decreasing';
    }

    // Average ramp rate
    const rampRates = data
      .filter((d) => d.ramp_rate !== undefined)
      .map((d) => d.ramp_rate!);
    const avgRampRate =
      rampRates.length > 0
        ? rampRates.reduce((sum, r) => sum + r, 0) / rampRates.length
        : 0;

    // Peak CTL
    let peakCtl = 0;
    let peakCtlDate = '';
    for (const d of data) {
      if (d.ctl > peakCtl) {
        peakCtl = d.ctl;
        peakCtlDate = d.date;
      }
    }

    // ACWR (Acute:Chronic Workload Ratio)
    const acwr = currentCtl > 0 ? currentAtl / currentCtl : 0;

    // Determine ACWR status
    let acwrStatus: ACWRStatus;
    if (acwr < 0.8) {
      acwrStatus = 'low_risk'; // Undertrained
    } else if (acwr <= 1.3) {
      acwrStatus = 'optimal'; // Sweet spot
    } else if (acwr <= 1.5) {
      acwrStatus = 'caution'; // Getting risky
    } else {
      acwrStatus = 'high_risk'; // Injury risk
    }

    return {
      current_ctl: Math.round(currentCtl * 10) / 10,
      current_atl: Math.round(currentAtl * 10) / 10,
      current_tsb: Math.round(currentTsb * 10) / 10,
      ctl_trend: ctlTrend,
      avg_ramp_rate: Math.round(avgRampRate * 10) / 10,
      peak_ctl: Math.round(peakCtl * 10) / 10,
      peak_ctl_date: peakCtlDate,
      acwr: Math.round(acwr * 100) / 100,
      acwr_status: acwrStatus,
    };
  }

  // ============================================
  // Performance Curves
  // ============================================

  /**
   * Format distance in meters to human-readable label.
   * e.g., 400 -> "400m", 1000 -> "1km", 1609 -> "1mi"
   */
  private formatDistanceLabel(meters: number): string {
    if (meters === 1609 || meters === 1610) return '1mi';
    if (meters >= 1000) {
      const km = meters / 1000;
      if (Number.isInteger(km)) return `${km}km`;
      return `${km.toFixed(1)}km`;
    }
    return `${meters}m`;
  }

  /**
   * Format time-over-distance to a pace string in the athlete's preferred units.
   * Delegates to the shared `formatPace` so the per-km/per-mi and /100m/100yd
   * decisions are made in one place.
   */
  private formatPaceFromTime(
    timeSeconds: number,
    distanceMeters: number,
    isSwimming: boolean
  ): string {
    const secPerKm = (timeSeconds / distanceMeters) * 1000;
    return formatPace(secPerKm, isSwimming);
  }

  /**
   * Get power curves for activities in a date range.
   * Returns best power at each duration for each activity.
   */
  async getPowerCurves(
    startDate: string,
    endDate: string,
    type?: string,
    secs?: number[]
  ): Promise<{
    durations: number[];
    activities: ActivityPowerCurve[];
  }> {
    const params: Record<string, string> = {
      oldest: startDate,
      newest: endDate,
    };

    if (type) {
      params.type = type;
    }

    if (secs && secs.length > 0) {
      params.secs = secs.join(',');
    }

    const response = await this.fetch<RawPowerCurvesResponse>(
      '/activity-power-curves',
      params
    );

    const durations = response.secs;
    const activities: ActivityPowerCurve[] = response.curves.map((curve) => ({
      activity_id: curve.id,
      date: curve.start_date_local,
      weight_kg: curve.weight,
      curve: curve.watts.map((watts, index) => ({
        duration_seconds: durations[index],
        duration_label: formatDurationLabel(durations[index]),
        watts,
        watts_per_kg:
          curve.weight > 0 ? Math.round((watts / curve.weight) * 100) / 100 : 0,
      })),
    }));

    return { durations, activities };
  }

  /**
   * Get one of the athlete's best-effort curves without its data points: its
   * date range and the models Intervals.icu fits to it (power: CP, W', Pmax,
   * FTP; pace: critical speed and D'). Returns null when there's no such curve.
   *
   * @param kind - Which curve family
   * @param curve - Curve id: s0 (current season), s1 (previous season), or
   *   r.YYYY-MM-DD.YYYY-MM-DD (date range)
   * @param type - Intervals.icu sport, e.g. Ride, Run, Swim
   */
  async getAthleteCurve(
    kind: 'power' | 'pace' | 'hr',
    curve: string,
    type: string,
    options?: { gap?: boolean; points?: boolean }
  ): Promise<AthleteCurveInfo | null> {
    const modelField = kind === 'power' ? ',list.powerModels' : kind === 'pace' ? ',list.paceModels' : '';
    const xField = kind === 'pace' ? 'list.distance' : 'list.secs';
    const pointFields = options?.points ? `,${xField},list.values,list.activity_id` : '';
    const params: Record<string, string> = {
      curves: curve,
      type,
      fields: `list.id,list.start_date_local,list.end_date_local${modelField}${pointFields}`,
    };
    if (kind === 'pace' && options?.gap) params.gap = 'true';
    const response = await this.fetch<{ list?: IntervalsAthleteCurve[] }>(`/${kind}-curves`, params, {
      operation: `fetch ${kind} curve ${curve}`,
    });
    const found = response?.list?.[0];
    if (!found) return null;
    const x = kind === 'pace' ? found.distance : found.secs;
    return {
      start_date: found.start_date_local?.slice(0, 10),
      end_date: found.end_date_local?.slice(0, 10),
      power_models: found.powerModels ?? [],
      pace_models: found.paceModels ?? [],
      ...(options?.points && x && found.values
        ? { points: { x, y: found.values, activity_ids: found.activity_id ?? [] } }
        : {}),
    };
  }

  /**
   * Get pace curves for activities in a date range.
   * Returns best time at each distance for each activity.
   */
  async getPaceCurves(
    startDate: string,
    endDate: string,
    type: string,
    distances: number[],
    gap?: boolean
  ): Promise<{
    distances: number[];
    gap_adjusted: boolean;
    activities: ActivityPaceCurve[];
  }> {
    const params: Record<string, string> = {
      oldest: startDate,
      newest: endDate,
      type,
      distances: distances.join(','),
    };

    if (gap !== undefined) {
      params.gap = String(gap);
    }

    const response = await this.fetch<RawPaceCurvesResponse>(
      '/activity-pace-curves',
      params
    );

    const responseDistances = response.distances;
    const isSwimming = type === 'Swim' || type === 'OpenWaterSwim';

    const activities: ActivityPaceCurve[] = response.curves.map((curve) => ({
      activity_id: curve.id,
      date: curve.start_date_local,
      weight_kg: curve.weight,
      // One entry per requested distance, aligned by index with `distances`.
      curve: curve.secs.map((timeSeconds, index) => ({
        distance_meters: responseDistances[index],
        distance_label: this.formatDistanceLabel(responseDistances[index]),
        time_seconds: timeSeconds,
        pace: this.formatPaceFromTime(
          timeSeconds,
          responseDistances[index],
          isSwimming
        ),
      })),
    }));

    return {
      distances: responseDistances,
      gap_adjusted: response.gap,
      activities,
    };
  }

  /**
   * Get HR curves for activities in a date range.
   * Returns max sustained HR at each duration for each activity.
   */
  async getHRCurves(
    startDate: string,
    endDate: string,
    type?: string,
    secs?: number[]
  ): Promise<{
    durations: number[];
    activities: ActivityHRCurve[];
  }> {
    const params: Record<string, string> = {
      oldest: startDate,
      newest: endDate,
    };

    if (type) {
      params.type = type;
    }

    if (secs && secs.length > 0) {
      params.secs = secs.join(',');
    }

    const response = await this.fetch<RawHRCurvesResponse>(
      '/activity-hr-curves',
      params
    );

    const durations = response.secs;
    const activities: ActivityHRCurve[] = response.curves.map((curve) => ({
      activity_id: curve.id,
      date: curve.start_date_local,
      curve: curve.bpm.map((bpm, index) => ({
        duration_seconds: durations[index],
        duration_label: formatDurationLabel(durations[index]),
        bpm,
      })),
    }));

    return { durations, activities };
  }

  // ============================================
  // Event CRUD Operations
  // ============================================

  /**
   * POST JSON to an athlete endpoint.
   */
  private async postJson<T>(
    endpoint: string,
    body: unknown,
    context?: { operation: string; resource?: string }
  ): Promise<T> {
    logApiCall('Intervals', endpoint, 'POST');
    const url = new URL(`${INTERVALS_API_BASE}/athlete/${this.config.athleteId}${endpoint}`);
    return intervalsRequestJson<T>({
      url: url.toString(),
      method: 'POST',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      context: context ?? { operation: `post ${endpoint}` },
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * PUT JSON to an athlete endpoint.
   */
  private async putJson<T>(
    endpoint: string,
    body: unknown,
    context?: { operation: string; resource?: string }
  ): Promise<T> {
    logApiCall('Intervals', endpoint, 'PUT');
    const url = new URL(`${INTERVALS_API_BASE}/athlete/${this.config.athleteId}${endpoint}`);
    return intervalsRequestJson<T>({
      url: url.toString(),
      method: 'PUT',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      context: context ?? { operation: `put ${endpoint}` },
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * DELETE an athlete endpoint.
   */
  private async deleteHttp(
    endpoint: string,
    context?: { operation: string; resource?: string }
  ): Promise<void> {
    logApiCall('Intervals', endpoint, 'DELETE');
    const url = new URL(`${INTERVALS_API_BASE}/athlete/${this.config.athleteId}${endpoint}`);
    return httpRequestVoid({
      url: url.toString(),
      method: 'DELETE',
      headers: {
        Authorization: this.authHeader,
        Accept: 'application/json',
      },
      context: context ?? { operation: `delete ${endpoint}` },
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * PUT JSON to an activity endpoint.
   * Uses /activity/{id} instead of /athlete/{id}
   */
  private async putActivity<T>(
    activityId: string,
    endpoint: string,
    body: unknown,
    queryParams?: Record<string, string | boolean>,
    context?: { operation: string; resource?: string }
  ): Promise<T> {
    logApiCall('Intervals', `/activity/${activityId}${endpoint}`, 'PUT');
    const url = new URL(`${INTERVALS_API_BASE}/activity/${encodeURIComponent(activityId)}${endpoint}`);

    if (queryParams) {
      Object.entries(queryParams).forEach(([key, value]) => {
        url.searchParams.set(key, String(value));
      });
    }

    return intervalsRequestJson<T>({
      url: url.toString(),
      method: 'PUT',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      context: context ?? {
        operation: `put activity ${endpoint}`,
        resource: `activity ${activityId}`,
      },
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * Create a new event/workout on the athlete's calendar.
   * POST /api/v1/athlete/{id}/events
   */
  async createEvent(input: CreateEventInput): Promise<CreateEventResponse> {
    const response = await this.postJson<CreateEventResponse>(
      '/events',
      input,
      { operation: 'create event', resource: input.name }
    );
    return response;
  }

  /**
   * Create an event, or update the one this account created with the same
   * `external_id`, so a repeated call can't leave a duplicate.
   * POST /api/v1/athlete/{id}/events/bulk
   */
  async upsertEvent(input: CreateEventInput & { external_id: string }): Promise<CreateEventResponse> {
    const [event] = await this.postJson<CreateEventResponse[]>(
      '/events/bulk?upsert=true&upsertOnUid=false&updatePlanApplied=false',
      [input],
      { operation: 'create or update event', resource: input.name }
    );
    if (!event) throw new Error("Intervals.icu didn't return the saved event");
    return event;
  }

  /**
   * Update an existing event/workout on the athlete's calendar.
   * PUT /api/v1/athlete/{id}/events/{eventId}
   *
   * Only provided fields will be updated.
   */
  async updateEvent(
    eventId: string | number,
    input: UpdateEventInput
  ): Promise<UpdateEventResponse> {
    const response = await this.putJson<UpdateEventResponse>(
      `/events/${encodeURIComponent(String(eventId))}`,
      input,
      { operation: 'update event', resource: `event ${eventId}` }
    );
    return response;
  }

  /**
   * Delete an event/workout from the athlete's calendar.
   * DELETE /api/v1/athlete/{id}/events/{eventId}
   */
  async deleteEvent(eventId: string | number): Promise<void> {
    await this.deleteHttp(
      `/events/${encodeURIComponent(String(eventId))}`,
      { operation: 'delete event', resource: `event ${eventId}` }
    );
  }

  /**
   * Get a single event by ID.
   * GET /api/v1/athlete/{id}/events/{eventId}
   */
  async getEvent(eventId: string | number): Promise<IntervalsEvent> {
    return await this.fetch<IntervalsEvent>(
      `/events/${encodeURIComponent(String(eventId))}`,
      undefined,
      { operation: 'get event', resource: `event ${eventId}` }
    );
  }

  /**
   * Get all events with a specific tag within a date range.
   * Used for finding Domestique-created workouts.
   */
  async getEventsByTag(
    tag: string,
    startDate: string,
    endDate: string
  ): Promise<IntervalsEvent[]> {
    const events = await this.fetch<IntervalsEvent[]>('/events', {
      oldest: startDate,
      newest: endDate,
    });
    return events.filter((e) => e.tags?.includes(tag));
  }

  /**
   * Update a completed activity's metadata (name, description).
   * PUT /api/v1/activity/{id}
   */
  /**
   * Find a piece of gear (not a component) by name, case-insensitively.
   * Returns its id and name, or null with the available names when there is
   * no match.
   */
  async findGearByName(name: string): Promise<{ id: string; name: string } | { id: null; available: string[] }> {
    const gear = await this.fetchGearCached();
    const candidates = (gear ?? []).filter((g) => !g.component && g.id && g.name);
    const wanted = name.trim().toLowerCase();
    const match = candidates.find((g) => g.name!.toLowerCase() === wanted);
    if (match) return { id: match.id!, name: match.name! };
    return { id: null, available: candidates.filter((g) => !g.retired).map((g) => g.name!) };
  }

  /** The tags currently on an activity. */
  async getActivityTags(activityId: string): Promise<string[]> {
    const activity = await this.fetchActivity<{ tags?: string[] | null }>(activityId, '', {
      operation: 'fetch activity tags',
    });
    return activity?.tags ?? [];
  }

  /** The coach's tick on an activity: 1 (WTF?) to 5 (Amazing), or null when it has none. */
  async getCoachTick(activityId: string): Promise<number | null> {
    const { coach_tick } = await this.fetchActivity<IntervalsActivity>(activityId, '', { operation: "fetch the coach's tick" });
    return coach_tick ?? null;
  }

  /**
   * Add a comment to an activity's chat in Intervals.icu.
   * POST /api/v1/activity/{id}/messages
   */
  async addActivityComment(activityId: string, content: string): Promise<{ id?: number }> {
    logApiCall('Intervals', `/activity/${activityId}/messages`, 'POST');
    const url = new URL(`${INTERVALS_API_BASE}/activity/${encodeURIComponent(activityId)}/messages`);
    return intervalsRequestJson<{ id?: number }>({
      url: url.toString(),
      method: 'POST',
      headers: {
        Authorization: this.authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ content }),
      context: { operation: 'add activity comment', resource: `activity ${activityId}` },
      ...intervalsHttpErrorBuilders,
    });
  }

  /**
   * Create a manual activity (no recorded file).
   * POST /api/v1/athlete/{id}/activities/manual
   */
  async createManualActivity(activity: {
    start_date_local: string;
    type: string;
    name: string;
    moving_time: number;
    distance?: number;
    icu_training_load?: number;
    icu_rpe?: number;
    feel?: number;
    description?: string;
    tags?: string[];
    external_id?: string;
  }): Promise<{ id: string; start_date_local?: string }> {
    return this.postJson<{ id: string; start_date_local?: string }>('/activities/manual', activity, {
      operation: 'create manual activity',
    });
  }

  async updateActivity(
    activityId: string,
    updates: Record<string, unknown>
  ): Promise<void> {
    await this.putActivity<unknown>(
      activityId,
      '',
      updates,
      undefined,
      { operation: 'update activity', resource: `activity ${activityId}` }
    );
  }

  /**
   * Stats for part of an activity, computed by Intervals.icu the way it
   * computes an interval's. The window is in minutes from the start; it is
   * converted to sample indices through the activity's time stream.
   */
  async getActivitySegment(
    activityId: string,
    window: { from_minute?: number; to_minute?: number; last_minutes?: number }
  ): Promise<WorkoutInterval> {
    const [time, activity] = await Promise.all([
      this.fetchTimeStream(activityId),
      this.fetchActivity<IntervalsActivity>(activityId, '', { operation: 'fetch activity' }),
    ]);
    if (!time) {
      throw new ToolInputError("This activity has no recorded time stream, so a section of it can't be analyzed. Leave out from_minute, to_minute and last_minutes.");
    }
    const { start, end } = resolveStreamWindow(time[time.length - 1], window);
    const startIndex = secondsToSampleIndex(time, start);
    const endIndex = secondsToSampleIndex(time, end);
    if (endIndex <= startIndex) {
      throw new ToolInputError('That section is too short to analyze. Widen the window.');
    }
    const [raw, ergStreams] = await Promise.all([
      this.fetchActivity<IntervalsRawInterval>(
        activityId,
        `/interval-stats?start_index=${startIndex}&end_index=${endIndex}`,
        { operation: 'fetch activity segment stats' }
      ),
      isErgActivity(activity.type ?? '')
        ? this.getActivityStreams(activityId, ['watts']).catch(() => [] as RawActivityStream[])
        : [],
    ]);
    const stats = ergStreams.length > 0 ? withErgStats([raw], [], ergStreams).intervals[0] : raw;
    return this.normalizeInterval(stats, activity.type ?? '', activity.pool_length ?? undefined);
  }

  /**
   * Intervals.icu's power vs. heart rate analysis for an activity: the
   * power-to-HR ratio overall and per half, aerobic decoupling, and the Z2
   * ratio. Returns null when the activity has no power and HR to compare.
   */
  async getActivityPowerVsHR(activityId: string, activityType: string): Promise<ActivityPowerHR | null> {
    const plot = await this.fetchActivity<IntervalsPowerVsHRPlot | null>(activityId, '/power-vs-hr', {
      operation: 'fetch activity power vs HR',
    });
    if (!plot || plot.powerHr == null) return null;
    return {
      power_hr: roundTo(plot.powerHr, 2),
      power_hr_first_half: roundTo(plot.powerHrFirst, 2),
      power_hr_second_half: roundTo(plot.powerHrSecond, 2),
      decoupling: plot.decoupling != null ? formatPercent(plot.decoupling, 1) : undefined,
      power_hr_z2: roundTo(plot.powerHrZ2, 2),
      cadence_z2: plot.avgCadenceZ2 != null ? formatRecordedCadence(plot.avgCadenceZ2, activityType) : undefined,
      hr_lag: plot.hrLag != null ? withUnit(plot.hrLag, 's') : undefined,
      warmup_excluded: plot.warmup ? formatDuration(plot.warmup) : undefined,
      cooldown_excluded: plot.cooldown ? formatDuration(plot.cooldown) : undefined,
    };
  }

  /**
   * Get the raw activity record's stream metadata: its Intervals.icu type,
   * name, recorded stream types and Strava-stub note.
   */
  async getActivityStreamMetadata(activityId: string): Promise<{
    type?: string;
    name?: string;
    stream_types?: string[];
    unavailable_reason?: string;
  }> {
    const activity = await this.fetchActivity<IntervalsActivity>(activityId, '', {
      operation: 'fetch activity',
    });
    return {
      type: activity.type,
      name: activity.name,
      stream_types: activity.stream_types,
      unavailable_reason: activity.source === 'STRAVA' && activity._note ? activity._note : undefined,
    };
  }

  /**
   * Get recorded streams for an activity. The `time` stream (elapsed seconds
   * per sample) is always included.
   * @param types - Intervals.icu stream types, e.g. watts, heartrate, latlng
   */
  async getActivityStreams(activityId: string, types: string[]): Promise<RawActivityStream[]> {
    const query = Array.from(new Set(['time', ...types]))
      .map((type) => `types=${encodeURIComponent(type)}`)
      .join('&');
    const streams = await this.fetchActivity<RawActivityStream[]>(activityId, `/streams?${query}`, {
      operation: 'fetch activity streams',
    });
    return Array.isArray(streams) ? streams : [];
  }

  /**
   * Fetch the activity's `time` stream (elapsed seconds at each sample).
   * Returns null when the activity has no time stream (e.g. a manual entry
   * with no recorded data); API errors propagate.
   */
  private async fetchTimeStream(activityId: string): Promise<number[] | null> {
    const streams = await this.fetchActivity<Array<{ type: string; data: number[] | null }>>(
      activityId,
      '/streams?types=time',
      { operation: 'fetch activity time stream' }
    );
    const time = Array.isArray(streams)
      ? streams.find((stream) => stream.type === 'time')?.data
      : undefined;
    return time && time.length > 0 ? time : null;
  }

  /**
   * Update intervals on a completed activity.
   * PUT /api/v1/activity/{id}/intervals?all={replaceAll}
   *
   * `start_time` / `end_time` are elapsed seconds from activity start; they
   * are converted to sample indices via the activity's `time` stream (falling
   * back to seconds-as-indices only when the activity has no time stream).
   *
   * When replaceAll is true, all existing intervals on the activity are replaced.
   * When replaceAll is false, the new intervals are merged with existing ones.
   * Intervals.icu will recalculate all metrics (power, HR, cadence, etc.)
   * from the recorded activity data based on the provided time ranges.
   */
  async updateActivityIntervals(
    activityId: string,
    intervals: ActivityIntervalInput[],
    replaceAll: boolean = true
  ): Promise<void> {
    // The API positions intervals by start_index/end_index (sample indices
    // into the recorded streams), not by elapsed seconds. They only coincide
    // for uninterrupted 1 Hz recordings; with auto-pause gaps or smart
    // recording (e.g. a sample every few seconds), seconds-as-indices drift.
    // Map each boundary through the activity's `time` stream instead.
    const timeStream = await this.fetchTimeStream(activityId);
    const toIndex = (seconds: number): number =>
      timeStream ? secondsToSampleIndex(timeStream, seconds) : Math.round(seconds);

    const apiIntervals = intervals.map((interval) => ({
      start_index: toIndex(interval.start_time),
      end_index: toIndex(interval.end_time),
      type: interval.type,
      label: interval.label,
    }));

    await this.putActivity<unknown>(
      activityId,
      '/intervals',
      apiIntervals,
      { all: replaceAll },
      { operation: 'update activity intervals', resource: `activity ${activityId}` }
    );
  }
}
