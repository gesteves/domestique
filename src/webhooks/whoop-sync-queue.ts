import { RedisRetryQueue, type RetryMeta, type RetryOutcome } from './redis-retry-queue.js';
import { syncWhoopEvent, type WhoopSyncTarget } from './whoop-intervals-sync.js';
import { isAuthError } from '../errors/index.js';
import { logInfo, logWarn } from '../utils/logger.js';

const SCOPE = 'WhoopSync';

/** Redis key prefix: `whoop_sync:pending` and `whoop_sync:meta:<member>`. */
export const WHOOP_SYNC_KEY_PREFIX = 'whoop_sync';

/** Give up on an event this long after its webhook. */
const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * Queue member for a Whoop event: `<principal key>|<event type>|<resource ID>`.
 * Principal keys, event types and Whoop UUIDs never contain `|`.
 */
export const whoopSyncMember = (principalKey: string, type: string, id: string) => `${principalKey}|${type}|${id}`;

/** Split a member back into its parts, or null for a malformed one. */
export function parseWhoopSyncMember(member: string): { principalKey: string; type: string; id: string } | null {
  const parts = member.split('|');
  if (parts.length !== 3 || parts.some((part) => !part)) return null;
  const [principalKey, type, id] = parts;
  return { principalKey, type, id };
}

export interface WhoopSyncQueueDeps {
  /**
   * The Intervals.icu and Whoop clients of a principal (`owner`, or a
   * signed-in user's ID), or null when the athlete is gone or has no Whoop.
   * Resolved at attempt time, so a changed token applies to queued events.
   */
  resolveTarget: (principalKey: string) => Promise<WhoopSyncTarget | null>;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Copies Whoop strain, sleep performance and recovery into each linked
 * athlete's Intervals.icu custom fields, from Whoop webhooks. The webhook only
 * enqueues; a sweep does the work (see {@link syncWhoopEvent}) and retries
 * failures, and a workout that Intervals.icu doesn't have yet, for up to six
 * hours. An event already pending isn't queued twice: the attempt reads
 * Whoop's current data anyway.
 */
export class WhoopSyncQueue {
  private readonly now: () => number;
  private readonly queue: RedisRetryQueue;

  constructor(private readonly deps: WhoopSyncQueueDeps) {
    this.now = deps.now ?? Date.now;
    this.queue = new RedisRetryQueue({
      keyPrefix: WHOOP_SYNC_KEY_PREFIX,
      scope: SCOPE,
      retryWindowMs: RETRY_WINDOW_MS,
      attempt: (member, meta) => this.attempt(member, meta),
      describe: (member) => member.replaceAll('|', ' '),
      now: this.now,
    });
  }

  /**
   * Queue a Whoop event for a principal, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and Whoop retries.
   */
  async enqueue(principalKey: string, type: string, id: string): Promise<void> {
    await this.queue.enqueue(whoopSyncMember(principalKey, type, id));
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

  /** Attempt every due event this process can claim. Concurrent calls share one sweep. */
  sweep(): Promise<void> {
    return this.queue.sweep();
  }

  private async attempt(member: string, meta: RetryMeta): Promise<RetryOutcome> {
    const parsed = parseWhoopSyncMember(member);
    if (!parsed) {
      logWarn(SCOPE, `Malformed queue member ${JSON.stringify(member)} — dropping`);
      return 'drop';
    }
    const target = await this.deps.resolveTarget(parsed.principalKey);
    if (!target) {
      logInfo(SCOPE, `No Whoop or Intervals.icu clients for ${parsed.principalKey} — dropping ${parsed.type} ${parsed.id}`);
      return 'drop';
    }
    try {
      return await syncWhoopEvent({ ...parsed, firstSeenAt: meta.firstSeenAt }, target, this.now());
    } catch (error) {
      // Only the athlete can fix a link that's refused; retrying can't.
      if (!isAuthError(error)) throw error;
      logWarn(SCOPE, `Access refused for ${parsed.principalKey} — dropping ${parsed.type} ${parsed.id}`, error);
      return 'drop';
    }
  }
}
