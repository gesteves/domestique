import { parseRoutineUrl, ROUTINE_SPORTS, ROUTINE_TRIGGERS, type RoutineInput, type RoutineTrigger } from '../users/routines.js';

/** The longest task name the form takes. */
export const MAX_NAME_LENGTH = 60;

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
  const picked = form.getAll('sports').map(String);
  const sports = ROUTINE_SPORTS.filter((sport) => picked.includes(sport));
  if (trigger === 'activity_uploaded' && sports.length === 0) return 'Pick at least one sport.';
  const url = parseRoutineUrl(String(form.get('url') ?? ''));
  if (!url) return "That isn't a trigger URL. Copy it from the task's API trigger in Claude Code; it ends in /fire.";
  const token = String(form.get('token') ?? '').trim();
  return { name, trigger: trigger as RoutineTrigger, sports, url, token: token || undefined };
}
