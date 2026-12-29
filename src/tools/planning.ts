import { differenceInCalendarDays, parseISO } from 'date-fns';
import { ToolInputError } from '../errors/index.js';
import { logWarn } from '../utils/logger.js';
import { IntervalsClient, type SportProfileThresholds } from '../clients/intervals.js';
import { TrainerRoadClient } from '../clients/trainerroad.js';
import {
  addDaysToYMD,
  assertRangeOrder,
  assertRangeWithin,
  buildPeriod,
  getTodayInTimezone,
  parseDateStringInTimezone,
  parseDateTimeInTimezone,
  RANGE_LIMITS,
  type Period,
} from '../utils/tz.js';
import { formatDistance, formatDuration, formatPercent } from '../utils/format-units.js';
import {
  LOG_ACTIVITY_SPORT_TYPES,
  parseBloodPressure,
  parseDistanceToMeters,
  parseThresholdPace,
  parseTimeOfDay,
  parseWeightToKg,
  type LogActivitySport,
} from '../utils/activity-input.js';
import { DOMESTIQUE_TAG, fetchAndMergePlannedWorkouts, mirroredTrainerRoadUid, sportToActivityType } from '../utils/workout-utils.js';
import { isCoachNoteId } from '../utils/coach-notes.js';
import { mergeAnnotations } from '../utils/annotation-utils.js';
import { eventEndForLastDay, lastDayOfEvent } from '../utils/event-dates.js';
import { mergeRaces } from '../utils/race-utils.js';
import { generateWorkoutDoc, generateWorkoutName } from '../utils/workout-generator.js';
import { hasParsedSteps, summarizePlannedWorkout, type ParsedWorkoutEvent, type PlannedWorkoutSummary } from '../utils/workout-check.js';
import { summarizeFormWorkout } from '../utils/form-workout.js';
import { plannedSteps, type PlannedWorkoutViewData } from '../utils/planned-steps.js';
import { withViewData } from '../utils/response-builder.js';
import {
  CALENDAR_API_TO_DISPLAY,
  apiCategoryForKind,
  defaultEventName,
  eventDetails,
  kindFieldsPayload,
  kindForApiCategory,
  mondayOf,
  type CalendarApiCategory,
  type CalendarDisplayCategory,
  type CalendarEventKind,
  type CalendarEventOptions,
  type RacePriority,
} from '../utils/calendar-events.js';
import type {
  PlannedWorkout,
  Annotation,
  Race,
  TrainingPhase,
  CreateWorkoutInput,
  CreateWorkoutResponse,
  UpdateWorkoutInput,
  UpdateWorkoutResponse,
  AnnotationCategory,
  CompareTrainerRoadRunsResult,
  SetWorkoutIntervalsInput,
  SetWorkoutIntervalsResponse,
  UpdateActivityInput,
  UpdateActivityResponse,
  WeeklyTarget,
  PlanDayWeather,
  PlannedWorkoutSource,
  SportSettings,
  SportThresholdField,
  UpdateSportsSettingsResponse,
} from '../types/index.js';
import type { GetUpcomingActivitiesInput, UpdateSportsSettingsInput } from './types.js';

/**
 * Response type for upcoming activities — planned workouts, races, and annotations.
 */
export interface UpcomingActivitiesResponse {
  period: Period;
  workouts: PlannedWorkout[];
  races: Race[];
  annotations: Annotation[];
  training_phase: TrainingPhase | null;
  /** Calendars that couldn't be fully read, so what they hold may be missing */
  unavailable_sources?: PlannedWorkoutSource[];
  weekly_targets?: WeeklyTarget[];
  weather?: PlanDayWeather[];
  /** True when the forecast was wanted and couldn't be fetched */
  weather_unavailable?: boolean;
}

/** Input for create_calendar_event. */
export interface CreateCalendarEventInput extends CalendarEventOptions {
  category: CalendarEventKind;
  start_date: string;
  end_date?: string;
  name?: string;
  description?: string;
}

/** Input for update_calendar_event. */
export interface UpdateCalendarEventInput extends CalendarEventOptions {
  event_id: string;
  category?: CalendarEventKind;
  start_date?: string;
  end_date?: string;
  name?: string;
  description?: string;
}

/** A calendar entry as the calendar-event tools return it. */
export interface CalendarEventResponse {
  id: number;
  uid: string;
  category: CalendarDisplayCategory;
  name?: string;
  start_date: string;
  end_date?: string;
  details?: Record<string, string | number | boolean>;
  intervals_icu_url: string;
}

/** How far back log_wellness may write. */
const WELLNESS_LOG_MAX_DAYS_BACK = 7;

/**
 * Intervals.icu's 1-4 wellness scales, in API order (the first value is 1).
 * Exported for the tool's input schema.
 */
export const WELLNESS_SCALES = {
  soreness: { apiKey: 'soreness', values: ['low', 'average', 'high', 'extreme'] },
  fatigue: { apiKey: 'fatigue', values: ['low', 'average', 'high', 'extreme'] },
  stress: { apiKey: 'stress', values: ['low', 'average', 'high', 'extreme'] },
  mood: { apiKey: 'mood', values: ['great', 'good', 'ok', 'grumpy'] },
  motivation: { apiKey: 'motivation', values: ['extreme', 'high', 'average', 'low'] },
  injury: { apiKey: 'injury', values: ['none', 'niggle', 'poor', 'injured'] },
  hydration: { apiKey: 'hydration', values: ['good', 'ok', 'poor', 'bad'] },
  sleep_quality: { apiKey: 'sleepQuality', values: ['great', 'good', 'average', 'poor'] },
} as const;

/** Input for log_wellness. */
export type LogWellnessInput = {
  date?: string;
  comments?: string;
  sleep_minutes?: number;
  weight?: string;
  calories_consumed?: number;
  carbs?: number;
  protein?: number;
  fat?: number;
  blood_pressure?: string;
  heat_adaptation_score?: number;
  custom_fields?: Record<string, string | number | boolean>;
} & { [K in keyof typeof WELLNESS_SCALES]?: (typeof WELLNESS_SCALES)[K]['values'][number] };

/** Response from log_wellness. */
export interface LogWellnessResponse {
  date: string;
  updated_fields: string[];
  heat_adaptation_score?: string;
  previous_comments?: string;
  skipped_fields?: Array<{ field: string; reason: string }>;
}

/** Intervals.icu's feel scale: 1 is strong, 5 is weak. */
const FEEL_TO_API = { strong: 1, good: 2, normal: 3, poor: 4, weak: 5 } as const;

type ExistingEvent = { tags?: string[]; category?: string };

/**
 * Guard for the workout tools: the event must be a planned WORKOUT. Any
 * workout on the athlete's calendar can be changed, whoever created it; the
 * category check keeps `delete_workout` away from sick/holiday entries and
 * races (and vice versa for the calendar-event tools).
 */
function assertWorkoutEvent(event: ExistingEvent, verb: 'update' | 'delete'): void {
  if (event.category !== 'WORKOUT') {
    throw new ToolInputError(
      `Cannot ${verb} this event with the workout tool: it is a ${event.category ?? 'non-workout'} event, not a planned workout. ` +
      `Use the ${verb}_calendar_event tool for other calendar entries.`
    );
  }
}

/** Midnight: what Intervals.icu stores for an entry with no time of day. */
const NO_TIME = '00:00:00';

/** The time of day (HH:MM:SS) of a `start_date_local`, which may be a bare date. */
function timeOfDay(local: string): string {
  return local.slice(11, 19) || NO_TIME;
}

/**
 * The event start for a workout, on the athlete's local clock. The time is
 * `startTime` (24-hour HH:MM) when given, else the one in `scheduledFor`,
 * else `defaultTime`: midnight for a new workout, or the time an existing one
 * already has.
 */
function resolveScheduledFor(
  scheduledFor: string,
  startTime: string | undefined,
  timezone: string,
  defaultTime: string = NO_TIME
): string {
  const { date, time } = parseDateTimeInTimezone(scheduledFor, timezone, 'scheduled_for');
  return `${date}T${startTime ? parseTimeOfDay(startTime) : time ?? defaultTime}`;
}

/**
 * Refuse to change an activity that isn't the athlete's own: their token
 * can also reach activities other athletes share with them.
 */
export async function assertOwnActivity(intervals: IntervalsClient, activityId: string): Promise<void> {
  if (!(await intervals.isOwnActivity(activityId))) {
    throw new ToolInputError(`Activity ${activityId} belongs to another athlete, so it can't be changed. Use one of the user's own activities.`);
  }
}

/**
 * How far either side of the requested range compare_trainerroad_runs looks for
 * runs it synced before, to find ones TrainerRoad moved into the range.
 */
const SYNC_SEARCH_MARGIN_DAYS = 90;

/**
 * Applies tag additions and removals (case-insensitively) to a tag list,
 * never adding or removing the domestique tag: it marks the runs the
 * TrainerRoad sync owns and may delete, so a tool call can't put it on
 * another workout.
 */
function mergeTags(current: string[], add: string[], remove: string[]): string[] {
  const removing = new Set(remove.map((t) => t.toLowerCase()).filter((t) => t !== DOMESTIQUE_TAG));
  const next = current.filter((t) => !removing.has(t.toLowerCase()));
  for (const tag of add) {
    if (tag.toLowerCase() === DOMESTIQUE_TAG) continue;
    if (!next.some((t) => t.toLowerCase() === tag.toLowerCase())) next.push(tag);
  }
  return next;
}

/** Guard for the calendar-event tools: the event must be in one of their categories, whoever created it. */
function assertCalendarEntry(event: ExistingEvent, verb: 'update' | 'delete'): void {
  if (!event.category || !(event.category in CALENDAR_API_TO_DISPLAY)) {
    throw new ToolInputError(
      `Cannot ${verb} this event with the calendar-event tool: it is a ${event.category ?? 'uncategorized'} event. ` +
      `Use the ${verb}_workout tool for planned workouts.`
    );
  }
}

/**
 * Map an Intervals.icu activity `type` (e.g. "Run", "VirtualRide", "OpenWaterSwim")
 * to one of the three high-level sports the workout-structure converter
 * understands. Returns null for sports the converter doesn't handle (strength,
 * skiing, etc.) — callers should refuse to convert `structure` in that case.
 */
function sportFromIntervalsType(type: string): 'cycling' | 'running' | 'swimming' | null {
  if (/Swim/i.test(type)) return 'swimming';
  if (/Run/i.test(type)) return 'running';
  if (/Ride|Cyclocross/i.test(type)) return 'cycling';
  return null;
}

/**
 * A swim event holds only the text to paste into FORM, so the athlete can copy
 * all of it: prose around it would end up in FORM's import.
 */
const SWIM_DESCRIPTION_ERROR =
  "Swim workouts don't take a `description`: the event holds only the text to paste into FORM. " +
  'The steps go in `structure`, and `description` has to be left out.';

/** Whether a sport profile already has a threshold; paces match within 0.1%, well under a second. */
function sameThreshold(field: SportThresholdField, current: SportProfileThresholds, value: number): boolean {
  const existing = current[field];
  if (existing == null) return false;
  return field === 'threshold_pace' ? Math.abs(existing - value) / value < 0.001 : existing === value;
}

/** A threshold as get_sports_settings shows it. Indoor FTP is left out there when it equals FTP. */
function shownThreshold(settings: SportSettings, field: SportThresholdField): string | undefined {
  return field === 'indoor_ftp' ? settings.indoor_ftp ?? settings.ftp : settings[field];
}

export class PlanningTools {
  constructor(
    private intervals: IntervalsClient,
    private trainerroad: TrainerRoadClient | null
  ) {}

  /**
   * Get upcoming activities — planned workouts (merged from TrainerRoad and
   * Intervals.icu) and races (detected from the TrainerRoad calendar) within the
   * requested range, plus calendar annotations overlapping the range.
   * Pass `type` to filter to a single event type ('workouts' or 'races').
   */
  async getUpcomingActivities(params: GetUpcomingActivitiesInput): Promise<UpcomingActivitiesResponse> {
    const { oldest, newest, sport, type } = params;

    // Use athlete's timezone for date calculations
    const timezone = await this.intervals.getAthleteTimezone();

    // Parse the oldest date, defaulting to "today"
    const startDateStr = parseDateStringInTimezone(oldest ?? 'today', timezone, 'oldest');

    // Parse newest or default to 7 days from oldest
    let endDateStr: string;
    if (newest) {
      endDateStr = parseDateStringInTimezone(newest, timezone, 'newest');
    } else {
      endDateStr = addDaysToYMD(startDateStr, 7);
    }
    assertRangeOrder(startDateStr, endDateStr, oldest);
    assertRangeWithin(startDateStr, endDateStr, RANGE_LIMITS.upcoming, oldest);

    // Each fetch is best effort, but a calendar that fails is named in the
    // response: an empty list must not read as "nothing planned".
    const unavailable = new Set<PlannedWorkoutSource>();
    const none = <T>(source: PlannedWorkoutSource, what: string, fallback: T) => (e: unknown): T => {
      logWarn('PlanningTools', `Error fetching ${source} ${what} for upcoming activities`, e);
      unavailable.add(source);
      return fallback;
    };
    const intervals = this.intervals;
    const trainerroad = this.trainerroad;
    const [
      planned,
      intervalsAnnotations,
      trainerroadAnnotations,
      trainerroadPhaseStarts,
      trainingPhase,
      intervalsRaces,
      trainerroadRaces,
      weeklyTargets,
    ] = await Promise.all([
      fetchAndMergePlannedWorkouts(intervals, trainerroad, startDateStr, endDateStr, timezone),
      intervals.getAnnotations(startDateStr, endDateStr).catch(none('intervals.icu', 'annotations', [] as Annotation[])),
      trainerroad
        ? trainerroad.getAnnotations(startDateStr, endDateStr, timezone).catch(none('trainerroad', 'annotations', [] as Annotation[]))
        : [],
      trainerroad
        ? trainerroad.getTrainingPhaseStarts(startDateStr, endDateStr).catch(none('trainerroad', 'phase starts', [] as Annotation[]))
        : [],
      trainerroad
        ? trainerroad.getCurrentTrainingPhase(startDateStr).catch(none('trainerroad', 'training phase', null as TrainingPhase | null))
        : null,
      intervals.getRaces(startDateStr, endDateStr).catch(none('intervals.icu', 'races', [] as Race[])),
      trainerroad ? trainerroad.getUpcomingRaces(timezone).catch(none('trainerroad', 'races', [] as Race[])) : [],
      Promise.resolve()
        .then(() => intervals.getWeeklyTargets(startDateStr, endDateStr))
        .catch(none('intervals.icu', 'weekly targets', [] as WeeklyTarget[])),
    ]);
    for (const source of planned.unavailable_sources) unavailable.add(source);

    const annotations = mergeAnnotations(intervalsAnnotations, [
      ...trainerroadAnnotations,
      ...trainerroadPhaseStarts,
    ]);

    let workouts = planned.workouts;

    // Filter by sport if specified
    if (sport) {
      const activityType = sportToActivityType(sport);
      workouts = workouts.filter((w) => w.sport === activityType);
    }

    const sortedWorkouts = type === 'races'
      ? []
      : workouts.sort((a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime());

    // ICU races are returned within range (API filtered); TR's getUpcomingRaces
    // is unbounded — range-filter the merged set at this layer.
    const racesInRange = mergeRaces(intervalsRaces, trainerroadRaces).filter((race) => {
      const ymd = race.scheduled_for.slice(0, 10);
      return ymd >= startDateStr && ymd <= endDateStr;
    });

    return {
      period: buildPeriod(startDateStr, endDateStr),
      workouts: type === 'races' ? [] : sortedWorkouts,
      races: type === 'workouts' ? [] : racesInRange,
      annotations,
      training_phase: trainingPhase,
      ...(unavailable.size > 0 ? { unavailable_sources: [...unavailable] } : {}),
      ...(weeklyTargets?.length ? { weekly_targets: weeklyTargets } : {}),
    };
  }

  // ============================================
  // Workout Creation & Sync Operations
  // ============================================

  /**
   * Create a structured workout in Intervals.icu.
   * The workout will be tagged with 'domestique' for tracking.
   */
  async createWorkout(input: CreateWorkoutInput): Promise<CreateWorkoutResponse> {
    const typeMap = { cycling: 'Ride', running: 'Run', swimming: 'Swim' } as const;
    const structure = input.structure?.trim();
    if (!structure) {
      throw new ToolInputError('`structure` is required: a plain-language description of the workout.');
    }
    if (input.sport === 'swimming' && input.description?.trim()) {
      throw new ToolInputError(SWIM_DESCRIPTION_ERROR);
    }
    const givenName = input.name?.trim();
    // compare_trainerroad_runs compares names exactly, so any other name would
    // be reported as a change on every sync.
    if (!givenName && input.sport === 'running' && input.trainerroad_uid) {
      throw new ToolInputError('A run mirrored from TrainerRoad needs its `name`: pass the TrainerRoad workout name verbatim.');
    }
    // Check the date before paying for the conversion.
    const timezone = await this.intervals.getAthleteTimezoneStrict();
    const startDateLocal = resolveScheduledFor(input.scheduled_for, input.start_time, timezone);
    const [workoutDoc, name] = await Promise.all([
      generateWorkoutDoc({ sport: input.sport, structure }),
      givenName || generateWorkoutName({ sport: input.sport, structure, description: input.description }),
    ]);
    return this.createWorkoutInternal({
      start_date_local: startDateLocal,
      name,
      description: input.description,
      workout_doc: workoutDoc,
      type: typeMap[input.sport],
      external_id: input.sport === 'running' ? input.trainerroad_uid : undefined,
      indoor: input.indoor,
      carbs_per_hour: input.carbs_per_hour,
      tags: input.tags,
    });
  }

  private async createWorkoutInternal(params: {
    start_date_local: string;
    name: string;
    description?: string;
    workout_doc: string;
    type: 'Run' | 'Ride' | 'Swim';
    external_id?: string;
    indoor?: boolean;
    carbs_per_hour?: number;
    tags?: string[];
  }): Promise<CreateWorkoutResponse> {
    // Intervals.icu reads no steps from FORM text, so check it before saving.
    const swim = params.type === 'Swim' ? summarizeFormWorkout(params.workout_doc) : undefined;

    const event = {
      name: params.name,
      description: (params.description ? `${params.description}\n\n` : '') + params.workout_doc,
      type: params.type,
      category: 'WORKOUT' as const,
      start_date_local: params.start_date_local,
      tags: mergeTags([DOMESTIQUE_TAG], params.tags ?? [], []),
      ...(params.indoor !== undefined ? { indoor: params.indoor } : {}),
      ...(params.carbs_per_hour !== undefined ? { carbs_per_hour: Math.round(params.carbs_per_hour) } : {}),
    };
    // A mirrored run has its TrainerRoad ID, so a call repeated after a
    // timeout updates the copy the first one made instead of adding another.
    const response = params.external_id
      ? await this.intervals.upsertEvent({ ...event, external_id: params.external_id })
      : await this.intervals.createEvent(event);

    const saved = swim ? undefined : await this.savedPlan(response.id, response);
    if (saved && !hasParsedSteps(saved)) {
      let removed = true;
      try {
        await this.intervals.deleteEvent(response.id);
      } catch (error) {
        removed = false;
        logWarn('PlanningTools', `Could not remove unreadable workout ${response.id}`, error);
      }
      logWarn('PlanningTools', `Intervals.icu read no steps from converted ${params.type} workout:\n${params.workout_doc}`);
      throw new ToolInputError(
        `Intervals.icu couldn't read any steps from the converted workout, so nothing would reach Zwift or Garmin. ` +
        (removed
          ? 'The workout was removed from the calendar. '
          : `Removing it failed: delete event ${response.id} with delete_workout. `) +
        `Rephrase \`structure\` so every step has a duration or distance, and try again. Converted text:\n${params.workout_doc}`
      );
    }

    const result: CreateWorkoutResponse = {
      id: response.id,
      uid: response.uid,
      name: response.name,
      scheduled_for: response.start_date_local,
      intervals_icu_url: `https://intervals.icu/calendar/${params.start_date_local.slice(0, 10)}`,
      workout_doc: params.workout_doc,
      ...(swim ? { planned: swim } : saved ? { planned: summarizePlannedWorkout(saved) } : {}),
    };
    return withViewData(result, {
      sport: sportFromIntervalsType(params.type) ?? undefined,
      indoor: params.indoor,
      planned: result.planned,
      ...plannedSteps(saved?.workout_doc),
    } satisfies PlannedWorkoutViewData);
  }

  /**
   * The saved event as Intervals.icu parsed it: the write's own response when
   * it carries `workout_doc`, otherwise a fresh read. Undefined when neither
   * is available, so the caller skips the check rather than failing a write
   * that went through.
   */
  private async savedPlan(eventId: number, response: ParsedWorkoutEvent): Promise<ParsedWorkoutEvent | undefined> {
    if (response.workout_doc !== undefined) return response;
    try {
      return (await this.intervals.getEvent(eventId)) ?? undefined;
    } catch (error) {
      logWarn('PlanningTools', `Could not read back workout ${eventId} to check its steps`, error);
      return undefined;
    }
  }

  /**
   * Delete a planned workout from Intervals.icu, whoever created it.
   */
  async deleteWorkout(eventId: string): Promise<{ deleted: boolean; message: string }> {
    // First, verify the event exists and is a planned workout
    const event = await this.intervals.getEvent(eventId);
    assertWorkoutEvent(event, 'delete');

    await this.intervals.deleteEvent(eventId);

    return {
      deleted: true,
      message: `Successfully deleted workout "${event.name}"`,
    };
  }

  /**
   * Update a planned workout in Intervals.icu, whoever created it.
   */
  async updateWorkout(input: UpdateWorkoutInput): Promise<UpdateWorkoutResponse> {
    const { event_id, name, description, structure, scheduled_for, type, start_time, indoor, carbs_per_hour, add_tags, remove_tags } = input;

    // First, verify the event exists and is a planned workout
    const existingEvent = await this.intervals.getEvent(event_id);
    assertWorkoutEvent(existingEvent, 'update');
    if (name !== undefined && name !== existingEvent.name) {
      await this.assertMirrorKeepsName(existingEvent, name);
    }

    // Build the update payload - only include fields that were provided
    const updatePayload: Record<string, unknown> = {};
    const updatedFields: string[] = [];

    if (name !== undefined) {
      updatePayload.name = name;
      updatedFields.push('name');
    }

    // Recover the existing prose/syntax split so we can replace either half
    // independently. Intervals.icu stores them concatenated as
    // `${description}\n\n${workout_doc}` in the event's `description` field
    // but exposes the parsed prose as `workout_doc.description` on read,
    // which we use as a reliable boundary. Swims Domestique writes are FORM
    // text with no steps Intervals.icu can read, and no prose: all of it is
    // the structure, and a new structure replaces all of it. (A swim the
    // athlete wrote in Intervals.icu's own syntax has steps, and splits as a
    // ride or run does.)
    const sport = sportFromIntervalsType(type ?? existingEvent.type ?? '');
    const existingIsPlainSwim =
      sportFromIntervalsType(existingEvent.type ?? '') === 'swimming' && !hasParsedSteps(existingEvent);
    if (description?.trim() && sport === 'swimming' && (structure !== undefined || existingIsPlainSwim)) {
      throw new ToolInputError(SWIM_DESCRIPTION_ERROR);
    }
    if (description !== undefined && structure === undefined && existingIsPlainSwim) {
      throw new ToolInputError(
        "This swim's text can't be split into a description and a structure. Pass `structure` too, to replace all of it."
      );
    }
    const existingCombined = existingEvent.description ?? '';
    const existingProse = existingIsPlainSwim ? '' : existingEvent.workout_doc?.description ?? '';
    const prefix = existingProse ? `${existingProse}\n\n` : '';
    const existingWorkoutDoc = existingCombined.startsWith(prefix)
      ? existingCombined.slice(prefix.length)
      : existingCombined;

    let newWorkoutDoc = existingWorkoutDoc;
    let swim: PlannedWorkoutSummary | undefined;

    if (structure !== undefined) {
      const trimmedStructure = structure.trim();
      if (!trimmedStructure) {
        throw new ToolInputError(
          '`structure` is empty: provide a plain-language description of the workout, or omit the field to leave it unchanged.'
        );
      }
      // The sport picks the system prompt for Claude.
      if (!sport) {
        throw new ToolInputError(
          `Cannot determine sport from event type "${type ?? existingEvent.type ?? ''}". ` +
          `Pass \`type\` ("Run", "Ride", or "Swim") alongside \`structure\`.`
        );
      }
      newWorkoutDoc = await generateWorkoutDoc({ sport, structure: trimmedStructure });
      // Intervals.icu reads no steps from FORM text, so check it before saving.
      if (sport === 'swimming') swim = summarizeFormWorkout(newWorkoutDoc);
      updatedFields.push('structure');
    }

    if (description !== undefined || structure !== undefined) {
      const newProse = swim ? '' : description ?? existingProse;
      updatePayload.description = newProse && newWorkoutDoc
        ? `${newProse}\n\n${newWorkoutDoc}`
        : newProse || newWorkoutDoc;
      if (description !== undefined) updatedFields.push('description');
    }

    if (scheduled_for !== undefined || start_time !== undefined) {
      const timezone = await this.intervals.getAthleteTimezoneStrict();
      // A new time alone keeps the existing date.
      const dateSource = scheduled_for ?? existingEvent.start_date_local.slice(0, 10);
      updatePayload.start_date_local = resolveScheduledFor(
        dateSource,
        start_time,
        timezone,
        timeOfDay(existingEvent.start_date_local)
      );
      if (scheduled_for !== undefined) updatedFields.push('scheduled_for');
      if (start_time !== undefined) updatedFields.push('start_time');
    }

    if (type !== undefined) {
      updatePayload.type = type;
      updatedFields.push('type');
    }

    if (indoor !== undefined) {
      updatePayload.indoor = indoor;
      updatedFields.push('indoor');
    }

    if (carbs_per_hour !== undefined) {
      updatePayload.carbs_per_hour = Math.round(carbs_per_hour);
      updatedFields.push('carbs_per_hour');
    }

    if (add_tags?.length || remove_tags?.length) updatedFields.push('tags');

    // Check if there's anything to update (besides tags)
    if (updatedFields.length === 0) {
      throw new ToolInputError(
        'No fields provided to update. Specify at least one of: name, description, structure, scheduled_for, start_time, type, indoor, carbs_per_hour, add_tags, remove_tags'
      );
    }

    // Keep the existing tags. The domestique tag is never removed, and never
    // added to a workout Domestique didn't create: TrainerRoad orphan cleanup
    // deletes tagged runs.
    updatePayload.tags = mergeTags(existingEvent.tags ?? [], add_tags ?? [], remove_tags ?? []);

    const response = await this.intervals.updateEvent(event_id, updatePayload);

    // Check the steps when the syntax changed, or when the sport it's read as
    // changed on a workout that had steps. Swims were checked above.
    const checkSteps = sport !== 'swimming' &&
      (structure !== undefined || (type !== undefined && hasParsedSteps(existingEvent)));
    const saved = checkSteps ? await this.savedPlan(response.id, response) : undefined;
    if (saved && !hasParsedSteps(saved)) {
      await this.rollBackUnreadableUpdate(event_id, existingEvent, updatePayload, newWorkoutDoc);
    }

    // Determine the scheduled date for the URL
    const scheduledDate = (updatePayload.start_date_local as string) ?? existingEvent.start_date_local;

    const result: UpdateWorkoutResponse = {
      id: response.id,
      uid: response.uid,
      name: response.name,
      scheduled_for: response.start_date_local,
      intervals_icu_url: `https://intervals.icu/calendar/${scheduledDate.split('T')[0]}`,
      updated_fields: updatedFields,
      workout_doc: newWorkoutDoc,
      ...(swim ? { planned: swim } : saved ? { planned: summarizePlannedWorkout(saved) } : {}),
    };
    // The view shows the whole workout, also when its steps didn't change.
    const shown = saved ?? (response.workout_doc !== undefined ? response : structure === undefined ? existingEvent : undefined);
    return withViewData(result, {
      sport: sport ?? undefined,
      indoor: indoor ?? existingEvent.indoor ?? undefined,
      planned: result.planned ?? (shown && hasParsedSteps(shown) ? summarizePlannedWorkout(shown) : undefined),
      ...plannedSteps(shown?.workout_doc),
    } satisfies PlannedWorkoutViewData);
  }

  /**
   * Refuse to give a run mirrored from TrainerRoad any name but its
   * TrainerRoad one: completed activities are matched to it by name, and the
   * sync would report the difference every time. TrainerRoad's own renames
   * go through, and so does any name once the run has left TrainerRoad.
   */
  private async assertMirrorKeepsName(
    event: Parameters<typeof mirroredTrainerRoadUid>[0],
    name: string
  ): Promise<void> {
    const uid = mirroredTrainerRoadUid(event);
    if (!uid || !this.trainerroad) return;
    const trName = await this.trainerroad.getWorkoutName(uid);
    if (trName === undefined || name === trName) return;
    throw new ToolInputError(
      `This workout mirrors a TrainerRoad run, so its name has to stay "${trName}": completed activities are matched to it by name. ` +
      'Leave `name` out to change its other fields, or rename the workout in TrainerRoad.'
    );
  }

  /**
   * Put back every field an update changed after Intervals.icu read no steps
   * from the new syntax, then fail with what was written. Fields the workout
   * didn't have before are left as updated.
   */
  private async rollBackUnreadableUpdate(
    eventId: string,
    existingEvent: object,
    updatePayload: Record<string, unknown>,
    workoutDoc: string
  ): Promise<never> {
    const previous = existingEvent as Record<string, unknown>;
    const revert: Record<string, unknown> = {};
    for (const key of Object.keys(updatePayload)) {
      if (previous[key] !== undefined) revert[key] = previous[key];
    }
    let restored = true;
    try {
      await this.intervals.updateEvent(eventId, revert);
    } catch (error) {
      restored = false;
      logWarn('PlanningTools', `Could not roll back unreadable update to workout ${eventId}`, error);
    }
    logWarn('PlanningTools', `Intervals.icu read no steps from updated workout ${eventId}:\n${workoutDoc}`);
    throw new ToolInputError(
      `Intervals.icu couldn't read any steps from the updated workout, so nothing would reach Zwift or Garmin. ` +
      (restored
        ? 'The update was rolled back. '
        : 'Rolling it back failed, so the workout has no steps now; fix it with update_workout. ') +
      `Rephrase \`structure\` so every step has a duration or distance, and try again. Workout text:\n${workoutDoc}`
    );
  }

  /**
   * Create a calendar entry in Intervals.icu: sick, injured, holiday, note,
   * season start, weekly target or race. Not tagged 'domestique', unlike
   * workouts: the calendar shows the tag, and its UI can't remove it from notes.
   */
  async createCalendarEvent(input: CreateCalendarEventInput): Promise<CalendarEventResponse> {
    const { category: kind, start_date, end_date, name, description, ...options } = input;
    const timezone = await this.intervals.getAthleteTimezoneStrict();
    let startDate = parseDateStringInTimezone(start_date, timezone, 'start_date');
    const endDate = end_date ? parseDateStringInTimezone(end_date, timezone, 'end_date') : undefined;

    if (endDate && endDate < startDate) {
      throw new ToolInputError('end_date must be on or after start_date');
    }
    if (endDate && endDate !== startDate && (kind === 'race' || kind === 'weekly_target' || kind === 'season_start')) {
      throw new ToolInputError(`A ${kind} entry is a single day; omit end_date.`);
    }
    if (kind === 'race' && (!options.priority || !options.sport)) {
      throw new ToolInputError('A race needs a priority (A, B or C) and a sport.');
    }
    if (kind === 'weekly_target') {
      if (options.load_target === undefined && options.time_target_minutes === undefined && options.distance_target === undefined) {
        throw new ToolInputError('A weekly target needs at least one of load_target, time_target_minutes or distance_target.');
      }
      startDate = mondayOf(startDate);
    }

    const { payload } = kindFieldsPayload(kind, options);
    const apiCategory = apiCategoryForKind(kind, options.priority);
    const sendEnd = endDate && endDate !== startDate ? endDate : undefined;

    const response = await this.intervals.createEvent({
      ...payload,
      name: name ?? defaultEventName(kind),
      description,
      category: apiCategory,
      start_date_local: `${startDate}T00:00:00`,
      end_date_local: sendEnd ? eventEndForLastDay(sendEnd) : undefined,
    });

    const details = eventDetails({ ...payload, category: apiCategory });
    return {
      id: response.id,
      uid: response.uid,
      category: CALENDAR_API_TO_DISPLAY[apiCategory],
      name: response.name,
      start_date: startDate,
      end_date: sendEnd,
      ...(Object.keys(details).length > 0 ? { details } : {}),
      intervals_icu_url: `https://intervals.icu/calendar/${startDate}`,
    };
  }

  /**
   * Update a calendar entry in one of the calendar-event categories, whoever
   * created it.
   */
  async updateCalendarEvent(input: UpdateCalendarEventInput): Promise<CalendarEventResponse & { updated_fields: string[] }> {
    const { event_id, category, start_date, end_date, name, description, ...options } = input;

    const existingEvent = await this.intervals.getEvent(event_id);
    assertCalendarEntry(existingEvent, 'update');
    const existing = existingEvent as unknown as Record<string, unknown>;
    const existingKind = kindForApiCategory(existingEvent.category)!;
    const kind = category ?? existingKind;

    const updatePayload: Record<string, unknown> = {};
    const updatedFields: string[] = [];

    if (category !== undefined || options.priority !== undefined) {
      const priority = options.priority
        ?? (existingEvent.category?.startsWith('RACE_') ? (existingEvent.category.slice(5) as RacePriority) : undefined);
      const apiCategory = apiCategoryForKind(kind, priority);
      if (kind === 'race' && !existing.type && !options.sport) {
        throw new ToolInputError('A race needs a sport.');
      }
      if (apiCategory !== existingEvent.category) {
        updatePayload.category = apiCategory;
        if (category !== undefined) updatedFields.push('category');
      }
    }

    const { payload, fields } = kindFieldsPayload(kind, options);
    Object.assign(updatePayload, payload);
    updatedFields.push(...fields);

    const timezone = await this.intervals.getAthleteTimezoneStrict();
    const existingStart = existingEvent.start_date_local.slice(0, 10);
    const existingEnd = lastDayOfEvent(existingEvent.start_date_local, existingEvent.end_date_local);
    let finalStart = existingStart;
    let finalEnd = existingEnd;
    if (start_date !== undefined) {
      finalStart = parseDateStringInTimezone(start_date, timezone, 'start_date');
      if (kind === 'weekly_target') finalStart = mondayOf(finalStart);
      updatePayload.start_date_local = `${finalStart}T${timeOfDay(existingEvent.start_date_local)}`;
      // Intervals.icu leaves the end where it was, so a single-day entry or a
      // week's target has to take its end along or it would change length.
      if (existingEnd === existingStart || kind === 'weekly_target') {
        const extraDays = differenceInCalendarDays(parseISO(existingEnd), parseISO(existingStart));
        finalEnd = addDaysToYMD(finalStart, extraDays);
      }
      updatedFields.push('start_date');
    }
    if (end_date !== undefined) {
      finalEnd = end_date === '' ? finalStart : parseDateStringInTimezone(end_date, timezone, 'end_date');
      updatedFields.push('end_date');
    }

    // Validate the resulting range, not just the fields passed in this call.
    if (finalEnd < finalStart) {
      throw new ToolInputError(`end_date (${finalEnd}) must be on or after start_date (${finalStart})`);
    }
    // Always an explicit end: Intervals.icu ignores a null one.
    if (end_date !== undefined || finalEnd !== existingEnd) {
      // An entry with times (a race from 07:00 to 10:00) keeps its end time when it moves.
      const endTime = end_date === undefined ? timeOfDay(existingEvent.end_date_local ?? '') : NO_TIME;
      updatePayload.end_date_local = endTime === NO_TIME ? eventEndForLastDay(finalEnd) : `${finalEnd}T${endTime}`;
    }

    if (name !== undefined) {
      updatePayload.name = name;
      updatedFields.push('name');
    }
    if (description !== undefined) {
      updatePayload.description = description;
      updatedFields.push('description');
    }

    if (updatedFields.length === 0) {
      throw new ToolInputError('No fields provided to update. Specify at least one field to change.');
    }

    // Calendar entries used to be tagged 'domestique'; drop it, and keep the
    // rest. The coach's notes keep it: it's how people tell they're the coach's.
    if (!isCoachNoteId(existingEvent.external_id)) {
      updatePayload.tags = existingEvent.tags?.filter((tag) => tag !== DOMESTIQUE_TAG);
    }
    const response = await this.intervals.updateEvent(event_id, updatePayload);

    const finalCategory = ((updatePayload.category as string | undefined) ?? existingEvent.category) as CalendarApiCategory;
    const details = eventDetails({ ...existing, ...updatePayload, category: finalCategory });

    return {
      id: response.id,
      uid: response.uid,
      category: CALENDAR_API_TO_DISPLAY[finalCategory] ?? 'Note',
      name: response.name,
      start_date: finalStart,
      end_date: finalEnd !== finalStart ? finalEnd : undefined,
      ...(Object.keys(details).length > 0 ? { details } : {}),
      intervals_icu_url: `https://intervals.icu/calendar/${finalStart}`,
      updated_fields: updatedFields,
    };
  }

  /**
   * Delete a calendar entry in one of the calendar-event categories, whoever
   * created it.
   */
  async deleteCalendarEvent(eventId: string): Promise<{ deleted: boolean; message: string }> {
    const event = await this.intervals.getEvent(eventId);
    assertCalendarEntry(event, 'delete');

    await this.intervals.deleteEvent(eventId);

    return {
      deleted: true,
      message: `Successfully deleted calendar entry "${event.name ?? eventId}"`,
    };
  }

  /**
   * Compare TrainerRoad's running workouts with their copies in Intervals.icu:
   * which have none, which changed, and which copies are left over. Changes
   * nothing: create_workout, update_workout and delete_workout do.
   */
  async compareTrainerRoadRuns(params: {
    oldest?: string;
    newest?: string;
  }): Promise<CompareTrainerRoadRunsResult> {
    const result: CompareTrainerRoadRunsResult = {
      tr_runs_found: 0,
      runs_to_sync: [],
      runs_to_update: [],
      runs_to_delete: [],
      errors: [],
    };

    if (!this.trainerroad) {
      result.errors.push('TrainerRoad is not configured');
      return result;
    }

    const timezone = await this.intervals.getAthleteTimezoneStrict();

    // Parse date range
    const startDate = parseDateStringInTimezone(
      params.oldest ?? 'today',
      timezone,
      'oldest'
    );
    const endDate = params.newest
      ? parseDateStringInTimezone(params.newest, timezone, 'newest')
      // Pure calendar arithmetic: `new Date('YYYY-MM-DD')` is UTC midnight and
      // `format` reads local time, which made this start+29 on hosts west of UTC.
      : addDaysToYMD(startDate, 30);
    assertRangeOrder(startDate, endDate, params.oldest);
    assertRangeWithin(startDate, endDate, RANGE_LIMITS.upcoming, params.oldest);

    // 1. Get TR running workouts
    const trWorkouts = await this.trainerroad.getPlannedWorkouts(startDate, endDate, timezone);
    const trRuns = trWorkouts.filter((w) => w.sport === 'Running');
    result.tr_runs_found = trRuns.length;

    // 2. The runs Domestique synced to Intervals.icu, from a wider window
    // than the one asked about: a run TrainerRoad moved into the range from
    // outside it is then found and updated, not created a second time. Only
    // runs with a TrainerRoad ID count; anything else carrying the tag is
    // never touched.
    const domestiqueWorkouts = (
      await this.intervals.getEventsByTag(
        DOMESTIQUE_TAG,
        addDaysToYMD(startDate, -SYNC_SEARCH_MARGIN_DAYS),
        addDaysToYMD(endDate, SYNC_SEARCH_MARGIN_DAYS)
      )
    ).filter((event) => mirroredTrainerRoadUid(event) !== undefined);

    // 3. Categorize TR runs: new (need syncing) or changed (need updating)
    for (const trRun of trRuns) {
      // There should be one copy; extra ones are reported, not deleted.
      const copies = domestiqueWorkouts.filter((d) => d.external_id === trRun.id);
      const existingIcu = copies.find((d) => this.detectWorkoutChanges(trRun, d).length === 0) ?? copies[0];
      const extras = copies.filter((d) => d !== existingIcu);
      if (extras.length > 0) {
        result.errors.push(
          `"${trRun.name}" has ${copies.length} copies in Intervals.icu. This comparison uses event ${existingIcu.id}; ` +
            `delete_workout can remove the others: ${extras.map((d) => `${d.id} (${d.start_date_local.slice(0, 10)})`).join(', ')}.`
        );
      }

      if (!existingIcu) {
        // No matching ICU workout - needs to be created
        result.runs_to_sync.push({
          tr_uid: trRun.id,
          tr_name: trRun.name,
          tr_description: trRun.description,
          scheduled_for: trRun.scheduled_for,
          expected_tss: trRun.expected_tss,
          expected_duration: trRun.expected_duration,
        });
      } else {
        // Matching ICU workout exists - check for changes
        const changes = this.detectWorkoutChanges(trRun, existingIcu);

        if (changes.length > 0) {
          result.runs_to_update.push({
            tr_uid: trRun.id,
            tr_name: trRun.name,
            tr_description: trRun.description,
            scheduled_for: trRun.scheduled_for,
            expected_tss: trRun.expected_tss,
            expected_duration: trRun.expected_duration,
            icu_event_id: String(existingIcu.id),
            icu_name: existingIcu.name,
            changes,
          });
        }
        // If no changes, workout is already synced and up-to-date
      }
    }

    // 4. Orphans: synced runs in the range whose TrainerRoad workout is gone
    // from the whole feed. A run TrainerRoad merely moved out of the range
    // is still in the feed, and keeps its copy. Past runs are never orphans:
    // the feed only looks back a few weeks, so older ones are always missing.
    const today = getTodayInTimezone(timezone);
    const inRange = domestiqueWorkouts.filter((d) => {
      const day = d.start_date_local.slice(0, 10);
      return day >= startDate && day >= today && day <= endDate;
    });
    const feedIds = inRange.length > 0 ? await this.trainerroad.getEventIds() : new Set<string>();
    const orphans = inRange.filter((d) => !feedIds.has(d.external_id!));

    // 5. List orphans, unless the feed came back with nothing at all: a
    // lapsed subscription or a broken feed looks just like that, and would
    // otherwise have every synced run deleted.
    if (orphans.length > 0 && feedIds.size === 0) {
      result.errors.push(
        `TrainerRoad's calendar came back empty, so ${orphans.length} synced run(s) aren't listed as left over. ` +
          'If the TrainerRoad calendar really is empty, delete them with delete_workout.'
      );
      return result;
    }
    result.runs_to_delete = orphans.map((orphan) => ({
      icu_event_id: String(orphan.id),
      icu_name: orphan.name,
      scheduled_for: orphan.start_date_local,
    }));

    return result;
  }

  /**
   * Detect what has changed between a TR workout and its synced ICU workout:
   * its name or its date. Not the description: the synced copy holds the
   * model's own wording, so comparing it flagged runs on every sync.
   */
  private detectWorkoutChanges(
    trRun: PlannedWorkout,
    icuWorkout: { name: string; start_date_local: string }
  ): string[] {
    const changes: string[] = [];

    // Name change
    if (trRun.name !== icuWorkout.name) {
      changes.push('name');
    }

    // Date change (compare date portion only)
    const trDate = trRun.scheduled_for.split('T')[0];
    const icuDate = icuWorkout.start_date_local.split('T')[0];
    if (trDate !== icuDate) {
      changes.push('date');
    }

    return changes;
  }

  /**
   * Change a sport's thresholds in Intervals.icu. Sends only the values that
   * differ, then reads the settings back, so the response shows what
   * Intervals.icu has and not what was asked for.
   */
  async updateSportsSettings(input: UpdateSportsSettingsInput): Promise<UpdateSportsSettingsResponse> {
    const { sport, ftp, indoor_ftp, lthr, max_hr, threshold_pace } = input;
    if ([ftp, indoor_ftp, lthr, max_hr, threshold_pace].every((value) => value === undefined)) {
      throw new ToolInputError('Give at least one of ftp, indoor_ftp, lthr, max_hr or threshold_pace.');
    }
    if (sport === 'swimming' && (ftp !== undefined || indoor_ftp !== undefined)) {
      throw new ToolInputError('Swimming has no FTP. Its threshold is threshold_pace (critical swim speed).');
    }
    let speed: number | undefined;
    if (threshold_pace !== undefined) {
      if (sport === 'cycling') throw new ToolInputError('Cycling has no threshold pace. Its threshold is ftp.');
      speed = parseThresholdPace(threshold_pace, sport);
    }

    const current = await this.intervals.getSportProfileThresholds(sport);
    const before = await this.intervals.getSportSettingsForSport(sport);
    if (!current || !before) {
      throw new ToolInputError(`There are no ${sport} settings in Intervals.icu to change. They're added in Intervals.icu's own settings.`);
    }

    // An indoor FTP equal to FTP isn't a separate one (get_sports_settings
    // doesn't show it), so it moves along instead of staying at the old FTP.
    const indoorFollows = ftp !== undefined && current.indoor_ftp != null && current.indoor_ftp === current.ftp;
    const requested: Partial<Record<SportThresholdField, number>> = {
      ftp,
      indoor_ftp: indoor_ftp ?? (indoorFollows ? ftp : undefined),
      lthr,
      max_hr,
      threshold_pace: speed,
    };
    const fields = (Object.keys(requested) as SportThresholdField[]).filter(
      (field) => requested[field] !== undefined && !sameThreshold(field, current, requested[field])
    );

    const newLthr = lthr ?? current.lthr;
    const newMaxHr = max_hr ?? current.max_hr;
    if ((lthr !== undefined || max_hr !== undefined) && newLthr && newMaxHr && newLthr >= newMaxHr) {
      throw new ToolInputError(`LTHR (${newLthr} bpm) has to be below max HR (${newMaxHr} bpm). Both can be changed in one call.`);
    }

    if (fields.length === 0) {
      return { sport, changes: [], hr_zones_recalculated: false, settings: before.settings };
    }

    const recalcHrZones = fields.includes('lthr') || fields.includes('max_hr');
    await this.intervals.updateSportProfileThresholds(
      current.id,
      Object.fromEntries(fields.map((field) => [field, requested[field]])),
      recalcHrZones
    );
    const after = (await this.intervals.getSportSettingsForSport(sport)) ?? before;
    return {
      sport,
      changes: fields.map((field) => ({
        field,
        before: current[field] == null ? undefined : shownThreshold(before.settings, field),
        after: shownThreshold(after.settings, field),
      })),
      hr_zones_recalculated: recalcHrZones,
      settings: after.settings,
    };
  }

  /**
   * Update a completed activity in Intervals.icu.
   *
   * Supports both native fields (name, description — snake_case keys on the PUT body)
   * and FORM Goggles efficiency scores stored as custom fields (PascalCase keys on
   * the PUT body). The casing is per-field, not uniform: the explicit map below
   * encodes the convention rather than relying on a transform.
   */
  async updateActivity(input: UpdateActivityInput): Promise<UpdateActivityResponse> {
    const { activity_id, add_tags, remove_tags, gear, custom_fields, feel, rpe, ...rest } = input;
    await assertOwnActivity(this.intervals, activity_id);

    // Fields copied straight onto the PUT body. FORM scores are custom fields
    // with PascalCase codes; the rest are native snake_case fields.
    const fieldMap: Record<string, string> = {
      name: 'name',
      description: 'description',
      form_score: 'FormScore',
      form_head_pitch: 'FormHeadPitch',
      form_peak_head_roll: 'FormPeakHeadRoll',
      form_time_to_neutral: 'FormTimeToNeutral',
      form_set_pacing: 'FormSetPacing',
      form_interval_pacing: 'FormIntervalPacing',
      carbs_ingested: 'carbs_ingested',
      commute: 'commute',
      race: 'race',
      trainer: 'trainer',
    };

    const updates: Record<string, unknown> = {};
    const updatedFields: string[] = [];
    for (const [key, apiKey] of Object.entries(fieldMap)) {
      const value = (rest as Record<string, unknown>)[key];
      if (value !== undefined) {
        updates[apiKey] = value;
        updatedFields.push(key);
      }
    }

    if (rpe !== undefined) {
      updates.icu_rpe = rpe;
      updatedFields.push('rpe');
    }
    if (feel !== undefined) {
      updates.feel = FEEL_TO_API[feel];
      updatedFields.push('feel');
    }

    if (add_tags?.length || remove_tags?.length) {
      const current = await this.intervals.getActivityTags(activity_id);
      const removing = new Set((remove_tags ?? []).map((t) => t.toLowerCase()));
      const next = current.filter((t) => !removing.has(t.toLowerCase()));
      for (const tag of add_tags ?? []) {
        if (!next.some((t) => t.toLowerCase() === tag.toLowerCase())) next.push(tag);
      }
      updates.tags = next;
      updatedFields.push('tags');
    }

    if (gear !== undefined) {
      const found = await this.intervals.findGearByName(gear);
      if (found.id === null) {
        throw new ToolInputError(
          `No gear named "${gear}" in Intervals.icu. Available: ${found.available.join(', ') || 'none'}`
        );
      }
      updates.gear = { id: found.id };
      updatedFields.push('gear');
    }

    if (custom_fields && Object.keys(custom_fields).length > 0) {
      const definitions = await this.intervals.getActivityCustomFields();
      const byName = new Map(definitions.map((d) => [d.name.toLowerCase(), d]));
      for (const [name, value] of Object.entries(custom_fields)) {
        const definition = byName.get(name.toLowerCase());
        if (!definition) {
          throw new ToolInputError(
            `No custom activity field named "${name}". Available: ${definitions.map((d) => d.name).join(', ') || 'none'}`
          );
        }
        updates[definition.code] = value;
        updatedFields.push(`custom_fields.${definition.name}`);
      }
    }

    if (updatedFields.length === 0) {
      throw new ToolInputError(
        'No fields provided to update. Specify at least one of: ' +
          [...Object.keys(fieldMap), 'rpe', 'feel', 'add_tags', 'remove_tags', 'gear', 'custom_fields'].join(', ')
      );
    }

    await this.intervals.updateActivity(activity_id, updates);

    return {
      activity_id,
      updated_fields: updatedFields,
      intervals_icu_url: `https://intervals.icu/activities/${activity_id}`,
    };
  }

  /**
   * Add a comment to a completed activity's chat in Intervals.icu.
   */
  async addActivityComment(input: { activity_id: string; comment: string }): Promise<{
    activity_id: string;
    comment_id?: string;
    intervals_icu_url: string;
  }> {
    const comment = input.comment.trim();
    if (!comment) throw new ToolInputError('The comment is empty.');
    await assertOwnActivity(this.intervals, input.activity_id);
    const result = await this.intervals.addActivityComment(input.activity_id, comment);
    return {
      activity_id: input.activity_id,
      ...(result?.id != null ? { comment_id: String(result.id) } : {}),
      intervals_icu_url: `https://intervals.icu/activities/${input.activity_id}`,
    };
  }

  /**
   * Log a manual activity (one with no recorded file) on a past or current
   * day. Tagged as Domestique-created.
   */
  async logActivity(input: {
    sport: LogActivitySport;
    name: string;
    duration_minutes: number;
    date?: string;
    start_time?: string;
    distance?: string;
    rpe?: number;
    feel?: 'strong' | 'good' | 'normal' | 'poor' | 'weak';
    load?: number;
    description?: string;
  }): Promise<{
    activity_id: string;
    start_time: string;
    name: string;
    sport: LogActivitySport;
    duration: string;
    distance?: string;
    intervals_icu_url: string;
  }> {
    if (!(input.duration_minutes > 0)) throw new ToolInputError('duration_minutes must be greater than zero.');
    const timezone = await this.intervals.getAthleteTimezoneStrict();
    const today = getTodayInTimezone(timezone);
    const date = parseDateStringInTimezone(input.date ?? 'today', timezone, 'date');
    if (date > today) {
      throw new ToolInputError(`log_activity records activities that already happened; ${date} is in the future. Use create_workout to plan one.`);
    }
    const time = parseTimeOfDay(input.start_time ?? '12:00');
    const distanceMeters = input.distance ? parseDistanceToMeters(input.distance) : undefined;
    const movingTime = Math.round(input.duration_minutes * 60);

    const created = await this.intervals.createManualActivity({
      start_date_local: `${date}T${time}`,
      type: LOG_ACTIVITY_SPORT_TYPES[input.sport],
      name: input.name,
      moving_time: movingTime,
      ...(distanceMeters !== undefined ? { distance: distanceMeters } : {}),
      ...(input.load !== undefined ? { icu_training_load: Math.round(input.load) } : {}),
      ...(input.rpe !== undefined ? { icu_rpe: input.rpe } : {}),
      ...(input.feel !== undefined ? { feel: FEEL_TO_API[input.feel] } : {}),
      ...(input.description ? { description: input.description } : {}),
      tags: [DOMESTIQUE_TAG],
    });

    return {
      activity_id: created.id,
      start_time: created.start_date_local ?? `${date}T${time}`,
      name: input.name,
      sport: input.sport,
      duration: formatDuration(movingTime),
      ...(distanceMeters !== undefined
        ? { distance: formatDistance(distanceMeters / 1000, input.sport === 'swimming') }
        : {}),
      intervals_icu_url: `https://intervals.icu/activities/${created.id}`,
    };
  }

  /**
   * Set intervals on a completed activity in Intervals.icu.
   *
   * This tool is used to define workout intervals on a completed activity
   * based on data parsed from a TrainerRoad workout screenshot.
   *
   * Intervals.icu will recalculate all metrics (power, HR, cadence, etc.)
   * from the recorded activity data based on the provided time ranges.
   */
  async setWorkoutIntervals(input: SetWorkoutIntervalsInput): Promise<SetWorkoutIntervalsResponse> {
    const { activity_id, intervals, replace_existing_intervals = true } = input;

    if (!intervals.length) {
      throw new ToolInputError('At least one interval is required');
    }

    // Validate that all intervals have required fields
    for (let i = 0; i < intervals.length; i++) {
      const interval = intervals[i];
      if (typeof interval.start_time !== 'number' || interval.start_time < 0) {
        throw new ToolInputError(`Interval ${i + 1}: start_time must be a non-negative number`);
      }
      if (typeof interval.end_time !== 'number' || interval.end_time <= interval.start_time) {
        throw new ToolInputError(`Interval ${i + 1}: end_time must be greater than start_time`);
      }
      if (interval.type !== 'WORK' && interval.type !== 'RECOVERY') {
        throw new ToolInputError(`Interval ${i + 1}: type must be 'WORK' or 'RECOVERY'`);
      }
    }

    await assertOwnActivity(this.intervals, activity_id);
    await this.intervals.updateActivityIntervals(activity_id, intervals, replace_existing_intervals);

    return {
      activity_id,
      intervals_set: intervals.length,
      intervals_icu_url: `https://intervals.icu/activities/${activity_id}`,
    };
  }

  /**
   * Log how the athlete feels, and fill in other wellness values, on a
   * wellness record for today or up to 7 days back. Subjective scales and
   * custom fields are set as given. Comments replace the day's existing ones
   * (an empty string clears them), which are returned. Values a device may
   * supply (sleep, weight, nutrition, blood pressure) are only written when
   * the record has none, and are reported as skipped otherwise.
   */
  async logWellness(input: LogWellnessInput): Promise<LogWellnessResponse> {
    const timezone = await this.intervals.getAthleteTimezoneStrict();
    const today = getTodayInTimezone(timezone);
    const date = parseDateStringInTimezone(input.date ?? 'today', timezone, 'date');
    if (date > today) throw new ToolInputError(`Wellness can't be logged for a future date (${date}).`);
    if (date < addDaysToYMD(today, -WELLNESS_LOG_MAX_DAYS_BACK)) {
      throw new ToolInputError(`Wellness can only be logged for today or the ${WELLNESS_LOG_MAX_DAYS_BACK} days before; ${date} is older.`);
    }

    const updates: Record<string, unknown> = {};
    const updatedFields: string[] = [];
    const skipped: Array<{ field: string; reason: string }> = [];

    for (const [field, scale] of Object.entries(WELLNESS_SCALES)) {
      const value = input[field as keyof typeof WELLNESS_SCALES];
      if (value === undefined) continue;
      updates[scale.apiKey] = (scale.values as readonly string[]).indexOf(value) + 1;
      updatedFields.push(field);
    }
    if (input.heat_adaptation_score !== undefined) {
      updates.CoreHeatAdaptationScore = input.heat_adaptation_score;
      updatedFields.push('heat_adaptation_score');
    }

    const needsRecord =
      input.comments !== undefined ||
      input.sleep_minutes !== undefined ||
      input.weight !== undefined ||
      input.calories_consumed !== undefined ||
      input.carbs !== undefined ||
      input.protein !== undefined ||
      input.fat !== undefined ||
      input.blood_pressure !== undefined;
    const record = needsRecord ? await this.intervals.getWellnessRecord(date) : {};

    // What the day said before, returned so replaced text isn't lost.
    let previousComments: string | undefined;
    if (input.comments !== undefined) {
      const existing = typeof record.comments === 'string' ? record.comments.trim() : '';
      const comments = input.comments.trim();
      updates.comments = comments;
      updatedFields.push('comments');
      if (existing && existing !== comments) previousComments = existing;
    }

    // Values a device may already have recorded: write only into empty fields.
    const fillIfEmpty = (field: string, values: Record<string, number>): void => {
      const taken = Object.keys(values).filter((key) => record[key] != null);
      if (taken.length > 0) {
        skipped.push({ field, reason: 'already recorded for this date (possibly by a device); left unchanged' });
        return;
      }
      Object.assign(updates, values);
      updatedFields.push(field);
    };
    if (input.sleep_minutes !== undefined) fillIfEmpty('sleep_minutes', { sleepSecs: Math.round(input.sleep_minutes * 60) });
    if (input.weight !== undefined) fillIfEmpty('weight', { weight: parseWeightToKg(input.weight) });
    if (input.calories_consumed !== undefined) fillIfEmpty('calories_consumed', { kcalConsumed: Math.round(input.calories_consumed) });
    if (input.carbs !== undefined) fillIfEmpty('carbs', { carbohydrates: Math.round(input.carbs) });
    if (input.protein !== undefined) fillIfEmpty('protein', { protein: Math.round(input.protein) });
    if (input.fat !== undefined) fillIfEmpty('fat', { fatTotal: Math.round(input.fat) });
    if (input.blood_pressure !== undefined) fillIfEmpty('blood_pressure', parseBloodPressure(input.blood_pressure));

    if (input.custom_fields && Object.keys(input.custom_fields).length > 0) {
      const definitions = await this.intervals.getWellnessCustomFields();
      const byName = new Map(definitions.map((d) => [d.name.toLowerCase(), d]));
      for (const [name, value] of Object.entries(input.custom_fields)) {
        const definition = byName.get(name.toLowerCase());
        if (!definition) {
          throw new ToolInputError(
            `No custom wellness field named "${name}". Available: ${definitions.map((d) => d.name).join(', ') || 'none'}`
          );
        }
        updates[definition.code] = value;
        updatedFields.push(`custom_fields.${definition.name}`);
      }
    }

    if (Object.keys(updates).length === 0) {
      if (skipped.length > 0) return { date, updated_fields: [], skipped_fields: skipped };
      throw new ToolInputError('Nothing to log. Give at least one wellness value.');
    }

    await this.intervals.updateWellness(date, updates);

    return {
      date,
      updated_fields: updatedFields,
      ...(input.heat_adaptation_score !== undefined ? { heat_adaptation_score: formatPercent(input.heat_adaptation_score) } : {}),
      ...(previousComments !== undefined ? { previous_comments: previousComments } : {}),
      ...(skipped.length > 0 ? { skipped_fields: skipped } : {}),
    };
  }
}
