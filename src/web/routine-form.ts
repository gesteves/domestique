import { sortSports } from '../users/activity-types.js';
import { parseRoutineUrl, ROUTINE_TRIGGERS, type RoutineInput, type RoutineTrigger } from '../users/routine-fields.js';

/** The longest task name the form takes. */
export const MAX_NAME_LENGTH = 60;

/**
 * What the token field shows on a task that has a token saved: it looks
 * filled, as it is, and the saved token never goes to the browser. Sent back
 * unchanged, it keeps the saved token, just as a blank field does.
 */
export const SAVED_TOKEN_MASK = '\u2022'.repeat(12);

/**
 * The task form's fields, checked.
 * @returns the routine to save, or what to fix, in words.
 */
export function readRoutineForm(form: FormData): RoutineInput | string {
  const name = String(form.get('name') ?? '').trim();
  if (!name) return 'Give the task a name.';
  if (name.length > MAX_NAME_LENGTH) return `Keep the name under ${MAX_NAME_LENGTH} characters.`;
  const trigger = String(form.get('trigger') ?? '');
  if (!(ROUTINE_TRIGGERS as readonly string[]).includes(trigger)) return 'Choose what starts the task.';
  const sports = sortSports(form.getAll('sports').map(String));
  if (trigger === 'activity_uploaded' && sports.length === 0) return 'Pick at least one sport.';
  const url = parseRoutineUrl(String(form.get('url') ?? ''));
  if (!url) return "That isn't a trigger URL. Copy it from the task's API trigger in Claude Code; it ends in /fire.";
  const raw = String(form.get('token') ?? '').trim();
  const token = raw === SAVED_TOKEN_MASK ? '' : raw;
  // A checked box sends its value; an unchecked one sends nothing.
  const waitForWhoop = trigger === 'activity_uploaded' && form.has('waitForWhoop');
  return { name, trigger: trigger as RoutineTrigger, sports, waitForWhoop, url, token: token || undefined };
}
