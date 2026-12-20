/**
 * A routine's fields and the rules for them, with no server dependencies, so
 * the task form in the browser can share them with the store
 * (users/routines.ts) and the server actions.
 */
import { DEFAULT_TASK_SPORTS } from './activity-types.js';
import type { QuietHours } from './quiet-hours.js';

/** What starts a routine. */
export type RoutineTrigger = 'activity_uploaded' | 'whoop_recovery' | 'whoop_sleep';

export const ROUTINE_TRIGGERS: readonly RoutineTrigger[] = ['activity_uploaded', 'whoop_recovery', 'whoop_sleep'];

/**
 * What a new upload routine runs for: every kind of ride, run and swim
 * (Intervals.icu activity types, from users/activity-types.ts).
 */
export const DEFAULT_ROUTINE_SPORTS: readonly string[] = DEFAULT_TASK_SPORTS;

/** How many routines one athlete can have. */
export const MAX_ROUTINES = 10;

/** A routine's fields, as the settings form sends them. */
export interface RoutineInput {
  name: string;
  trigger: RoutineTrigger;
  sports: string[];
  waitForWhoop: boolean;
  /** When triggers skip the routine's runs, or null for never. */
  quietHours: QuietHours | null;
  url: string;
  /** Required for a new routine; on an update, blank keeps the saved one. */
  token?: string;
}

/**
 * Validate a Claude Code routine fire URL. Only the Anthropic API is
 * accepted, since the server POSTs the routine's token to it.
 * @returns the normalized URL, or null when it isn't one.
 */
export function parseRoutineUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.anthropic.com' || !url.pathname.endsWith('/fire')) return null;
  // Credentials or a port in the URL: fetch rejects the first with the URL in
  // its message, and the real fire URL has neither.
  if (url.username || url.password || url.port) return null;
  return url.toString();
}
