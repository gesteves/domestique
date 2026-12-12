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
 * @returns the fields to save, or what to fix, in words.
 */
export function validateRoutineFields(fields: RoutineFields): Omit<RoutineInput, 'url' | 'token'> | string {
  const name = fields.name.trim();
  if (!name) return 'Give the task a name.';
  if (name.length > MAX_NAME_LENGTH) return `Keep the name under ${MAX_NAME_LENGTH} characters.`;
  if (!(ROUTINE_TRIGGERS as readonly string[]).includes(fields.trigger)) return 'Choose what starts the task.';
  const trigger = fields.trigger as RoutineTrigger;
  const sports = sortSports(fields.sports);
  if (trigger === 'activity_uploaded' && sports.length === 0) return 'Pick at least one sport.';
  let quietHours = null;
  if (fields.quietHours) {
    const start = parseClockTime(fields.quietHours.start);
    const end = parseClockTime(fields.quietHours.end);
    if (!start || !end) return 'Pick when quiet hours start and end.';
    if (start === end) return "Quiet hours can't start and end at the same time.";
    quietHours = { start, end };
  }
  return { name, trigger, sports, waitForWhoop: trigger === 'activity_uploaded' && fields.waitForWhoop, quietHours };
}

/**
 * The task form's fields, checked.
 * @returns the routine to save, or what to fix, in words.
 */
export function readRoutineForm(form: FormData): RoutineInput | string {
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
  if (typeof fields === 'string') return fields;
  const rawUrl = String(form.get('url') ?? '');
  const url = rawUrl.length <= MAX_URL_LENGTH ? parseRoutineUrl(rawUrl) : null;
  if (!url) return "That isn't a trigger URL. Copy it from the task's API trigger in Claude Code; it ends in /fire.";
  const raw = String(form.get('token') ?? '').trim();
  const token = raw === SAVED_TOKEN_MASK ? '' : raw;
  // Typing into the masked field keeps the dots: that's not a token.
  if (token.includes('\u2022') || token.length > MAX_TOKEN_LENGTH) {
    return "That isn't a token. Clear the field and paste the trigger's token from Claude Code, or leave it as it was to keep the saved one.";
  }
  return { ...fields, url, token: token || undefined };
}
