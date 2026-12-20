import { ToolInputError } from '../errors/index.js';
import { addDaysToYMD } from './tz.js';
import { formatDistance, formatDuration } from './format-units.js';
import { parseDistanceToMeters } from './activity-input.js';

/** Kinds of calendar entry the calendar-event tools create and edit. */
export const CALENDAR_EVENT_KINDS = ['sick', 'injured', 'holiday', 'note', 'season_start', 'weekly_target', 'race'] as const;
export type CalendarEventKind = (typeof CALENDAR_EVENT_KINDS)[number];

/** Sports a race or weekly target can be for, mapped to Intervals.icu types. */
export const CALENDAR_EVENT_SPORT_TYPES = {
  cycling: 'Ride',
  running: 'Run',
  swimming: 'Swim',
  rowing: 'Rowing',
  walking: 'Walk',
  hiking: 'Hike',
  strength: 'WeightTraining',
  other: 'Workout',
} as const;
export type CalendarEventSport = keyof typeof CALENDAR_EVENT_SPORT_TYPES;

export type RacePriority = 'A' | 'B' | 'C';
export type Availability = 'normal' | 'limited' | 'unavailable';

/** Intervals.icu's named colors. */
export const CALENDAR_COLORS = [
  'blue', 'green', 'yellow', 'orange', 'red', 'purple', 'magenta', 'brown', 'gray', 'swamp', 'sky',
] as const;

/** A color name above, or a hex color such as "#2196f3". */
export const CALENDAR_COLOR_PATTERN = new RegExp(`^(${CALENDAR_COLORS.join('|')}|#[0-9A-Fa-f]{6})$`);

/** Intervals.icu's own name for magenta. It's a typo that its developer keeps for compatibility. */
const API_MAGENTA = 'margenta';

/** Intervals.icu event categories these tools may create and edit, with the label shown for each. */
export const CALENDAR_API_TO_DISPLAY = {
  SICK: 'Sick',
  INJURED: 'Injured',
  HOLIDAY: 'Holiday',
  NOTE: 'Note',
  SEASON_START: 'SeasonStart',
  TARGET: 'WeeklyTarget',
  RACE_A: 'Race',
  RACE_B: 'Race',
  RACE_C: 'Race',
} as const;
export type CalendarApiCategory = keyof typeof CALENDAR_API_TO_DISPLAY;
export type CalendarDisplayCategory = (typeof CALENDAR_API_TO_DISPLAY)[CalendarApiCategory];

const SIMPLE_KIND_TO_API = {
  sick: 'SICK',
  injured: 'INJURED',
  holiday: 'HOLIDAY',
  note: 'NOTE',
  season_start: 'SEASON_START',
  weekly_target: 'TARGET',
} as const;

/** The kind of an existing event's API category, or null when it isn't one of ours. */
export function kindForApiCategory(category: string | undefined): CalendarEventKind | null {
  if (!category) return null;
  if (category.startsWith('RACE_')) return 'race';
  const entry = Object.entries(SIMPLE_KIND_TO_API).find(([, api]) => api === category);
  return entry ? (entry[0] as CalendarEventKind) : null;
}

/** The API category for a kind; races take their category from the priority. */
export function apiCategoryForKind(kind: CalendarEventKind, priority?: RacePriority): CalendarApiCategory {
  if (kind === 'race') {
    if (!priority) throw new ToolInputError('A race needs a priority (A, B or C).');
    return `RACE_${priority}`;
  }
  return SIMPLE_KIND_TO_API[kind];
}

/** Default title for a kind. */
export function defaultEventName(kind: CalendarEventKind): string {
  switch (kind) {
    case 'sick': return 'Sick';
    case 'injured': return 'Injured';
    case 'holiday': return 'Holiday';
    case 'note': return 'Note';
    case 'season_start': return 'Season start';
    case 'weekly_target': return 'Weekly target';
    case 'race': return 'Race';
  }
}

/** Monday of the week containing `date`. */
export function mondayOf(date: string): string {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return addDaysToYMD(date, -((dow + 6) % 7));
}

/** Kind-specific options shared by create and update. */
export interface CalendarEventOptions {
  availability?: Availability;
  max_training_minutes?: number;
  for_week?: boolean;
  color?: string;
  sport?: CalendarEventSport;
  load_target?: number;
  time_target_minutes?: number;
  distance_target?: string;
  priority?: RacePriority;
  distance?: string;
  duration_minutes?: number;
  load?: number;
  carbs_per_hour?: number;
}

const OPTION_KINDS: Record<keyof CalendarEventOptions, readonly CalendarEventKind[]> = {
  availability: ['sick', 'injured', 'holiday'],
  max_training_minutes: ['sick', 'injured', 'holiday'],
  for_week: ['note'],
  color: ['note'],
  sport: ['weekly_target', 'race'],
  load_target: ['weekly_target'],
  time_target_minutes: ['weekly_target'],
  distance_target: ['weekly_target'],
  priority: ['race'],
  distance: ['race'],
  duration_minutes: ['race'],
  load: ['race'],
  carbs_per_hour: ['race'],
};

/**
 * Turns kind-specific options into Intervals.icu event fields, refusing
 * options that don't apply to the kind. Returns the payload fields and the
 * option names used.
 */
export function kindFieldsPayload(
  kind: CalendarEventKind,
  options: CalendarEventOptions
): { payload: Record<string, unknown>; fields: string[] } {
  const payload: Record<string, unknown> = {};
  const fields: string[] = [];
  for (const [option, value] of Object.entries(options) as Array<[keyof CalendarEventOptions, unknown]>) {
    if (value === undefined) continue;
    if (!OPTION_KINDS[option].includes(kind)) {
      throw new ToolInputError(`${option} only applies to ${OPTION_KINDS[option].join(', ')} entries, not ${kind}.`);
    }
    fields.push(option);
  }

  if (options.availability !== undefined) payload.training_availability = options.availability.toUpperCase();
  if (options.max_training_minutes !== undefined) payload.max_training_time = Math.round(options.max_training_minutes * 60);
  if (options.for_week !== undefined) payload.for_week = options.for_week;
  if (options.color !== undefined) payload.color = options.color === 'magenta' ? API_MAGENTA : options.color.toLowerCase();
  if (options.sport !== undefined) payload.type = CALENDAR_EVENT_SPORT_TYPES[options.sport];
  if (options.load_target !== undefined) payload.load_target = Math.round(options.load_target);
  if (options.time_target_minutes !== undefined) payload.time_target = Math.round(options.time_target_minutes * 60);
  if (options.distance_target !== undefined) payload.distance_target = parseDistanceToMeters(options.distance_target);
  if (options.distance !== undefined) payload.distance = parseDistanceToMeters(options.distance);
  if (options.duration_minutes !== undefined) payload.moving_time = Math.round(options.duration_minutes * 60);
  if (options.load !== undefined) payload.icu_training_load = Math.round(options.load);
  if (options.carbs_per_hour !== undefined) payload.carbs_per_hour = Math.round(options.carbs_per_hour);
  return { payload, fields };
}

/** Formatted kind-specific details of an event, for tool responses. */
export function eventDetails(event: Record<string, unknown>): Record<string, string | number | boolean> {
  const details: Record<string, string | number | boolean> = {};
  const num = (key: string): number | undefined => (typeof event[key] === 'number' ? (event[key] as number) : undefined);
  const sport = Object.entries(CALENDAR_EVENT_SPORT_TYPES).find(([, type]) => type === event.type)?.[0];
  const isSwim = event.type === 'Swim';
  if (typeof event.training_availability === 'string') details.availability = event.training_availability.toLowerCase();
  if (num('max_training_time')) details.max_training_time = formatDuration(num('max_training_time')!);
  if (typeof event.for_week === 'boolean' && event.for_week) details.for_week = true;
  if (event.category === 'NOTE' && typeof event.color === 'string') {
    details.color = event.color === API_MAGENTA ? 'magenta' : event.color;
  }
  if (sport && (String(event.category).startsWith('RACE_') || event.category === 'TARGET')) details.sport = sport;
  if (typeof event.category === 'string' && event.category.startsWith('RACE_')) details.priority = event.category.slice(5);
  if (num('load_target')) details.load_target = num('load_target')!;
  if (num('time_target')) details.time_target = formatDuration(num('time_target')!);
  if (num('distance_target')) details.distance_target = formatDistance(num('distance_target')! / 1000, isSwim);
  if (event.category !== 'TARGET' && num('distance')) details.distance = formatDistance(num('distance')! / 1000, isSwim);
  if (num('moving_time')) details.duration = formatDuration(num('moving_time')!);
  if (num('icu_training_load')) details.load = num('icu_training_load')!;
  if (num('carbs_per_hour')) details.carbs_per_hour = num('carbs_per_hour')!;
  return details;
}
