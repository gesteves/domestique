import { normalizeAthleteId } from './athlete-id.js';

/** Kinds of note the coach keeps on the calendar. */
export const COACH_NOTE_TYPES = ['week', 'block', 'plan_change', 'review'] as const;
export type CoachNoteType = (typeof COACH_NOTE_TYPES)[number];

const PREFIX = 'domestique-coach';

/**
 * The `external_id` of a coach's note: hidden in the web app, it holds the
 * note's type and makes a rerun find the same note. (Intervals.icu ignores a
 * custom `uid`; see docs/intervals-icu-coach-account.md.)
 */
export function coachNoteId(athleteId: string, type: CoachNoteType, date: string, key?: string): string {
  return [PREFIX, normalizeAthleteId(athleteId), type, date, ...(key ? [key] : [])].join(':');
}

/** The type in a coach note's `external_id`; undefined for any other event. */
export function coachNoteType(externalId: string | null | undefined, athleteId: string): CoachNoteType | undefined {
  const [prefix, athlete, type] = externalId?.split(':') ?? [];
  if (prefix !== PREFIX || athlete !== normalizeAthleteId(athleteId)) return undefined;
  return COACH_NOTE_TYPES.find((t) => t === type);
}

/** Whether an event is a note one of the coach tools created. */
export function isCoachNoteId(externalId: string | null | undefined): boolean {
  return externalId?.startsWith(`${PREFIX}:`) ?? false;
}
