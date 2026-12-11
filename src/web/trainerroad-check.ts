import { TrainerRoadClient } from '../clients/trainerroad.js';
import { logWarn } from '../utils/logger.js';

/** What the settings page shows about a saved TrainerRoad calendar. */
export type TrainerRoadCheck =
  | { ok: true; next: { name: string; scheduledFor: string; allDay: boolean } | null }
  | { ok: false };

/** How far ahead to look for the next workout. */
export const LOOKAHEAD_DAYS = 14;
const TIMEOUT_MS = 8_000;

/**
 * Read the athlete's TrainerRoad calendar now, to show it works: the next
 * planned workout in the coming two weeks, or that there's none. A feed that
 * fails or takes too long comes back as `{ ok: false }`.
 */
export async function checkTrainerRoad(calendarUrl: string, cacheScope: string | undefined): Promise<TrainerRoadCheck> {
  const client = new TrainerRoadClient({ calendarUrl, cacheScope });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const workouts = await Promise.race([
      client.getUpcomingWorkouts(LOOKAHEAD_DAYS),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
      }),
    ]);
    const now = Date.now();
    const upcoming = workouts
      // A floating all-day date comes back as UTC midnight; anything else has a start time.
      .map((w) => ({ name: w.name, scheduledFor: w.scheduled_for, allDay: w.scheduled_for.endsWith('T00:00:00.000Z') }))
      // Keep today's all-day workouts, but not ones that have already started.
      .filter((w) => w.allDay || Date.parse(w.scheduledFor) >= now)
      .sort((a, b) => Date.parse(a.scheduledFor) - Date.parse(b.scheduledFor));
    return { ok: true, next: upcoming[0] ?? null };
  } catch (error) {
    logWarn('Settings', `TrainerRoad calendar check failed: ${error instanceof Error ? error.message : String(error)}`);
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}
