import { createHash } from 'crypto';
import type { IntervalsClient } from '../clients/intervals.js';
import type { StrideActivity, StrideClient } from '../clients/stride.js';
import { StrideApiError } from '../errors/index.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { redisGetJson, redisSetJson } from '../utils/redis.js';
import { nameSession, sessionNamerAvailable, type SessionToName } from '../utils/session-namer.js';
import { formatWorkoutSteps } from '../utils/stride-steps.js';
import { strideLocal } from '../utils/stride-values.js';
import { getTodayInTimezone } from '../utils/tz.js';
import type { RetryOutcome } from './redis-retry-queue.js';

const SCOPE = 'SessionNames';

/** How long a session's naming state is kept. */
const STATE_TTL_SECONDS = 400 * 24 * 60 * 60;

/** The clients renaming reads and writes. */
export interface SessionNameTarget {
  intervals: Pick<IntervalsClient, 'getAthleteTimezone'>;
  stride: Pick<StrideClient, 'getSession' | 'listActivities' | 'getActivityWorkout' | 'updateActivity' | 'rateBudget'>;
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
  /** The session's planned date, so the next check can read that day's list. */
  date?: string;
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
 * Renaming waits while less than this share of Stride's rate limit is left,
 * so it never crowds out RPE and threshold syncs or the athlete's own tool
 * calls.
 */
export const RATE_RESERVE = 1 / 3;

function shortOfBudget(target: SessionNameTarget): boolean {
  const budget = target.stride.rateBudget();
  return budget !== null && budget.remaining < budget.limit * RATE_RESERVE;
}

/**
 * The session, read as cheaply as Stride allows: a session read costs 25
 * units of its rate limit, a day's list 2. A session Domestique has seen is
 * looked for on its last known date first; the comments, which only the
 * session read has, are left out then.
 */
async function readSession(
  target: SessionNameTarget,
  sessionId: string,
  stored: NameState | null
): Promise<StrideActivity | null> {
  if (stored?.date) {
    const listed = (await target.stride.listActivities(stored.date, stored.date)).find((s) => s.id === sessionId);
    if (listed) return listed;
  }
  return target.stride.getSession(sessionId);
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
  if (shortOfBudget(target)) return 'retry';
  const key = sessionNameKey(sessionId, scope);
  const stored = await redisGetJson<NameState>(key);
  let session = await readSession(target, sessionId, stored);
  if (!session) return 'drop';
  const planned = strideLocal(session.planned_at);
  if (!planned || session.started_at) return 'done';
  const date = planned.slice(0, 10);
  const today = getTodayInTimezone(await target.intervals.getAthleteTimezone());
  if (date < today) return 'done';

  const workout = await target.stride.getActivityWorkout(sessionId);
  const fingerprint = sessionFingerprint(session, workout?.segments ?? null);
  const current = session.name ?? '';

  if (stored && stored.fingerprint === fingerprint) {
    if (current === stored.name) {
      // Moved to another day: remember where, so the next check stays cheap.
      if (stored.date !== date) await redisSetJson(key, { ...stored, date } satisfies NameState, STATE_TTL_SECONDS);
      return 'done';
    }
    // Renamed since, with the same workout: the athlete's choice stands.
    await redisSetJson(key, { name: current, fingerprint, userOwned: true, date } satisfies NameState, STATE_TTL_SECONDS);
    logInfo(SCOPE, `${sessionId} was renamed to "${current}" — keeping it`);
    return 'done';
  }

  // Found on its day's list, which leaves out the comments the name may need.
  if (!session.coach_comments) {
    session = await target.stride.getSession(sessionId);
    if (!session) return 'drop';
  }

  // Targets as percentages of threshold: enough to tell the session's type,
  // and it saves Stride's rate limit the threshold reads.
  const steps = workout?.segments?.length ? formatWorkoutSteps(workout, {}) : null;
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
  await redisSetJson(key, { name: name ?? current, fingerprint, date } satisfies NameState, STATE_TTL_SECONDS);
  return 'done';
}
