/**
 * Zod response schemas for MCP tool outputs.
 *
 * Each tool exports a `<tool>OutputSchema` raw shape used as the tool's
 * `outputSchema` per the 2026-07-28 MCP spec. Field-level `.describe()` calls
 * carry through to the JSON Schema that clients receive via `tools/list`,
 * so the model learns what each field means without us injecting a
 * `field_descriptions` glossary into every response payload.
 *
 * Schemas use `.optional()` liberally because the response builder strips
 * null/undefined fields to save tokens — required fields would fail validation
 * when their value is null in source data.
 */

import { z } from 'zod';
import { COACH_NOTE_TYPES } from '../utils/coach-notes.js';

/**
 * Optional actionable next-step suggestions emitted by the response builder
 * when a tool's hint generators fire. Schemas that opt in include this field
 * so the validator accepts the injected `hints` array. Hints reach the model
 * via structuredContent; clients that only read `content` see them in the
 * serialized JSON copy.
 *
 * Avoid underscore prefixes here — some MCP clients (e.g. MCP Inspector) treat
 * `_*` properties as protocol-private and filter them out of schema validation,
 * which would cause the injected hints to look like an extra property.
 */
const hintsField = z
  .array(z.string())
  .optional()
  .describe('Findings from the data that another tool can act on or has more detail about');

/**
 * Standard period object shared by every date-range tool.
 */
const PeriodZ = z.object({
  start_date: z.string().describe('First date in the range'),
  end_date: z.string().describe('Last date in the range (inclusive)'),
  days: z.number().describe('Number of calendar days in the range, inclusive'),
}).passthrough();

const periodField = PeriodZ.describe('Date range the response covers');

// ============================================
// Zones (heart rate, power, pace, heat)
// ============================================

const HRZoneZ = z.object({
  name: z.string().optional().describe('Zone name (e.g., "Recovery", "Endurance", "Threshold")'),
  low_hr: z.string().optional().describe('Lower bound of the heart rate range for this zone'),
  high_hr: z.string().nullable().optional().describe('Upper bound of the heart rate range. Absent for the top zone (no upper bound)'),
  time_in_zone: z.string().optional().describe('Total time spent in this zone'),
}).passthrough();

const PowerZoneZ = z.object({
  name: z.string().optional().describe('Zone name (e.g., "Recovery", "Endurance", "Sweet Spot", "VO2 Max")'),
  low_pct: z.string().optional().describe('Lower bound of the zone, as a percentage of FTP'),
  high_pct: z.string().nullable().optional().describe('Upper bound of the zone as a percentage of FTP. Absent for the top zone (no upper bound)'),
  low_power: z.string().optional().describe('Lower bound of the zone in absolute power'),
  high_power: z.string().nullable().optional().describe('Upper bound of the zone in absolute power. Absent for the top zone (no upper bound)'),
  time_in_zone: z.string().optional().describe('Total time spent in this zone'),
}).passthrough();

const PaceZoneZ = z.object({
  name: z.string().optional().describe('Zone name (e.g., "Easy", "Marathon", "Threshold", "Interval")'),
  low_pct: z.string().optional().describe('Lower bound of the zone, as a percentage of threshold pace'),
  high_pct: z.string().nullable().optional().describe('Upper bound of the zone as a percentage of threshold pace. Absent for the top zone (no upper bound)'),
  slow_pace: z.string().nullable().optional().describe('Slower edge of the zone (longer time per unit distance). Absent for the slowest zone (no lower bound)'),
  fast_pace: z.string().nullable().optional().describe('Faster edge of the zone (shorter time per unit distance). Absent for the fastest zone (no upper bound)'),
  time_in_zone: z.string().optional().describe('Total time spent in this zone'),
}).passthrough();

const HeatZoneZ = z.object({
  name: z.string().optional().describe('Zone name (e.g., "No Heat Strain", "Moderate Heat Strain", "High Heat Strain", "Extremely High Heat Strain")'),
  low_heat_strain_index: z.number().optional().describe('Lower bound of the Heat Strain Index range for this zone'),
  high_heat_strain_index: z.number().nullable().optional().describe('Upper bound of the Heat Strain Index range. Absent for the top zone (no upper bound)'),
  time_in_zone: z.string().optional().describe('Total time spent in this zone'),
}).passthrough();

// ============================================
// Workout intervals & notes (used inside workouts)
// ============================================

const writtenByField = z.enum(['athlete', 'coach', 'other']).optional().describe("Who wrote it. athlete is the user's own words; coach is Domestique's AI coach, whose conclusions are not the athlete's words; other is anyone else, such as a human coach. Absent when unknown");

const WorkoutNoteZ = z.object({
  id: z.string().optional().describe('Unique identifier of the note'),
  athlete_id: z.string().optional().describe('Intervals.icu athlete ID of whoever wrote the note'),
  author: z.string().optional().describe('Name of whoever wrote the note'),
  written_by: writtenByField,
  created: z.string().optional().describe('Timestamp when the note was created'),
  type: z.string().optional().describe('Note type (typically TEXT)'),
  content: z.string().optional().describe('The text of the note; see written_by for whose words they are'),
  attachment_url: z.string().optional().describe('URL to an attached file (if any)'),
  attachment_mime_type: z.string().optional().describe('MIME type of the attachment (e.g., image/jpeg)'),
}).passthrough();

const WorkoutIntervalZ = z.object({
  type: z.enum(['WORK', 'RECOVERY']).optional().describe('Interval type: WORK (hard effort) or RECOVERY (easy/rest)'),
  label: z.string().optional().describe('Custom label if assigned'),
  group_id: z.string().optional().describe('ID linking similar intervals (e.g., "56s@314w91rpm")'),
  start_offset: z.string().optional().describe('Elapsed time from the start of the activity to the start of this interval'),
  duration: z.string().optional().describe('Duration of this interval'),
  distance: z.string().optional().describe('Distance covered during this interval'),
  average_power: z.string().optional().describe('Average power during this interval'),
  max_power: z.string().optional().describe('Peak power reached during this interval'),
  normalized_power: z.string().optional().describe('Normalized Power (NP) during this interval'),
  power_to_weight: z.string().optional().describe('Power-to-weight ratio during this interval'),
  power_zone: z.number().optional().describe('Power zone number (1-7)'),
  intensity_factor: z.number().optional().describe('Intensity Factor (IF) for this interval'),
  interval_tss: z.number().optional().describe('Training Stress Score contributed by this interval'),
  average_hr: z.string().optional().describe('Average heart rate during this interval'),
  max_hr: z.string().optional().describe('Peak heart rate reached during this interval'),
  hr_decoupling: z.string().optional().describe('Power:HR decoupling during this interval; positive indicates cardiac drift'),
  average_cadence: z.string().optional().describe('Average cadence during this interval'),
  stride_length: z.string().optional().describe('Average stride length during this interval (running)'),
  average_speed: z.string().optional().describe('Average speed during this interval'),
  average_pace: z.string().optional().describe('Average pace during this interval (running, walking, hiking, swimming, rowing, SkiErg)'),
  by_third: z
    .looseObject({
      power: z.array(z.string()).optional(),
      heart_rate: z.array(z.string()).optional(),
      cadence: z.array(z.string()).optional(),
      pace: z.array(z.string()).optional(),
    })
    .optional()
    .describe('Averages over the first, middle and last third of this interval (90 seconds or longer). Shows changes the interval average hides, such as cadence dropping while a smart trainer holds the power'),
  end_hr: z.string().optional().describe('Heart rate over the last 10 seconds of this interval (90 seconds or longer); on a recovery, how far heart rate came down'),
  elevation_gain: z.string().optional().describe('Elevation gain during this interval'),
  average_gradient: z.string().optional().describe('Average gradient'),
  wbal_start: z.string().optional().describe("W'bal at interval start; remaining anaerobic capacity"),
  wbal_end: z.string().optional().describe("W'bal at interval end"),
  energy_above_ftp: z.string().optional().describe('Work done above FTP; anaerobic contribution'),
  min_heat_strain_index: z.number().optional().describe('Minimum heat strain index during the interval'),
  max_heat_strain_index: z.number().optional().describe('Maximum heat strain index during the interval'),
  median_heat_strain_index: z.number().optional().describe('Median heat strain index during the interval'),
  start_heat_strain_index: z.number().optional().describe('Heat strain index at the start of the interval'),
  end_heat_strain_index: z.number().optional().describe('Heat strain index at the end of the interval'),
  min_ambient_temperature: z.string().optional().describe("Minimum ambient temperature during the interval (water for swimming, air otherwise), recorded by the user's watch or bike computer"),
  max_ambient_temperature: z.string().optional().describe('Maximum ambient temperature during the interval'),
  median_ambient_temperature: z.string().optional().describe('Median ambient temperature during the interval. Use this when reporting water temperature for swimming'),
  start_ambient_temperature: z.string().optional().describe('Ambient temperature at the start of the interval'),
  end_ambient_temperature: z.string().optional().describe('Ambient temperature at the end of the interval'),
}).passthrough();

const ZwiftSegmentEffortZ = z.object({
  name: z.string().describe("Segment name in Zwift. Strava's name for the same segment can differ"),
  type: z.enum(['sprint', 'climb', 'segment']).describe('Kind of segment'),
  pass: z.number().describe('Which time over this segment in the activity: 1 for the first'),
  start_offset: z.string().describe('Elapsed time from the start of the activity to the start of the segment'),
  duration: z.string().describe('Time on the segment, including any stops'),
  distance: z.string().describe('Distance covered on the segment'),
  average_power: z.string().optional().describe('Average power on the segment'),
  average_hr: z.string().optional().describe('Average heart rate on the segment'),
  average_cadence: z.string().optional().describe('Average cadence on the segment'),
  average_speed: z.string().optional().describe('Average speed on the segment'),
  average_pace: z.string().optional().describe('Average pace on the segment (running)'),
  average_gradient: z.string().optional().describe('Average gradient of the climb'),
  climb_category: z.string().optional().describe('Category of the climb: 4 (easiest) to 1, then HC'),
  strava_segment_url: z.string().optional().describe('The same segment on Strava'),
}).passthrough();

const IntervalGroupZ = z.object({
  id: z.string().optional().describe('Group identifier (e.g., "56s@314w91rpm" - human-readable summary of the repeated effort)'),
  count: z.number().optional().describe('Number of repetitions in this interval set'),
  average_power: z.string().optional().describe('Average power across all repetitions in this group'),
  average_hr: z.string().optional().describe('Average heart rate across all repetitions in this group'),
  average_cadence: z.string().optional().describe('Average cadence across all repetitions in this group'),
  average_speed: z.string().optional().describe('Average speed across all repetitions in this group'),
  average_pace: z.string().optional().describe('Average pace across all repetitions in this group (running, walking, hiking, swimming, rowing, SkiErg)'),
  distance: z.string().optional().describe('Total distance covered across all repetitions in this group'),
  duration: z.string().optional().describe('Total duration across all repetitions in this group'),
  elevation_gain: z.string().optional().describe('Total elevation gain across all repetitions in this group'),
}).passthrough();

// ============================================
// Whoop matched data (embedded in workouts)
// ============================================

const WhoopZoneDurationsZ = z.object({
  zone_0: z.string().optional().describe('Time in Whoop zone 0 (0-50% of heart rate reserve, very light)'),
  zone_1: z.string().optional().describe('Time in Whoop zone 1 (50-60% of heart rate reserve, light)'),
  zone_2: z.string().optional().describe('Time in Whoop zone 2 (60-70% of heart rate reserve, moderate)'),
  zone_3: z.string().optional().describe('Time in Whoop zone 3 (70-80% of heart rate reserve, vigorous)'),
  zone_4: z.string().optional().describe('Time in Whoop zone 4 (80-90% of heart rate reserve, hard)'),
  zone_5: z.string().optional().describe('Time in Whoop zone 5 (90-100% of heart rate reserve, maximum)'),
}).passthrough();

const WhoopMatchedDataZ = z.object({
  id: z.string().optional().describe('Whoop workout ID for the matched activity. Stable across syncs; useful for correlating Intervals.icu activities with Whoop workouts'),
  strain_score: z.number().optional().describe('Whoop cardiovascular strain score for the matched workout (0-21, logarithmic). Light: 0-9, Moderate: 10-13, High: 14-17, All out: 18-21'),
  average_heart_rate: z.string().optional().describe('Average heart rate Whoop recorded during this matched workout'),
  max_heart_rate: z.string().optional().describe('Peak heart rate Whoop recorded during this matched workout'),
  calories: z.string().optional().describe('Estimated calories Whoop calculated for this matched workout'),
  distance: z.string().optional().describe('Distance Whoop recorded for this matched workout. Only present if Whoop captured GPS or sensor distance'),
  elevation_gain: z.string().optional().describe('Total elevation gain Whoop recorded during this matched workout (ascent only, does not net out descent)'),
  zone_durations: WhoopZoneDurationsZ.optional().describe('Time spent in each Whoop HR zone during this matched workout. Whoop uses heart rate reserve, so zone boundaries may differ from Intervals.icu HR zones'),
}).passthrough();

// ============================================
// Garmin matched data (embedded in workouts)
// ============================================

const GarminTrainingEffectZ = z.object({
  aerobic: z.number().optional().describe("Garmin's aerobic Training Effect (0-5): 0-0.9 no benefit, 1-1.9 minor, 2-2.9 maintaining, 3-3.9 improving, 4-4.9 highly improving, 5 overreaching"),
  anaerobic: z.number().optional().describe("Garmin's anaerobic Training Effect, on the same 0-5 scale as aerobic"),
  label: z.string().optional().describe("Garmin's call on the session's primary benefit (e.g. Recovery, Aerobic Base, Tempo, Lactate Threshold, VO2 Max, Anaerobic Capacity, Sprint)"),
  aerobic_benefit: z.string().optional().describe("Garmin's one-line reading of the aerobic effect (e.g. Highly impacting tempo)"),
  anaerobic_benefit: z.string().optional().describe("Garmin's one-line reading of the anaerobic effect"),
}).passthrough();

const GarminMatchedDataZ = z.object({
  activity_id: z.string().describe('Garmin Connect activity ID of the match. For a multisport race, the ID of this leg'),
  training_effect: GarminTrainingEffectZ.optional().describe("Garmin's Training Effect: its own estimate, from heart rate against Garmin's profile of the athlete, of what the session trained. Computed for uploads (Zwift, other apps) as well as Garmin recordings. Independent of Intervals.icu load and TSS, and it tops out at 5 on long sessions"),
  stamina: z.object({
    start: z.string().optional().describe('Potential stamina at the start'),
    end: z.string().optional().describe('Potential stamina at the end'),
    min: z.string().optional().describe('Lowest available stamina during the activity'),
  }).passthrough().optional().describe("Garmin's stamina estimate, as a share of the athlete's potential. Only from Garmin devices that track it, and only in single-workout views"),
  step_speed_loss: z.string().optional().describe('Average speed lost on each footstrike, from a Garmin watch that measures it. Lower is more efficient. Only in single-workout views'),
  impact_load: z.string().optional().describe("Garmin's estimate of the mechanical load of a run on the body, as an equivalent distance. Only in single-workout views"),
  url: z.string().optional().describe('Garmin Connect page for the matched activity'),
}).passthrough();

// ============================================
// Workout (summary vs detail)
// ============================================
//
// WorkoutSummaryZ is the field set returned by bulk list endpoints that
// intentionally skip per-activity API calls to avoid rate limiting
// (get_activity_history). In list views, zone arrays carry only name and
// time_in_zone; the zone bounds come with full detail. WorkoutDetailZ extends
// it with the fields that need extra per-activity calls (intervals, weather)
// and is returned by get_workout_details and get_todays_activities.

const LeftRightZ = z.looseObject({
  left: z.string().optional().describe('Left side'),
  right: z.string().optional().describe('Right side'),
});

const RunningDynamicsZ = z.looseObject({
  ground_contact_time: z.string().optional().describe('Average time each foot spends on the ground per step'),
  ground_contact_balance: LeftRightZ.optional().describe("Each foot's share of ground contact time; 50/50 is even"),
  vertical_oscillation: z.string().optional().describe('Average bounce: how far the torso rises and falls each step'),
  vertical_ratio: z.string().optional().describe('Vertical oscillation as a share of step length; lower is more efficient'),
});

const PedalingMetricsZ = z.looseObject({
  balance: LeftRightZ.optional().describe("Each leg's share of power; 50/50 is even"),
  torque_effectiveness: LeftRightZ.optional().describe('Share of each pedal stroke that drives the pedal forward rather than resisting it; higher is better'),
  pedal_smoothness: LeftRightZ.optional().describe('Average power over peak power within each pedal stroke; higher means a more even stroke'),
});

const WorkoutSummaryZ = z.object({
  id: z.string().optional().describe('Unique ID of the completed activity in Intervals.icu'),
  start_time: z.string().optional().describe("Activity start time in the user's local timezone"),
  local_start_time: z.string().optional().describe('The same start on the local clock where the activity took place, with its offset. Only present when that differs from start_time, i.e. while travelling'),
  end_time: z.string().optional().describe("Activity end time in the user's local timezone: the start plus elapsed time, pauses included"),
  activity_type: z.string().optional().describe('Sport or discipline of the activity'),
  name: z.string().optional().describe('Name of the activity'),
  description: z.string().optional().describe('Description of the activity'),
  duration: z.string().optional().describe('Moving time; pauses excluded'),
  distance: z.string().optional().describe('Total distance of the activity'),
  source: z.string().optional().describe('Source of the data for this activity'),

  intervals_icu_url: z.string().optional().describe('URL to view this activity on Intervals.icu'),
  garmin_connect_url: z.string().optional().describe('URL to view this activity on Garmin Connect'),
  zwift_url: z.string().optional().describe('URL to view this activity on Zwift'),
  strava_url: z.string().optional().describe('URL to view this activity on Strava'),

  unavailable: z.boolean().optional().describe("True if this workout's full data is unavailable (e.g., Strava-only)"),
  unavailable_reason: z.string().optional().describe('Human-readable reason why the workout is unavailable'),

  tss: z.number().optional().describe('Training load for the activity (Intervals.icu training load: TSS for power-based activities, HR- or pace-based load otherwise)'),
  intensity_factor: z.number().optional().describe('Intensity Factor (IF), how hard it was compared to your FTP'),
  trimp: z.number().optional().describe('Training Impulse, training load derived from average HR relative to resting/max HR and moving time'),
  session_rpe: z.number().optional().describe('Session RPE = RPE × duration in minutes'),
  icu_strain_score: z.number().optional().describe("Intervals.icu strain score (XSS-like, power-based). Unrelated to Whoop's strain score"),

  normalized_power: z.string().optional().describe('Normalized Power (NP) across the entire activity'),
  average_power: z.string().optional().describe('Average power across the entire activity. For rowing and SkiErg it includes rests the machine recorded, and only get_workout_details has it'),
  ftp: z.string().optional().describe('FTP used for this activity'),
  eftp: z.string().optional().describe('FTP estimated by Intervals.icu for the user'),
  activity_eftp: z.string().optional().describe('FTP estimated by Intervals.icu from this activity alone'),
  activity_cp: z.string().optional().describe("Critical power estimated by Intervals.icu from this activity's power model"),
  w_prime: z.string().optional().describe("W' (W prime), anaerobic work capacity, from this activity's power model"),
  pmax: z.string().optional().describe("Highest instant power producible for a very short duration, from this activity's power model"),
  work: z.string().optional().describe('Total work done'),
  work_above_ftp: z.string().optional().describe('Work done above FTP'),
  max_wbal_depletion: z.string().optional().describe("Largest drop in W' balance during the activity: how deep into anaerobic capacity the hardest effort went"),
  polarization_index: z.number().optional().describe('Polarization index of the time-in-zone distribution; above 2.0 indicates a polarized distribution'),
  lthr: z.string().optional().describe('Lactate Threshold Heart Rate at time of activity'),

  average_heart_rate: z.string().optional().describe('Average heart rate across the entire activity'),
  max_heart_rate: z.string().optional().describe('Peak heart rate reached during the activity'),
  hrrc: z.string().optional().describe('Heart rate recovery, the largest HR drop over 60s starting from at least threshold'),

  average_speed: z.string().optional().describe('Average speed during the activity'),
  max_speed: z.string().optional().describe('Maximum speed during the activity'),
  average_pace: z.string().optional().describe('Average pace during the activity (rowing and SkiErg), including rests the machine recorded'),

  average_cadence: z.string().optional().describe('Average cadence across the entire activity'),
  max_cadence: z.string().optional().describe('Peak cadence reached during the activity'),

  variability_index: z.number().optional().describe('Variability Index (VI)'),
  hr_decoupling: z.string().optional().describe('Aerobic decoupling (Pw:HR or Pa:HR) across the activity; positive indicates cardiac drift. Under ~5% suggests good aerobic endurance'),
  efficiency_factor: z.number().optional().describe('Efficiency Factor (EF) = NP / Avg HR'),

  coasting_time: z.string().optional().describe('Total time spent coasting'),
  coasting_percentage: z.string().optional().describe('Share of ride time spent coasting'),

  rpe: z.string().optional().describe('Rate of Perceived Exertion (1=Nothing at all, 2=Very easy, 3=Easy, 4=Comfortable, 5=Slightly challenging, 6=Difficult, 7=Hard, 8=Very hard, 9=Extremely hard, 10=Max effort)'),
  feel: z.string().optional().describe('How the athlete felt (1=Strong, 2=Good, 3=Normal, 4=Poor, 5=Weak)'),
  coach_rating: z.string().optional().describe("The coach's rating of the activity, Intervals.icu's coach's tick (5=Amazing, 4=Good, 3=Seen, 2=Poor, 1=WTF?). Higher is better, the reverse of feel; absent when the coach hasn't rated it"),

  ctl_at_activity: z.number().optional().describe('CTL (fitness) at time of activity'),
  atl_at_activity: z.number().optional().describe('ATL (fatigue) at time of activity'),
  tsb_at_activity: z.number().optional().describe('TSB (form) at time of activity'),

  elevation_gain: z.string().optional().describe('Elevation gain during the activity'),
  elevation_loss: z.string().optional().describe('Elevation lost (descent) during the activity'),
  average_altitude: z.string().optional().describe('Average altitude'),
  min_altitude: z.string().optional().describe('Minimum altitude'),
  max_altitude: z.string().optional().describe('Maximum altitude'),

  calories: z.string().optional().describe('Estimated calories burned'),
  carbs_used: z.string().optional().describe('Estimated carbohydrates used'),
  carbs_intake: z.string().optional().describe("Carbohydrates consumed during activity. Absence doesn't imply lack of consumption"),
  carb_intake_rate: z.string().optional().describe('Rate of carbohydrate intake during the activity'),

  weight: z.string().optional().describe('Athlete weight at time of activity'),
  resting_hr: z.string().optional().describe('Resting heart rate at time of activity'),

  average_stride: z.string().optional().describe('Average stride length'),
  gap: z.string().optional().describe('Gradient Adjusted Pace'),

  pool_length: z.string().optional().describe('Length of the pool'),
  lengths: z.number().optional().describe('Number of pool lengths swum'),

  form_score: z.number().optional().describe('FORM Goggles overall efficiency score (0-100, higher is better) — combines speed, distance per stroke, height, and surface-only swimming'),
  form_head_pitch: z.number().optional().describe('FORM Goggles head pitch score (0-100, higher is better) — angle the swimmer looks up or down in the water, peaking near 30-37°'),
  form_peak_head_roll: z.number().optional().describe('FORM Goggles peak head roll score (0-100, higher is better) — side-to-side head rotation when breathing; lower angles score higher'),
  form_time_to_neutral: z.number().optional().describe("FORM Goggles time-to-neutral score (0-100, higher is better) — how quickly the head returns to neutral after inhaling, vs the swimmer's 5-swim average"),
  form_set_pacing: z.number().optional().describe('FORM Goggles set pacing score (0-100, higher is better) — pacing consistency within a set'),
  form_interval_pacing: z.number().optional().describe('FORM Goggles interval pacing score (0-100, higher is better) — pacing consistency within an interval'),

  custom_fields: z.array(z.object({
    name: z.string().describe('Display name of the custom field in Intervals.icu'),
    value: z.union([z.string(), z.number(), z.boolean()]).describe("Value on this activity, with the field's unit when it has one"),
  }).passthrough()).optional().describe("The athlete's other Intervals.icu custom activity fields that have a value on this activity, by display name"),

  gear: z.string().optional().describe('Name of the gear (bike, shoes) used'),
  device: z.string().optional().describe('Device that recorded the activity'),
  tags: z.array(z.string()).optional().describe('Tags on the activity in Intervals.icu'),

  is_indoor: z.boolean().optional().describe('Whether activity was indoor'),
  virtual_app: z.string().optional().describe('App an indoor activity was done in (e.g. "Zwift", "Rouvy"), when known'),
  location: z.string().optional().describe('Where the activity took place: a real place (e.g. "Boise, Idaho"), also for Rouvy rides on real roads, or a Zwift route and world (e.g. "Chili Pepper in Watopia"). Absent when it is not recorded in Intervals.icu'),
  is_commute: z.boolean().optional().describe('Whether activity was marked as a commute'),
  is_race: z.boolean().optional().describe('Whether activity was marked as a race'),

  hr_zones: z.array(HRZoneZ).optional().describe('Heart rate zone objects for the time of activity (may differ from current athlete profile zones)'),
  power_zones: z.array(PowerZoneZ).optional().describe('Power zone objects for the time of activity (may differ from current athlete profile zones)'),
  sweet_spot_time: z.string().optional().describe('Time spent in the Sweet Spot band. Overlaps the Tempo and Threshold power zones, so it is not part of power_zones and must not be added to their times'),
  pace_zones: z.array(PaceZoneZ).optional().describe('Pace zone objects for the time of activity (may differ from current athlete profile zones)'),

  heat_zones: z.array(HeatZoneZ).optional().describe('Heat zone objects based on the Heat Strain Index (HSI). Only present when heat strain data from a CORE body temperature sensor is available.'),
  max_heat_strain_index: z.number().optional().describe('Maximum Heat Strain Index (HSI) reached during the activity, recorded by a CORE body temperature sensor'),
  median_heat_strain_index: z.number().optional().describe('Median Heat Strain Index (HSI) throughout the activity, recorded by a CORE body temperature sensor'),
  median_core_temperature: z.string().optional().describe('Median core body temperature during the activity, recorded by a CORE sensor'),
  max_core_temperature: z.string().optional().describe('Highest core body temperature during the activity, recorded by a CORE sensor'),
  median_skin_temperature: z.string().optional().describe('Median skin temperature during the activity, recorded by a CORE sensor'),
  average_respiration_rate: z.string().optional().describe("Average breathing rate, estimated by the athlete's watch or heart rate strap"),
  running_dynamics: RunningDynamicsZ.optional().describe('Running form averages, recorded by a running dynamics pod, heart rate strap or watch. Only in detailed views, not history lists'),
  pedaling: PedalingMetricsZ.optional().describe('Pedaling averages, recorded by dual-sided power meter pedals. Only in detailed views, not history lists'),

  min_ambient_temperature: z.string().optional().describe("Minimum ambient temperature during the activity (water for swimming, air otherwise), recorded by the user's watch or bike computer"),
  max_ambient_temperature: z.string().optional().describe('Maximum ambient temperature during the activity'),
  median_ambient_temperature: z.string().optional().describe('Median ambient temperature during the activity. Use this when reporting water temperature for swimming'),
  start_ambient_temperature: z.string().optional().describe('Ambient temperature at the start of the activity'),
  end_ambient_temperature: z.string().optional().describe('Ambient temperature at the end of the activity'),

  rolling_ftp: z.string().optional().describe('Rolling FTP estimate from recent activities'),
  rolling_ftp_delta: z.string().optional().describe('Change in rolling FTP from previous value (positive = increasing)'),
  interval_summary: z.array(z.string()).optional().describe('Human-readable summary of intervals (e.g., ["2x 5m 133w", "3x 10m 202w"])'),
  power_load: z.number().optional().describe('Training load calculated from power data (TSS)'),
  hr_load: z.number().optional().describe('Training load calculated from heart rate data'),
  pace_load: z.number().optional().describe('Training load calculated from pace data (running/swimming)'),
  power_hr_z2: z.number().optional().describe('Power-to-HR ratio in Zone 2 (aerobic efficiency)'),
  power_hr_z2_time: z.string().optional().describe('Amount of Zone 2 time used to calculate power_hr_z2'),
  cadence_z2: z.string().optional().describe('Average cadence during Zone 2 effort'),
  compliance: z.string().optional().describe('Workout compliance against the planned target. "0%" means no planned workout was matched'),
  threshold_pace: z.string().optional().describe('Threshold pace at time of activity (running/swimming)'),

  notes: z.array(WorkoutNoteZ).optional().describe('Notes/messages left by the athlete or others (e.g., a coach) for this activity'),
  unavailable_details: z.array(z.enum(['intervals', 'recorded_metrics', 'weather'])).optional().describe('Details that could not be read, so their absence does not mean there are none. recorded_metrics covers heat, temperature, running and cycling dynamics, per-interval progression, and Zwift segments. Retrying may help'),
  notes_unavailable: z.boolean().optional().describe('True when the notes were asked for but could not be read; absence of notes then does not mean there are none'),

  // Whoop match data — present in summary too because matching is cheap and high-signal
  whoop: WhoopMatchedDataZ.nullable().optional().describe('Matched Whoop activity data. Absent when Whoop is not configured or no match was found'),
  whoop_unavailable: z.boolean().optional().describe('True when the Whoop fetch failed for this date range; absence does not mean no Whoop activity'),

  // Garmin match data — Training Effect in every view; stamina and running impact in single-workout views
  garmin: GarminMatchedDataZ.nullable().optional().describe('Matched Garmin Connect activity data. Absent when Garmin is not connected or no match was found'),
  garmin_unavailable: z.boolean().optional().describe('True when the Garmin fetch failed for this date range; absence does not mean no Garmin activity'),
}).passthrough();

const WorkoutDetailZ = WorkoutSummaryZ.extend({
  intervals: z.array(WorkoutIntervalZ).optional().describe('Individual workout intervals with detailed metrics (power, HR, cadence, duration, timing)'),
  interval_groups: z.array(IntervalGroupZ).optional().describe('Grouped intervals showing repeated efforts (e.g., "4x 5m @ 200w")'),
  zwift_segments: z.array(ZwiftSegmentEffortZ).optional().describe('Zwift activities only: each pass of a timed Zwift climb, sprint or other segment, in order, matched from the recorded position. Segments missing from the zwift-data list are not matched. With a smart trainer holding the power, times reflect the workout and the terrain more than effort'),
  weather_description: z.string().optional().describe('Weather summary for outdoor activities. Not included for indoor activities'),
}).passthrough();

// ============================================
// Whoop sleep / recovery / strain
// ============================================

const WhoopSleepSummaryZ = z.object({
  total_in_bed_time: z.string().optional().describe('Total time the user spent in bed'),
  total_awake_time: z.string().optional().describe('Total time the user spent awake during the sleep period'),
  total_no_data_time: z.string().optional().describe("Total time Whoop didn't receive data from the user"),
  total_light_sleep_time: z.string().optional().describe('Total time the user spent in light sleep'),
  total_slow_wave_sleep_time: z.string().optional().describe('Total time the user spent in deep/slow wave sleep'),
  total_rem_sleep_time: z.string().optional().describe('Total time the user spent in REM sleep'),
  total_restorative_sleep: z.string().optional().describe('Total time the user spent in restorative sleep (slow wave + REM)'),
  sleep_cycle_count: z.number().optional().describe("Number of sleep cycles during the user's sleep"),
  disturbance_count: z.number().optional().describe('Number of disturbances during sleep'),
}).passthrough();

const WhoopSleepNeededZ = z.object({
  total_sleep_needed: z.string().optional().describe('Total sleep needed by the user; sum of all components'),
  baseline: z.string().optional().describe('Sleep needed based on historical trends'),
  need_from_sleep_debt: z.string().optional().describe('Difference between sleep needed and what the user actually got'),
  need_from_recent_strain: z.string().optional().describe("Additional sleep need accrued based on the user's strain"),
  need_from_recent_nap: z.string().optional().describe('Reduction in sleep need from recent naps (negative or zero)'),
}).passthrough();

const WhoopNapZ = z.object({
  nap_summary: WhoopSleepSummaryZ.optional().describe("Summary of the nap's sleep stages"),
  respiratory_rate: z.string().optional().describe('Respiratory rate during the nap'),
  nap_start: z.string().optional().describe("The approximate time the nap started, in the user's local timezone"),
  nap_end: z.string().optional().describe("The approximate time the nap ended, in the user's local timezone"),
}).passthrough();

const WhoopSleepZ = z.object({
  sleep_summary: WhoopSleepSummaryZ.optional().describe("Summary of the user's sleep stages"),
  sleep_needed: WhoopSleepNeededZ.optional().describe('Breakdown of sleep needed prior to this sleep'),
  respiratory_rate: z.string().optional().describe('Respiratory rate during sleep'),
  sleep_performance: z.string().optional().describe('Time asleep ÷ sleep needed (Optimal: ≥85%, Sufficient: 70-85%, Poor: <70%)'),
  sleep_consistency: z.string().optional().describe('Similarity of this sleep/wake times to the previous day'),
  sleep_efficiency: z.string().optional().describe('Share of time in bed actually asleep'),
  sleep_performance_level: z.string().optional().describe("Whoop's label for sleep performance: Optimal, Sufficient, or Poor"),
  sleep_performance_level_description: z.string().optional().describe("Whoop's official description for this sleep performance level"),
  sleep_start: z.string().optional().describe("The approximate time the user fell asleep, in the user's local timezone"),
  sleep_end: z.string().optional().describe("The approximate time the user woke up, in the user's local timezone"),
  naps: z.array(WhoopNapZ).optional().describe('Naps taken during this cycle'),
}).passthrough();

const WhoopRecoveryZ = z.object({
  date: z.string().optional().describe('Date of recovery data'),
  recovery_score: z.string().optional().describe("Reflects the body's readiness for strain. Sufficient: ≥67%, Adequate: 34-66%, Low: <34%"),
  recovery_level: z.string().optional().describe("Whoop's label: Sufficient, Adequate, or Low"),
  recovery_level_description: z.string().optional().describe("Whoop's official description for this recovery level"),
  hrv_rmssd: z.string().optional().describe('Heart Rate Variability (RMSSD)'),
  resting_heart_rate: z.string().optional().describe('Resting heart rate, measured during slow wave sleep'),
  spo2: z.string().optional().describe("Oxygen saturation in the user's blood"),
  skin_temp: z.string().optional().describe("The user's skin temperature"),
}).passthrough();

const WhoopRecoveryTrendEntryZ = z.object({
  date: z.string().optional().describe('Date of the entry'),
  sleep: WhoopSleepZ.optional(),
  recovery: WhoopRecoveryZ.optional(),
}).passthrough();

const WhoopRecoveryWeekZ = z.object({
  week_start: z.string().describe('Monday of the week'),
  end_date: z.string().describe('Last day of the week with data'),
  days: z.number().describe('Days with data'),
  avg_recovery: z.string().describe('Average recovery score'),
  min_recovery: z.string().describe('Lowest recovery score'),
  max_recovery: z.string().describe('Highest recovery score'),
  avg_hrv: z.string().describe('Average HRV'),
  avg_resting_heart_rate: z.string().describe('Average resting heart rate'),
  avg_sleep_duration: z.string().describe('Average time actually asleep per night'),
  avg_time_in_bed: z.string().describe('Average time in bed per night, including time awake'),
}).passthrough();

const WhoopBodyMeasurementsZ = z.object({
  height: z.string().optional().describe("The user's height"),
  weight: z.string().optional().describe("The user's weight"),
  max_heart_rate: z.string().optional().describe("The user's maximum heart rate calculated by Whoop"),
}).passthrough();

const StrainActivityZ = z.object({
  id: z.string().optional().describe('Whoop activity ID. Distinct from Intervals.icu activity IDs — these activities are logged in the Whoop app and may not have a corresponding Intervals.icu workout'),
  activity_type: z.string().optional().describe('Activity type as labeled in the Whoop app (e.g., "Running", "Cycling", "Strength")'),
  start_time: z.string().optional().describe("Activity start time in the user's local timezone"),
  end_time: z.string().optional().describe("Activity end time in the user's local timezone"),
  duration: z.string().optional().describe('Total duration of this Whoop-app-logged activity'),
  strain_score: z.number().optional().describe('Whoop strain score for this single activity (0-21, logarithmic). Distinct from the day-level strain in the parent object'),
  average_heart_rate: z.string().optional().describe('Average heart rate during this Whoop-app-logged activity'),
  max_heart_rate: z.string().optional().describe('Maximum heart rate during this Whoop-app-logged activity'),
  calories: z.string().optional().describe('Estimated calories burned during this activity'),
  distance: z.string().optional().describe('Distance covered during this activity. Only present when Whoop captured GPS or sensor distance'),
  elevation_gain: z.string().optional().describe('Total elevation gain during this activity. Only present when Whoop captured altitude'),
  zone_durations: WhoopZoneDurationsZ.optional().describe('Time spent in each Whoop HR zone during this activity'),
}).passthrough();

const StrainDataZ = z.object({
  date: z.string().optional().describe("Calendar date this strain summary covers, in the user's local timezone"),
  strain_score: z.number().optional().describe('Whoop cardiovascular strain score for the whole day (0-21, logarithmic). Light: 0-9, Moderate: 10-13, High: 14-17, All out: 18-21'),
  strain_level: z.string().optional().describe("Whoop's label for the day's strain: Light, Moderate, High, or All out"),
  strain_level_description: z.string().optional().describe("Whoop's official description for this strain level"),
  average_heart_rate: z.string().optional().describe('Average heart rate across the entire day'),
  max_heart_rate: z.string().optional().describe('Peak heart rate reached during the day'),
  calories: z.string().optional().describe('Total estimated calories burned across the day, per Whoop'),
  steps: z.number().optional().describe("Total steps Whoop counted during this cycle. A Whoop cycle runs from waking to the next wake, not midnight to midnight, so it can differ from a calendar-day step count from another device. Absent when Whoop has no step data"),
  activities: z.array(StrainActivityZ).optional().describe("Activities logged in the user's Whoop app on this day. May be empty"),
}).passthrough();

// ============================================
// Fitness / training load
// ============================================

const EstimatedFtpZ = z.looseObject({
  sport: z.string().describe('Sport the estimate is for (cycling, running, or the Intervals.icu activity type)'),
  eftp: z.string().describe('FTP estimated by Intervals.icu from recent efforts in this sport'),
});

const DailyTrainingLoadZ = z.object({
  date: z.string().optional().describe('Date of fitness metrics'),
  ctl: z.number().optional().describe('Chronic Training Load (fitness) — 42-day exponentially weighted average of daily TSS'),
  atl: z.number().optional().describe('Acute Training Load (fatigue) — 7-day exponentially weighted average of daily TSS'),
  tsb: z.number().optional().describe('Training Stress Balance (form) = CTL - ATL. -10 to +25 typical for optimal performance'),
  ramp_rate: z.number().optional().describe('Rate of CTL change per week. Safe: 3-7. Aggressive: 7+. Injury risk above 10'),
  ctl_load: z.number().optional().describe("Weighted contribution to CTL from this day's training"),
  atl_load: z.number().optional().describe("Weighted contribution to ATL from this day's training"),
  planned_load: z.number().optional().describe('Planned load for a projected day, from TrainerRoad and Intervals.icu planned workouts'),
  projected: z.boolean().optional().describe('True for days after today, projected by Domestique from planned workouts rather than reported by Intervals.icu'),
  eftp: z.array(EstimatedFtpZ).optional().describe("Intervals.icu's estimated FTP per sport, on the first day and each day it changes; days without it have the last value given. Not on projected days"),
}).passthrough();

const WeeklyTrainingLoadZ = z.object({
  week_start: z.string().describe('Monday of the week'),
  end_date: z.string().describe('Last day of the week in the range; the CTL/ATL/TSB values are from this day'),
  ctl: z.number().optional().describe('CTL at the end of the week'),
  atl: z.number().optional().describe('ATL at the end of the week'),
  tsb: z.number().optional().describe('TSB at the end of the week'),
  ctl_change: z.number().optional().describe("Change in CTL since the end of the previous week (or since the first day of the range, for the first week)"),
  load: z.number().optional().describe('Total load for the week (planned load for projected days)'),
  projected: z.boolean().optional().describe('True when any day of the week is projected'),
  eftp: z.array(EstimatedFtpZ).optional().describe("Intervals.icu's estimated FTP per sport on the week's last reported day"),
}).passthrough();

const unavailableSourcesField = z
  .array(z.enum(['intervals.icu', 'trainerroad']))
  .optional()
  .describe('Calendars that could not be fully read, so planned workouts, races or annotations from them may be missing: an empty list does not mean there are none. Retrying may help. Omitted when every source loaded');

const TrainingLoadProjectionZ = z.object({
  start_date: z.string().describe('First projected day (tomorrow)'),
  end_date: z.string().describe('Last projected day'),
  planned_workouts: z.number().describe('Planned workouts in the projected days'),
  planned_load: z.number().describe('Total planned load in the projected days'),
  workouts_without_load: z.number().describe('Planned workouts with no expected load, which the projection counts as zero'),
  planned_load_ends: z.array(z.looseObject({
    sport: z.string().describe('Sport'),
    date: z.string().describe('Last projected day with planned load in this sport'),
  })).describe("Where each sport's plan runs out within the projected days. After that date the sport adds no load, so a falling CTL can mean that it isn't planned yet, not that fitness will drop. A sport that isn't listed has no planned load at all"),
  end_ctl: z.number().describe('Projected CTL on the last day'),
  end_atl: z.number().describe('Projected ATL on the last day'),
  end_tsb: z.number().describe('Projected TSB on the last day'),
  unavailable_sources: unavailableSourcesField,
}).passthrough();

const TrainingLoadSummaryZ = z.object({
  current_ctl: z.number().optional().describe('Most recent CTL value (current fitness level)'),
  current_atl: z.number().optional().describe('Most recent ATL value (current fatigue level)'),
  current_tsb: z.number().optional().describe('Most recent TSB value (current form)'),
  ctl_trend: z.string().optional().describe('CTL trend direction: increasing, stable, or decreasing'),
  avg_ramp_rate: z.number().optional().describe('Average weekly CTL change rate over the period'),
  peak_ctl: z.number().optional().describe('Highest CTL reached during the period'),
  peak_ctl_date: z.string().optional().describe('Date when peak CTL was reached'),
  acwr: z.number().optional().describe('Acute:Chronic Workload Ratio = ATL/CTL. Optimal: 0.8-1.3. Caution: 1.3-1.5. High injury risk: >1.5'),
  acwr_status: z.string().optional().describe('ACWR risk assessment: optimal, low_risk, caution, or high_risk'),
  current_eftp: z.array(EstimatedFtpZ).optional().describe("Intervals.icu's most recent estimated FTP per sport in the range"),
}).passthrough();

const FitnessMetricsZ = z.object({
  date: z.string().optional(),
  ctl: z.number().optional().describe('Chronic Training Load (fitness)'),
  atl: z.number().optional().describe('Acute Training Load (fatigue)'),
  tsb: z.number().optional().describe('Training Stress Balance (form) = CTL - ATL'),
  ramp_rate: z.number().optional().describe('Weekly CTL change rate'),
  ctl_load: z.number().optional().describe("Weighted contribution to CTL from today's training"),
  atl_load: z.number().optional().describe("Weighted contribution to ATL from today's training"),
}).passthrough();

// ============================================
// Wellness
// ============================================

const WellnessFieldsShape = {
  weight: z.string().optional().describe('Body weight'),
  resting_hr: z.string().optional().describe('Resting heart rate'),
  hrv: z.string().optional().describe('Heart rate variability (rMSSD)'),
  hrv_sdnn: z.string().optional().describe('Heart rate variability (SDNN)'),
  menstrual_phase: z.string().optional().describe('Current menstrual cycle phase'),
  menstrual_phase_predicted: z.string().optional().describe('Predicted menstrual cycle phase'),
  calories_consumed: z.string().optional().describe('Calories consumed'),
  carbs: z.string().optional().describe('Carbohydrates consumed'),
  protein: z.string().optional().describe('Protein consumed'),
  fat_total: z.string().optional().describe('Total fat consumed'),
  sleep_duration: z.string().optional().describe('Sleep duration'),
  sleep_score: z.number().optional().describe('Sleep score (0-100)'),
  sleep_quality: z.string().optional().describe('Subjective sleep quality, formatted as "<n> - <Label>" with labels Great/Good/Avg/Poor'),
  avg_sleeping_hr: z.string().optional().describe('Average heart rate during sleep'),
  soreness: z.string().optional().describe('Pre-training soreness, formatted as "<n> - <Label>" with labels Low/Avg/High/Extreme'),
  fatigue: z.string().optional().describe('Pre-training fatigue, formatted as "<n> - <Label>" with labels Low/Avg/High/Extreme'),
  stress: z.string().optional().describe('Stress, formatted as "<n> - <Label>" with labels Low/Avg/High/Extreme'),
  mood: z.string().optional().describe('Mood, formatted as "<n> - <Label>" with labels Great/Good/OK/Grumpy'),
  motivation: z.string().optional().describe('Motivation, formatted as "<n> - <Label>" with labels Extreme/High/Avg/Low'),
  injury: z.string().optional().describe('Injury status, formatted as "<n> - <Label>" with labels None/Niggle/Poor/Injured'),
  hydration: z.string().optional().describe('Hydration, formatted as "<n> - <Label>" with labels Good/OK/Poor/Bad'),
  spo2: z.string().optional().describe('Blood oxygen saturation'),
  blood_pressure: z.string().optional().describe('Blood pressure as systolic/diastolic'),
  hydration_volume: z.string().optional().describe('Volume of fluids consumed'),
  respiration: z.string().optional().describe('Respiration rate'),
  readiness: z.number().optional().describe('Overall readiness score (0-100)'),
  baevsky_si: z.number().optional().describe('Baevsky stress index'),
  blood_glucose: z.string().optional().describe('Blood glucose level'),
  lactate: z.string().optional().describe('Blood lactate level'),
  body_fat: z.string().optional().describe('Body fat'),
  abdomen: z.string().optional().describe('Abdominal circumference'),
  vo2max: z.string().optional().describe('Estimated VO2max'),
  steps: z.number().optional().describe('Step count for the day'),
  comments: z.string().optional().describe('User notes/comments for the day'),
  heat_adaptation_score: z.string().optional().describe('Heat adaptation score from CORE body temperature sensor'),
  custom_fields: z.array(z.object({
    name: z.string().describe('Custom wellness field name, as defined in Intervals.icu'),
    value: z.union([z.string(), z.number(), z.boolean()]).describe("The field's value, with its units when it has them"),
  }).passthrough()).optional().describe("Values of the athlete's custom wellness fields"),
  sources: z.record(z.string(), z.string()).optional().describe('Maps each present wellness field to the provider feeding it ("garmin", "whoop", "oura", "core body temperature sensor"), inferred from the athlete\'s provider configuration. Fields outside any configured provider are omitted (likely manual entry, though manually entered values may still appear with a configured source).'),
} as const;

const DailyWellnessZ = z.object({
  date: z.string().optional().describe('Date of wellness entry'),
  ...WellnessFieldsShape,
}).passthrough();

const WellnessDataZ = z.object(WellnessFieldsShape).passthrough();

// ============================================
// Planned workouts and races
// ============================================

const PlannedWorkoutZ = z.object({
  id: z.string().optional().describe('Unique workout identifier. For Intervals.icu workouts this is the event ID that update_workout / delete_workout accept; for TrainerRoad workouts it is not, so use the Intervals.icu copy in also_planned_in'),
  scheduled_for: z.string().optional().describe("Scheduled date and time for the workout in the user's local timezone. A date with no time means the user hasn't specified a time"),
  name: z.string().optional().describe('Workout name'),
  description: z.string().optional().describe('Workout description, possibly including structure'),
  expected_tss: z.number().optional().describe('Expected Training Stress Score'),
  expected_if: z.number().optional().describe('Expected Intensity Factor (IF)'),
  expected_duration: z.string().optional().describe('Expected duration of the workout'),
  sport: z.string().optional().describe('Sport/activity type: Cycling, Running, Swimming, etc.'),
  source: z.string().optional().describe('Calendar source: trainerroad, intervals.icu, or zwift'),
  tags: z.array(z.string()).optional().describe('Tags associated with this workout (e.g., "domestique" for tracking)'),
  external_id: z.string().optional().describe('External ID linking to source (e.g., TrainerRoad UID)'),
  trainerroad_uid: z.string().optional().describe("Present when this Intervals.icu workout mirrors a TrainerRoad run: the TrainerRoad workout's UID. Don't rename a mirror; its name has to match TrainerRoad's"),
  also_planned_in: z.array(z.object({
    source: z.string().describe('The other calendar: trainerroad or intervals.icu'),
    id: z.string().describe("The copy's ID in that calendar. For intervals.icu, the event ID that update_workout / delete_workout accept"),
    name: z.string().describe("The copy's name"),
    trainerroad_uid: z.string().optional().describe("Present when the copy is Domestique's mirror of a TrainerRoad run: that workout's UID. Don't rename a mirror; its name has to match TrainerRoad's"),
    description: z.string().optional().describe("The copy's own description, when it differs (e.g. TrainerRoad's original instructions for a run)"),
  }).passthrough()).optional().describe("Copies of this same workout in the athlete's other calendars. It's one workout to do, not several. A change to it has to be made in each calendar"),
}).passthrough();

const AnnotationZ = z.object({
  id: z.string().optional().describe('Unique annotation identifier. For Intervals.icu annotations this is the event ID that update_calendar_event / delete_calendar_event accept, whoever created it. TrainerRoad annotations can only be changed in TrainerRoad'),
  category: z.enum(['Sick', 'Injured', 'Holiday', 'Note', 'SeasonStart', 'TrainingPhaseStart']).describe('Annotation category, from Intervals.icu or TrainerRoad. Sick and Injured explain training gaps; Holiday marks vacation; Note is a freeform calendar note; SeasonStart anchors the start of a training season; TrainingPhaseStart marks the day a TrainerRoad training phase (Base, Build, Specialty, Recovery Week) begins'),
  name: z.string().optional().describe('Annotation title'),
  description: z.string().optional().describe("Annotation body / details. Left out of the coach's notes, which only show their title here"),
  start_date: z.string().describe('Local start date'),
  end_date: z.string().optional().describe('Local end date (inclusive); absent for single-day annotations'),
  training_availability: z.enum(['Normal', 'Limited', 'Unavailable']).optional().describe('Training availability set on the annotation. Limited means the athlete can train in a reduced capacity; Unavailable means no training is possible'),
  written_by: writtenByField,
}).passthrough();

const annotationsField = z.array(AnnotationZ).optional().describe('Non-workout calendar annotations (sickness, injury, holiday, freeform note, season start, training-phase boundary) whose date span overlaps the queried range. Use these to interpret training-volume changes, to know when the athlete is unavailable to train, to anchor the current training season, and to spot when a new TrainerRoad training phase begins');

const TrainingPhaseZ = z.object({
  name: z.enum(['Base', 'Build', 'Specialty', 'Recovery Week']).describe('Active TrainerRoad training phase. Base builds aerobic capacity; Build adds intensity; Specialty sharpens for an A-race; Recovery Week is post-A-race recovery'),
  started_on: z.string().describe('Local date the phase started'),
  ends_on: z.string().nullable().optional().describe('Local date the next phase begins (exclusive). Omitted when no subsequent phase marker is known yet'),
  week: z.number().int().describe('1-indexed week number of the phase as of the queried date'),
  weeks_remaining: z.number().int().nullable().optional().describe('Whole weeks remaining in the phase as of the queried date. Omitted when ends_on is omitted'),
}).passthrough();

const trainingPhaseField = TrainingPhaseZ.nullable().optional().describe('Active TrainerRoad training phase as of the queried date, with computed week / weeks_remaining. Use to interpret the intent of the current block when judging workouts and recovery');

const RaceZ = z.object({
  id: z.string().optional().describe('Intervals.icu event ID, for update_calendar_event and delete_calendar_event. Only races from Intervals.icu have one; change TrainerRoad races in TrainerRoad'),
  scheduled_for: z.string().optional().describe("Scheduled date and start time in the user's local timezone. A date with no time means the start time has not been set"),
  name: z.string().optional().describe('Name of the race'),
  description: z.string().optional().describe('Description of the race, if available'),
  sport: z.string().optional().describe('Sport of the race'),
  priority: z.enum(['A', 'B', 'C']).optional().describe('A, B or C race priority, when the source states one'),
}).passthrough();

// ============================================
// Athlete profile and sport settings
// ============================================

// Tool responses already format every unit-bearing field per these
// preferences server-side, so the LLM only needs them for narration consistency
// (e.g., when restating the user's height in a sentence).
const UnitPreferencesZ = z.object({
  system: z.string().optional().describe('Fallback unit system for distance, speed, pace, elevation, and stride'),
  weight: z.string().optional().describe('Preferred weight unit'),
  temperature: z.string().optional().describe('Preferred temperature unit'),
  wind: z.string().optional().describe('Preferred wind speed unit (independent of the system fallback)'),
  precipitation: z.string().optional().describe('Preferred precipitation unit'),
  height: z.string().optional().describe("Preferred unit for the athlete's physical-stature height; not used for elevation or stride"),
}).passthrough();

const SportSettingsZ = z.object({
  types: z.array(z.string()).optional().describe('Activity types this sport setting applies to (e.g., ["Ride", "VirtualRide"])'),
  ftp: z.string().optional().describe('Functional Threshold Power'),
  indoor_ftp: z.string().optional().describe('Indoor-specific FTP (only present if different from outdoor)'),
  sweet_spot_min: z.string().optional().describe('Sweet spot lower bound (relative to FTP)'),
  sweet_spot_max: z.string().optional().describe('Sweet spot upper bound (relative to FTP)'),
  lthr: z.string().optional().describe('Lactate Threshold Heart Rate'),
  max_hr: z.string().optional().describe('Maximum heart rate'),
  hr_zones: z.array(HRZoneZ).optional().describe('Current heart rate zones. Note: may differ from Whoop HR zones (Whoop uses HRR)'),
  threshold_pace: z.string().optional().describe('Threshold pace. For swimming, this is critical swim speed (CSS)'),
  power_zones: z.array(PowerZoneZ).optional().describe('Current power zones'),
  indoor_power_zones: z.array(PowerZoneZ).optional().describe('Indoor-specific power zones (only present if indoor_ftp differs from ftp)'),
  pace_zones: z.array(PaceZoneZ).optional().describe('Current pace zones'),
  w_prime: z.string().optional().describe("W' (anaerobic work capacity above FTP) set in the sport settings"),
  pmax: z.string().optional().describe('Maximum power set in the sport settings'),
  load_priority: z.array(z.string()).optional().describe('Data sources Intervals.icu uses to compute training load, in order of preference (power, heart rate, pace)'),
  warmup: z.string().optional().describe('Default warmup length for planned workouts'),
  cooldown: z.string().optional().describe('Default cooldown length for planned workouts'),
}).passthrough();

// ============================================
// Performance curves
// ============================================

const PowerBestZ = z.object({
  power: z.string().optional().describe('Best power output'),
  power_to_weight: z.string().optional().describe('Power-to-weight ratio'),
  activity_id: z.string().optional().describe('Activity that produced the best'),
  date: z.string().optional().describe('Date of that activity'),
}).passthrough();

const PowerCurveSummaryZ = z.object({
  best_5s: PowerBestZ.nullable().optional().describe('Best 5-second power (neuromuscular/sprint)'),
  best_30s: PowerBestZ.nullable().optional().describe('Best 30-second power (anaerobic capacity)'),
  best_1min: PowerBestZ.nullable().optional().describe('Best 1-minute power (anaerobic endurance)'),
  best_5min: PowerBestZ.nullable().optional().describe('Best 5-minute power (VO2max proxy)'),
  best_20min: PowerBestZ.nullable().optional().describe('Best 20-minute power (FTP proxy)'),
  best_60min: PowerBestZ.nullable().optional().describe('Best 60-minute power (endurance)'),
  best_2hr: PowerBestZ.nullable().optional().describe('Best 2-hour power (long endurance)'),
  estimated_ftp: z.string().nullable().optional().describe('Estimated FTP based on 95% of best 20-minute power'),
}).passthrough();

const PowerCurveComparisonZ = z.object({
  duration_label: z.string().optional(),
  current_power: z.string().optional().describe('Power in current period'),
  previous_power: z.string().optional().describe('Power in previous period'),
  change_power: z.string().optional().describe('Absolute change (current - previous)'),
  change_percent: z.string().optional().describe('Change from previous period'),
  improved: z.boolean().optional().describe('Whether performance improved (true) or declined (false)'),
}).passthrough();

const PaceBestZ = z.object({
  time: z.string().optional().describe('Best time (elapsed duration) at this distance'),
  pace: z.string().optional().describe('Pace in human-readable format'),
  activity_id: z.string().optional(),
  date: z.string().optional(),
}).passthrough();

const PaceCurveSummaryZ = z.object({
  best_400m: PaceBestZ.nullable().optional().describe('Best 400m time and pace (running sprint/track, or swimming)'),
  best_1km: PaceBestZ.nullable().optional().describe('Best 1km time and pace (middle distance)'),
  best_mile: PaceBestZ.nullable().optional().describe('Best mile time and pace'),
  best_5km: PaceBestZ.nullable().optional().describe('Best 5km time and pace (aerobic endurance)'),
  best_10km: PaceBestZ.nullable().optional().describe('Best 10km time and pace'),
  best_half_marathon: PaceBestZ.nullable().optional().describe('Best half marathon time and pace (21.1km)'),
  best_marathon: PaceBestZ.nullable().optional().describe('Best marathon time and pace (42.2km)'),
  best_100m: PaceBestZ.nullable().optional().describe('Best 100m time and pace (sprint)'),
  best_200m: PaceBestZ.nullable().optional().describe('Best 200m time and pace'),
  best_800m: PaceBestZ.nullable().optional().describe('Best 800m time and pace'),
  best_1500m: PaceBestZ.nullable().optional().describe('Best 1500m time and pace (Olympic distance)'),
  best_half_iron_swim: PaceBestZ.nullable().optional().describe('Best Half Ironman swim time and pace (1.9km)'),
  best_iron_swim: PaceBestZ.nullable().optional().describe('Best Ironman swim time and pace (3.8km)'),
}).passthrough();

const PaceCurveComparisonZ = z.object({
  distance_label: z.string().optional(),
  current_time: z.string().optional().describe('Best time in current period'),
  previous_time: z.string().optional().describe('Best time in previous period'),
  change_time: z.string().optional().describe('Signed change in time, current - previous (negative = faster)'),
  change_percent: z.string().optional().describe('Change from previous period (negative = faster)'),
  improved: z.boolean().optional().describe('Whether performance improved (true = faster)'),
}).passthrough();

const HRBestZ = z.object({
  hr: z.string().optional().describe('Maximum sustained heart rate'),
  activity_id: z.string().optional(),
  date: z.string().optional(),
}).passthrough();

const HRCurveSummaryZ = z.object({
  max_1s: HRBestZ.nullable().optional().describe('Maximum 1-second HR (peak HR)'),
  max_5s: HRBestZ.nullable().optional().describe('Maximum 5-second sustained HR'),
  max_30s: HRBestZ.nullable().optional(),
  max_1min: HRBestZ.nullable().optional().describe('Maximum 1-minute sustained HR'),
  max_5min: HRBestZ.nullable().optional().describe('Maximum 5-minute sustained HR'),
  max_20min: HRBestZ.nullable().optional().describe('Maximum 20-minute sustained HR (threshold proxy)'),
  max_60min: HRBestZ.nullable().optional(),
  max_2hr: HRBestZ.nullable().optional().describe('Maximum 2-hour sustained HR (endurance)'),
}).passthrough();

const HRCurveComparisonZ = z.object({
  duration_label: z.string().optional(),
  current_hr: z.string().optional().describe('HR in current period'),
  previous_hr: z.string().optional().describe('HR in previous period'),
  change_hr: z.string().optional().describe('Absolute change (current - previous)'),
  change_percent: z.string().optional().describe('Change from previous period'),
}).passthrough();

// ============================================
// Activity totals
// ============================================

const ZoneTotalEntryZ = z.object({
  name: z.string().optional().describe('Zone name (e.g., "Recovery", "Endurance", "Tempo")'),
  time: z.string().optional().describe('Total time spent in this zone'),
  percentage: z.string().optional().describe('Share of total time in this zone'),
}).passthrough();

const SportTotalsZ = z.object({
  activities: z.number().optional().describe('Number of activities for this sport'),
  duration: z.string().optional().describe('Total duration for this sport'),
  distance: z.string().optional().describe('Total distance for this sport'),
  climbing: z.string().optional().describe('Total climbing for this sport (only present if > 0)'),
  load: z.number().optional().describe('Total training load for this sport'),
  calories: z.string().optional().describe('Calories burned for this sport'),
  work: z.string().optional().describe('Work done for this sport (only present if > 0)'),
  coasting: z.string().optional().describe('Total coasting time for this sport (cycling only)'),
  sweet_spot_time: z.string().optional().describe('Total time in the Sweet Spot band. Overlaps the Tempo and Threshold power zones, so it is not part of zones.power'),
  activities_without_zones: z.number().optional().describe('Activities (e.g. Strava imports) counted in this sport\'s totals whose detail the API withholds, so they are missing from the zone distributions and Sweet Spot time. Only present if > 0'),
  zones: z.object({
    power: z.array(ZoneTotalEntryZ).optional().describe('Power zone distribution (if available for this sport)'),
    pace: z.array(ZoneTotalEntryZ).optional().describe('Pace zone distribution (if available for this sport)'),
    heart_rate: z.array(ZoneTotalEntryZ).optional().describe('Heart rate zone distribution'),
  }).passthrough().optional(),
}).passthrough();

// ============================================
// Weather forecast (Google Weather API)
// ============================================

const AirQualityZ = z.object({
  aqi: z.number().describe('Numeric AQI value on the local scale'),
  category: z.string().optional().describe('Category label for the AQI band (e.g., "Good air quality", "Moderate air quality")'),
  dominant_pollutant: z.string().optional().describe('Lower-case pollutant code that drives the AQI value (e.g., "pm25", "o3", "no2")'),
  index_display_name: z.string().optional().describe('Human-readable name for the AQI scale (e.g., "AQI (US)")'),
}).passthrough();

const PollenIndexLevelZ = z.object({
  value: z.number().describe('Numeric Universal Pollen Index value (typically 1–5; higher = more pollen)'),
  category: z.string().optional().describe('Category band for the UPI value (e.g., "Very low", "Low", "Moderate", "High", "Very high")'),
  description: z.string().optional().describe('One-line description of what this UPI value means for sensitive people'),
  pollen_types: z.array(z.string()).optional().describe('Pollen-type display names at this UPI level (e.g., "Grass", "Tree", "Weed")'),
  plants: z.array(z.string()).optional().describe('Plant display names at this UPI level (e.g., "Birch", "Oak", "Ragweed")'),
}).passthrough();

const PollenZ = z.object({
  date: z.string().describe("Date the pollen forecast applies to, in the location's timezone"),
  universal_pollen_index: z.array(PollenIndexLevelZ).describe('Pollen activity grouped by UPI value, sorted by value descending (worst conditions first). Only levels with at least one entry are present'),
}).passthrough();

const CurrentWeatherZ = z.object({
  as_of: z.string().optional().describe('Timestamp the conditions were measured/modeled at'),
  condition: z.string().optional().describe('Human-readable description of the dominant condition (e.g., "Sunny", "Mostly cloudy", "Light rain")'),
  daylight: z.boolean().optional().describe('Whether the location is currently in daylight'),
  cloud_cover: z.string().optional().describe('Fraction of sky covered by clouds'),
  humidity: z.string().optional().describe('Relative humidity'),
  temperature: z.string().optional().describe('Air temperature'),
  temperature_apparent: z.string().optional().describe('Feels-like temperature accounting for wind chill / heat index'),
  temperature_dew_point: z.string().optional().describe('Dew point temperature'),
  temperature_heat_index: z.string().optional().describe('Heat index temperature'),
  temperature_wind_chill: z.string().optional().describe('Wind chill temperature'),
  pressure: z.string().optional().describe('Sea-level air pressure'),
  precipitation_amount: z.string().optional().describe('Recent precipitation total'),
  precipitation_chance: z.string().optional().describe('Probability of precipitation'),
  precipitation_type: z.string().optional().describe('Expected precipitation type (e.g., "Rain", "Snow", "Rain and snow")'),
  thunderstorm_probability: z.string().optional().describe('Probability of thunderstorm activity'),
  uv_index: z.number().optional().describe('UV index (unitless 0–11+ scale)'),
  visibility: z.string().optional().describe('Horizontal visibility'),
  wind_direction: z.string().optional().describe('Direction the wind is blowing from'),
  wind_speed: z.string().optional().describe('Sustained wind speed'),
  wind_gust: z.string().optional().describe('Peak wind gust speed'),
  air_quality: AirQualityZ.optional().describe('Local air quality index'),
}).passthrough();

const HourlyForecastZ = z.object({
  forecast_start: z.string().optional().describe('Start of the hourly window'),
  forecast_end: z.string().optional().describe('End of the hourly window'),
  condition: z.string().optional().describe('Human-readable description of the dominant condition for the hour'),
  daylight: z.boolean().optional().describe('Whether this hour falls in daylight'),
  cloud_cover: z.string().optional().describe('Cloud cover fraction'),
  humidity: z.string().optional().describe('Relative humidity'),
  precipitation_amount: z.string().optional().describe('Expected precipitation total for the hour'),
  precipitation_chance: z.string().optional().describe('Probability of any precipitation'),
  precipitation_type: z.string().optional().describe('Expected precipitation type (e.g., "Rain", "Snow", "Rain and snow")'),
  thunderstorm_probability: z.string().optional().describe('Probability of thunderstorm activity'),
  pressure: z.string().optional().describe('Sea-level air pressure'),
  temperature: z.string().optional().describe('Air temperature'),
  temperature_apparent: z.string().optional().describe('Feels-like temperature'),
  temperature_dew_point: z.string().optional().describe('Dew point temperature'),
  temperature_heat_index: z.string().optional().describe('Heat index temperature'),
  temperature_wind_chill: z.string().optional().describe('Wind chill temperature'),
  temperature_wet_bulb: z.string().optional().describe('Wet bulb temperature, the temperature a parcel of air would reach if cooled to saturation by evaporation. A standard heat-stress indicator for endurance athletes; elevated values indicate serious heat-stress risk'),
  uv_index: z.number().optional().describe('UV index'),
  visibility: z.string().optional().describe('Horizontal visibility'),
  wind_direction: z.string().optional().describe('Direction the wind is blowing from'),
  wind_speed: z.string().optional().describe('Sustained wind speed'),
  wind_gust: z.string().optional().describe('Peak wind gust speed'),
  air_quality: AirQualityZ.optional().describe('Local air quality index for this hour'),
}).passthrough();

const WeatherAlertZ = z.object({
  title: z.string().optional().describe('Short, human-readable alert headline (e.g., "Flash Flood Warning")'),
  description: z.string().optional().describe('Full description of the alert with hazards, impacts, and instructions'),
  event_type: z.string().optional().describe('Category of weather event (e.g., "Tornado", "Flood", "Heat", "Wildfire")'),
  area_name: z.string().optional().describe('Geographic area the alert applies to'),
  severity: z.string().optional().describe('Threat level of the alert (e.g., "Extreme", "Severe", "Moderate", "Minor")'),
  urgency: z.string().optional().describe('How quickly action should be taken (e.g., "Immediate", "Expected", "Future")'),
  certainty: z.string().optional().describe('Confidence that the event will occur (e.g., "Observed", "Likely", "Possible")'),
  start_time: z.string().optional().describe('When the alert goes into effect'),
  expiration_time: z.string().optional().describe('When the alert expires'),
  source: z.string().optional().describe('Issuing organization (e.g., "National Weather Service")'),
}).passthrough();

const SunEventsZ = z.object({
  sunrise: z.string().optional().describe("Sunrise time at the location on the forecast date in the location's timezone. May be absent in polar regions when the sun does not rise during the local day"),
  sunset: z.string().optional().describe("Sunset time at the location on the forecast date in the location's timezone. May be absent in polar regions when the sun does not set during the local day"),
}).passthrough();

const MoonEventsZ = z.object({
  moon_phase: z.string().optional().describe('Lunar phase on the forecast date (e.g., "New moon", "Waxing crescent", "First quarter", "Waxing gibbous", "Full moon", "Waning gibbous", "Last quarter", "Waning crescent")'),
  moonrise: z.string().optional().describe("Moonrise time at the location on the forecast date in the location's timezone. Absent when the moon does not rise during the local day"),
  moonset: z.string().optional().describe("Moonset time at the location on the forecast date in the location's timezone. Absent when the moon does not set during the local day"),
}).passthrough();

const DailySummaryZ = z.object({
  condition: z.string().optional().describe('Human-readable description of the dominant daytime condition (e.g., "Sunny", "Mostly cloudy", "Light rain")'),
  temperature_max: z.string().optional().describe('Maximum air temperature for the day'),
  temperature_min: z.string().optional().describe('Minimum air temperature for the day'),
  temperature_max_apparent: z.string().optional().describe('Maximum feels-like temperature for the day'),
  temperature_min_apparent: z.string().optional().describe('Minimum feels-like temperature for the day'),
  temperature_heat_index_max: z.string().optional().describe('Peak heat-index temperature reached during the day'),
  cloud_cover: z.string().optional().describe('Daytime cloud cover fraction'),
  humidity: z.string().optional().describe('Daytime relative humidity'),
  precipitation_amount: z.string().optional().describe('Expected daytime precipitation total'),
  precipitation_chance: z.string().optional().describe('Daytime probability of any precipitation'),
  precipitation_type: z.string().optional().describe('Expected daytime precipitation type (e.g., "Rain", "Snow", "Rain and snow")'),
  thunderstorm_probability: z.string().optional().describe('Daytime probability of thunderstorm activity'),
  uv_index: z.number().optional().describe('Daytime UV index'),
  wind_direction: z.string().optional().describe('Daytime direction the wind is blowing from'),
  wind_speed: z.string().optional().describe('Daytime sustained wind speed'),
  wind_gust: z.string().optional().describe('Daytime peak wind gust speed'),
  sun_events: SunEventsZ.optional().describe('Sunrise and sunset times at the location on the forecast date'),
  moon_events: MoonEventsZ.optional().describe('Lunar phase and moonrise/moonset times at the location on the forecast date'),
}).passthrough();

const LocationForecastZ = z.object({
  location: z.string().optional().describe("Human-readable label for this location. For configured weather locations this is the user's label (e.g., \"Home\", \"Moose\"); for free-text place queries this is the resolved formatted address"),
  latitude: z.number().optional().describe('Location latitude'),
  longitude: z.number().optional().describe('Location longitude'),
  elevation: z.string().optional().describe('Elevation at the location'),
  forecast_date: z.string().optional().describe("The date this forecast is for, in the location's timezone"),
  current_conditions: CurrentWeatherZ.nullable().optional().describe('Current conditions at the location. Only present when the forecast date is today and current data is available'),
  daily_summary: DailySummaryZ.optional().describe('Daily forecast summary for the date (high/low temps, conditions, precipitation, wind)'),
  hourly_forecast: z.array(HourlyForecastZ).optional().describe("Hourly forecast for the forecast date in the location's timezone — remaining hours of the day when the date is today, all 24 hours otherwise"),
  unavailable: z.array(z.string()).optional().describe('Parts of the forecast that could not be fetched, such as weather alerts: their absence does not mean there are none. Omitted when all were fetched'),
  alerts: z.array(WeatherAlertZ).optional().describe('Active weather alerts whose effective window overlaps the forecast date, sorted with the most severe first'),
  pollen: PollenZ.optional().describe('Pollen forecast for the location on the forecast date. May be absent for dates further out — pollen has a shorter forecast window than the daily/hourly weather'),
}).passthrough();

// ============================================
// Tool output schemas (the raw shapes consumed by registerTool)
// ============================================

const GarminVO2maxReadingZ = z.object({
  value: z.string().describe('VO2max estimate'),
  date: z.string().describe('Date Garmin last updated the estimate'),
}).passthrough();

export const athleteProfileOutputSchema = {
  id: z.string().optional().describe('Unique ID of the athlete in Intervals.icu'),
  name: z.string().optional().describe("Athlete's name"),
  city: z.string().optional().describe('City of residence'),
  state: z.string().optional().describe('State/province of residence'),
  country: z.string().optional().describe('Country of residence'),
  timezone: z.string().optional().describe("Athlete's timezone"),
  sex: z.string().optional().describe("Athlete's gender"),
  date_of_birth: z.string().optional().describe('Date of birth. Only present if set in Intervals.icu'),
  age: z.number().optional().describe('Current age in years. Only present if date_of_birth is set'),
  unit_preferences: UnitPreferencesZ.optional().describe("Athlete's preferred units, sourced from Intervals.icu. Tool responses are already formatted in these units; use them for narrative consistency when restating values"),
  whoop_body_measurements: WhoopBodyMeasurementsZ.optional().describe('Height, weight, and max heart rate as recorded by Whoop. Only present when Whoop is connected'),
  garmin_vo2max: z.object({
    running: GarminVO2maxReadingZ.optional().describe("Garmin's running VO2max estimate"),
    cycling: GarminVO2maxReadingZ.optional().describe("Garmin's cycling VO2max estimate, from rides with power, indoor rides included"),
  }).passthrough().optional().describe("Garmin's latest VO2max estimate for each sport over the past year. Only present when Garmin is connected"),
  seasons: z.array(z.object({
    name: z.string().describe('Season name'),
    start_date: z.string().describe('Date the season starts; it runs until the next season starts'),
  }).passthrough()).optional().describe('Season start dates from the Intervals.icu calendar, oldest first'),
  gear: z.array(z.object({
    name: z.string().describe('Gear name'),
    type: z.string().optional().describe('Kind of gear (Bike, Shoes, Wetsuit, Trainer, ...)'),
    distance: z.string().optional().describe('Lifetime distance on this gear'),
    time: z.string().optional().describe('Lifetime time on this gear'),
    activities: z.number().optional().describe('Activities recorded with this gear'),
    retired: z.boolean().optional().describe('True if the gear is retired'),
  }).passthrough()).optional().describe('Gear tracked in Intervals.icu (components excluded)'),
  custom_wellness_fields: z.array(z.object({
    name: z.string().describe('Field name'),
    units: z.string().optional().describe('Units the field is recorded in'),
  }).passthrough()).optional().describe('Custom wellness fields the athlete tracks in Intervals.icu; their values appear in wellness data under these names'),
} as const;

const PerSportSettingsZ = z.object({
  types: z.array(z.string()).optional().describe('Activity types this sport setting applies to (e.g., ["Ride", "VirtualRide"])'),
  settings: SportSettingsZ.optional().describe('Sport-specific settings (FTP, zones, thresholds)'),
}).passthrough();

export const sportSettingsOutputSchema = {
  cycling: PerSportSettingsZ.nullable().optional().describe('Cycling settings. Present when "cycling" was requested (or when no sports filter was supplied); absent if the athlete has no cycling settings configured'),
  running: PerSportSettingsZ.nullable().optional().describe('Running settings. Present when "running" was requested (or when no sports filter was supplied); absent if the athlete has no running settings configured'),
  swimming: PerSportSettingsZ.nullable().optional().describe('Swimming settings. Present when "swimming" was requested (or when no sports filter was supplied); absent if the athlete has no swimming settings configured'),
} as const;

export const updateSportsSettingsOutputSchema = {
  sport: z.string().describe('Sport whose settings were changed'),
  changes: z.array(z.object({
    field: z.enum(['ftp', 'indoor_ftp', 'lthr', 'max_hr', 'threshold_pace']).describe('Setting that changed'),
    before: z.string().optional().describe('Value before the change; absent if it was not set'),
    after: z.string().optional().describe('Value read back from Intervals.icu after the change'),
  }).passthrough()).describe('Settings that changed; empty when Intervals.icu already had the values given'),
  hr_zones_recalculated: z.boolean().describe('Whether Intervals.icu recalculated the heart rate zones'),
  settings: SportSettingsZ.describe('All the settings of the sport after the change, as in get_sports_settings'),
} as const;

export const strainHistoryOutputSchema = {
  period: periodField,
  strain: z.array(StrainDataZ).describe('Daily Whoop strain for the requested date range, including activities logged in the Whoop app. Sorted oldest to newest'),
} as const;

export const activityHistoryOutputSchema = {
  period: periodField,
  workouts: z.array(WorkoutSummaryZ).describe('Completed workouts and fitness activities in the date range, sorted oldest to newest, with key metrics and matched Whoop strain. Zone times, links and other metrics are present when include_details is set, and comments are in notes when include_comments is set. Full per-activity detail (intervals, notes, weather) is available separately by activity ID.'),
  annotations: annotationsField,
  hints: hintsField,
} as const;

export const searchActivitiesOutputSchema = {
  workouts: z.array(WorkoutSummaryZ).describe('Matching activities, newest first, in the same shape as get_activity_history, without Whoop or Garmin data'),
  total_matches: z.number().describe('How many activities matched, including those past the limit'),
  searched_back_to: z.string().optional().describe('Set when the search hit the most results Intervals.icu returns: matches before this date may be missing. A more specific search reaches further back'),
  hints: hintsField,
} as const;

export const recoveryTrendsOutputSchema = {
  period: periodField,
  summary: z.object({
    avg_recovery: z.string().optional().describe('Average recovery score over the period'),
    min_recovery: z.string().optional().describe('Lowest recovery score in the period'),
    max_recovery: z.string().optional().describe('Highest recovery score in the period'),
    avg_hrv: z.string().optional().describe('Average HRV over the period'),
    avg_sleep_duration: z.string().optional().describe('Average time actually asleep per night (light + slow wave + REM)'),
    avg_time_in_bed: z.string().optional().describe('Average time in bed per night, including time awake'),
  }).passthrough().describe('Aggregate recovery statistics over the period'),
  data: z.array(WhoopRecoveryTrendEntryZ).optional().describe('Daily recovery and sleep entries for the requested range, sorted oldest to newest. Omitted when granularity is week'),
  weeks: z.array(WhoopRecoveryWeekZ).optional().describe('Weekly averages, sorted oldest to newest. Only when granularity is week'),
} as const;

const WellnessMetricStatsZ = z.object({
  average: z.string().describe('Average over the period'),
  stddev: z.string().optional().describe('Population standard deviation over the period: a typical day falls within one of the average'),
  days: z.number().describe('Days with a value'),
}).passthrough();

const WellnessStatsSummaryZ = z.object({
  start_date: z.string().describe('First day included'),
  end_date: z.string().describe('Last day included'),
  hrv: WellnessMetricStatsZ.optional().describe('HRV'),
  resting_hr: WellnessMetricStatsZ.optional().describe('Resting heart rate'),
  sleep: WellnessMetricStatsZ.optional().describe('Nightly sleep'),
}).passthrough();

export const wellnessTrendsOutputSchema = {
  period: periodField,
  data: z.array(DailyWellnessZ).describe('Daily wellness entries, sorted oldest to newest'),
  summary: WellnessStatsSummaryZ.optional().describe('Average and spread of HRV, resting HR and sleep over the period, from Intervals.icu'),
} as const;

const WellnessAveragesZ = z.object({
  average_sleep: z.string().optional().describe('Average nightly sleep'),
  average_hrv: z.string().optional().describe('Average HRV'),
  average_resting_hr: z.string().optional().describe('Average resting heart rate'),
  average_weight: z.string().optional().describe('Average body weight'),
}).passthrough();

export const activityTotalsOutputSchema = {
  period: PeriodZ.extend({
    active_days: z.number().optional().describe('Days with at least one activity'),
  }).describe('Date range analyzed'),
  totals: z.object({
    activities: z.number().optional().describe('Total number of activities'),
    duration: z.string().optional().describe('Total moving time across all activities'),
    distance: z.string().optional().describe('Total distance covered'),
    climbing: z.string().optional().describe('Total elevation gain (only present if > 0)'),
    load: z.number().optional().describe('Total training load (TSS)'),
    calories: z.string().optional().describe('Total calories burned'),
    work: z.string().optional().describe('Total work done (only present if > 0)'),
    coasting: z.string().optional().describe('Total coasting/recovery time'),
    activities_without_zones: z.number().optional().describe('Activities (e.g. Strava imports) counted in these totals whose detail the API withholds, so they are missing from the per-sport zone distributions. Only present if > 0'),
  }).passthrough().describe('Aggregated totals across all activities. Zone breakdowns are per-sport in by_sport[*].zones, since zones differ by sport'),
  by_sport: z.record(z.string(), SportTotalsZ).describe('Breakdown by sport type. Keys are sport names (cycling, running, swimming, etc.)'),
  wellness: WellnessAveragesZ.optional().describe('Averages of the main wellness metrics over the range, from Intervals.icu wellness'),
  rows: z.array(z.object({
    start_date: z.string().describe('First day of the week (Monday), month or year'),
    activities: z.number().describe('Number of activities'),
    duration: z.string().describe('Total moving time'),
    distance: z.string().describe('Total distance'),
    climbing: z.string().optional().describe('Total elevation gain (only present if > 0)'),
    load: z.number().describe('Total training load'),
    wellness: WellnessAveragesZ.optional().describe('Wellness averages for this period'),
  }).passthrough()).optional().describe('One row per period when group_by is set, oldest first, including empty periods between the first and last with data. With a sports filter, activity figures follow Intervals.icu sport-settings groups'),
} as const;

const PeriodTotalsComparisonZ = z.object({
  start_date: z.string().describe('First day of the compared period'),
  end_date: z.string().describe('Last day of the compared period'),
  activities: z.number().describe('Number of activities in the compared period'),
  duration: z.string().describe('Total moving time in the compared period'),
  distance: z.string().describe('Total distance in the compared period'),
  load: z.number().describe('Total training load in the compared period'),
  change: z.object({
    activities: z.number().describe('Change in the number of activities'),
    duration: z.string().describe('Change in moving time'),
    distance: z.string().describe('Change in distance'),
    load: z.number().describe('Change in training load'),
  }).passthrough().describe('Change from the compared period to the reviewed one (positive means the reviewed period is higher)'),
}).passthrough();

export const periodReviewOutputSchema = {
  period: periodField,
  kind: z.enum(['week', 'month', 'year']).describe('Kind of period reviewed: a Monday-to-Sunday week, a calendar month or a calendar year'),
  in_progress: z.boolean().optional().describe("True when the period hasn't ended; totals, fitness and comparisons cover it through today"),
  totals: activityTotalsOutputSchema.totals.optional(),
  by_sport: activityTotalsOutputSchema.by_sport.optional(),
  wellness: WellnessAveragesZ.optional().describe('Averages of the main wellness metrics over the period'),
  weeks: activityTotalsOutputSchema.rows.describe('One row per week of a month or year, oldest first'),
  compared_to: z.object({
    previous_period: PeriodTotalsComparisonZ.optional().describe('The previous week, month or year'),
    same_period_last_year: PeriodTotalsComparisonZ.optional().describe('The same week (52 weeks earlier) or month a year earlier. Not given for years'),
  }).passthrough().optional().describe('Headline totals of comparable periods. For a period in progress, each covers the same number of days as have elapsed'),
  fitness: z.object({
    start_ctl: z.number().describe('CTL going into the period, at the end of the day before it'),
    end_ctl: z.number().describe('CTL on the last day of the period (or today)'),
    ctl_change: z.number().describe('Change in CTL over the period'),
    end_atl: z.number().describe('ATL on the last day of the period (or today)'),
    end_tsb: z.number().describe('TSB on the last day of the period (or today)'),
    peak_ctl: z.number().optional().describe('Highest CTL in the period'),
    peak_ctl_date: z.string().optional().describe('Date of the highest CTL'),
  }).passthrough().optional().describe('Fitness over the period, from Intervals.icu'),
  races: z.array(RaceZ).describe('Races in the period: single-discipline races from Intervals.icu and triathlons from TrainerRoad, as far back as its calendar feed goes'),
  annotations: annotationsField,
  training_phase: trainingPhaseField,
  unavailable_sources: unavailableSourcesField,
  data_status: z.record(z.string(), z.enum(['not_configured', 'fetch_failed', 'no_data'])).optional().describe('Sections that could not be read (totals, compared_to, fitness, completed_workouts), so their absence does not mean there is no data. Retrying may help. Omitted when nothing failed'),
  days: z.array(z.object({
    date: z.string().describe('Date'),
    planned: z.array(z.object({
      name: z.string().describe('Planned workout name'),
      sport: z.string().optional().describe('Sport'),
      source: z.string().describe('Calendar the workout is planned on: trainerroad, intervals.icu or zwift'),
      expected_load: z.number().optional().describe('Planned training load'),
      actual_load: z.number().optional().describe('Training load of the completed workout paired with it'),
      expected_duration: z.string().optional().describe('Planned duration'),
      actual_duration: z.string().optional().describe('Moving time of the completed workout paired with it'),
      status: z.enum(['completed', 'partial', 'missed', 'today', 'upcoming', 'unknown']).describe('completed: done that day; partial: done, but cut short, at under 80% of the planned duration (rests included for swims; training load is compared when a duration is unknown); missed: none was and the day has passed; today: not done yet today; upcoming: a future day; unknown: the completed workouts could not be read'),
      activity_id: z.string().optional().describe('Intervals.icu ID of the completed workout paired with it'),
    }).passthrough()).describe('Planned workouts that day, from TrainerRoad and Intervals.icu'),
    completed: z.array(z.object({
      id: z.string().describe('Intervals.icu activity ID'),
      name: z.string().optional().describe('Activity name'),
      sport: z.string().optional().describe('Sport'),
      duration: z.string().optional().describe('Moving time'),
      load: z.number().optional().describe('Training load'),
      coach_rating: z.string().optional().describe("The coach's rating of the activity, from 1 (WTF?) to 5 (Amazing); absent when the coach hasn't rated it"),
      planned: z.boolean().describe('Whether it was paired with a planned workout'),
    }).passthrough()).describe('Workouts completed that day'),
  }).passthrough()).optional().describe('For a week: each day, Monday to Sunday, with planned workouts paired with completed ones by name, then by sport and closest duration. Use get_workout_details for detail on any activity'),
} as const;

export const activityStreamsOutputSchema = {
  activity_id: z.string().describe('Intervals.icu activity ID'),
  activity_type: z.string().optional().describe('Sport or discipline of the activity'),
  name: z.string().optional().describe('Name of the activity'),
  window: z.object({
    start: z.string().describe('Elapsed time at the start of the returned window'),
    end: z.string().describe('Elapsed time at the end of the returned window'),
    duration: z.string().describe('Length of the returned window'),
  }).passthrough().describe('Part of the activity returned'),
  points: z.number().describe('Number of points in each channel'),
  point_interval: z.string().describe('Average time covered by each point. Each point is the mean of the samples it covers (distance: the last sample)'),
  channels: z.array(z.object({
    name: z.string().describe('Channel name. elapsed_time gives the elapsed time at the start of each point; position comes back as latitude and longitude'),
    unit: z.string().describe("Unit of every value in this channel, in the athlete's preferred units"),
    values: z.array(z.number().nullable()).describe('One value per point, aligned across channels by index. Null where nothing was recorded (e.g. pace while stopped, HR dropouts)'),
  }).passthrough()).describe('Per-point data, one entry per channel. Values are bare numbers in the stated unit, unlike other tools'),
  available_channels: z.array(z.string()).describe('Channels recorded on this activity'),
  unavailable_channels: z.array(z.string()).optional().describe('Requested channels this activity did not record'),
} as const;

export const upcomingActivitiesOutputSchema = {
  period: periodField,
  workouts: z.array(PlannedWorkoutZ).describe('Planned workouts and fitness activities for the requested future range, from TrainerRoad and Intervals.icu. A workout in both is listed once'),
  races: z.array(RaceZ).describe('Upcoming races within the requested range: single-discipline races from Intervals.icu and triathlons from the TrainerRoad calendar'),
  annotations: annotationsField,
  training_phase: trainingPhaseField,
  unavailable_sources: unavailableSourcesField,
  weekly_targets: z.array(z.object({
    id: z.string().optional().describe('Intervals.icu event ID, for update_calendar_event and delete_calendar_event'),
    week_start: z.string().describe('First day of the week the target is for'),
    name: z.string().optional().describe('Target name'),
    sport: z.string().optional().describe('Sport the target applies to'),
    load: z.number().optional().describe('Target training load for the week'),
    time: z.string().optional().describe('Target training time for the week'),
    distance: z.string().optional().describe('Target distance for the week'),
  }).passthrough()).optional().describe('Weekly targets set in Intervals.icu for weeks overlapping the range'),
  weather_unavailable: z.boolean().optional().describe('True when the forecast could not be fetched'),
  weather: z.array(z.object({
    date: z.string().describe('Date'),
    locations: z.array(DailySummaryZ.extend({
      location: z.string().describe('Weather location name, as set in Intervals.icu'),
    }).passthrough()).describe('Daytime forecast at each weather location'),
  }).passthrough()).optional().describe('Daytime forecast for each day in the next 9 with a planned workout or race. Use get_weather_forecast for hourly detail, air quality and pollen'),
  hints: hintsField,
} as const;

export const zwiftRoutesOutputSchema = {
  plan: z.object({
    distance: z.string().describe('Distance the workout should cover, lead-in included'),
    expected_speed: z.string().optional().describe('Speed or pace used to place the intervals'),
    intervals: z.array(z.object({
      label: z.string().describe('What the interval is'),
      start_offset: z.string().describe('Elapsed time at the start of the interval'),
      duration: z.string().describe('Length of the interval'),
      start_distance: z.string().describe('Estimated distance ridden when it starts'),
      end_distance: z.string().describe('Estimated distance ridden when it ends'),
    }).passthrough()).optional().describe("Where each interval falls at a steady expected_speed: an estimate, since hills and drafting change the real speed. Distances count from the start of the ride, so subtract the route's lead-in to find the place on the route"),
  }).passthrough().optional().describe('The planned workout. Only present when the call described one'),
  total_matches: z.number().describe('Routes that match the filters, including any beyond the limit'),
  routes: z.array(z.object({
    name: z.string().describe('Route name, as shown in Zwift'),
    world: z.string().describe('Zwift world the route is in'),
    distance: z.string().describe('Distance of the route once, without the lead-in'),
    elevation_gain: z.string().describe('Climbing over the route once, without the lead-in'),
    climbing_ratio: z.string().describe('Climbing per distance: lower is flatter'),
    lead_in_distance: z.string().optional().describe('Distance ridden once, before the route starts'),
    lead_in_elevation_gain: z.string().optional().describe('Climbing in the lead-in'),
    is_loop: z.boolean().describe('Whether the route ends where it starts, so it can be repeated in laps'),
    event_only: z.boolean().optional().describe('True when the route can only be ridden in an event'),
    segments: z.array(z.object({
      name: z.string().describe('Segment name'),
      type: z.enum(['sprint', 'climb', 'segment']).describe('Kind of segment'),
      times: z.number().optional().describe('Times the segment comes up in one pass of the route'),
    }).passthrough()).optional().describe('Timed sprints, climbs and other segments on the route'),
    xp: z.number().optional().describe('XP for finishing the route'),
    zwift_insider_url: z.string().optional().describe('Route guide on Zwift Insider'),
  }).passthrough()).describe('Matching routes, in the requested order'),
} as const;

export const workoutDetailsOutputSchema = {
  current_time: z.string().optional().describe("Current date and time in the user's local timezone. Use this as now, not the system clock, which may be in another timezone"),
  workout: WorkoutDetailZ.describe('Detailed workout including intervals, notes, weather, zones, heat zones, and matched Whoop strain data'),
  segment: WorkoutIntervalZ.optional().describe('Stats for the requested section of the workout (from_minute/to_minute or last_minutes), computed by Intervals.icu like an interval. Only present when a section was requested'),
  power_hr: z.object({
    power_hr: z.number().optional().describe('Power-to-heart-rate ratio over the activity, excluding warmup and cooldown'),
    power_hr_first_half: z.number().optional().describe('Power-to-heart-rate ratio over the first half'),
    power_hr_second_half: z.number().optional().describe('Power-to-heart-rate ratio over the second half'),
    decoupling: z.string().optional().describe('Aerobic decoupling: drop in the power-to-HR ratio from the first half to the second. Under ~5% suggests good aerobic endurance'),
    power_hr_z2: z.number().optional().describe('Power-to-heart-rate ratio in heart-rate Zone 2 (aerobic efficiency)'),
    cadence_z2: z.string().optional().describe('Average cadence in heart-rate Zone 2'),
    hr_lag: z.string().optional().describe('Delay applied to heart rate to line it up with power'),
    warmup_excluded: z.string().optional().describe('Warmup left out of the analysis'),
    cooldown_excluded: z.string().optional().describe('Cooldown left out of the analysis'),
  }).passthrough().optional().describe("Intervals.icu's power vs. heart rate analysis. Only present when include_power_hr was set and the activity has power and heart rate"),
} as const;

export const trainingLoadTrendsOutputSchema = {
  period: periodField,
  sport: z.string().optional().describe('Sport scope of the analysis'),
  summary: TrainingLoadSummaryZ.describe('Summary of training load through today, including current values, trends, peak, and ACWR. Projected days are not included'),
  data: z.array(DailyTrainingLoadZ).optional().describe('Daily training load metrics, sorted oldest to newest. Omitted when granularity is week'),
  weeks: z.array(WeeklyTrainingLoadZ).optional().describe('Weekly training load, sorted oldest to newest. Only when granularity is week'),
  projection: TrainingLoadProjectionZ.optional().describe("Domestique's estimate of where CTL/ATL/TSB will be if the planned workouts are done as planned. Only when the range extends past today"),
} as const;

export const powerCurveOutputSchema = {
  period: periodField,
  season: z.enum(['current', 'previous']).optional().describe("Set when the range is the athlete's current or previous season, as defined in Intervals.icu"),
  sport: z.string().optional().describe('Sport type analyzed (cycling)'),
  activity_count: z.number().optional().describe('Number of activities analyzed'),
  durations_analyzed: z.array(z.string()).optional().describe('Human-readable list of durations analyzed (e.g., ["5s", "1min", "5min", "20min"])'),
  summary: PowerCurveSummaryZ.optional().describe('Best power output at key durations'),
  bests: z.array(PowerBestZ.extend({ duration: z.string().optional().describe('The duration asked for') })).optional().describe('Best power at each duration passed in `durations`, in that order; a duration nobody reached has no power'),
  models: z.array(z.object({
    model: z.string().describe('Power-duration model Intervals.icu fitted'),
    critical_power: z.string().optional().describe('Critical power (CP) from the model'),
    w_prime: z.string().optional().describe("W' (anaerobic work capacity above CP) from the model"),
    pmax: z.string().optional().describe('Maximum instantaneous power from the model'),
    ftp: z.string().optional().describe('FTP estimated from the model'),
  }).passthrough()).optional().describe("Models Intervals.icu fits to the athlete's best efforts over the period. Quote these rather than estimating CP or W' from the bests"),
  comparison: z.object({
    previous_period: PeriodZ.optional().describe('Date range of the comparison period'),
    previous_activity_count: z.number().optional().describe('Number of activities in comparison period'),
    changes: z.array(PowerCurveComparisonZ).optional().describe('Changes at each duration between periods'),
  }).passthrough().nullable().optional().describe('Comparison data vs a previous period. Omitted when compare_to_* params were not supplied'),
  hints: hintsField,
} as const;

export const paceCurveOutputSchema = {
  period: periodField,
  season: z.enum(['current', 'previous']).optional().describe("Set when the range is the athlete's current or previous season, as defined in Intervals.icu"),
  sport: z.string().optional().describe('Sport type analyzed (running or swimming)'),
  gap_adjusted: z.boolean().optional().describe('Whether pace is gradient-adjusted (running only)'),
  activity_count: z.number().optional().describe('Number of activities analyzed'),
  distances_analyzed: z.array(z.string()).optional().describe('Human-readable list of distances analyzed (e.g., ["400m", "1km", "5km"])'),
  summary: PaceCurveSummaryZ.optional().describe('Best times at key distances'),
  bests: z.array(PaceBestZ.extend({ distance: z.string().optional().describe('The distance asked for') })).optional().describe('Best time at each distance passed in `distances`, in that order; a distance nobody covered has no time'),
  models: z.array(z.object({
    model: z.string().describe('Model Intervals.icu fitted'),
    critical_pace: z.string().describe('Critical speed from the model, as a pace'),
    d_prime: z.string().optional().describe("D' (distance that can be covered above critical speed) from the model"),
    fit_r2: z.number().optional().describe('R² of the model fit (closer to 1 is a better fit)'),
  }).passthrough()).optional().describe("Critical-speed models Intervals.icu fits to the athlete's best efforts over the period"),
  comparison: z.object({
    previous_period: PeriodZ.optional().describe('Date range of the comparison period'),
    previous_activity_count: z.number().optional(),
    changes: z.array(PaceCurveComparisonZ).optional(),
  }).passthrough().nullable().optional().describe('Comparison data vs a previous period. Omitted when compare_to_* params were not supplied'),
  hints: hintsField,
} as const;

export const hrCurveOutputSchema = {
  period: periodField,
  season: z.enum(['current', 'previous']).optional().describe("Set when the range is the athlete's current or previous season, as defined in Intervals.icu"),
  sport: z.string().nullable().optional().describe('Sport type analyzed; absent for all sports'),
  activity_count: z.number().optional().describe('Number of activities analyzed'),
  durations_analyzed: z.array(z.string()).optional().describe('Human-readable list of durations analyzed'),
  summary: HRCurveSummaryZ.optional().describe('Maximum sustained HR at key durations'),
  bests: z.array(HRBestZ.extend({ duration: z.string().optional().describe('The duration asked for') })).optional().describe('Maximum sustained HR at each duration passed in `durations`, in that order'),
  comparison: z.object({
    previous_period: PeriodZ.optional().describe('Date range of the comparison period'),
    previous_activity_count: z.number().optional(),
    changes: z.array(HRCurveComparisonZ).optional(),
  }).passthrough().nullable().optional().describe('Comparison data vs a previous period. Omitted when compare_to_* params were not supplied'),
} as const;

// ============================================
// Today's data + daily summary
// ============================================

const TodaysOverviewZ = z.object({
  training_phase: trainingPhaseField,
  races: z.array(RaceZ).describe("Today's races, if any: single-discipline races from Intervals.icu and triathlons from the TrainerRoad calendar"),
  annotations: annotationsField,
  workouts: z.object({
    planned: z.number().describe('Number of workouts planned for today'),
    completed: z.number().describe('Number of workouts completed so far today'),
    tss_planned: z.number().describe('Total expected TSS across planned workouts that declare one'),
    tss_completed: z.number().describe('Total TSS across completed workouts'),
    planned_without_tss: z.number().optional().describe('Planned workouts with no expected TSS, so tss_planned undercounts the day. Omitted when every planned workout has one'),
  }).passthrough().describe("Counts and load for today's workouts"),
}).passthrough().describe("What's on today: training phase, races, calendar annotations, and workout totals");

const dataStatusField = z
  .record(z.string(), z.enum(['not_configured', 'fetch_failed', 'no_data']))
  .optional()
  .describe("Why a section is missing, keyed by section (e.g. whoop_recovery, whoop_sleep, whoop_strain, fitness, wellness, completed_workouts, planned_workouts, races, annotations, training_phase, weather). not_configured: the source isn't connected. fetch_failed: the source errored; retrying may help. For planned_workouts, races and annotations, fetch_failed means at least one calendar failed, so the list may be incomplete. no_data: the source responded but has nothing for today yet (e.g. Whoop hasn't scored recovery). Omitted when nothing is missing");

const CompactCurrentWeatherZ = CurrentWeatherZ.pick({
  condition: true,
  temperature: true,
  temperature_apparent: true,
  humidity: true,
  precipitation_chance: true,
  precipitation_type: true,
  thunderstorm_probability: true,
  uv_index: true,
  wind_direction: true,
  wind_speed: true,
  wind_gust: true,
  air_quality: true,
}).passthrough();

const CompactHourlyForecastZ = HourlyForecastZ.pick({
  condition: true,
  temperature: true,
  temperature_apparent: true,
  precipitation_chance: true,
  precipitation_type: true,
  thunderstorm_probability: true,
  wind_speed: true,
  wind_gust: true,
}).extend({
  hour: z.string().optional().describe("Local start time of the hour at the location"),
  air_quality: z.object({ aqi: z.number().describe('AQI value on the scale named in current_conditions.air_quality') }).passthrough().optional().describe('Local air quality index for this hour'),
}).passthrough();

const CompactLocationForecastZ = z.object({
  location: z.string().optional().describe("Label of the user's configured weather location"),
  elevation: z.string().optional().describe('Elevation at the location'),
  current_conditions: CompactCurrentWeatherZ.nullable().optional().describe('Current conditions. temperature_apparent appears only when it differs from temperature; precipitation_type and thunderstorm_probability only when their chance is above zero'),
  daily_summary: DailySummaryZ.optional().describe("Today's forecast summary (high/low, conditions, precipitation, wind, sunrise/sunset)"),
  hourly_forecast: z.array(CompactHourlyForecastZ).optional().describe("Remaining hours of today in the location's timezone, with the same field rules as current_conditions"),
  unavailable: z.array(z.string()).optional().describe('Parts of the forecast that could not be fetched, such as weather alerts: their absence does not mean there are none. Omitted when all were fetched'),
  alerts: z.array(WeatherAlertZ).optional().describe('Active weather alerts for today, most severe first'),
  pollen: PollenZ.optional().describe("Today's pollen forecast"),
}).passthrough();


export const todaysSummaryOutputSchema = {
  current_time: z.string().optional().describe("Current date and time in the user's local timezone. Use this as now, not the system clock, which may be in another timezone"),
  overview: TodaysOverviewZ,
  readiness: z.object({
    whoop: z.object({
      recovery: WhoopRecoveryZ.nullable().optional().describe("Today's Whoop recovery"),
      sleep: WhoopSleepZ.nullable().optional().describe("Last night's Whoop sleep"),
    }).passthrough().nullable().optional().describe('Whoop recovery and sleep. Absent when Whoop is not configured or has no data yet; see data_status'),
    wellness: WellnessDataZ.nullable().optional().describe("Today's Intervals.icu wellness: HRV, resting HR, sleep, SpO2, body composition, subjective scores, nutrition, and more, with a `sources` map naming each field's provider (garmin/oura/...). Some fields overlap with readiness.whoop and are shown side by side intentionally so the same metric can be reconciled across devices"),
    baseline: WellnessStatsSummaryZ.nullable().optional().describe("Average and spread of HRV, resting HR and sleep over the 42 days before today, from Intervals.icu wellness. A value more than one standard deviation from the average is unusual for this athlete"),
  }).passthrough().describe('How recovered and ready to train the athlete is today, with each source side by side'),
  load: z.object({
    fitness: FitnessMetricsZ.nullable().optional().describe("Today's CTL/ATL/TSB from Intervals.icu"),
    whoop_strain: StrainDataZ.nullable().optional().describe("Today's Whoop day strain so far"),
  }).passthrough().describe('Current training load: long-term fitness/fatigue/form and today\'s accumulated strain'),
  workouts: z.object({
    planned: z.array(PlannedWorkoutZ).describe('Workouts planned for today from TrainerRoad and Intervals.icu. A workout in both is listed once'),
    completed: z.array(WorkoutSummaryZ).describe('Workouts completed so far today, in the list shape (zones as name + time only) with matched Whoop strain. Call get_workout_details with an id for intervals, notes, and weather'),
  }).passthrough().describe("Today's workouts"),
  weather: z.array(CompactLocationForecastZ).describe("Compact forecast for each of the user's configured weather locations. Empty when weather isn't configured; see data_status. Use get_weather_forecast for every field"),
  data_status: dataStatusField,
  hints: hintsField,
} as const;

export const forecastInputSchema = {
  date: z.string().optional().describe("Date the forecast is for, accepting ISO YYYY-MM-DD or natural language (e.g., \"tomorrow\", \"in 3 days\"). Defaults to today. Must be within today through 9 days from today"),
  location: z.string().optional().describe("Free-text place query: a city, postal code, neighborhood, landmark, venue, or street address. Prefer the most specific form available so the forecast reflects the spot's microclimate (e.g., narrow to the race start when known). When omitted, returns forecasts for the user's configured weather locations. The resolved place name is surfaced in the response"),
} as const;

export const forecastOutputSchema = {
  current_time: z.string().optional().describe("Current date and time in the user's local timezone. Use this as now, not the system clock, which may be in another timezone"),
  forecasts: z.array(LocationForecastZ).describe("Per-location forecasts for the requested date. One entry per resolved location: the user's configured weather locations when `location` is omitted, a single entry when `location` is provided"),
} as const;

export const todaysActivitiesOutputSchema = {
  current_time: z.string().optional().describe("Current date and time in the user's local timezone. Use this as now, not the system clock, which may be in another timezone"),
  overview: TodaysOverviewZ,
  workouts: z.object({
    planned: z.array(PlannedWorkoutZ).describe('Workouts planned for today from TrainerRoad and Intervals.icu. A workout in both is listed once'),
    completed: z.array(WorkoutDetailZ).describe('Workouts completed so far today, with full per-activity details (intervals, notes, weather, zones, heat zones) and matched Whoop strain data'),
  }).passthrough().describe("Today's workouts"),
  data_status: dataStatusField,
  hints: hintsField,
} as const;

// ============================================
// Workout management responses
// ============================================

const PlannedWorkoutSummarySchema = z.looseObject({
  duration: z.string().optional().describe('Planned duration'),
  distance: z.string().optional().describe('Planned distance. For swims, the total of every set and round, in the unit of the pool'),
  load: z.number().optional().describe('Planned training load'),
  steps_without_target: z.array(z.string()).optional().describe('Steps Intervals.icu found no pace, power or heart-rate target on, each with its cue and length, and its repeat if any. Expected for RPE-only or free-ride steps; anywhere else, the structure was missing a target. For swims, steps with no effort.'),
  misread_messages: z.array(z.string()).optional().describe('Steps with a timed message Intervals.icu read as plain text, so it would show at the start of the step with its time code. Absent when every timed message was read.'),
}).describe('What Intervals.icu read from the saved workout. A duration far from what was intended means a step was misread, such as `400m` (400 minutes) where 0.4 km was meant. For swims, Domestique reads it from the FORM text, and there is only a distance, no duration or load.');

export const createWorkoutOutputSchema = {
  id: z.number().optional().describe('Intervals.icu event ID'),
  uid: z.string().optional().describe('Intervals.icu event UID'),
  name: z.string().optional().describe('Name of the created workout, as given or as Domestique wrote it'),
  scheduled_for: z.string().optional().describe('Scheduled date/time'),
  intervals_icu_url: z.string().optional().describe('URL to view the workout in Intervals.icu'),
  workout_doc: z.string().optional().describe('The workout syntax stored on the calendar, converted from `structure`: Intervals.icu workout-doc syntax for cycling/running, FORM text for swimming. FORM needs the text for a swim exactly as it is here.'),
  planned: PlannedWorkoutSummarySchema.optional(),
} as const;

export const deleteWorkoutOutputSchema = {
  deleted: z.boolean().optional().describe('Whether the workout was deleted'),
  message: z.string().optional().describe('Human-readable result message'),
} as const;

export const updateWorkoutOutputSchema = {
  id: z.number().optional().describe('Intervals.icu event ID'),
  uid: z.string().optional().describe('Intervals.icu event UID'),
  name: z.string().optional().describe('Name of the updated workout'),
  scheduled_for: z.string().optional().describe('Scheduled date/time'),
  intervals_icu_url: z.string().optional().describe('URL to view the workout in Intervals.icu'),
  updated_fields: z.array(z.string()).optional().describe('Fields that were updated'),
  workout_doc: z.string().optional().describe('The workout syntax stored on the calendar after the update — the freshly converted value when `structure` was provided, otherwise the pre-existing syntax. A swim is plain text in the format FORM reads, for copying into its app.'),
  planned: PlannedWorkoutSummarySchema.optional(),
} as const;

const CalendarEventFields = {
  id: z.number().optional().describe('Intervals.icu event ID'),
  uid: z.string().optional().describe('Intervals.icu event UID'),
  category: z.enum(['Sick', 'Injured', 'Holiday', 'Note', 'SeasonStart', 'WeeklyTarget', 'Race']).optional().describe('Kind of calendar entry'),
  name: z.string().optional().describe('Title'),
  start_date: z.string().optional().describe('Local start date (for a weekly target, the Monday of its week)'),
  end_date: z.string().optional().describe('Local end date (inclusive); absent for single-day entries'),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe('Category-specific settings: availability and max training time; for_week; color; sport; priority; load, time and distance targets; race distance, duration, load and carbs per hour'),
  intervals_icu_url: z.string().optional().describe('URL to view the entry on the Intervals.icu calendar'),
};

export const createCalendarEventOutputSchema = CalendarEventFields;

export const updateCalendarEventOutputSchema = {
  ...CalendarEventFields,
  updated_fields: z.array(z.string()).optional().describe('Fields that were updated'),
} as const;

export const deleteCalendarEventOutputSchema = {
  deleted: z.boolean().optional().describe('Whether the entry was deleted'),
  message: z.string().optional().describe('Human-readable result message'),
} as const;

export const compareTrainerRoadRunsOutputSchema = {
  tr_runs_found: z.number().optional().describe('Number of TrainerRoad runs found in the date range (synced or not)'),
  runs_to_sync: z.array(z.object({
    tr_uid: z.string().optional().describe('TrainerRoad workout UID'),
    tr_name: z.string().optional().describe('TrainerRoad workout name'),
    tr_description: z.string().optional().describe('TrainerRoad workout description'),
    scheduled_for: z.string().optional().describe('Scheduled date/time'),
    expected_tss: z.number().optional().describe('Expected TSS'),
    expected_duration: z.string().optional().describe('Expected duration'),
  }).passthrough()).describe('TR runs that need to be created in Intervals.icu — caller is expected to create each as a structured running workout, with tr_uid as trainerroad_uid.'),
  runs_to_update: z.array(z.object({
    tr_uid: z.string().optional(),
    tr_name: z.string().optional(),
    tr_description: z.string().optional(),
    scheduled_for: z.string().optional(),
    expected_tss: z.number().optional(),
    expected_duration: z.string().optional(),
    icu_event_id: z.string().optional().describe('Intervals.icu event ID of the existing workout to update'),
    icu_name: z.string().optional().describe('Current name of the ICU workout'),
    changes: z.array(z.string()).optional().describe('What changed in TrainerRoad: "name", "date" or both'),
  }).passthrough()).describe('Synced runs whose name or date changed in TrainerRoad — caller is expected to update each with update_workout.'),
  runs_to_delete: z.array(z.object({
    icu_event_id: z.string().describe('Intervals.icu event ID, the event_id of delete_workout'),
    icu_name: z.string().describe('Name of the copy in Intervals.icu'),
    scheduled_for: z.string().describe('Scheduled date/time of the copy'),
  }).passthrough()).describe('Copies in Intervals.icu, dated today or later, whose TrainerRoad run was removed'),
  errors: z.array(z.string()).describe("What the comparison couldn't settle, such as extra copies of a run or an empty TrainerRoad calendar"),
} as const;

export const setWorkoutIntervalsOutputSchema = {
  activity_id: z.string().optional().describe('Intervals.icu activity ID that was updated'),
  intervals_set: z.number().optional().describe('Number of intervals set on the activity'),
  intervals_icu_url: z.string().optional().describe('URL to view the activity in Intervals.icu'),
} as const;

export const updateActivityOutputSchema = {
  activity_id: z.string().optional().describe('Intervals.icu activity ID'),
  updated_fields: z.array(z.string()).optional().describe('List of fields that were updated'),
  intervals_icu_url: z.string().optional().describe('URL to view the activity in Intervals.icu'),
} as const;

export const addActivityCommentOutputSchema = {
  activity_id: z.string().describe('Intervals.icu activity ID the comment was added to'),
  comment_id: z.string().optional().describe('ID of the new comment'),
  intervals_icu_url: z.string().describe('URL to view the activity in Intervals.icu'),
} as const;

const CoachNoteFields = {
  id: z.string().describe('Intervals.icu event ID'),
  type: z.enum(COACH_NOTE_TYPES).optional().describe("Kind of note; absent for one the coach's account wrote outside these tools"),
  key: z.string().optional().describe('Key of a plan_change note. Pass it back to create_coach_note to correct this note'),
  title: z.string().describe('Title'),
  date: z.string().describe('Day the note is on; the Monday for a week note'),
  original_date: z.string().optional().describe('Day the note was written for, when it has since been moved to `date`. To replace its text, pass this to create_coach_note as its date'),
  end_date: z.string().optional().describe('Last day, inclusive; absent for single-day notes'),
  body: z.string().optional().describe('Full text of the note, as it stands on the calendar. The athlete may have edited it'),
  last_updated: z.string().optional().describe('When the note was last changed, whoever changed it; when it was written, if nobody has changed it since'),
  intervals_icu_url: z.string().describe('URL to view the note on the Intervals.icu calendar'),
};

export const postCoachCommentOutputSchema = {
  status: z.enum(['posted', 'already_existed']).describe('already_existed: the coach had commented on this activity before, and nothing was posted'),
  activity_id: z.string().describe('Intervals.icu activity ID'),
  comment_id: z.string().optional().describe('ID of the comment'),
  comment: z.string().describe("Text of the comment on the activity: the existing one's when status is already_existed"),
  rating: z.string().optional().describe("The coach's rating now on the activity, when one was passed"),
  rating_status: z.enum(['set', 'already_existed', 'failed']).optional().describe("What became of the rating passed. already_existed: the activity had one before, and it was left alone. failed: Intervals.icu didn't accept it, but the comment is on the activity"),
  intervals_icu_url: z.string().describe('URL to view the activity in Intervals.icu'),
} as const;

export const createCoachNoteOutputSchema = {
  status: z.enum(['created', 'already_existed', 'replaced']).describe('already_existed: the note was there from an earlier run, and is returned unchanged'),
  ...CoachNoteFields,
} as const;

export const getCoachNotesOutputSchema = {
  notes: z.array(z.looseObject(CoachNoteFields)).describe("The coach's notes, newest first"),
  total_matches: z.number().describe('How many notes matched, including any past the limit'),
} as const;

export const logActivityOutputSchema = {
  activity_id: z.string().describe('Intervals.icu ID of the new activity'),
  start_time: z.string().describe('Start date and time of the activity'),
  name: z.string().describe('Activity name'),
  sport: z.string().describe('Sport'),
  duration: z.string().describe('Moving time'),
  distance: z.string().optional().describe('Distance, when given'),
  intervals_icu_url: z.string().describe('URL to view the activity in Intervals.icu'),
} as const;

export const logWellnessOutputSchema = {
  date: z.string().describe('Date of the wellness record'),
  updated_fields: z.array(z.string()).describe('Fields that were written'),
  heat_adaptation_score: z.string().optional().describe('Heat adaptation score set, when one was given'),
  previous_comments: z.string().optional().describe("The day's comments before this call, when it replaced or cleared them"),
  skipped_fields: z.array(z.object({
    field: z.string().describe('Field that was not written'),
    reason: z.string().describe('Why it was left unchanged'),
  }).passthrough()).optional().describe('Fields left unchanged because the day already had a value'),
} as const;

// ============================================
// Routines and settings (sign-in mode)
// ============================================

const routineSummarySchema = z.object({
  id: z.string().describe('Routine ID, for the other routine tools'),
  name: z.string().describe('Name the athlete gave the routine'),
  trigger: z.enum(['activity_uploaded', 'whoop_recovery', 'whoop_sleep']).describe(
    'What starts it: an activity uploaded to Intervals.icu, Whoop scoring a recovery, or Whoop scoring a main sleep'
  ),
  sports: z.array(z.string()).optional().describe('For activity_uploaded: the Intervals.icu activity types it runs for'),
  wait_for_whoop: z.boolean().optional().describe('For activity_uploaded: whether it waits for Whoop to score the workout (up to an hour) before running'),
  quiet_hours: z.looseObject({
    start: z.string().describe('When quiet hours start, as 24-hour HH:mm'),
    end: z.string().describe('When they end, as 24-hour HH:mm; before start means overnight'),
  }).optional().describe("Times, in the athlete's Intervals.icu timezone, when its trigger doesn't start it; absent when it has none"),
  status: z.enum(['active', 'paused', 'needs_setup', 'token_unreadable', 'whoop_not_linked', 'trigger_unavailable']).describe(
    'Where it stands: active, or the first thing keeping it from running'
  ),
  status_detail: z.string().describe('What the status means and what the athlete can do about it'),
  last_run: z.object({
    at: z.string().describe('When Domestique last tried to start it'),
    outcome: z.enum(['started', 'rejected', 'failed', 'skipped']).describe('started: the routine accepted it; rejected: it refused for good (bad token or URL); failed: it errored or timed out; skipped: its trigger came during its quiet hours'),
    activity_id: z.string().optional().describe('Intervals.icu activity it ran for'),
    date: z.string().optional().describe('Day it ran for, for a Whoop trigger'),
    http_status: z.number().optional().describe('HTTP status of a rejection or failure'),
    retry_until: z.string().optional().describe('For failed: when Domestique stops retrying'),
  }).passthrough().optional().describe('The latest automatic run; Run now is not recorded'),
  settings_url: z.string().describe("The routine's page on the Domestique settings site, where the athlete edits it and sets its trigger URL and token"),
}).passthrough();

export const listRoutinesOutputSchema = {
  routines: z.array(routineSummarySchema).describe("The athlete's routines, oldest first"),
  settings_url: z.string().describe('The Domestique settings page'),
} as const;

export const createRoutineOutputSchema = {
  routine: routineSummarySchema.describe('The new routine, not set up yet'),
  setup_url: z.string().describe('Where the athlete adds the trigger URL and token'),
  next_step: z.string().describe('What the routine still needs before it can run, and where'),
} as const;

export const routineOutputSchema = {
  routine: routineSummarySchema.describe('The routine, as saved'),
} as const;

export const deleteRoutineOutputSchema = {
  deleted: z.boolean().describe('Whether the routine was deleted'),
  id: z.string().describe('ID of the deleted routine'),
} as const;

export const runRoutineOutputSchema = {
  started: z.boolean().describe('Whether the routine accepted the run'),
  activity_id: z.string().optional().describe('Intervals.icu activity it started for'),
  date: z.string().optional().describe('Day it started for, for a Whoop trigger'),
  message: z.string().describe('What happened'),
} as const;

export const setTrainerRoadCalendarOutputSchema = {
  saved: z.boolean().describe('Whether the calendar was saved'),
  message: z.string().describe('What happened, and when the change shows up'),
} as const;

export const removeTrainerRoadCalendarOutputSchema = {
  removed: z.boolean().describe('Whether a calendar was saved and is now removed'),
  message: z.string().describe('What happened'),
} as const;
