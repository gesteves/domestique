import { sortSports } from '../users/activity-types.js';
import { parseRoutineUrl, ROUTINE_TRIGGERS, type RoutineInput, type RoutineTrigger } from '../users/routine-fields.js';
import { parseClockTime } from '../users/quiet-hours.js';

/** The longest task name the form takes. */
export const MAX_NAME_LENGTH = 60;

/** Far past any real trigger URL or token: anything longer is a paste gone wrong. */
const MAX_URL_LENGTH = 500;
const MAX_TOKEN_LENGTH = 1000;

/**
 * What the token field shows on a task that has a token saved: it looks
 * filled, as it is, and the saved token never goes to the browser. Sent back
 * unchanged, it keeps the saved token, just as a blank field does.
 */
export const SAVED_TOKEN_MASK = '\u2022'.repeat(12);

/** What to fix in the task form, in words, and the field to fix it in. */
export interface RoutineFormProblem {
  error: string;
  field: string;
}

/** A task's fields other than its trigger URL and token, before they're checked. */
export interface RoutineFields {
  name: string;
  trigger: string;
  sports: readonly string[];
  waitForWhoop: boolean;
  /** Quiet hours as typed, or null for none. */
  quietHours: { start: string; end: string } | null;
}

/**
 * A task's name, trigger and sports, checked: the rules the form and the MCP
 * tools share. Sports that aren't Intervals.icu types are dropped.
 * @returns the fields to save, or what to fix.
 */
export function validateRoutineFields(fields: RoutineFields): Omit<RoutineInput, 'url' | 'token'> | RoutineFormProblem {
  const name = fields.name.trim();
  if (!name) return { error: 'Give the task a name.', field: 'name' };
  if (name.length > MAX_NAME_LENGTH) return { error: `Keep the name under ${MAX_NAME_LENGTH} characters.`, field: 'name' };
  if (!(ROUTINE_TRIGGERS as readonly string[]).includes(fields.trigger)) return { error: 'Choose what starts the task.', field: 'trigger' };
  const trigger = fields.trigger as RoutineTrigger;
  const sports = sortSports(fields.sports);
  if (trigger === 'activity_uploaded' && sports.length === 0) return { error: 'Pick at least one sport.', field: 'sports' };
  let quietHours = null;
  if (fields.quietHours) {
    const start = parseClockTime(fields.quietHours.start);
    const end = parseClockTime(fields.quietHours.end);
    if (!start || !end) return { error: 'Pick when quiet hours start and end.', field: 'quietStart' };
    if (start === end) return { error: "Quiet hours can't start and end at the same time.", field: 'quietEnd' };
    quietHours = { start, end };
  }
  return { name, trigger, sports, waitForWhoop: trigger === 'activity_uploaded' && fields.waitForWhoop, quietHours };
}

/**
 * The task form's fields, checked.
 * @returns the routine to save, or what to fix.
 */
export function readRoutineForm(form: FormData): RoutineInput | RoutineFormProblem {
  const fields = validateRoutineFields({
    name: String(form.get('name') ?? ''),
    trigger: String(form.get('trigger') ?? ''),
    sports: form.getAll('sports').map(String),
    // A checked box sends its value; an unchecked one sends nothing.
    waitForWhoop: form.has('waitForWhoop'),
    quietHours: form.has('quietHours')
      ? { start: String(form.get('quietStart') ?? ''), end: String(form.get('quietEnd') ?? '') }
      : null,
  });
  if ('error' in fields) return fields;
  const rawUrl = String(form.get('url') ?? '');
  const url = rawUrl.length <= MAX_URL_LENGTH ? parseRoutineUrl(rawUrl) : null;
  if (!url) return { error: "That isn't a trigger URL. Copy it from the task's API trigger in Claude Code. It ends in /fire.", field: 'url' };
  const raw = String(form.get('token') ?? '').trim();
  const token = raw === SAVED_TOKEN_MASK ? '' : raw;
  // Typing into the masked field keeps the dots: that's not a token.
  if (token.includes('\u2022') || token.length > MAX_TOKEN_LENGTH) {
    return {
      error: "That isn't a token. Clear the field, then paste the token from Claude Code.",
      field: 'token',
    };
  }
  return { ...fields, url, token: token || undefined };
}
