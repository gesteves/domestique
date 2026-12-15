import { createHash } from 'crypto';
import type { IntervalsClient } from '../clients/intervals.js';
import type { StrideClient } from '../clients/stride.js';
import { StrideApiError } from '../errors/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { redisGetJson, redisSetJson } from '../utils/redis.js';
import { nameSession, sessionNamerAvailable, type SessionToName } from '../utils/session-namer.js';
import { formatWorkoutSteps, type StrideThresholds } from '../utils/stride-steps.js';
import { strideLocal } from '../utils/stride-values.js';
import { addDaysToYMD, getTodayInTimezone } from '../utils/tz.js';
import type { RetryOutcome } from './redis-retry-queue.js';

const SCOPE = 'SessionNames';

/** How far ahead turning renaming on looks for planned sessions. */
export const BACKFILL_DAYS = 26 * 7;

/** How long a session's naming state is kept. */
const STATE_TTL_SECONDS = 400 * 24 * 60 * 60;

/** The clients renaming reads and writes. */
export interface SessionNameTarget {
  intervals: Pick<IntervalsClient, 'getAthleteTimezone'>;
  stride: Pick<StrideClient, 'getSession' | 'getActivityWorkout' | 'getThresholds' | 'updateActivity' | 'listActivities'>;
}

/**
 * What Domestique last knew about a session's name: the name it wrote (or
 * found, when it wrote none), and the session's fingerprint then.
 * `userOwned` marks a name the athlete chose after Domestique's.
 */
interface NameState {
  name: string;
  fingerprint: string;
  userOwned?: boolean;
}

/** Redis key of a session's naming state; per athlete. */
export const sessionNameKey = (sessionId: string, scope?: string) =>
  scope ? `stride:${scope}:names:${sessionId}` : `stride:names:${sessionId}`;

/**
 * What the session is, apart from its name and comments: it changes when
 * Stride re-plans the session or swaps its workout, and not when anyone
 * renames it or a comment is added.
 */
export function sessionFingerprint(
  session: { type?: string; description?: string; planned_duration_seconds?: number | null; planned_distance_meters?: number | null },
  segments: unknown[] | null
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        session.type ?? null,
        session.description?.trim() ?? '',
        session.planned_duration_seconds ?? null,
        session.planned_distance_meters ?? null,
        segments ?? null,
      ])
    )
    .digest('hex');
}

/**
 * Give one planned Stride session a better name, unless it's done, or its
 * name is one the athlete chose for the workout it still has.
 */
export async function syncSessionName(
  target: SessionNameTarget,
  sessionId: string,
  scope: string | undefined,
  namer: (session: SessionToName) => Promise<string | null> = nameSession
): Promise<RetryOutcome> {
  if (!sessionNamerAvailable()) {
    logInfo(SCOPE, `No Anthropic API key — not renaming ${sessionId}`);
    return 'drop';
  }
  const session = await target.stride.getSession(sessionId);
  if (!session) return 'drop';
  const planned = strideLocal(session.planned_at);
  if (!planned || session.started_at) return 'done';
  const today = getTodayInTimezone(await target.intervals.getAthleteTimezone());
  if (planned.slice(0, 10) < today) return 'done';

  const workout = await target.stride.getActivityWorkout(sessionId);
  const fingerprint = sessionFingerprint(session, workout?.segments ?? null);
  const key = sessionNameKey(sessionId, scope);
  const stored = await redisGetJson<NameState>(key);
  const current = session.name ?? '';

  if (stored && stored.fingerprint === fingerprint) {
    if (current === stored.name) return 'done';
    // Renamed since, with the same workout: the athlete's choice stands.
    await redisSetJson(key, { name: current, fingerprint, userOwned: true } satisfies NameState, STATE_TTL_SECONDS);
    logInfo(SCOPE, `${sessionId} was renamed to "${current}" — keeping it`);
    return 'done';
  }

  const steps = workout?.segments?.length
    ? formatWorkoutSteps(
        workout,
        await target.stride.getThresholds(workout.type ?? session.type ?? '').catch(() => ({}) as StrideThresholds)
      )
    : null;
  const name = await namer({
    sport: session.type ?? '',
    name: current,
    description: session.description,
    comments: session.coach_comments,
    steps,
    plannedDurationSeconds: session.planned_duration_seconds,
    plannedDistanceMeters: session.planned_distance_meters,
    plannedIntensity: session.planned_intensity,
  });

  if (name && name !== current) {
    try {
      await target.stride.updateActivity(sessionId, { name });
    } catch (error) {
      if (error instanceof StrideApiError && error.statusCode === 404) return 'drop';
      throw error;
    }
    logInfo(SCOPE, `Renamed ${sessionId}: "${current}" → "${name}"`);
  } else if (!name) {
    logWarn(SCOPE, `No name for ${sessionId} ("${current}") — leaving it`);
  }
  await redisSetJson(key, { name: name ?? current, fingerprint } satisfies NameState, STATE_TTL_SECONDS);
  return 'done';
}

/**
 * Queue a rename for every session planned from today through
 * {@link BACKFILL_DAYS} out, when an athlete turns renaming on.
 */
export async function queuePlannedSessionNames(
  target: SessionNameTarget,
  enqueue: (sessionId: string) => Promise<void>
): Promise<RetryOutcome> {
  const today = getTodayInTimezone(await target.intervals.getAthleteTimezone());
  const sessions = await target.stride.listActivities(today, addDaysToYMD(today, BACKFILL_DAYS));
  const planned = sessions.filter((s) => s.planned_at && !s.started_at);
  for (const session of planned) await enqueue(session.id);
  logInfo(SCOPE, `Queued ${planned.length} planned sessions to rename`);
  return 'done';
}
