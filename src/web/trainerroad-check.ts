import { TrainerRoadClient, TRAINERROAD_REDIRECTS } from '../clients/trainerroad.js';
import { fetchWithRedirectPolicy } from '../clients/http.js';
import { TrainerRoadApiError } from '../errors/index.js';
import { logWarn } from '../utils/logger.js';
import type { TrainerRoadSport } from '../utils/trainerroad-sports.js';

/** What the settings page shows about a saved TrainerRoad calendar. */
export type TrainerRoadCheck =
  | { ok: true; next: { name: string; scheduledFor: string; allDay: boolean } | null }
  | { ok: false; problem: 'rejected' | 'unreachable' };

/** How far ahead to look for the next workout. */
export const LOOKAHEAD_DAYS = 14;
const TIMEOUT_MS = 8_000;

/**
 * Read the athlete's TrainerRoad calendar now, to show it works: the next
 * planned workout in the coming two weeks, in the sports TrainerRoad plans, or
 * that there's none. A feed that fails or takes too long comes back
 * as a problem: `rejected` when the link no longer gives a calendar, or `unreachable`
 * when TrainerRoad didn't answer.
 */
export async function checkTrainerRoad(
  calendarUrl: string,
  cacheScope: string | undefined,
  sports: TrainerRoadSport[] | null
): Promise<TrainerRoadCheck> {
  const client = new TrainerRoadClient({ calendarUrl, cacheScope, sports });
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
    return { ok: false, problem: error instanceof TrainerRoadApiError && !error.isRetryable ? 'rejected' : 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

const FEED_CHECK_TIMEOUT_MS = 10_000;
/** Enough of the feed to see how it starts. */
const FEED_CHECK_BYTES = 1024;

/** Whether a URL serves an iCalendar feed. Only its first bytes are read: a feed can be large. */
export async function isCalendarFeed(url: string): Promise<boolean> {
  try {
    const response = await fetchWithRedirectPolicy(url, { signal: AbortSignal.timeout(FEED_CHECK_TIMEOUT_MS) }, TRAINERROAD_REDIRECTS);
    if (!response.ok || !response.body) return false;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let head = '';
    while (head.length < FEED_CHECK_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      head += decoder.decode(value, { stream: true });
    }
    await reader.cancel().catch(() => {});
    return head.trimStart().startsWith('BEGIN:VCALENDAR');
  } catch (error) {
    logWarn('Settings', `TrainerRoad feed check failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

