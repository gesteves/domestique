import { logWarn } from '../utils/logger.js';
import { IntervalsClient } from '../clients/intervals.js';
import { TrainerRoadClient } from '../clients/trainerroad.js';
import { addDaysToYMD, parseDateStringInTimezone, buildPeriod, type Period } from '../utils/tz.js';
import { formatPercent } from '../utils/format-units.js';
import { DOMESTIQUE_TAG, fetchAndMergePlannedWorkouts, sportToActivityType } from '../utils/workout-utils.js';
import { mergeAnnotations } from '../utils/annotation-utils.js';
import { mergeRaces } from '../utils/race-utils.js';
import { generateWorkoutDoc } from '../utils/workout-generator.js';
import type {
  PlannedWorkout,
  Annotation,
  Race,
  TrainingPhase,
  CreateWorkoutInput,
  CreateWorkoutResponse,
  UpdateWorkoutInput,
  UpdateWorkoutResponse,
  CreateAnnotationInput,
  CreateAnnotationResponse,
  UpdateAnnotationInput,
  UpdateAnnotationResponse,
  CreatableAnnotationCategory,
  AnnotationCategory,
  SyncTRRunsResult,
  SetWorkoutIntervalsInput,
  SetWorkoutIntervalsResponse,
  UpdateActivityInput,
  UpdateActivityResponse,
  UpdateHeatAdaptationScoreInput,
  UpdateHeatAdaptationScoreResponse,
  WeeklyTarget,
  PlanDayWeather,
} from '../types/index.js';
import type { GetUpcomingActivitiesInput } from './types.js';

/**
 * Response type for upcoming activities — planned workouts, races, and annotations.
 */
export interface UpcomingActivitiesResponse {
  period: Period;
  workouts: PlannedWorkout[];
  races: Race[];
  annotations: Annotation[];
  training_phase: TrainingPhase | null;
  weekly_targets?: WeeklyTarget[];
  weather?: PlanDayWeather[];
}

const ANNOTATION_INPUT_TO_API = {
  sick: 'SICK',
  injured: 'INJURED',
  holiday: 'HOLIDAY',
  note: 'NOTE',
  season_start: 'SEASON_START',
} as const satisfies Record<CreatableAnnotationCategory, 'SICK' | 'INJURED' | 'HOLIDAY' | 'NOTE' | 'SEASON_START'>;

const ANNOTATION_API_TO_DISPLAY = {
  SICK: 'Sick',
  INJURED: 'Injured',
  HOLIDAY: 'Holiday',
  NOTE: 'Note',
  SEASON_START: 'SeasonStart',
} as const satisfies Record<'SICK' | 'INJURED' | 'HOLIDAY' | 'NOTE' | 'SEASON_START', AnnotationCategory>;

type ExistingEvent = { tags?: string[]; category?: string };

/**
 * Guard for the workout tools: the event must be Domestique-tagged AND a
 * WORKOUT. The tag alone isn't enough — Domestique also tags the annotations
 * it creates, so without the category check `delete_workout` could delete a
 * sick/holiday annotation (and vice versa for the annotation tools).
 */
function assertDomestiqueWorkout(event: ExistingEvent, verb: 'update' | 'delete'): void {
  if (!event.tags?.includes(DOMESTIQUE_TAG)) {
    throw new Error(
      `Cannot ${verb} this workout: it was not created by Domestique. ` +
      `Only workouts tagged with "${DOMESTIQUE_TAG}" can be ${verb}d via this tool.`
    );
  }
  if (event.category !== 'WORKOUT') {
    throw new Error(
      `Cannot ${verb} this event with the workout tool: it is a ${event.category ?? 'non-workout'} event, not a planned workout. ` +
      `Use the ${verb}_annotation tool for calendar annotations.`
    );
  }
}

/** Guard for the annotation tools: Domestique-tagged AND an annotation category. */
function assertDomestiqueAnnotation(event: ExistingEvent, verb: 'update' | 'delete'): void {
  if (!event.tags?.includes(DOMESTIQUE_TAG)) {
    throw new Error(
      `Cannot ${verb} this annotation: it was not created by Domestique. ` +
      `Only annotations tagged with "${DOMESTIQUE_TAG}" can be ${verb}d via this tool.`
    );
  }
  if (!event.category || !(event.category in ANNOTATION_API_TO_DISPLAY)) {
    throw new Error(
      `Cannot ${verb} this event with the annotation tool: it is a ${event.category ?? 'uncategorized'} event, not a calendar annotation. ` +
      `Use the ${verb}_workout tool for planned workouts.`
    );
  }
}

function defaultAnnotationName(category: CreatableAnnotationCategory): string {
  switch (category) {
    case 'sick': return 'Sick';
    case 'injured': return 'Injured';
    case 'holiday': return 'Holiday';
    case 'note': return 'Note';
    case 'season_start': return 'Season start';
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

    // Fetch, merge, and deduplicate from both sources; fetch overlapping annotations and races in parallel
    const [
      mergedWorkouts,
      intervalsAnnotations,
      trainerroadAnnotations,
      trainerroadPhaseStarts,
      trainingPhase,
      intervalsRaces,
      trainerroadRaces,
      weeklyTargets,
    ] = await Promise.all([
      fetchAndMergePlannedWorkouts(
        this.intervals,
        this.trainerroad,
        startDateStr,
        endDateStr,
        timezone
      ),
      this.intervals.getAnnotations(startDateStr, endDateStr).catch((e) => {
        logWarn('PlanningTools', 'Error fetching Intervals.icu annotations for upcoming activities', e);
        return [] as Annotation[];
      }),
      this.trainerroad
        ? this.trainerroad.getAnnotations(startDateStr, endDateStr, timezone).catch((e) => {
            logWarn('PlanningTools', 'Error fetching TrainerRoad annotations for upcoming activities', e);
            return [] as Annotation[];
          })
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getTrainingPhaseStarts(startDateStr, endDateStr).catch((e) => {
            logWarn('PlanningTools', 'Error fetching TrainerRoad phase starts for upcoming activities', e);
            return [] as Annotation[];
          })
        : Promise.resolve([] as Annotation[]),
      this.trainerroad
        ? this.trainerroad.getCurrentTrainingPhase(startDateStr).catch((e) => {
            logWarn('PlanningTools', 'Error fetching current training phase for upcoming activities', e);
            return null as TrainingPhase | null;
          })
        : Promise.resolve(null as TrainingPhase | null),
      this.intervals.getRaces(startDateStr, endDateStr).catch((e) => {
        logWarn('PlanningTools', 'Error fetching Intervals.icu races for upcoming activities', e);
        return [] as Race[];
      }),
      this.trainerroad
        ? this.trainerroad.getUpcomingRaces(timezone).catch((e) => {
            logWarn('PlanningTools', 'Error fetching upcoming races for upcoming activities', e);
            return [] as Race[];
          })
        : Promise.resolve([] as Race[]),
      Promise.resolve()
        .then(() => this.intervals.getWeeklyTargets(startDateStr, endDateStr))
        .catch((e) => {
          logWarn('PlanningTools', 'Error fetching Intervals.icu weekly targets for upcoming activities', e);
          return [] as WeeklyTarget[];
        }),
    ]);

    const annotations = mergeAnnotations(intervalsAnnotations, [
      ...trainerroadAnnotations,
      ...trainerroadPhaseStarts,
    ]);

    let workouts = mergedWorkouts;

    // Filter by sport if specified
    if (sport) {
      const activityType = sportToActivityType(sport);
      workouts = workouts.filter((w) => w.sport === activityType);
    }

    const sortedWorkouts = workouts.sort(
      (a, b) => new Date(a.scheduled_for).getTime() - new Date(b.scheduled_for).getTime()
    );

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
      throw new Error('`structure` is required: a plain-language description of the workout.');
    }
    const workoutDoc = input.sport === 'swimming'
      ? structure
      : await generateWorkoutDoc({ sport: input.sport, structure });
    return this.createWorkoutInternal({
      scheduled_for: input.scheduled_for,
      name: input.name,
      description: input.description,
      workout_doc: workoutDoc,
      type: typeMap[input.sport],
      external_id: input.sport === 'running' ? input.trainerroad_uid : undefined,
    });
  }

  private async createWorkoutInternal(params: {
    scheduled_for: string;
    name: string;
    description?: string;
    workout_doc: string;
    type: 'Run' | 'Ride' | 'Swim';
    external_id?: string;
  }): Promise<CreateWorkoutResponse> {
    const timezone = await this.intervals.getAthleteTimezone();

    let scheduledDate: string;

    // Check if input already has a time component (ISO datetime format)
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(params.scheduled_for)) {
      // Preserve the full datetime
      scheduledDate = params.scheduled_for;
    } else {
      // Parse the date string and add midnight
      const dateOnly = parseDateStringInTimezone(
        params.scheduled_for,
        timezone,
        'scheduled_for'
      );
      scheduledDate = `${dateOnly}T00:00:00`;
    }

    // Create the event via API
    const response = await this.intervals.createEvent({
      name: params.name,
      description: (params.description ? `${params.description}\n\n` : '') + params.workout_doc,
      type: params.type,
      category: 'WORKOUT',
      start_date_local: scheduledDate,
      tags: [DOMESTIQUE_TAG],
      external_id: params.external_id,
    });

    return {
      id: response.id,
      uid: response.uid,
      name: response.name,
      scheduled_for: response.start_date_local,
      intervals_icu_url: `https://intervals.icu/calendar/${scheduledDate.split('T')[0]}`,
      workout_doc: params.workout_doc,
    };
  }

  /**
   * Delete a Domestique-created workout from Intervals.icu.
   * Only deletes workouts tagged with 'domestique'.
   */
  async deleteWorkout(eventId: string): Promise<{ deleted: boolean; message: string }> {
    // First, verify the workout exists and has the domestique tag
    const event = await this.intervals.getEvent(eventId);
    assertDomestiqueWorkout(event, 'delete');

    await this.intervals.deleteEvent(eventId);

    return {
      deleted: true,
      message: `Successfully deleted workout "${event.name}"`,
    };
  }

  /**
   * Update a Domestique-created workout in Intervals.icu.
   * Only updates workouts tagged with 'domestique'.
   */
  async updateWorkout(input: UpdateWorkoutInput): Promise<UpdateWorkoutResponse> {
    const { event_id, name, description, structure, scheduled_for, type } = input;

    // First, verify the workout exists and has the domestique tag
    const existingEvent = await this.intervals.getEvent(event_id);
    assertDomestiqueWorkout(existingEvent, 'update');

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
    // which we use as a reliable boundary. For swimming, `workout_doc` is
    // not parsed (it was stored verbatim), so `workout_doc.description` is
    // empty and there's no reliable boundary between the prose and the swim
    // structure. Replacing only one half would then either duplicate the old
    // description or drop it, so require both in that case.
    const existingCombined = existingEvent.description ?? '';
    const existingProse = existingEvent.workout_doc?.description ?? '';
    const existingIsSwim = sportFromIntervalsType(existingEvent.type ?? '') === 'swimming';
    if (
      existingIsSwim &&
      !existingProse &&
      existingCombined &&
      (description === undefined) !== (structure === undefined)
    ) {
      throw new Error(
        'For swim workouts, pass both `description` and `structure` when changing either one: ' +
        'the stored swim text has no reliable boundary between the two, so one cannot be replaced without the other.'
      );
    }
    const prefix = existingProse ? `${existingProse}\n\n` : '';
    const existingWorkoutDoc = existingCombined.startsWith(prefix)
      ? existingCombined.slice(prefix.length)
      : existingCombined;

    let newWorkoutDoc = existingWorkoutDoc;

    if (structure !== undefined) {
      const trimmedStructure = structure.trim();
      if (!trimmedStructure) {
        throw new Error(
          '`structure` is empty: provide a plain-language description of the workout, or omit the field to leave it unchanged.'
        );
      }
      // Resolve the sport — prefer the new `type` when it's being updated,
      // otherwise fall back to the existing event's type. Needed to pick the
      // right system prompt for Claude (and to skip the call for swimming).
      const sportType = type ?? existingEvent.type ?? '';
      const sport = sportFromIntervalsType(sportType);
      if (!sport) {
        throw new Error(
          `Cannot determine sport from event type "${sportType}". ` +
          `Pass \`type\` ("Run", "Ride", or "Swim") alongside \`structure\`.`
        );
      }
      newWorkoutDoc = sport === 'swimming'
        ? trimmedStructure
        : await generateWorkoutDoc({ sport, structure: trimmedStructure });
      updatedFields.push('structure');
    }

    if (description !== undefined || structure !== undefined) {
      const newProse = description ?? existingProse;
      updatePayload.description = newProse && newWorkoutDoc
        ? `${newProse}\n\n${newWorkoutDoc}`
        : newProse || newWorkoutDoc;
      if (description !== undefined) updatedFields.push('description');
    }

    if (scheduled_for !== undefined) {
      const timezone = await this.intervals.getAthleteTimezone();

      // Check if input already has a time component
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(scheduled_for)) {
        updatePayload.start_date_local = scheduled_for;
      } else {
        const dateOnly = parseDateStringInTimezone(scheduled_for, timezone, 'scheduled_for');
        updatePayload.start_date_local = `${dateOnly}T00:00:00`;
      }
      updatedFields.push('scheduled_for');
    }

    if (type !== undefined) {
      updatePayload.type = type;
      updatedFields.push('type');
    }

    // Check if there's anything to update (besides tags)
    if (updatedFields.length === 0) {
      throw new Error(
        'No fields provided to update. Specify at least one of: name, description, structure, scheduled_for, type'
      );
    }

    // Always preserve the existing tags (including domestique)
    updatePayload.tags = existingEvent.tags;

    const response = await this.intervals.updateEvent(event_id, updatePayload);

    // Determine the scheduled date for the URL
    const scheduledDate = (updatePayload.start_date_local as string) ?? existingEvent.start_date_local;

    return {
      id: response.id,
      uid: response.uid,
      name: response.name,
      scheduled_for: response.start_date_local,
      intervals_icu_url: `https://intervals.icu/calendar/${scheduledDate.split('T')[0]}`,
      updated_fields: updatedFields,
      workout_doc: newWorkoutDoc,
    };
  }

  /**
   * Create a calendar annotation in Intervals.icu (Sick / Injured / Holiday /
   * Note / SeasonStart). Tagged with 'domestique' so update/delete tools can
   * later identify it as Domestique-created.
   */
  async createAnnotation(input: CreateAnnotationInput): Promise<CreateAnnotationResponse> {
    const timezone = await this.intervals.getAthleteTimezone();
    const startDate = parseDateStringInTimezone(input.start_date, timezone, 'start_date');
    const endDate = input.end_date
      ? parseDateStringInTimezone(input.end_date, timezone, 'end_date')
      : undefined;

    if (endDate && endDate < startDate) {
      throw new Error('end_date must be on or after start_date');
    }

    const apiCategory = ANNOTATION_INPUT_TO_API[input.category];
    const sendEnd = endDate && endDate !== startDate ? endDate : undefined;

    const response = await this.intervals.createEvent({
      name: input.name ?? defaultAnnotationName(input.category),
      description: input.description,
      category: apiCategory,
      start_date_local: `${startDate}T00:00:00`,
      end_date_local: sendEnd ? `${sendEnd}T00:00:00` : undefined,
      tags: [DOMESTIQUE_TAG],
    });

    return {
      id: response.id,
      uid: response.uid,
      category: ANNOTATION_API_TO_DISPLAY[apiCategory],
      name: response.name,
      start_date: startDate,
      end_date: sendEnd,
      intervals_icu_url: `https://intervals.icu/calendar/${startDate}`,
    };
  }

  /**
   * Update a Domestique-created annotation. Only operates on events tagged
   * 'domestique'.
   */
  async updateAnnotation(input: UpdateAnnotationInput): Promise<UpdateAnnotationResponse> {
    const { event_id, category, start_date, end_date, name, description } = input;

    const existingEvent = await this.intervals.getEvent(event_id);
    assertDomestiqueAnnotation(existingEvent, 'update');

    const updatePayload: Record<string, unknown> = {};
    const updatedFields: string[] = [];

    let resolvedStart: string | undefined;
    let resolvedEnd: string | undefined;

    if (category !== undefined) {
      updatePayload.category = ANNOTATION_INPUT_TO_API[category];
      updatedFields.push('category');
    }

    if (start_date !== undefined) {
      const timezone = await this.intervals.getAthleteTimezone();
      resolvedStart = parseDateStringInTimezone(start_date, timezone, 'start_date');
      updatePayload.start_date_local = `${resolvedStart}T00:00:00`;
      updatedFields.push('start_date');
    }

    if (end_date !== undefined) {
      if (end_date === '') {
        updatePayload.end_date_local = null;
      } else {
        const timezone = await this.intervals.getAthleteTimezone();
        resolvedEnd = parseDateStringInTimezone(end_date, timezone, 'end_date');
        updatePayload.end_date_local = `${resolvedEnd}T00:00:00`;
      }
      updatedFields.push('end_date');
    }

    // Validate the resulting range, not just the fields passed in this call:
    // moving only end_date before the existing start (or only start_date past
    // the existing end) would otherwise write an inverted range.
    const effectiveStart = resolvedStart ?? existingEvent.start_date_local?.slice(0, 10);
    const effectiveEnd = end_date === ''
      ? undefined
      : resolvedEnd ?? existingEvent.end_date_local?.slice(0, 10);
    if (effectiveStart && effectiveEnd && effectiveEnd < effectiveStart) {
      throw new Error(
        `end_date (${effectiveEnd}) must be on or after start_date (${effectiveStart})`
      );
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
      throw new Error(
        'No fields provided to update. Specify at least one of: category, start_date, end_date, name, description'
      );
    }

    updatePayload.tags = existingEvent.tags;

    const response = await this.intervals.updateEvent(event_id, updatePayload);

    const finalApiCategory = (updatePayload.category as keyof typeof ANNOTATION_API_TO_DISPLAY | undefined)
      ?? (existingEvent.category as keyof typeof ANNOTATION_API_TO_DISPLAY);
    const finalStart = updatePayload.start_date_local
      ? (updatePayload.start_date_local as string).slice(0, 10)
      : existingEvent.start_date_local.slice(0, 10);
    const rawEnd = updatePayload.end_date_local !== undefined
      ? (updatePayload.end_date_local as string | null)
      : existingEvent.end_date_local;
    const finalEnd = rawEnd ? rawEnd.slice(0, 10) : undefined;

    return {
      id: response.id,
      uid: response.uid,
      category: ANNOTATION_API_TO_DISPLAY[finalApiCategory] ?? 'Note',
      name: response.name,
      start_date: finalStart,
      end_date: finalEnd && finalEnd !== finalStart ? finalEnd : undefined,
      intervals_icu_url: `https://intervals.icu/calendar/${finalStart}`,
      updated_fields: updatedFields,
    };
  }

  /**
   * Delete a Domestique-created annotation. Only operates on events tagged
   * 'domestique'.
   */
  async deleteAnnotation(eventId: string): Promise<{ deleted: boolean; message: string }> {
    const event = await this.intervals.getEvent(eventId);
    assertDomestiqueAnnotation(event, 'delete');

    await this.intervals.deleteEvent(eventId);

    return {
      deleted: true,
      message: `Successfully deleted annotation "${event.name ?? eventId}"`,
    };
  }

  /**
   * Sync TrainerRoad running workouts to Intervals.icu.
   * Identifies TR runs that need syncing, updating, and orphaned Domestique workouts.
   */
  async syncTRRuns(params: {
    oldest?: string;
    newest?: string;
  }): Promise<SyncTRRunsResult> {
    const result: SyncTRRunsResult = {
      tr_runs_found: 0,
      orphans_deleted: 0,
      runs_to_sync: [],
      runs_to_update: [],
      deleted: [],
      updated: [],
      errors: [],
    };

    if (!this.trainerroad) {
      result.errors.push('TrainerRoad is not configured');
      return result;
    }

    const timezone = await this.intervals.getAthleteTimezone();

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

    // 1. Get TR running workouts
    const trWorkouts = await this.trainerroad.getPlannedWorkouts(startDate, endDate, timezone);
    const trRuns = trWorkouts.filter((w) => w.sport === 'Running');
    result.tr_runs_found = trRuns.length;

    // 2. Get existing Domestique-created workouts in Intervals.icu
    const domestiqueWorkouts = await this.intervals.getEventsByTag(
      DOMESTIQUE_TAG,
      startDate,
      endDate
    );

    // 3. Build lookup map: external_id -> ICU workout
    const icuByExternalId = new Map(
      domestiqueWorkouts
        .filter((d) => d.external_id)
        .map((d) => [d.external_id!, d])
    );

    // 4. Categorize TR runs: new (need syncing) or changed (need updating)
    for (const trRun of trRuns) {
      const existingIcu = icuByExternalId.get(trRun.id);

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

    // 5. Find orphaned Domestique workouts (external_id no longer in TR)
    const trIds = new Set(trRuns.map((tr) => tr.id));
    const orphans = domestiqueWorkouts.filter(
      (d) => d.external_id && !trIds.has(d.external_id)
    );

    // 6. Delete orphans
    for (const orphan of orphans) {
      try {
        await this.intervals.deleteEvent(orphan.id);
        result.orphans_deleted++;
        result.deleted.push({
          name: orphan.name,
          reason: 'TrainerRoad workout no longer exists',
        });
      } catch (error) {
        result.errors.push(`Failed to delete orphan "${orphan.name}": ${error}`);
      }
    }

    return result;
  }

  /**
   * Detect what has changed between a TR workout and its synced ICU workout.
   * Returns array of changed field names.
   */
  private detectWorkoutChanges(
    trRun: PlannedWorkout,
    icuWorkout: { name: string; start_date_local: string; description?: string }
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

    // Description change - check if TR description is still contained in ICU description
    // (ICU description may have workout_doc appended)
    if (trRun.description && icuWorkout.description) {
      const trDesc = trRun.description.trim();
      const icuDesc = icuWorkout.description.trim();
      // TR description should be contained in ICU description
      if (!icuDesc.includes(trDesc)) {
        changes.push('description');
      }
    } else if (trRun.description && !icuWorkout.description) {
      // TR has description, ICU doesn't
      changes.push('description');
    }

    return changes;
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
    const { activity_id, ...rest } = input;

    const fieldMap: Record<keyof Omit<UpdateActivityInput, 'activity_id'>, string> = {
      name: 'name',
      description: 'description',
      form_score: 'FormScore',
      form_head_pitch: 'FormHeadPitch',
      form_peak_head_roll: 'FormPeakHeadRoll',
      form_time_to_neutral: 'FormTimeToNeutral',
      form_set_pacing: 'FormSetPacing',
      form_interval_pacing: 'FormIntervalPacing',
    };

    const updates: Record<string, unknown> = {};
    const updatedFields: string[] = [];

    for (const [key, apiKey] of Object.entries(fieldMap) as Array<[
      keyof typeof fieldMap,
      string,
    ]>) {
      const value = rest[key];
      if (value !== undefined) {
        updates[apiKey] = value;
        updatedFields.push(key);
      }
    }

    if (updatedFields.length === 0) {
      throw new Error(
        'No fields provided to update. Specify at least one of: ' +
          (Object.keys(fieldMap) as Array<keyof typeof fieldMap>).join(', '),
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
      throw new Error('At least one interval is required');
    }

    // Validate that all intervals have required fields
    for (let i = 0; i < intervals.length; i++) {
      const interval = intervals[i];
      if (typeof interval.start_time !== 'number' || interval.start_time < 0) {
        throw new Error(`Interval ${i + 1}: start_time must be a non-negative number`);
      }
      if (typeof interval.end_time !== 'number' || interval.end_time <= interval.start_time) {
        throw new Error(`Interval ${i + 1}: end_time must be greater than start_time`);
      }
      if (interval.type !== 'WORK' && interval.type !== 'RECOVERY') {
        throw new Error(`Interval ${i + 1}: type must be 'WORK' or 'RECOVERY'`);
      }
    }

    await this.intervals.updateActivityIntervals(activity_id, intervals, replace_existing_intervals);

    return {
      activity_id,
      intervals_set: intervals.length,
      intervals_icu_url: `https://intervals.icu/activities/${activity_id}`,
    };
  }

  /**
   * Set the CORE heat adaptation score on a wellness record for a specific
   * date (defaulting to today in the athlete's timezone). Only that field is
   * touched; all other wellness fields on the date are left intact.
   */
  async updateHeatAdaptationScore(
    input: UpdateHeatAdaptationScoreInput,
  ): Promise<UpdateHeatAdaptationScoreResponse> {
    const { score, date } = input;

    const timezone = await this.intervals.getAthleteTimezone();
    const resolvedDate = parseDateStringInTimezone(date ?? 'today', timezone, 'date');

    await this.intervals.updateWellness(resolvedDate, { CoreHeatAdaptationScore: score });

    return {
      date: resolvedDate,
      heat_adaptation_score: formatPercent(score),
    };
  }
}
