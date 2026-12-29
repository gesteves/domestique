import type { IntervalsClient } from '../clients/intervals.js';
import type { GoogleGeocodingClient } from '../clients/google-geocoding.js';
import { ApiError, isAuthError, isMissingCustomFieldError } from '../errors/index.js';
import { placeName } from '../utils/place-name.js';
import type { RawActivityStream } from '../utils/streams.js';
import { logInfo, logWarn } from '../utils/logger.js';
import { LOCATION_FIELD_CODE } from './location-field.js';
import { RedisRetryQueue, type RetryOutcome } from './redis-retry-queue.js';

const SCOPE = 'ActivityLocation';

/** Redis key prefix: `activity_location:pending` and `activity_location:meta:<member>`. */
export const ACTIVITY_LOCATION_KEY_PREFIX = 'activity_location';

/** Give up on an activity this long after its upload. */
const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;

type LocationIntervals = Pick<
  IntervalsClient,
  'hasCustomField' | 'getOwnActivitySummary' | 'getActivityStreams' | 'updateActivity'
>;

export interface ActivityLocationDeps {
  /**
   * The Intervals.icu client of a principal, or null when the athlete is
   * gone. Resolved at attempt time, so a changed token applies.
   */
  resolveIntervals: (principalKey: string) => Promise<LocationIntervals | null>;
  geocoding: Pick<GoogleGeocodingClient, 'reverseGeocode'>;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Names the place where each uploaded activity started, once, and saves it in
 * the athlete's `Location` custom field, so lists and history have it without
 * a lookup. The webhook only enqueues; a sweep does the work and retries.
 */
export class ActivityLocationQueue {
  private readonly queue: RedisRetryQueue;

  constructor(private readonly deps: ActivityLocationDeps) {
    this.queue = new RedisRetryQueue({
      keyPrefix: ACTIVITY_LOCATION_KEY_PREFIX,
      scope: SCOPE,
      retryWindowMs: RETRY_WINDOW_MS,
      attempt: (member) => this.attempt(member),
      describe: (member) => member.replaceAll('|', ' '),
      now: deps.now,
    });
  }

  /**
   * Queue an activity, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx.
   */
  async enqueue(principalKey: string, activityId: string): Promise<void> {
    await this.queue.enqueue(`${principalKey}|${activityId}`);
  }

  /** Start the periodic sweep, with one sweep at once. */
  start(): void {
    this.queue.start();
  }

  /** Stop sweeping; resolves when the attempt in progress is done. */
  stop(): Promise<void> {
    return this.queue.stop();
  }

  /** Run a sweep in the background, or once more after the one that's running. */
  kick(): void {
    this.queue.kick();
  }

  /** Attempt every due activity this process can claim. */
  sweep(): Promise<void> {
    return this.queue.sweep();
  }

  private async attempt(member: string): Promise<RetryOutcome> {
    const [principalKey, activityId, ...rest] = member.split('|');
    if (!principalKey || !activityId || rest.length > 0) {
      logWarn(SCOPE, `Malformed queue member ${JSON.stringify(member)} — dropping`);
      return 'drop';
    }
    const intervals = await this.deps.resolveIntervals(principalKey);
    if (!intervals) {
      logInfo(SCOPE, `No Intervals.icu client for ${principalKey} — dropping activity ${activityId}`);
      return 'drop';
    }
    try {
      return await this.saveLocation(intervals, activityId);
    } catch (error) {
      // Retrying can't fix refused access or a deleted activity.
      const permanent = isAuthError(error) || (error instanceof ApiError && error.category === 'not_found');
      if (!permanent) throw error;
      logWarn(SCOPE, `Can't save where activity ${activityId} took place — dropping`, error);
      return 'drop';
    }
  }

  private async saveLocation(intervals: LocationIntervals, activityId: string): Promise<RetryOutcome> {
    if (!(await intervals.hasCustomField('activity', LOCATION_FIELD_CODE))) return 'done';
    const activity = await intervals.getOwnActivitySummary(activityId);
    // A location that's already there may be the athlete's, or another app's.
    if (!activity || activity.unavailable || activity.location) return 'done';
    // Rouvy rides follow real roads. Other virtual worlds only borrow real coordinates.
    if (activity.is_indoor && activity.virtual_app !== 'Rouvy') return 'done';

    const start = startPosition(await intervals.getActivityStreams(activityId, ['latlng']));
    if (!start) return 'done';
    const place = await this.deps.geocoding.reverseGeocode(...start);
    const name = placeName(place?.address_components);
    if (!name) {
      logInfo(SCOPE, `No name for where activity ${activityId} started`);
      return 'done';
    }
    try {
      await intervals.updateActivity(activityId, { [LOCATION_FIELD_CODE]: name });
    } catch (error) {
      if (!isMissingCustomFieldError(error)) throw error;
      logWarn(SCOPE, `Intervals.icu rejected ${LOCATION_FIELD_CODE} on activity ${activityId} (422)`, error);
      return 'drop';
    }
    logInfo(SCOPE, `Saved where activity ${activityId} took place`);
    return 'done';
  }
}

/**
 * The first recorded position, to about 100 m: enough to name the town
 * without sending Google the athlete's exact door. Null without GPS.
 */
export function startPosition(streams: RawActivityStream[]): [latitude: number, longitude: number] | null {
  const track = streams.find((s) => s.type === 'latlng');
  for (const [i, lat] of (track?.data ?? []).entries()) {
    const lng = track?.data2?.[i];
    // 0,0 is a device without a fix yet.
    if (lat == null || lng == null || (lat === 0 && lng === 0)) continue;
    return [Number(lat.toFixed(3)), Number(lng.toFixed(3))];
  }
  return null;
}
