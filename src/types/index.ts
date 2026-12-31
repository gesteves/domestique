import type { Period } from '../utils/tz.js';
import type { RunningDynamics, PedalingMetrics } from '../utils/dynamics-metrics.js';
import type { PlannedWorkoutSummary } from '../utils/workout-check.js';
import type { TrainerRoadSport } from '../utils/trainerroad-sports.js';

export type { Period, RunningDynamics, PedalingMetrics };

// Normalized activity types across platforms
export type ActivityType =
  | 'Cycling'
  | 'Running'
  | 'Swimming'
  | 'Skiing'
  | 'Hiking'
  | 'Rowing'
  | 'Strength'
  | 'Other';

// Normalized workout from any source
export interface NormalizedWorkout {
  id: string;
  start_time: string; // ISO 8601 (YYYY-MM-DDTHH:mm:ss±HH:mm) in user's local timezone
  local_start_time?: string; // Same instant on the clock where it took place, only when that differs (travel)
  end_time?: string; // Start plus elapsed time, same format; absent without an elapsed time
  activity_type?: ActivityType; // Optional for unavailable workouts (e.g., Strava-only)
  name?: string;
  description?: string;
  duration?: string; // e.g., "1:30:00"
  distance?: string; // e.g., "45.2 km" or "2500 m" for swimming
  tss?: number;
  normalized_power?: string; // e.g., "220 W"
  average_power?: string;
  average_heart_rate?: string; // e.g., "165 bpm"
  max_heart_rate?: string;
  intensity_factor?: number;
  elevation_gain?: string; // e.g., "500 m"
  calories?: string; // e.g., "650 kcal"
  source: 'intervals.icu' | 'whoop' | 'trainerroad' | 'strava';

  // Activity URLs
  /** Intervals.icu activity URL (always present for Intervals.icu activities) */
  intervals_icu_url?: string;
  /** Garmin Connect activity URL (only present if source is GARMIN_CONNECT and external_id exists) */
  garmin_connect_url?: string;
  /** Zwift activity URL (only present if source is ZWIFT and external_id exists) */
  zwift_url?: string;
  /** Strava activity URL (only present if strava_id exists) */
  strava_url?: string;

  /**
   * Indicates this workout's full data is unavailable via the API.
   * When true, only basic metadata (id, date, activity_type, name) is available.
   * Most other fields will be undefined or contain placeholder values.
   *
   * Common reasons:
   * - Strava-only workouts: Data exclusively from Strava cannot be accessed via Intervals.icu API
   */
  unavailable?: boolean;
  unavailable_reason?: string; // Human-readable reason why the workout is unavailable

  // Speed metrics
  average_speed?: string; // e.g., "32.5 km/h"
  max_speed?: string;
  average_pace?: string; // Rowing and SkiErg, e.g., "2:14/500m"

  // Coasting metrics
  coasting_time?: string; // e.g., "0:05:30"
  coasting_percentage?: string; // e.g., "23%"

  // Subjective feel
  rpe?: string; // e.g., "7 - Hard"
  feel?: string; // e.g., "2 - Good"
  coach_rating?: string; // e.g., "4 - Good"; 5 is the best, unlike feel

  // Sweetspot
  ss_score?: number;

  // HR metrics
  hrrc?: string; // Heart rate recovery
  trimp?: number; // Training Impulse

  // Power efficiency metrics
  variability_index?: number; // NP/Avg Power
  hr_decoupling?: string; // Aerobic (Pw:HR) decoupling, formatted percent
  efficiency_factor?: number; // NP/Avg HR

  // Per-activity fitness snapshot
  ctl_at_activity?: number;
  atl_at_activity?: number;
  tsb_at_activity?: number;

  // Cadence
  average_cadence?: string; // e.g., "88 rpm" or "180 spm"
  max_cadence?: string;

  // Threshold values used for activity
  ftp?: string; // e.g., "250 W"
  eftp?: string;
  activity_eftp?: string;
  activity_cp?: string; // Critical power from this activity's power model, e.g. "265 W"
  w_prime?: string; // W' from this activity's power model, e.g. "18 kJ"
  pmax?: string;
  lthr?: string; // e.g., "165 bpm"
  polarization_index?: number;

  // Energy expenditure
  work?: string; // e.g., "1234 kJ"
  work_above_ftp?: string; // e.g., "85 kJ"
  max_wbal_depletion?: string; // Largest W' balance drop, e.g. "14 kJ"
  carbs_used?: string; // e.g., "180 g"
  carbs_intake?: string;
  carb_intake_rate?: string; // e.g., "75 g/h"; carbs_intake over the elapsed time

  // Athlete metrics at time of activity
  weight?: string; // e.g., "74.5 kg"
  resting_hr?: string; // e.g., "52 bpm"

  // Activity context flags
  is_indoor?: boolean; // trainer/indoor workout
  virtual_app?: string; // e.g., "Zwift"
  location?: string; // e.g., "Boise, Idaho" or "Chili Pepper in Watopia"; from a custom field on Intervals.icu
  is_commute?: boolean;
  is_race?: boolean;

  // Threshold pace for this activity
  threshold_pace?: string; // e.g., "4:00/km"

  // Zone thresholds used for this activity (normalized with names and time in zone)
  hr_zones?: HRZone[];
  power_zones?: PowerZone[];
  sweet_spot_time?: string; // Time in the Sweet Spot band (overlaps Tempo/Threshold)
  pace_zones?: PaceZone[];
  heat_zones?: HeatZone[];

  // Heat metrics
  max_heat_strain_index?: number; // Maximum heat strain index during the activity
  median_heat_strain_index?: number; // Median heat strain index during the activity

  // CORE body temperature, respiration, running dynamics and pedaling (detail views)
  median_core_temperature?: string;
  max_core_temperature?: string;
  median_skin_temperature?: string;
  average_respiration_rate?: string; // e.g., "35.0 breaths/min"
  running_dynamics?: RunningDynamics;
  pedaling?: PedalingMetrics;

  // Ambient temperature metrics
  min_ambient_temperature?: string; // e.g., "18.0 °C"
  max_ambient_temperature?: string;
  median_ambient_temperature?: string;
  start_ambient_temperature?: string;
  end_ambient_temperature?: string;

  // Running/pace metrics
  average_stride?: string; // e.g., "1.42 m"
  gap?: string; // Gradient adjusted pace, e.g., "4:30/km"

  // Swimming metrics
  pool_length?: string; // e.g., "25 m"
  lengths?: number; // Number of lengths swam

  // FORM Goggles efficiency scores (swim-only, all 0-100, higher is better; sourced from custom fields on Intervals.icu)
  form_score?: number; // Overall efficiency
  form_head_pitch?: number; // Head pitch
  form_peak_head_roll?: number; // Side-to-side head rotation when breathing
  form_time_to_neutral?: number; // Time-to-neutral after inhaling
  form_set_pacing?: number; // Pacing consistency within a set
  form_interval_pacing?: number; // Pacing consistency within an interval

  // The athlete's other Intervals.icu custom activity fields, by display name
  custom_fields?: Array<{ name: string; value: string | number | boolean }>;

  // Equipment and labels
  gear?: string; // Gear name, e.g. "Canyon Aeroad"
  device?: string; // Recording device, e.g. "Garmin Edge 840"
  tags?: string[];
  elevation_loss?: string; // e.g., "850 m"

  // Altitude
  average_altitude?: string; // e.g., "1234 m"
  min_altitude?: string;
  max_altitude?: string;

  // Session metrics
  session_rpe?: number; // RPE × duration
  icu_strain_score?: number; // Intervals.icu strain score (XSS-like)

  // Notes
  notes?: WorkoutNote[]; // Notes/messages left by the athlete for this activity
  notes_unavailable?: boolean; // True when they were asked for and couldn't be read
  unavailable_details?: ActivityDetail[]; // Other details that couldn't be read

  // Detailed interval data (only included with skipExpensiveCalls: false)
  intervals?: WorkoutInterval[]; // Individual intervals with power, HR, cadence, and timing data
  interval_groups?: IntervalGroup[]; // Grouped intervals (e.g., "4x 5m @ 200w")
  zwift_segments?: ZwiftSegmentEffort[]; // Zwift activities: each pass of a timed climb, sprint or other segment

  // Rolling fitness estimates
  rolling_ftp?: string;
  rolling_ftp_delta?: string;

  // Interval summary (human-readable summary of intervals)
  interval_summary?: string[]; // e.g., ["2x 5m 133w", "3x 10m 202w"]

  // Load breakdown by metric type
  power_load?: number; // Training load from power
  hr_load?: number; // Training load from heart rate
  pace_load?: number; // Training load from pace (running/swimming)

  // Z2 aerobic metrics
  power_hr_z2?: number; // Power/HR ratio in Z2 (aerobic efficiency)
  power_hr_z2_time?: string; // e.g., "0:12:24"
  cadence_z2?: string; // e.g., "88 rpm"

  // Workout compliance
  compliance?: string; // e.g., "92%" — "0%" means no planned workout was matched

  // Weather (only included with skipExpensiveCalls: false and for outdoor activities)
  weather_description?: string | null;
}

// Zone time entry for power zones
export interface ZoneTime {
  zone_id: string; // e.g., "Z1", "Z2", "SS" for sweetspot
  seconds: number;
}

/**
 * Whoop activity data matched to an Intervals.icu workout.
 *
 * IMPORTANT: Whoop uses proprietary algorithms for strain and recovery scores.
 * These values are specific to Whoop's methodology and may not be directly
 * comparable to other training load metrics like TSS.
 */
export interface WhoopMatchedData {
  id?: string; // Left out of lists
  strain_score: number;
  average_heart_rate?: string; // e.g., "165 bpm"
  max_heart_rate?: string;
  calories?: string; // e.g., "650 kcal"
  distance?: string; // e.g., "45.2 km"
  elevation_gain?: string; // e.g., "500 m"
  zone_durations?: WhoopZoneDurations;
}

/**
 * Extended workout with optional matched Whoop data.
 * The whoop field is null when Whoop is not configured or no match found.
 * When set, whoop_unavailable indicates the Whoop fetch failed for this date range —
 * the absence of whoop data does not mean the user had no Whoop activity.
 */
export interface WorkoutWithWhoop extends NormalizedWorkout {
  whoop: WhoopMatchedData | null;
  whoop_unavailable?: boolean;
  /** Matched Garmin Connect activity; null when Garmin isn't set up or nothing matched */
  garmin?: GarminMatchedData | null;
  /** True when the Garmin fetch failed, so a missing match means nothing */
  garmin_unavailable?: boolean;
}

/**
 * Garmin's Training Effect for one activity: Garmin's own estimate, from heart
 * rate against its profile of the athlete, of what the session trained. Scale
 * 0–5 for each of aerobic and anaerobic.
 */
export interface GarminTrainingEffect {
  aerobic?: number;
  anaerobic?: number;
  /** Garmin's primary benefit, e.g. "Tempo", "VO2 Max" */
  label?: string;
  /** e.g. "Highly improving tempo" */
  aerobic_benefit?: string;
  anaerobic_benefit?: string;
}

/** Garmin Connect activity data matched to an Intervals.icu workout. */
export interface GarminMatchedData {
  activity_id: string;
  training_effect?: GarminTrainingEffect;
  /** Stamina as a percentage of potential, from Garmin devices that track it */
  stamina?: { start?: string; end?: string; min?: string };
  /** Speed lost on each footstrike, as a percentage */
  step_speed_loss?: string;
  /** Mechanical load on the body, as an equivalent distance */
  impact_load?: string;
  url?: string; // Left out of lists
}

// ============================================
// Whoop Data Types
// ============================================

/**
 * Body measurements from Whoop API. Values are pre-formatted server-side per
 * the athlete's Intervals.icu unit preferences.
 */
export interface WhoopBodyMeasurements {
  height: string;
  weight: string;
  max_heart_rate: string;
}

/**
 * Sleep summary data (renamed from Whoop's stage_summary).
 * All durations are humanized (e.g., "8:24:32").
 */
export interface WhoopSleepSummary {
  /** Total time in bed, humanized (e.g., "8:24:32") */
  total_in_bed_time: string;
  /** Total awake time during sleep, humanized */
  total_awake_time: string;
  /** Total time with no data, humanized */
  total_no_data_time: string;
  /** Total light sleep time, humanized */
  total_light_sleep_time: string;
  /** Total slow wave (deep) sleep time, humanized */
  total_slow_wave_sleep_time: string;
  /** Total REM sleep time, humanized */
  total_rem_sleep_time: string;
  /** Total restorative sleep (slow wave + REM), humanized */
  total_restorative_sleep: string;
  /** Number of sleep cycles completed */
  sleep_cycle_count: number;
  /** Number of disturbances during sleep */
  disturbance_count: number;
}

/**
 * Sleep need breakdown from Whoop.
 * All durations are humanized (e.g., "7:36:35").
 */
export interface WhoopSleepNeeded {
  /** Total sleep needed (computed sum), humanized */
  total_sleep_needed: string;
  /** Baseline sleep need, humanized */
  baseline: string;
  /** Additional need from accumulated sleep debt, humanized */
  need_from_sleep_debt: string;
  /** Additional need from recent strain, humanized */
  need_from_recent_strain: string;
  /** Reduction in need from recent naps (can be negative), humanized */
  need_from_recent_nap: string;
}

/**
 * Whoop nap data.
 * Similar to sleep data but without sleep need/performance metrics
 * since naps contribute to sleep need reduction rather than being measured against it.
 */
export interface WhoopNapData {
  /** Nap summary with stage breakdown */
  nap_summary: WhoopSleepSummary;
  /** Respiratory rate (e.g., "16 breaths/min") */
  respiratory_rate?: string;
  /** The approximate time the nap started, in the user's local timezone */
  nap_start: string;
  /** The approximate time the nap ended, in the user's local timezone */
  nap_end: string;
}

/**
 * Whoop sleep data (separated from recovery).
 */
export interface WhoopSleepData {
  /** Sleep summary with stage breakdown */
  sleep_summary: WhoopSleepSummary;
  /** Sleep need breakdown */
  sleep_needed: WhoopSleepNeeded;
  /** Respiratory rate (e.g., "16 breaths/min") */
  respiratory_rate?: string;
  /** Sleep performance vs. sleep need (e.g., "92%"); absent when Whoop didn't score it */
  sleep_performance?: string;
  /** Sleep consistency score (e.g., "85%") */
  sleep_consistency?: string;
  /** Sleep efficiency (e.g., "92%") */
  sleep_efficiency?: string;
  /** Sleep performance level: Optimal (≥85%), Sufficient (70-85%), Poor (<70%) */
  sleep_performance_level?: 'Optimal' | 'Sufficient' | 'Poor';
  /** Human-readable sleep performance description from Whoop */
  sleep_performance_level_description?: string;
  /** The approximate time the user fell asleep, in the user's local timezone */
  sleep_start?: string;
  /** The approximate time the user woke up, in the user's local timezone */
  sleep_end?: string;
  /** Naps taken during this cycle */
  naps?: WhoopNapData[];
}

/**
 * Whoop recovery data (separated from sleep).
 */
export interface WhoopRecoveryData {
  /** Recovery score (e.g., "82%") */
  recovery_score: string;
  /** Recovery level: Sufficient (≥67%), Adequate (34-66%), Low (<34%) */
  recovery_level: 'Sufficient' | 'Adequate' | 'Low';
  /** Human-readable description from Whoop */
  recovery_level_description?: string;
  /** Heart Rate Variability — RMSSD (e.g., "55 ms") */
  hrv_rmssd: string;
  /** Resting heart rate (e.g., "52 bpm") */
  resting_heart_rate: string;
  /** Blood oxygen saturation (e.g., "98%") */
  spo2?: string;
  /** Skin temperature (e.g., "32.4 °C") */
  skin_temp?: string;
}

/**
 * Combined sleep and recovery entry for a single day.
 * Used in recovery trends.
 */
export interface WhoopRecoveryTrendEntry {
  date: string;
  sleep: WhoopSleepData;
  recovery: WhoopRecoveryData;
}

/** A Monday-to-Sunday week of Whoop recovery and sleep, as averages. */
export interface WhoopRecoveryWeek {
  week_start: string;
  /** Last day of the week with data */
  end_date: string;
  /** Days with data */
  days: number;
  avg_recovery: string;
  min_recovery: string;
  max_recovery: string;
  avg_hrv: string;
  avg_resting_heart_rate: string;
  avg_sleep_duration: string;
  avg_time_in_bed: string;
}

// Whoop strain data
export interface StrainData {
  date: string;
  strain_score: number;
  /** Strain level: Light (0-9), Moderate (10-13), High (14-17), All out (18-21) */
  strain_level: 'Light' | 'Moderate' | 'High' | 'All out';
  /** Human-readable description from Whoop */
  strain_level_description?: string;
  average_heart_rate?: string;
  max_heart_rate?: string;
  calories?: string; // e.g., "650 kcal"
  /** Total steps during the Whoop cycle (wake to wake). Absent when Whoop has no step data */
  steps?: number;
  activities: StrainActivity[];
}

// Whoop HR zone durations (human-readable, e.g., "0:05:30")
export interface WhoopZoneDurations {
  zone_0: string; // Below zone 1
  zone_1: string; // 50-60% max HR
  zone_2: string; // 60-70% max HR
  zone_3: string; // 70-80% max HR
  zone_4: string; // 80-90% max HR
  zone_5: string; // 90-100% max HR
}

export interface StrainActivity {
  id: string;
  activity_type: ActivityType;
  start_time: string; // ISO 8601 (YYYY-MM-DDTHH:mm:ss±HH:mm) in user's local timezone
  end_time: string; // ISO 8601 (YYYY-MM-DDTHH:mm:ss±HH:mm) in user's local timezone
  duration: string; // e.g., "1:30:00"
  strain_score: number;
  average_heart_rate?: string;
  max_heart_rate?: string;
  calories?: string; // e.g., "650 kcal"
  distance?: string; // e.g., "45.2 km"
  elevation_gain?: string; // e.g., "500 m"
  zone_durations?: WhoopZoneDurations;
}

// Planned workout from calendar
export interface PlannedWorkout {
  id: string;
  /** Scheduled date/time in ISO 8601 format (YYYY-MM-DDTHH:mm:ss±HH:mm) in the user's timezone */
  scheduled_for: string;
  name: string;
  description?: string;
  expected_tss?: number;
  expected_if?: number;
  expected_duration?: string; // Human-readable, e.g., "1:30:00"
  sport?: ActivityType;
  source: 'intervals.icu' | 'trainerroad' | 'zwift';
  /** Tags associated with this workout (for tracking Domestique-created workouts) */
  tags?: string[];
  /** External ID linking to source (e.g., TrainerRoad UID) */
  external_id?: string;
  /** The TrainerRoad workout's UID, when this is Domestique's mirror of a TrainerRoad run */
  trainerroad_uid?: string;
  /** The same workout in the athlete's other calendars, folded into this one */
  also_planned_in?: PlannedWorkoutCopy[];
}

/** A planned workout's copy in another calendar. */
export interface PlannedWorkoutCopy {
  source: PlannedWorkout['source'];
  id: string;
  name: string;
  /** The TrainerRoad workout's UID, when the copy is Domestique's mirror of a TrainerRoad run */
  trainerroad_uid?: string;
  /** The copy's own description, when it differs */
  description?: string;
}

/**
 * Who wrote a calendar note or activity comment: the athlete, Domestique's
 * coach account, or someone else (another coach, a follower).
 */
export type NoteAuthor = 'athlete' | 'coach' | 'other';

export type AnnotationCategory =
  | 'Sick'
  | 'Injured'
  | 'Holiday'
  | 'Note'
  | 'SeasonStart'
  | 'TrainingPhaseStart';

export type TrainingAvailability = 'Normal' | 'Limited' | 'Unavailable';

/**
 * A non-workout calendar annotation from Intervals.icu — a sickness, injury,
 * holiday, or freeform note. Spans one or more days via start_date / end_date.
 */
export interface Annotation {
  id: string;
  category: AnnotationCategory;
  name?: string;
  description?: string;
  /** Local start date (YYYY-MM-DD) */
  start_date: string;
  /** Local end date (YYYY-MM-DD); absent for single-day annotations */
  end_date?: string;
  /** Training availability flag set on the annotation (Normal / Limited / Unavailable) */
  training_availability?: TrainingAvailability;
  /** Who created it, for Intervals.icu entries. The coach's come without their description. */
  written_by?: NoteAuthor;
}

export type TrainingPhaseName =
  | 'Base'
  | 'Build'
  | 'Specialty'
  | 'Recovery Week';

/**
 * Active TrainerRoad training phase as of a given date, with computed
 * progression (week number, weeks remaining). Derived by finding the most
 * recent phase-start marker on or before the queried date and looking
 * forward to the next marker for `ends_on`.
 */
export interface TrainingPhase {
  name: TrainingPhaseName;
  /** Local YYYY-MM-DD date the phase started */
  started_on: string;
  /** Local YYYY-MM-DD date the next phase begins (exclusive). Null if no next marker is known yet. */
  ends_on: string | null;
  /** 1-indexed week number of the phase as of the queried date */
  week: number;
  /** Whole weeks remaining in the phase as of the queried date. Null if ends_on is null. */
  weeks_remaining: number | null;
}

// ============================================
// Workout Creation Types
// ============================================

/**
 * Input for creating a workout in Intervals.icu.
 */
export interface CreateWorkoutInput {
  /** Sport for the workout */
  sport: 'cycling' | 'running' | 'swimming';
  /** Scheduled date in YYYY-MM-DD format or ISO datetime */
  scheduled_for: string;
  /** Workout name. Generated from the structure when omitted; required with `trainerroad_uid`. */
  name?: string;
  /** Optional prose description: goals, focus, rationale. NOT the structure. Refused for swims. */
  description?: string;
  /**
   * Plain-language description of the workout's steps (warmup, intervals,
   * recoveries, cooldown). Converted server-side via Claude: into Intervals.icu
   * workout-doc syntax for cycling/running, and into the text FORM goggles
   * import for swimming.
   */
  structure: string;
  /** TrainerRoad workout UID for orphan tracking. Only meaningful for runs. */
  trainerroad_uid?: string;
  /** Start time, 24-hour HH:MM */
  start_time?: string;
  /** Whether the workout is done indoors */
  indoor?: boolean;
  /** Planned carbohydrate intake, in grams per hour */
  carbs_per_hour?: number;
  /** Extra tags (the domestique tag is always added) */
  tags?: string[];
}

/**
 * Response from creating a workout.
 */
export interface CreateWorkoutResponse {
  /** Intervals.icu event ID */
  id: number;
  /** Intervals.icu event UID */
  uid: string;
  /** Name of the created workout */
  name: string;
  /** Scheduled date/time */
  scheduled_for: string;
  /** URL to view the workout in Intervals.icu */
  intervals_icu_url: string;
  /**
   * Claude's conversion of `structure`: Intervals.icu workout-doc syntax for
   * cycling and running, FORM text for swimming. Surfaced so the caller can
   * show the user what was actually written to the calendar.
   */
  workout_doc: string;
  /**
   * What Intervals.icu read from the saved syntax: planned duration, distance
   * and load, and the steps without a target. For swims, the distance and the
   * steps without an effort, read from the FORM text. Absent when the saved
   * workout couldn't be read back.
   */
  planned?: PlannedWorkoutSummary;
}

/**
 * Input for updating a workout in Intervals.icu.
 */
export interface UpdateWorkoutInput {
  /** Intervals.icu event ID */
  event_id: string;
  /** New workout name (optional) */
  name?: string;
  /** New prose description (optional). NOT the structure. */
  description?: string;
  /**
   * New plain-language description of the workout's steps (optional).
   * Converted server-side via Claude. For a swim, replaces all of the event's
   * text.
   */
  structure?: string;
  /** New scheduled date in YYYY-MM-DD format or ISO datetime (optional) */
  scheduled_for?: string;
  /** New event type - e.g., "Run", "Ride" (optional) */
  type?: string;
  /** New start time, 24-hour HH:MM (optional) */
  start_time?: string;
  /** Whether the workout is done indoors (optional) */
  indoor?: boolean;
  /** Planned carbohydrate intake, in grams per hour (optional) */
  carbs_per_hour?: number;
  /** Tags to add (optional) */
  add_tags?: string[];
  /** Tags to remove; the domestique tag can't be removed (optional) */
  remove_tags?: string[];
}

/**
 * Response from updating a workout.
 */
export interface UpdateWorkoutResponse {
  /** Intervals.icu event ID */
  id: number;
  /** Intervals.icu event UID */
  uid: string;
  /** Name of the updated workout */
  name: string;
  /** Scheduled date/time */
  scheduled_for: string;
  /** URL to view the workout in Intervals.icu */
  intervals_icu_url: string;
  /** Fields that were updated */
  updated_fields: string[];
  /**
   * The workout syntax stored after the update — the freshly converted value
   * when `structure` was provided, otherwise the pre-existing syntax. Surfaced
   * so the caller can show the user what's now on the calendar.
   */
  workout_doc: string;
  /**
   * What Intervals.icu read from the saved syntax, when `structure` (or the
   * sport of a structured workout) changed. For swims, what the FORM text says,
   * when `structure` changed.
   */
  planned?: PlannedWorkoutSummary;
}


/**
 * Result from sync operation.
 */
export interface CompareTrainerRoadRunsResult {
  /** Number of TrainerRoad runs found in the date range (synced or not) */
  tr_runs_found: number;
  /** TR runs that need to be synced (LLM should use create_workout with sport "running" for each) */
  runs_to_sync: Array<{
    tr_uid: string;
    tr_name: string;
    tr_description?: string;
    scheduled_for: string;
    expected_tss?: number;
    expected_duration?: string;
  }>;
  /** TR runs that need to be updated (LLM should use update_workout for each) */
  runs_to_update: Array<{
    tr_uid: string;
    tr_name: string;
    tr_description?: string;
    scheduled_for: string;
    expected_tss?: number;
    expected_duration?: string;
    /** Intervals.icu event ID of the existing workout to update */
    icu_event_id: string;
    /** Current name of the ICU workout */
    icu_name: string;
    /** List of changed fields (e.g., ['name', 'date', 'description']) */
    changes: string[];
  }>;
  /** Copies in Intervals.icu whose TrainerRoad run is gone, for delete_workout */
  runs_to_delete: Array<{
    icu_event_id: string;
    icu_name: string;
    scheduled_for: string;
  }>;
  /** What the comparison couldn't settle, such as extra copies or an empty feed */
  errors: string[];
}

/**
 * Input for setting intervals on a completed activity.
 */
export interface ActivityIntervalInput {
  /** Start time in seconds from the beginning of the activity */
  start_time: number;
  /** End time in seconds from the beginning of the activity */
  end_time: number;
  /** Interval type: WORK (hard effort) or RECOVERY (easy/rest) */
  type: 'WORK' | 'RECOVERY';
  /** Optional label for the interval (e.g., "Warmup", "Interval 1", "Recovery") */
  label?: string;
}

/**
 * Input for the set_workout_intervals tool.
 */
export interface SetWorkoutIntervalsInput {
  /** Intervals.icu activity ID */
  activity_id: string;
  /** Array of intervals to set on the activity */
  intervals: ActivityIntervalInput[];
  /** Whether to replace all existing intervals (true) or merge with existing (false). Defaults to true. */
  replace_existing_intervals?: boolean;
}

/**
 * Response from setting workout intervals.
 */
export interface SetWorkoutIntervalsResponse {
  /** Intervals.icu activity ID */
  activity_id: string;
  /** Number of intervals set */
  intervals_set: number;
  /** URL to view the activity in Intervals.icu */
  intervals_icu_url: string;
}

/**
 * Input for updating a completed activity's metadata.
 */
export interface UpdateActivityInput {
  /** Intervals.icu activity ID */
  activity_id: string;
  /** New name for the activity */
  name?: string;
  /** New description/notes for the activity */
  description?: string;
  /** FORM Goggles overall efficiency score (0-100, higher is better) */
  form_score?: number;
  /** FORM Goggles head pitch score (0-100, higher is better) */
  form_head_pitch?: number;
  /** FORM Goggles peak head roll score (0-100, higher is better) */
  form_peak_head_roll?: number;
  /** FORM Goggles time-to-neutral score (0-100, higher is better) */
  form_time_to_neutral?: number;
  /** FORM Goggles set pacing score (0-100, higher is better) */
  form_set_pacing?: number;
  /** FORM Goggles interval pacing score (0-100, higher is better) */
  form_interval_pacing?: number;
  /** Rating of perceived exertion, 1-10 */
  rpe?: number;
  /** How the athlete felt */
  feel?: 'strong' | 'good' | 'normal' | 'poor' | 'weak';
  /** Carbohydrates eaten during the activity, in grams */
  carbs_ingested?: number;
  /** Tags to add */
  add_tags?: string[];
  /** Tags to remove */
  remove_tags?: string[];
  /** Mark (or unmark) as a commute */
  commute?: boolean;
  /** Mark (or unmark) as a race */
  race?: boolean;
  /** Mark (or unmark) as indoor/trainer */
  trainer?: boolean;
  /** Name of the gear used */
  gear?: string;
  /** Custom activity field values, by display name */
  custom_fields?: Record<string, string | number | boolean>;
}

/**
 * Response from updating a completed activity.
 */
export interface UpdateActivityResponse {
  /** Intervals.icu activity ID */
  activity_id: string;
  /** List of fields that were updated */
  updated_fields: string[];
  /** URL to view the activity in Intervals.icu */
  intervals_icu_url: string;
}

/**
 * Sport for a race. Single-discipline races use the standard ActivityType;
 * 'Triathlon' is the multi-discipline option used for TrainerRoad umbrella+leg
 * patterns (Intervals.icu has no native triathlon representation).
 */
export type RaceSport = ActivityType | 'Triathlon';

/**
 * Race priority. A = primary goal / peak event, B = secondary, C = training race.
 * Sourced natively from Intervals.icu's `category` field (RACE_A/RACE_B/RACE_C),
 * or extracted via Claude from the TrainerRoad umbrella description for triathlons.
 * Undefined when the priority isn't stated.
 */
export type RacePriority = 'A' | 'B' | 'C';

/**
 * Upcoming race. Sourced from Intervals.icu for single-discipline races
 * (where ICU is canonical) or from TrainerRoad for triathlons (where the
 * umbrella+leg pattern is the only available representation).
 */
export interface Race {
  /** Intervals.icu event ID, for a race from Intervals.icu: what update/delete_calendar_event take */
  id?: string;
  /** Scheduled date/time in ISO 8601 format (YYYY-MM-DDTHH:mm:ss±HH:mm) in the user's timezone */
  scheduled_for: string;
  /** Name of the race */
  name: string;
  /** Description of the race, if available */
  description?: string;
  /** Sport — single discipline (Cycling/Running/Swimming/...) or 'Triathlon' for multi-leg races */
  sport: RaceSport;
  /** Priority (A/B/C) when explicitly stated. Omitted if not specified. */
  priority?: RacePriority;
}

// Fitness metrics from Intervals.icu
export interface FitnessMetrics {
  date: string;
  ctl: number; // Chronic Training Load (fitness)
  atl: number; // Acute Training Load (fatigue)
  tsb: number; // Training Stress Balance (form)
  ramp_rate?: number;
  ctl_load?: number; // Weighted contribution to CTL from this day's training
  atl_load?: number; // Weighted contribution to ATL from this day's training
}

/** Training load rolled up into a Monday-to-Sunday week. */
export interface WeeklyTrainingLoad {
  week_start: string;
  end_date: string;
  ctl: number;
  atl: number;
  tsb: number;
  ctl_change: number;
  load: number;
  projected?: boolean;
  /** Intervals.icu's estimated FTP per sport at the end of the week */
  eftp?: EstimatedFtp[];
}

/** Domestique's projection of CTL/ATL/TSB from planned workouts. */
export interface TrainingLoadProjection {
  start_date: string;
  end_date: string;
  planned_workouts: number;
  planned_load: number;
  workouts_without_load: number;
  /** Per sport, the last projected day with planned load: past it, the sport adds nothing */
  planned_load_ends: { sport: string; date: string }[];
  end_ctl: number;
  end_atl: number;
  end_tsb: number;
  /** Calendars whose planned workouts failed to load, so the projection may be missing load */
  unavailable_sources?: PlannedWorkoutSource[];
}

/** A calendar planned workouts come from. */
export type PlannedWorkoutSource = 'intervals.icu' | 'trainerroad';

// Activity matching result
export interface MatchedActivity {
  intervals_workout?: NormalizedWorkout;
  whoop_activity?: StrainActivity;
}

// API client configuration
/**
 * Intervals.icu client configuration: the athlete, and either the OAuth
 * access token from their signing in (sign-in mode) or the owner's personal
 * API key (single-user mode).
 */
export type IntervalsConfig = { athleteId: string } & (
  | { accessToken: string; apiKey?: undefined }
  | { apiKey: string; accessToken?: undefined }
);

export interface WhoopConfig {
  /** Initial tokens; normally omitted, since the tokens are loaded from Redis. */
  accessToken?: string;
  refreshToken?: string;
  clientId: string;
  clientSecret: string;
  /**
   * Whose Whoop tokens these are, namespacing their Redis keys. Omitted for
   * the owner, whose tokens use the original un-namespaced keys.
   */
  tokenScope?: string;
}

export interface GarminConfig {
  /** The athlete's Garmin Connect personal API key */
  apiKey: string;
  /**
   * Whose key this is, namespacing the cached access token in Redis. Omitted
   * for the owner, whose token uses the original un-namespaced key.
   */
  tokenScope?: string;
}

export interface TrainerRoadConfig {
  calendarUrl: string;
  /**
   * Whose calendar this is, namespacing the training-phase cache. Omitted for
   * the owner, whose cache uses the original key.
   */
  cacheScope?: string;
  /**
   * The sports TrainerRoad plans for this athlete: planned workouts in the
   * others are left out. Null or omitted for all of them.
   */
  sports?: TrainerRoadSport[] | null;
}

// Date range for queries
export interface DateRange {
  start: string; // ISO date
  end: string; // ISO date
}

// ============================================
// Athlete Profile
// ============================================

// Unit preferences for displaying data to the user
export type UnitSystem = 'metric' | 'imperial';
export type WeightUnit = 'kg' | 'lb';
export type TemperatureUnit = 'celsius' | 'fahrenheit';
export type WindUnit = 'kmh' | 'mph' | 'mps' | 'knots' | 'bft';
export type PrecipitationUnit = 'mm' | 'inches';
export type HeightUnit = 'cm' | 'feet';

/**
 * User's preferred unit system for displaying data, derived from the athlete's
 * Intervals.icu settings. Server-side formatters consult these via
 * src/utils/unit-context.ts so every unit-bearing field arrives in the user's
 * chosen units.
 */
export interface UnitPreferences {
  /** Fallback for distance, speed, pace, elevation, and stride length. */
  system: UnitSystem;
  /** Weight unit override; may differ from `system`. */
  weight: WeightUnit;
  /** Temperature unit override; may differ from `system`. */
  temperature: TemperatureUnit;
  /** Wind speed unit (independent of `system`; supports Beaufort). */
  wind: WindUnit;
  /** Precipitation unit (independent of `system`). */
  precipitation: PrecipitationUnit;
  /** Athlete physical-stature height unit; not used for elevation or stride. */
  height: HeightUnit;
}

// Heart rate zone with name and range
export interface HRZone {
  name: string;
  low_hr: string; // e.g., "120 bpm"
  high_hr: string | null; // null for highest zone (unbounded)
  time_in_zone?: string; // e.g., "1:49:44" (only for completed workouts)
}

// Power zone with name, percentages, and absolute values
export interface PowerZone {
  name: string;
  low_pct: string; // e.g., "55%" of FTP
  high_pct: string | null; // null for highest zone (unbounded)
  low_power: string; // e.g., "150 W"
  high_power: string | null;
  time_in_zone?: string; // e.g., "1:49:44" (only for completed workouts)
}

// Pace zone with name, percentages, and human-readable format
// Note: low_pct corresponds to slow pace, high_pct to fast pace
// (higher % = faster = less time per unit distance)
export interface PaceZone {
  name: string;
  low_pct: string;
  high_pct: string | null;
  slow_pace: string | null; // e.g., "5:30/km" or null if unbounded
  fast_pace: string | null; // e.g., "4:30/km" or null if unbounded
  time_in_zone?: string; // e.g., "1:49:44" (only for completed workouts)
}

// Heat zone with name and heat strain index range
export interface HeatZone {
  name: string;
  low_heat_strain_index: number;
  high_heat_strain_index: number | null; // null for highest zone (unbounded)
  time_in_zone?: string; // Human-readable duration, e.g., "1:49:44" (only for completed workouts)
}

// Sport-specific settings
export interface SportSettings {
  types: string[]; // Activity types this applies to (e.g., ["Ride", "VirtualRide"])

  // Power thresholds
  ftp?: string; // e.g., "250 W"
  indoor_ftp?: string; // Only included if different from ftp
  sweet_spot_min?: string; // e.g., "88%" of FTP
  sweet_spot_max?: string;

  // Heart rate thresholds
  lthr?: string; // e.g., "165 bpm"
  max_hr?: string;

  // HR zones (merged with names)
  hr_zones?: HRZone[];

  // Pace thresholds
  threshold_pace?: string; // e.g., "4:00/km" or "1:30/100m"

  // Power zones (merged with names and values)
  power_zones?: PowerZone[];
  indoor_power_zones?: PowerZone[]; // Only if indoor_ftp differs

  // Pace zones
  pace_zones?: PaceZone[];

  /** W' from the sport settings */
  w_prime?: string;
  /** Pmax from the sport settings */
  pmax?: string;
  /** Order in which Intervals.icu picks a data source to compute training load */
  load_priority?: string[];
  /** Default warmup length for planned workouts */
  warmup?: string;
  /** Default cooldown length for planned workouts */
  cooldown?: string;
}

/** A weekly target from the Intervals.icu calendar. */
export interface WeeklyTarget {
  /** Intervals.icu event ID: what update/delete_calendar_event take */
  id: string;
  week_start: string;
  name?: string;
  sport?: ActivityType;
  load?: number;
  time?: string;
  distance?: string;
}

/** Daily forecast for the locations the athlete has set up, for one day. */
export interface PlanDayWeather {
  date: string;
  locations: Array<{ location: string } & Omit<DailyForecastSummary, 'moon_events'>>;
}

/** A piece of gear from Intervals.icu. */
export interface GearItem {
  name: string;
  type?: string;
  distance?: string;
  time?: string;
  activities?: number;
  retired?: boolean;
}

// Complete athlete profile
export interface AthleteProfile {
  id: string;
  name?: string;
  city?: string;
  state?: string;
  country?: string;
  timezone?: string;
  sex?: string;
  /** Date of birth in ISO format (YYYY-MM-DD). Only present if set in Intervals.icu. */
  date_of_birth?: string;
  /** Current age in years. Only present if date_of_birth is set. */
  age?: number;
  /**
   * Athlete's configured unit preferences. Tool responses are already
   * formatted in these units; surface them so the LLM can stay consistent
   * when restating values in narrative text.
   */
  unit_preferences: UnitPreferences;
  /** Height, weight, and max HR as recorded by Whoop. Only present when Whoop is connected */
  whoop_body_measurements?: WhoopBodyMeasurements;
  /** Season start dates from the Intervals.icu calendar, oldest first */
  seasons?: Array<{ name: string; start_date: string }>;
  /** Gear in Intervals.icu */
  gear?: GearItem[];
  /** Custom wellness fields defined in Intervals.icu */
  custom_wellness_fields?: Array<{ name: string; units?: string }>;
  /** Garmin's latest VO2max estimates by sport. Only present when Garmin is connected */
  garmin_vo2max?: GarminVO2max;
}

/** One sport's latest Garmin VO2max estimate. */
export interface GarminVO2maxReading {
  value: string;
  /** Date Garmin last updated it, YYYY-MM-DD */
  date: string;
}

export interface GarminVO2max {
  running?: GarminVO2maxReading;
  cycling?: GarminVO2maxReading;
}

// Sport settings response for get_sports_settings tool
export interface SportSettingsResponse {
  /** The sport queried (e.g., "cycling", "running", "swimming") */
  sport: string;
  /** Activity types this sport setting applies to (e.g., ["Ride", "VirtualRide"]) */
  types: string[];
  /** The sport-specific settings */
  settings: SportSettings;
}

export type SportThresholdField = 'ftp' | 'indoor_ftp' | 'lthr' | 'max_hr' | 'threshold_pace';

/** Response for update_sports_settings. */
export interface UpdateSportsSettingsResponse {
  sport: string;
  changes: Array<{ field: SportThresholdField; before?: string; after?: string }>;
  hr_zones_recalculated: boolean;
  /** As get_sports_settings returns them, read back after the change */
  settings: SportSettings;
}

// ============================================
// Training Load Trends
// ============================================

export interface DailyTrainingLoad {
  date: string;
  ctl: number; // Chronic Training Load (fitness)
  atl: number; // Acute Training Load (fatigue)
  tsb: number; // Training Stress Balance (form)
  ramp_rate?: number; // Weekly CTL change rate
  ctl_load?: number; // Weighted contribution to CTL from this day's training
  atl_load?: number; // Weighted contribution to ATL from this day's training
  /** Planned load for a projected day */
  planned_load?: number;
  /** True for days after today, projected by Domestique from planned workouts */
  projected?: boolean;
  /** Intervals.icu's estimated FTP per sport on this day */
  eftp?: EstimatedFtp[];
}

/** Intervals.icu's estimated FTP for one sport. */
export interface EstimatedFtp {
  sport: string;
  eftp: string;
}

export type CTLTrend = 'increasing' | 'stable' | 'decreasing';
export type ACWRStatus = 'low_risk' | 'optimal' | 'caution' | 'high_risk';

export interface TrainingLoadSummary {
  current_ctl: number;
  current_atl: number;
  current_tsb: number;
  ctl_trend: CTLTrend;
  avg_ramp_rate: number;
  peak_ctl: number;
  peak_ctl_date: string;
  // Acute:Chronic Workload Ratio for injury risk (ideally 0.8-1.3)
  acwr: number;
  acwr_status: ACWRStatus;
  /** Intervals.icu's latest estimated FTP per sport in the range */
  current_eftp?: EstimatedFtp[];
}

export interface TrainingLoadTrends {
  period: Period;
  sport: string;
  summary: TrainingLoadSummary;
  data?: DailyTrainingLoad[];
  weeks?: WeeklyTrainingLoad[];
  projection?: TrainingLoadProjection;
}

// ============================================
// Wellness Data
// ============================================

/**
 * Base wellness fields shared between daily summary and trends.
 */
interface WellnessFields {
  weight?: string; // e.g., "74.8 kg"

  // Heart rate and HRV
  resting_hr?: string; // e.g., "52 bpm"
  hrv?: string; // e.g., "55 ms" (rMSSD)
  hrv_sdnn?: string; // SDNN

  // Menstrual cycle
  menstrual_phase?: string;
  menstrual_phase_predicted?: string;

  // Nutrition
  calories_consumed?: string;
  carbs?: string; // e.g., "180 g"
  protein?: string; // e.g., "120 g"
  fat_total?: string; // e.g., "60 g"

  // Sleep
  sleep_duration?: string; // e.g., "8:10:00"
  sleep_score?: number;
  sleep_quality?: string; // e.g., "2 - Good"
  avg_sleeping_hr?: string;

  // Subjective metrics (1-4 scale)
  soreness?: string; // e.g., "1 - Low"
  fatigue?: string; // e.g., "2 - Avg"
  stress?: string; // e.g., "1 - Low"
  mood?: string; // e.g., "1 - Great"
  motivation?: string; // e.g., "2 - High"
  injury?: string; // e.g., "1 - None"
  hydration?: string; // e.g., "1 - Good"

  // Vitals
  spo2?: string; // e.g., "98%"
  blood_pressure?: string; // e.g., "120/80 mmHg"
  hydration_volume?: string; // e.g., "500 ml"
  respiration?: string; // e.g., "16 breaths/min"

  // Readiness and body composition
  readiness?: number;
  baevsky_si?: number;
  blood_glucose?: string; // e.g., "95 mg/dL"
  lactate?: string; // e.g., "1.2 mmol/L"
  body_fat?: string; // e.g., "18.5%"
  abdomen?: string; // e.g., "82 cm"
  vo2max?: string; // e.g., "55.0 mL/kg/min"

  // Activity and notes
  steps?: number;
  comments?: string;

  // Custom metrics
  heat_adaptation_score?: string;
  /** Values of the athlete's custom wellness fields, by display name */
  custom_fields?: Array<{ name: string; value: string | number | boolean }>;

  // Per-field source attribution: which configured provider feeds each
  // present wellness field (garmin/whoop/oura). Only populated when at least
  // one provider is configured. See attachWellnessSources in the Intervals
  // client; manually entered values may still appear with a configured source.
  sources?: Record<string, string>;
}

/**
 * Daily wellness data from Intervals.icu.
 * Contains metrics like weight that are tracked over time.
 */
export interface DailyWellness extends WellnessFields {
  date: string;
}

/**
 * Current day's wellness data for daily summary.
 */
export interface WellnessData extends WellnessFields {}

/**
 * Wellness trends over a date range.
 */
export interface WellnessTrends {
  period: Period;
  data: DailyWellness[];
  /** Average and spread of HRV, resting HR and sleep over the period */
  summary?: WellnessStatsSummary;
}

// ============================================
// Workout Intervals
// ============================================

export interface WorkoutInterval {
  type: 'WORK' | 'RECOVERY';
  label?: string;
  group_id?: string;
  start_offset: string; // Elapsed time from activity start, e.g. "0:12:30"
  duration: string; // e.g., "0:00:56"
  distance?: string; // e.g., "1.2 km"

  // Power metrics
  average_power?: string; // e.g., "220 W"
  max_power?: string;
  normalized_power?: string;
  power_to_weight?: string; // e.g., "3.1 W/kg"
  power_zone?: number;
  intensity_factor?: number;
  interval_tss?: number;

  // Heart rate
  average_hr?: string; // e.g., "165 bpm"
  max_hr?: string;
  hr_decoupling?: string; // e.g., "5%"

  // Cadence/stride
  average_cadence?: string; // e.g., "88 rpm" or "180 spm"
  stride_length?: string; // e.g., "1.42 m"

  // Speed
  average_speed?: string; // e.g., "32.5 km/h"
  average_pace?: string; // Runs, walks, hikes, swims, rowing and SkiErg, e.g., "4:14/km"

  // How the interval progressed (90 seconds or longer)
  by_third?: IntervalThirds;
  end_hr?: string; // Average over the last 10 seconds

  // Elevation
  elevation_gain?: string; // e.g., "45 m"
  average_gradient?: string; // e.g., "1.9%"

  // W'bal (anaerobic capacity)
  wbal_start?: string; // e.g., "12500 J"
  wbal_end?: string;
  energy_above_ftp?: string;

  // Heat metrics (only present if heat strain data available)
  min_heat_strain_index?: number;
  max_heat_strain_index?: number;
  median_heat_strain_index?: number;
  start_heat_strain_index?: number;
  end_heat_strain_index?: number;

  // Ambient temperature metrics
  min_ambient_temperature?: string; // e.g., "18.0 °C"
  max_ambient_temperature?: string;
  median_ambient_temperature?: string;
  start_ambient_temperature?: string;
  end_ambient_temperature?: string;
}

/** Averages over the first, middle and last third of an interval. */
export interface IntervalThirds {
  power?: string[]; // e.g., ["315 W", "311 W", "310 W"]
  heart_rate?: string[];
  cadence?: string[];
  pace?: string[]; // Runs, walks, hikes, swims, rowing and SkiErg
}

/** One pass of a timed Zwift segment. */
export interface ZwiftSegmentEffort {
  name: string; // e.g., "Montmartre KOM"
  type: 'sprint' | 'climb' | 'segment';
  pass: number; // 1 for the first time over it in the activity
  start_offset: string; // Elapsed time from activity start, e.g. "0:44:52"
  duration: string;
  distance: string;
  average_power?: string;
  average_hr?: string;
  average_cadence?: string;
  average_speed?: string;
  average_pace?: string; // Runs
  average_gradient?: string; // Climbs
  climb_category?: string; // "4" (easiest) to "1", then "HC"
  strava_segment_url?: string;
}

export interface IntervalGroup {
  id: string; // e.g., "56s@314w91rpm" - human-readable summary
  count: number;
  average_power?: string;
  average_hr?: string;
  average_cadence?: string;
  average_speed?: string; // e.g., "32.5 km/h"
  average_pace?: string; // Runs, walks, hikes, swims, rowing and SkiErg, e.g., "4:14/km"
  distance?: string; // e.g., "1.2 km"
  duration?: string; // e.g., "0:00:56"
  elevation_gain?: string; // e.g., "45 m"
}

export interface WorkoutIntervalsResponse {
  activity_id: string;
  intervals: WorkoutInterval[];
  groups: IntervalGroup[];
}

// Workout note/message from the athlete
export interface WorkoutNote {
  id: string;
  /** The author's name */
  author: string;
  /** The author's Intervals.icu athlete ID */
  athlete_id?: string;
  written_by?: NoteAuthor;
  created: string;
  type: string;
  content: string;
  attachment_url?: string;
  attachment_mime_type?: string;
}

export interface WorkoutNotesResponse {
  activity_id: string;
  notes: WorkoutNote[];
}

// ============================================
// Daily Summary
// ============================================

/**
 * Why a section of a today's response is missing. Reported in `data_status`
 * so the model can tell an unconfigured source from a failed fetch from a
 * source that simply has nothing yet (e.g. Whoop hasn't scored recovery).
 */
export type DataStatusReason = 'not_configured' | 'fetch_failed' | 'no_data';

/** Map of missing section → reason. Only sections that are missing appear. */
export type DataStatus = Partial<Record<string, DataStatusReason>>;

/** Workout counts and load for today, planned vs. completed. */
export interface TodaysWorkoutTotals {
  planned: number;
  completed: number;
  /** Sum of expected TSS across planned workouts that declare one */
  tss_planned: number;
  /** Sum of TSS across completed workouts */
  tss_completed: number;
  /** Planned workouts with no expected TSS, so tss_planned undercounts. Omitted when 0 */
  planned_without_tss?: number;
}

/** The "what's today?" block shared by both today tools. */
export interface TodaysOverview {
  /** Active TrainerRoad training phase as of today. Null when no phase marker is known */
  training_phase: TrainingPhase | null;
  /** Today's races, if any */
  races: Race[];
  /** Active calendar annotations overlapping today */
  annotations: Annotation[];
  workouts: TodaysWorkoutTotals;
}

/** Today's workout lists, shared by both today tools. */
export interface TodaysWorkouts {
  planned: PlannedWorkout[];
  completed: WorkoutWithWhoop[];
}

/**
 * Today's activities: overview plus the planned/completed workout lists, with
 * full per-activity detail on completed workouts.
 */
export interface TodaysActivitiesResponse {
  /** Current time in ISO 8601 format (YYYY-MM-DDTHH:mm:ss±HH:mm) in the user's local timezone */
  current_time: string;
  overview: TodaysOverview;
  workouts: TodaysWorkouts;
  data_status?: DataStatus;
}

/**
 * Complete daily summary, grouped by the question each block answers:
 * what's on today, how recovered the athlete is, current training load,
 * the workouts themselves, and conditions.
 */
export interface DailySummary {
  /** Current time in ISO 8601 format (YYYY-MM-DDTHH:mm:ss±HH:mm) in the user's local timezone */
  current_time: string;
  overview: TodaysOverview;
  readiness: {
    /** Whoop recovery and last night's sleep. Absent when Whoop is not configured */
    whoop: { recovery: WhoopRecoveryData | null; sleep: WhoopSleepData | null } | null;
    /** Intervals.icu wellness for today, with its per-field `sources` map */
    wellness: WellnessData | null;
    /** 42-day average and spread of HRV, resting HR and sleep, to judge today's values against */
    baseline?: WellnessStatsSummary | null;
  };
  load: {
    /** CTL/ATL/TSB from Intervals.icu */
    fitness: FitnessMetrics | null;
    /** Today's Whoop day strain */
    whoop_strain: StrainData | null;
  };
  /** Workout lists; completed workouts use the summary shape */
  workouts: TodaysWorkouts;
  /** Compact per-location forecast for today */
  weather: CompactLocationForecast[];
  data_status?: DataStatus;
}

// ============================================
// Weather forecast (Google Weather API)
// ============================================

/**
 * A forecast location pulled from the athlete's Intervals.icu weather config.
 * Latitude/longitude are forwarded to Google Weather; `location` is the
 * original "City,Region,Country" string from Intervals.icu, surfaced verbatim
 * so the model has region/country context.
 */
export interface WeatherLocation {
  id: number;
  label: string;
  latitude: number;
  longitude: number;
  location: string;
}

/**
 * Air-quality index attached to a CurrentWeather or HourlyForecast entry.
 * Sourced from Google's Air Quality API. We always request the local index
 * (e.g., US EPA, DEFRA); `index_display_name` identifies which scale the
 * AQI value is on, since "AQI 41" alone is ambiguous across jurisdictions.
 */
export interface AirQuality {
  /** Numeric index value on the local AQI scale */
  aqi: number;
  /** Category label for the AQI band (e.g., "Good air quality") */
  category?: string;
  /** Lower-case pollutant code that drives the AQI value (e.g., "pm25", "o3") */
  dominant_pollutant?: string;
  /** Human-readable name for the AQI scale (e.g., "AQI (US)") */
  index_display_name?: string;
}

/**
 * One bucket of the Universal Pollen Index for the day. Pollen types and
 * plants at the same UPI value are grouped together so the model can scan
 * "what's elevated" without re-deriving it from a per-entry list. Only levels
 * with at least one entry are emitted; values of 0 are dropped upstream.
 */
export interface PollenIndexLevel {
  /** Numeric UPI value (typically 1–5; higher = more pollen). */
  value: number;
  /** Category band for this UPI value (e.g., "Very low", "Moderate", "High"). */
  category?: string;
  /** One-line description of what this UPI value means for sensitive people. */
  description?: string;
  /** Pollen-type display names at this UPI level (e.g., "Grass", "Tree", "Weed"). */
  pollen_types?: string[];
  /** Plant display names at this UPI level (e.g., "Birch", "Oak", "Ragweed"). */
  plants?: string[];
}

/**
 * Pollen forecast for a single day at a location. Sourced from Google's
 * Pollen API. Empty days (everything at UPI 0) are omitted upstream.
 */
export interface Pollen {
  /** Date the forecast applies to, in YYYY-MM-DD format (athlete's timezone). */
  date: string;
  /** Pollen activity grouped by UPI value, sorted by value descending (worst first). */
  universal_pollen_index: PollenIndexLevel[];
}

/**
 * Slimmed-down current-conditions block. Times stay as ISO strings so
 * formatResponseDates renders them in the athlete's timezone.
 */
export interface CurrentWeather {
  as_of?: string;
  condition?: string;
  daylight?: boolean;
  cloud_cover?: string;
  humidity?: string;
  temperature?: string;
  temperature_apparent?: string;
  temperature_dew_point?: string;
  temperature_heat_index?: string;
  temperature_wind_chill?: string;
  pressure?: string;
  precipitation_amount?: string;
  precipitation_chance?: string;
  precipitation_type?: string;
  thunderstorm_probability?: string;
  uv_index?: number;
  visibility?: string;
  wind_direction?: string;
  wind_speed?: string;
  wind_gust?: string;
  air_quality?: AirQuality;
}

/**
 * One hour of Google Weather's hourly forecast.
 */
export interface HourlyForecast {
  forecast_start?: string;
  forecast_end?: string;
  condition?: string;
  daylight?: boolean;
  cloud_cover?: string;
  humidity?: string;
  precipitation_amount?: string;
  precipitation_chance?: string;
  precipitation_type?: string;
  thunderstorm_probability?: string;
  pressure?: string;
  temperature?: string;
  temperature_apparent?: string;
  temperature_dew_point?: string;
  temperature_heat_index?: string;
  temperature_wind_chill?: string;
  temperature_wet_bulb?: string;
  uv_index?: number;
  visibility?: string;
  wind_direction?: string;
  wind_speed?: string;
  wind_gust?: string;
  air_quality?: AirQuality;
}

/**
 * A weather alert reduced to the fields useful for training decisions.
 */
export interface WeatherAlert {
  title?: string;
  description?: string;
  event_type?: string;
  area_name?: string;
  severity?: string;
  urgency?: string;
  certainty?: string;
  start_time?: string;
  expiration_time?: string;
  source?: string;
}

/**
 * Sunrise / sunset for a forecast date. Both fields are pre-formatted in the
 * location's timezone. Either may be absent in polar regions where the sun
 * doesn't rise or set during the local day.
 */
export interface SunEvents {
  sunrise?: string;
  sunset?: string;
}

/**
 * Lunar events for a forecast date: phase + the first moonrise/moonset of the
 * local day. Times are pre-formatted in the location's timezone. `moon_phase`
 * is sentence-cased (e.g., "Waxing crescent", "Full moon"); rise/set may be
 * absent when the moon doesn't cross the horizon during the local day.
 */
export interface MoonEvents {
  moon_phase?: string;
  moonrise?: string;
  moonset?: string;
}

/**
 * Daily forecast summary surfaced for race-week planning.
 *
 * Most fields come from the daytime half of Google's daily forecast (the half
 * that matters for outdoor training); high/low temps and the daily heat-index
 * peak span the full 24-hour day. Reuses the unit-in-value formatting
 * convention from {@link CurrentWeather} and {@link HourlyForecast}.
 *
 * Distinct from {@link DailySummary} (today's-data summary response) — this
 * type is a forecast block embedded inside {@link LocationForecast}.
 */
export interface DailyForecastSummary {
  condition?: string;
  temperature_max?: string;
  temperature_min?: string;
  temperature_max_apparent?: string;
  temperature_min_apparent?: string;
  temperature_heat_index_max?: string;
  cloud_cover?: string;
  humidity?: string;
  precipitation_amount?: string;
  precipitation_chance?: string;
  precipitation_type?: string;
  thunderstorm_probability?: string;
  uv_index?: number;
  wind_direction?: string;
  wind_speed?: string;
  wind_gust?: string;
  sun_events?: SunEvents;
  moon_events?: MoonEvents;
}

/**
 * Forecast for a single location, assembled from Google Weather responses.
 *
 * Field presence depends on the forecast date:
 * - `current_conditions` and `alerts` are populated only when the forecast
 *   date is today (alerts are inherently near-term; current conditions are
 *   N/A for future dates).
 * - `pollen` is populated only when the date is within the Google Pollen
 *   API's forecast window.
 * - `hourly_forecast` covers the remaining hours of the day when the date
 *   is today, and all 24 hours of the day otherwise.
 */
export interface LocationForecast {
  /** Parts of the forecast that couldn't be fetched, e.g. `weather alerts`. Omitted when all were */
  unavailable?: string[];
  /** Human-readable label. For Intervals.icu locations this is the configured
   * label (e.g., "Home", "Moose"); for geocoded queries this is Google's
   * resolved formatted address. */
  location: string;
  latitude: number;
  longitude: number;
  /** Elevation at the location, sourced from the Google Elevation API. */
  elevation?: string;
  /** The date this forecast is for (YYYY-MM-DD) in the location's timezone. */
  forecast_date?: string;
  /** Current conditions. Only populated when the forecast date is today. */
  current_conditions?: CurrentWeather | null;
  /** Daily forecast summary for the date. */
  daily_summary?: DailyForecastSummary;
  hourly_forecast: HourlyForecast[];
  /** Active weather alerts whose effective window overlaps the forecast date. */
  alerts?: WeatherAlert[];
  /** Pollen forecast for the location on the forecast date. */
  pollen?: Pollen;
}

/**
 * Current conditions trimmed to what matters for deciding when and how to
 * train today. Field names match {@link CurrentWeather}.
 */
export type CompactCurrentWeather = Pick<
  CurrentWeather,
  | 'condition'
  | 'temperature'
  | 'temperature_apparent'
  | 'humidity'
  | 'precipitation_chance'
  | 'precipitation_type'
  | 'thunderstorm_probability'
  | 'uv_index'
  | 'wind_direction'
  | 'wind_speed'
  | 'wind_gust'
  | 'air_quality'
>;

/**
 * One hour of the compact forecast embedded in the daily summary. Field names
 * match {@link HourlyForecast}; `hour` is the local start time of the hour.
 */
export interface CompactHourlyForecast
  extends Pick<
    HourlyForecast,
    | 'condition'
    | 'temperature'
    | 'temperature_apparent'
    | 'precipitation_chance'
    | 'precipitation_type'
    | 'thunderstorm_probability'
    | 'wind_speed'
    | 'wind_gust'
  > {
  /** Local start time of the hour at the location (e.g., "8:00 AM MST") */
  hour?: string;
  /** AQI value only; the scale name and category are on current_conditions */
  air_quality?: { aqi: number };
}

/**
 * Per-location forecast as embedded in the daily summary: the full daily
 * summary, alerts, and pollen, with trimmed current conditions and hourly
 * entries. The weather tool returns the full {@link LocationForecast}.
 */
export interface CompactLocationForecast {
  /** Parts of the forecast that couldn't be fetched, e.g. `weather alerts`. Omitted when all were */
  unavailable?: string[];
  location: string;
  elevation?: string;
  current_conditions?: CompactCurrentWeather | null;
  daily_summary?: DailyForecastSummary;
  hourly_forecast: CompactHourlyForecast[];
  alerts?: WeatherAlert[];
  pollen?: Pollen;
}

/**
 * Forecast response, one entry per resolved location for the requested date.
 */
export interface ForecastResponse {
  current_time: string;
  forecasts: LocationForecast[];
}

// ============================================
// Today's Data with Timezone Context
// ============================================

/**
 * Whoop data for today's recovery response.
 */
export interface TodaysRecoveryWhoop {
  /** Today's Whoop sleep data, null if unavailable */
  sleep: WhoopSleepData | null;
  /** Today's Whoop recovery data, null if unavailable */
  recovery: WhoopRecoveryData | null;
}

/**
 * Whoop data for today's strain response.
 */
export interface TodaysStrainWhoop {
  /** Today's Whoop strain data, null if unavailable */
  strain: StrainData | null;
}

/**
 * Today's completed workouts with current time in user's timezone.
 * Returned by get_todays_completed_workouts tool.
 */
export interface TodaysCompletedWorkoutsResponse {
  /** Current time in ISO 8601 format (YYYY-MM-DDTHH:mm:ss±HH:mm) in the user's local timezone */
  current_time: string;
  /** Completed workouts from Intervals.icu with matched Whoop data */
  workouts: WorkoutWithWhoop[];
}

/**
 * Today's planned workouts with current time in user's timezone.
 * Returned by get_todays_planned_workouts tool.
 */
export interface TodaysPlannedWorkoutsResponse {
  /** Current time in ISO 8601 format (YYYY-MM-DDTHH:mm:ss±HH:mm) in the user's local timezone */
  current_time: string;
  /** Planned workouts from TrainerRoad and Intervals.icu */
  workouts: PlannedWorkout[];
  /** Calendars that failed to load, so `workouts` is incomplete */
  unavailable_sources?: PlannedWorkoutSource[];
}


// ============================================
// Performance Curves
// ============================================

// Power curve data point for a specific duration
export interface PowerCurvePoint {
  duration_seconds: number;
  duration_label: string; // e.g., "5s", "1min", "5min", "20min"
  watts: number;
  watts_per_kg: number;
}

// Per-activity power curve
export interface ActivityPowerCurve {
  activity_id: string;
  date: string;
  weight_kg: number;
  curve: PowerCurvePoint[];
}

// Best value at a specific duration
export interface PowerBest {
  power: string; // e.g., "320 W"
  power_to_weight: string; // e.g., "4.2 W/kg"
  activity_id: string;
  date: string;
}

// Summary statistics for power curves - key durations
export interface PowerCurveSummary {
  best_5s: PowerBest | null;
  best_30s: PowerBest | null;
  best_1min: PowerBest | null;
  best_5min: PowerBest | null;
  best_20min: PowerBest | null;
  best_60min: PowerBest | null;
  best_2hr: PowerBest | null;
  estimated_ftp: string | null; // 95% of best 20min, e.g., "260 W"
}

// Comparison between two periods for power curves
export interface PowerCurveComparison {
  duration_label: string;
  current_power: string;
  previous_power: string;
  change_power: string;
  change_percent: string;
  improved: boolean;
}

// Full power curves response
export interface PowerCurvesResponse {
  period: Period;
  /** Set when the range is the athlete's current or previous season */
  season?: 'current' | 'previous';
  sport: string;
  activity_count: number;
  durations_analyzed: string[]; // Human-readable labels
  summary: PowerCurveSummary;
  /** Best power at each requested duration, in the order asked for */
  bests?: Array<{ duration: string } & Partial<PowerBest>>;
  /** Models Intervals.icu fits to the best-effort curve over the range */
  models?: Array<{ model: string; critical_power?: string; w_prime?: string; pmax?: string; ftp?: string }>;
  // null when compare_to_* params were not supplied (omitted from the response, since nulls are stripped).
  comparison: {
    previous_period: Period;
    previous_activity_count: number;
    changes: PowerCurveComparison[];
  } | null;
}

// Pace curve data point for a specific distance
export interface PaceCurvePoint {
  distance_meters: number;
  distance_label: string; // e.g., "400m", "1km", "5km"
  time_seconds: number;
  pace: string; // Human-readable: "4:30/km" or "1:45/100m"
}

// Per-activity pace curve
export interface ActivityPaceCurve {
  activity_id: string;
  date: string;
  weight_kg: number;
  curve: PaceCurvePoint[];
}

// Best value at a specific distance
export interface PaceBest {
  time: string; // Duration, e.g. "0:20:15"
  pace: string;
  activity_id: string;
  date: string;
}

// Summary statistics for pace curves - key distances
export interface PaceCurveSummary {
  // Running-specific
  best_400m: PaceBest | null;
  best_1km: PaceBest | null;
  best_mile: PaceBest | null;
  best_5km: PaceBest | null;
  best_10km: PaceBest | null;
  best_half_marathon: PaceBest | null;
  best_marathon: PaceBest | null;
  // Swimming-specific (swims also report best_400m)
  best_100m: PaceBest | null;
  best_200m: PaceBest | null;
  best_800m?: PaceBest | null;
  best_1500m: PaceBest | null;
  best_half_iron_swim: PaceBest | null;
  best_iron_swim: PaceBest | null;
}

// Comparison between two periods for pace curves
export interface PaceCurveComparison {
  distance_label: string;
  current_time: string; // e.g. "0:20:15"
  previous_time: string;
  change_time: string; // Signed, e.g. "-0:00:50" (faster)
  change_percent: string; // e.g., "-3.5%"
  improved: boolean; // For pace, improved = faster = lower time
}

// Full pace curves response
export interface PaceCurvesResponse {
  period: Period;
  /** Set when the range is the athlete's current or previous season */
  season?: 'current' | 'previous';
  sport: string;
  gap_adjusted: boolean;
  activity_count: number;
  distances_analyzed: string[];
  summary: PaceCurveSummary;
  /** Best time at each requested distance, in the order asked for */
  bests?: Array<{ distance: string } & Partial<PaceBest>>;
  /** Critical-speed models Intervals.icu fits to the best-effort curve over the range */
  models?: Array<{ model: string; critical_pace: string; d_prime?: string; fit_r2?: number }>;
  // null when compare_to_* params were not supplied (omitted from the response, since nulls are stripped).
  comparison: {
    previous_period: Period;
    previous_activity_count: number;
    changes: PaceCurveComparison[];
  } | null;
}

// HR curve data point for a specific duration
export interface HRCurvePoint {
  duration_seconds: number;
  duration_label: string;
  bpm: number;
}

// Per-activity HR curve
export interface ActivityHRCurve {
  activity_id: string;
  date: string;
  curve: HRCurvePoint[];
}

// Best value at a specific duration
export interface HRBest {
  hr: string; // e.g., "180 bpm"
  activity_id: string;
  date: string;
}

// Summary statistics for HR curves - key durations
export interface HRCurveSummary {
  max_5s: HRBest | null;
  max_30s: HRBest | null;
  max_1min: HRBest | null;
  max_5min: HRBest | null;
  max_20min: HRBest | null;
  max_60min: HRBest | null;
  max_2hr: HRBest | null;
}

// Comparison between two periods for HR curves
export interface HRCurveComparison {
  duration_label: string;
  current_hr: string;
  previous_hr: string;
  change_hr: string;
  change_percent: string;
}

// Full HR curves response
export interface HRCurvesResponse {
  period: Period;
  /** Set when the range is the athlete's current or previous season */
  season?: 'current' | 'previous';
  sport: string | null;
  activity_count: number;
  durations_analyzed: string[];
  summary: HRCurveSummary;
  /** Maximum sustained HR at each requested duration, in the order asked for */
  bests?: Array<{ duration: string } & Partial<HRBest>>;
  // null when compare_to_* params were not supplied (omitted from the response, since nulls are stripped).
  comparison: {
    previous_period: Period;
    previous_activity_count: number;
    changes: HRCurveComparison[];
  } | null;
}

// ============================================
// Activity Totals
// ============================================

/**
 * Zone entry with name, time, and percentage.
 */
export interface ZoneTotalEntry {
  /** Zone name (e.g., "Recovery", "Endurance", "Tempo", "Sweet Spot") */
  name: string;
  /** Total time spent in this zone (e.g., "282:38:00") */
  time: string;
  /** Share of total time in this zone (e.g., "23%") */
  percentage: string;
}

/**
 * Sport-specific totals.
 */
export interface SportTotals {
  /** Number of activities for this sport */
  activities: number;
  /** Total duration for this sport (e.g., "396:34:00") */
  duration: string;
  /** Total distance for this sport (e.g., "12945 km" or "35 km" for swimming) */
  distance: string;
  /** Total climbing for this sport (e.g., "93782 m"). Only present if > 0. */
  climbing?: string;
  /** Total training load (TSS) for this sport */
  load: number;
  /** Total calories burned for this sport (e.g., "12450 kcal") */
  calories: string;
  /** Total work done for this sport (e.g., "308364 kJ"). Only present if > 0. */
  work?: string;
  /** Total time in the Sweet Spot band; overlaps Tempo/Threshold power zones. Only present if > 0. */
  sweet_spot_time?: string;
  /** Total coasting/recovery time (cycling only) */
  coasting?: string;
  /** Activities whose detail (e.g. Strava imports) is missing from the zone distributions and Sweet Spot time. Only present if > 0. */
  activities_without_zones?: number;
  /** Zone distributions for this sport */
  zones: {
    /** Power zone distribution (if available for this sport) */
    power?: ZoneTotalEntry[];
    /** Pace zone distribution (if available for this sport) */
    pace?: ZoneTotalEntry[];
    /** Heart rate zone distribution */
    heart_rate?: ZoneTotalEntry[];
  };
}

/**
 * Activity totals response.
 */
export interface ActivityTotalsResponse {
  /** Time period analyzed */
  period: Period & {
    /** Days with at least one activity */
    active_days: number;
  };
  /** Aggregated totals across all activities. Zone breakdowns live per-sport in by_sport[*].zones. */
  totals: {
    /** Total number of activities */
    activities: number;
    /** Total moving time across all activities (e.g., "508:30:00") */
    duration: string;
    /** Total distance covered (e.g., "13979 km") */
    distance: string;
    /** Total elevation gain (e.g., "93782 m"). Only present if > 0. */
    climbing?: string;
    /** Total training load (TSS) */
    load: number;
    /** Total calories burned (e.g., "12450 kcal") */
    calories: string;
    /** Total work done in kilojoules (e.g., "308364 kJ"). Only present if > 0. */
    work?: string;
    /** Total coasting/recovery time (e.g., "3:45:00") */
    coasting: string;
    /** Activities whose detail (e.g. Strava imports) is missing from the per-sport zone distributions. Only present if > 0. */
    activities_without_zones?: number;
  };
  /** Breakdown by sport type */
  by_sport: {
    [sport: string]: SportTotals;
  };
  /** Averages of the main wellness metrics over the range */
  wellness?: WellnessAverages;
  /** One row per week, month or year, when group_by is set */
  rows?: ActivityTotalsRow[];
}

/** One day of a week review: planned workouts paired with completed ones. */
/** The details of an activity that take calls of their own, besides its notes. */
export type ActivityDetail = 'intervals' | 'recorded_metrics' | 'weather';

export interface PeriodReviewDay {
  date: string;
  planned: Array<{
    name: string;
    sport?: ActivityType;
    source: PlannedWorkout['source'];
    expected_load?: number;
    actual_load?: number;
    expected_duration?: string;
    actual_duration?: string;
    status: 'completed' | 'partial' | 'missed' | 'today' | 'upcoming' | 'unknown';
    activity_id?: string;
  }>;
  completed: Array<{
    id: string;
    name?: string;
    sport?: ActivityType;
    duration?: string;
    load?: number;
    coach_rating?: string;
    planned: boolean;
  }>;
}

/** Headline totals of a period used for comparisons. */
export interface PeriodTotalsComparison {
  start_date: string;
  end_date: string;
  activities: number;
  duration: string;
  distance: string;
  load: number;
  /** Change from this period to the reviewed one */
  change: {
    activities: number;
    duration: string;
    distance: string;
    load: number;
  };
}

/** get_period_review response. */
export interface PeriodReview {
  period: Period;
  kind: 'week' | 'month' | 'year';
  /** True when the period hasn't ended yet; totals cover it through today */
  in_progress?: boolean;
  totals?: ActivityTotalsResponse['totals'];
  by_sport?: ActivityTotalsResponse['by_sport'];
  wellness?: WellnessAverages;
  weeks?: ActivityTotalsRow[];
  compared_to?: {
    previous_period?: PeriodTotalsComparison;
    same_period_last_year?: PeriodTotalsComparison;
  };
  fitness?: {
    start_ctl: number;
    end_ctl: number;
    ctl_change: number;
    end_atl: number;
    end_tsb: number;
    peak_ctl: number;
    peak_ctl_date: string;
  };
  races: Race[];
  annotations: Annotation[];
  training_phase?: TrainingPhase | null;
  /** Calendars that couldn't be fully read, so races, annotations or planned workouts may be missing */
  unavailable_sources?: PlannedWorkoutSource[];
  /** Why a section is missing or incomplete */
  data_status?: DataStatus;
  days?: PeriodReviewDay[];
}

/** Averages of the main wellness metrics over a period. */
export interface WellnessAverages {
  average_sleep?: string;
  average_hrv?: string;
  average_resting_hr?: string;
  average_weight?: string;
}

/** Totals for one week, month or year of a range. */
export interface ActivityTotalsRow {
  /** First day of the week (Monday), month or year */
  start_date: string;
  activities: number;
  duration: string;
  distance: string;
  climbing?: string;
  load: number;
  wellness?: WellnessAverages;
}

/** Response of get_activity_streams. */
export interface ActivityStreamsResponse {
  activity_id: string;
  activity_type?: ActivityType;
  name?: string;
  window: {
    start: string;
    end: string;
    duration: string;
  };
  points: number;
  point_interval: string;
  channels: Array<{ name: string; unit: string; values: Array<number | null> }>;
  available_channels: string[];
  unavailable_channels?: string[];
}

/** Intervals.icu power vs. heart rate analysis of one activity. */
export interface ActivityPowerHR {
  power_hr?: number;
  power_hr_first_half?: number;
  power_hr_second_half?: number;
  decoupling?: string;
  power_hr_z2?: number;
  cadence_z2?: string;
  hr_lag?: string;
  warmup_excluded?: string;
  cooldown_excluded?: string;
}

/** Average, spread and day count of one wellness metric over a range. */
export interface WellnessMetricStats {
  average: string;
  stddev?: string;
  days: number;
}

/** Averages and spread of the main wellness metrics over a range. */
export interface WellnessStatsSummary {
  start_date: string;
  end_date: string;
  hrv?: WellnessMetricStats;
  resting_hr?: WellnessMetricStats;
  sleep?: WellnessMetricStats;
}
