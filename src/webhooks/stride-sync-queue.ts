import { RedisRetryQueue, type RetryMeta, type RetryOutcome } from './redis-retry-queue.js';
import { syncEffortFromIntervals, syncEffortFromStride, type EffortSyncTarget } from './effort-sync.js';
import { syncThresholds, type ThresholdSyncTarget } from './threshold-sync.js';
import { queuePlannedSessionNames, syncSessionName, type SessionNameTarget } from './session-names.js';
import { OWNER_PRINCIPAL_KEY } from './routine-queue.js';
import { logInfo, logWarn } from '../utils/logger.js';

const SCOPE = 'StrideSync';

/** Redis key prefix: `stride_sync:pending` and `stride_sync:meta:<member>`. */
export const STRIDE_SYNC_KEY_PREFIX = 'stride_sync';

/** Give up on a change this long after it was queued. */
const RETRY_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * What a queued change is:
 * - `effort_from_stride`: a Stride session (ID `act_…`) whose RPE or feel may have changed.
 * - `effort_from_icu`: an Intervals.icu activity whose RPE or feel may have changed.
 * - `thresholds`: a threshold may have changed in either app. One member per
 *   athlete (ID `all`), so a burst of changes is one sync and two syncs of
 *   the same athlete never run at once.
 * - `name`: a planned Stride session to give a better name.
 * - `names`: every planned session of an athlete who just turned renaming
 *   on (ID `all`); its attempt queues a `name` member for each.
 */
export type StrideSyncKind = 'effort_from_stride' | 'effort_from_icu' | 'thresholds' | 'name' | 'names';

const KINDS: readonly StrideSyncKind[] = ['effort_from_stride', 'effort_from_icu', 'thresholds', 'name', 'names'];

/** The ID of an athlete's one `thresholds` member. */
export const THRESHOLDS_ID = 'all';

/** The ID of an athlete's one `names` member. */
export const ALL_NAMES_ID = 'all';

/** Both apps' clients, as every kind of sync uses them. */
export type StrideSyncTarget = {
  intervals: EffortSyncTarget['intervals'] & ThresholdSyncTarget['intervals'] & SessionNameTarget['intervals'];
  stride: EffortSyncTarget['stride'] & ThresholdSyncTarget['stride'] & SessionNameTarget['stride'];
};

/**
 * Queue member: `<principal key>|<kind>|<ID>`. Principal keys, kinds and
 * Stride and Intervals.icu IDs never contain `|`.
 */
export const strideSyncMember = (principalKey: string, kind: StrideSyncKind, id: string) => `${principalKey}|${kind}|${id}`;

/** Split a member back into its parts, or null for a malformed one. */
export function parseStrideSyncMember(member: string): { principalKey: string; kind: StrideSyncKind; id: string } | null {
  const parts = member.split('|');
  if (parts.length !== 3 || parts.some((part) => !part)) return null;
  const [principalKey, kind, id] = parts;
  if (!KINDS.includes(kind as StrideSyncKind)) return null;
  return { principalKey, kind: kind as StrideSyncKind, id };
}

export interface StrideSyncQueueDeps {
  /**
   * The Intervals.icu and Stride clients of a principal, or null when the
   * athlete is gone or no longer has Stride. Resolved at attempt time.
   */
  resolveTarget: (principalKey: string) => Promise<StrideSyncTarget | null>;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * Keeps what athletes record in Stride and Intervals.icu in step, both
 * ways: RPE and feel, and thresholds; and renames planned Stride sessions.
 * Webhooks from either app only enqueue; a sweep reads
 * both apps' current values and fills in what one is missing, retrying
 * while the other app hasn't got its copy of the session yet. The queue
 * stores no payloads, since each attempt reads the apps afresh.
 */
export class StrideSyncQueue {
  private readonly now: () => number;
  private readonly queue: RedisRetryQueue;

  constructor(private readonly deps: StrideSyncQueueDeps) {
    this.now = deps.now ?? Date.now;
    this.queue = new RedisRetryQueue({
      keyPrefix: STRIDE_SYNC_KEY_PREFIX,
      scope: SCOPE,
      retryWindowMs: RETRY_WINDOW_MS,
      attempt: (member, meta) => this.attempt(member, meta),
      describe: (member) => member.replaceAll('|', ' '),
      now: this.now,
    });
  }

  /**
   * Queue a change for a principal, due now.
   * @throws when Redis is unavailable, so the webhook answers non-2xx and is retried.
   */
  async enqueue(principalKey: string, kind: StrideSyncKind, id: string): Promise<void> {
    await this.queue.enqueue(strideSyncMember(principalKey, kind, id));
  }

  /** Start the periodic sweep, with one sweep at once. */
  start(): void {
    this.queue.start();
  }

  /** Stop the periodic sweep. */
  stop(): void {
    this.queue.stop();
  }

  /** Run a sweep in the background, unless one is already running. */
  kick(): void {
    this.queue.kick();
  }

  /** Attempt every due change this process can claim. */
  sweep(): Promise<void> {
    return this.queue.sweep();
  }

  private async attempt(member: string, meta: RetryMeta): Promise<RetryOutcome> {
    const parsed = parseStrideSyncMember(member);
    if (!parsed) {
      logWarn(SCOPE, `Malformed queue member ${JSON.stringify(member)} — dropping`);
      return 'drop';
    }
    const target = await this.deps.resolveTarget(parsed.principalKey);
    if (!target) {
      logInfo(SCOPE, `No Stride for ${parsed.principalKey} — dropping ${parsed.kind} ${parsed.id}`);
      return 'drop';
    }
    const scope = parsed.principalKey === OWNER_PRINCIPAL_KEY ? undefined : parsed.principalKey;
    switch (parsed.kind) {
      case 'effort_from_stride':
        return syncEffortFromStride(target, parsed.id, meta.firstSeenAt, this.now());
      case 'effort_from_icu':
        return syncEffortFromIntervals(target, parsed.id, meta.firstSeenAt, this.now());
      case 'thresholds':
        return syncThresholds(target, scope);
      case 'name':
        return syncSessionName(target, parsed.id, scope);
      case 'names':
        return queuePlannedSessionNames(target, (sessionId) => this.enqueue(parsed.principalKey, 'name', sessionId));
    }
  }
}
