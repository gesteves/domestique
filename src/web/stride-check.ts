import { StrideClient, strideLocal } from '../clients/stride.js';
import { StrideApiError } from '../errors/index.js';
import { logWarn } from '../utils/logger.js';
import { addDaysToYMD, getTodayInTimezone } from '../utils/tz.js';

/** How far ahead to look for the next planned session. */
export const STRIDE_LOOKAHEAD_DAYS = 14;
const TIMEOUT_MS = 8_000;

/**
 * Why Stride couldn't be read: the athlete has to connect again, their
 * subscription lapsed, or Stride couldn't be reached.
 */
export type StrideProblem = 'reconnect' | 'subscription' | 'unreachable';

/** What the settings page shows about a Stride link. */
export type StrideCheck =
  | {
      ok: true;
      /** `plannedFor` is the local wall-clock time, as UTC (show it with `allDay`). */
      next: { name: string; plannedFor: string } | null;
    }
  | { ok: false; problem: StrideProblem };

function problemOf(error: unknown): StrideProblem {
  if (!(error instanceof StrideApiError)) return 'unreachable';
  if (error.statusCode === 402 || error.code === 'subscription_required') return 'subscription';
  return error.category === 'authentication' ? 'reconnect' : 'unreachable';
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Read the athlete's Stride calendar now, to show the link works: the next
 * planned session in the coming two weeks, or that there's none.
 */
export async function checkStride(client: StrideClient): Promise<StrideCheck> {
  try {
    return await withTimeout(
      (async (): Promise<StrideCheck> => {
        const athlete = await client.getAthlete();
        if (athlete.has_subscription === false) return { ok: false, problem: 'subscription' };
        const today = getTodayInTimezone(athlete.timezone ?? 'UTC');
        const sessions = await client.listActivities(today, addDaysToYMD(today, STRIDE_LOOKAHEAD_DAYS));
        const next = sessions
          .filter((s) => !s.started_at)
          .map((s) => ({ name: s.name || 'Planned session', local: strideLocal(s.planned_at) }))
          .filter((s): s is { name: string; local: string } => s.local !== null && s.local.slice(0, 10) >= today)
          .sort((a, b) => a.local.localeCompare(b.local))[0];
        return { ok: true, next: next ? { name: next.name, plannedFor: `${next.local}Z` } : null };
      })()
    );
  } catch (error) {
    const problem = problemOf(error);
    if (problem === 'unreachable') {
      logWarn('Settings', `Stride check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return { ok: false, problem };
  }
}
