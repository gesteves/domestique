import type { IntervalsClient } from '../clients/intervals.js';
import type { StrideActivity, StrideClient } from '../clients/stride.js';
import { StrideApiError } from '../errors/index.js';
import { logInfo } from '../utils/logger.js';
import { findPlannedSession, findStrideRecording, strideWallClock } from '../utils/stride-match.js';
import { strideLocal } from '../utils/stride-values.js';
import type { RetryOutcome } from './redis-retry-queue.js';

const SCOPE = 'EffortSync';

/**
 * How long to keep looking for the other app's copy of a session: Zwift and
 * Garmin reach Intervals.icu and Stride minutes apart.
 */
export const MATCH_WAIT_MS = 60 * 60 * 1000;

/** The clients the sync reads and writes. */
export interface EffortSyncTarget {
  intervals: Pick<IntervalsClient, 'getOwnActivitySummary' | 'getActivities' | 'updateActivity'>;
  stride: Pick<StrideClient, 'getSession' | 'listActivities' | 'updateActivity'>;
}

/**
 * Feel on the other app's scale. Intervals.icu runs 1 (strong) to 5 (weak);
 * Stride runs 1 (terrible) to 5 (great). RPE is 1 to 10 in both.
 */
export const flipFeel = (feel: number): number => 6 - feel;

/** What to write: each value the source has and the destination doesn't. */
function missing(
  source: { rpe: number | null; feel: number | null },
  destination: { rpe: number | null; feel: number | null }
): { rpe?: number; feel?: number } {
  const fields: { rpe?: number; feel?: number } = {};
  if (source.rpe != null && destination.rpe == null) fields.rpe = source.rpe;
  if (source.feel != null && destination.feel == null) fields.feel = source.feel;
  return fields;
}

/** Retry while the other app may still be getting its copy, then give up. */
function waitForMatch(firstSeenAt: number, now: number, what: string): RetryOutcome {
  if (now - firstSeenAt < MATCH_WAIT_MS) return 'retry';
  logInfo(SCOPE, `${what}: no match found — dropping`);
  return 'drop';
}

/**
 * A completed Stride session's RPE and feel, copied into the matching
 * Intervals.icu activity where it has none. Values set in both apps are left
 * alone, even when they differ, which also keeps Domestique's own writes
 * from echoing back.
 */
export async function syncEffortFromStride(
  target: EffortSyncTarget,
  sessionId: string,
  firstSeenAt: number,
  now: number
): Promise<RetryOutcome> {
  const session = await target.stride.getSession(sessionId);
  const started = strideLocal(session?.started_at);
  if (!session || !started) return 'drop';
  if (session.rpe == null && session.feel == null) return 'done';

  const date = started.slice(0, 10);
  const activities = await target.intervals.getActivities(date, date, undefined, { skipExpensiveCalls: true });
  const match = activities.find((a) => !a.unavailable && findStrideRecording(a, [session]) === session);
  if (!match) return waitForMatch(firstSeenAt, now, `Stride session ${sessionId}`);

  const activity = await target.intervals.getOwnActivitySummary(match.id);
  if (!activity) return 'drop';
  const fields = missing(
    { rpe: session.rpe ?? null, feel: session.feel != null ? flipFeel(session.feel) : null },
    activity.effort
  );
  if (Object.keys(fields).length === 0) return 'done';

  await target.intervals.updateActivity(match.id, {
    ...(fields.rpe !== undefined ? { icu_rpe: fields.rpe } : {}),
    ...(fields.feel !== undefined ? { feel: fields.feel } : {}),
  });
  logInfo(SCOPE, `Copied ${Object.keys(fields).join(' and ')} from Stride session ${sessionId} to activity ${match.id}`);
  return 'done';
}

/**
 * The Stride session an Intervals.icu activity is: Stride's recording of
 * it, or, for a Garmin recording Stride withholds, the planned session it
 * shows in its place.
 */
function strideSessionFor(
  activity: Parameters<typeof findStrideRecording>[0],
  sessions: StrideActivity[]
): StrideActivity | null {
  const recording = findStrideRecording(activity, sessions);
  if (recording) return recording;
  const planned = findPlannedSession(activity, sessions);
  return planned?.recording_withheld ? planned : null;
}

/**
 * An Intervals.icu activity's RPE and feel, copied into the matching Stride
 * session where it has none. Values set in both apps are left alone.
 */
export async function syncEffortFromIntervals(
  target: EffortSyncTarget,
  activityId: string,
  firstSeenAt: number,
  now: number
): Promise<RetryOutcome> {
  const activity = await target.intervals.getOwnActivitySummary(activityId);
  if (!activity || activity.unavailable) return 'drop';
  const { rpe, feel } = activity.effort;
  if (rpe == null && feel == null) return 'done';

  // Stride files sessions by the local date where they took place.
  const date = strideWallClock(activity).slice(0, 10);
  const session = strideSessionFor(activity, await target.stride.listActivities(date, date));
  if (!session) return waitForMatch(firstSeenAt, now, `Activity ${activityId}`);

  const fields = missing({ rpe, feel: feel != null ? flipFeel(feel) : null }, { rpe: session.rpe ?? null, feel: session.feel ?? null });
  if (Object.keys(fields).length === 0) return 'done';

  try {
    await target.stride.updateActivity(session.id, fields);
  } catch (error) {
    if (error instanceof StrideApiError && (error.statusCode === 403 || error.statusCode === 404)) {
      logInfo(SCOPE, `Stride refused RPE and feel on session ${session.id} (HTTP ${error.statusCode}) — dropping`);
      return 'drop';
    }
    throw error;
  }
  logInfo(SCOPE, `Copied ${Object.keys(fields).join(' and ')} from activity ${activityId} to Stride session ${session.id}`);
  return 'done';
}
