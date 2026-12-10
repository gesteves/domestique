import { getRedisClient } from '../utils/redis.js';
import { logInfo, logWarn } from '../utils/logger.js';

/** Bookkeeping kept for each pending member. */
export interface RetryMeta {
  /** When the member was first queued (ms). */
  firstSeenAt: number;
  /** Attempts made so far that asked for a retry. */
  attempts: number;
}

/** Result of one attempt: finished, given up on, or to try again later. */
export type RetryOutcome = 'done' | 'drop' | 'retry';

/** Wait before each retry, in minutes; the last entry repeats. */
export const DEFAULT_BACKOFF_MINUTES = [1, 2, 5, 10, 15, 30, 30, 60];

/** How long a claimed entry stays hidden from other sweeps (and other machines). */
const LEASE_MS = 10 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 1000;
const SWEEP_BATCH = 20;

/**
 * Moves a due member's score to the lease deadline, only if it is still due.
 * Returns 1 for the one caller that wins the claim.
 */
const CLAIM_SCRIPT = `
local score = redis.call("zscore", KEYS[1], ARGV[1])
if score and tonumber(score) <= tonumber(ARGV[2]) then
  redis.call("zadd", KEYS[1], ARGV[3], ARGV[1])
  return 1
end
return 0`;

export interface RedisRetryQueueOptions {
  /** Prefix of the queue's Redis keys: `<prefix>:pending` and `<prefix>:meta:<member>`. */
  keyPrefix: string;
  /** Log scope. */
  scope: string;
  /** Give up on a member this long after it was first queued. */
  retryWindowMs: number;
  backoffMinutes?: number[];
  /** One attempt for a claimed member. A throw counts as `retry`. */
  attempt: (member: string, meta: RetryMeta) => Promise<RetryOutcome>;
  /** Human-readable name of a member, for logs. */
  describe?: (member: string) => string;
  /** Clock, for tests. */
  now?: () => number;
}

/**
 * A durable work queue in Redis: a sorted set of members scored by their
 * next attempt time, plus per-member meta. A sweep, every minute and on
 * start, claims each due member with a Lua lease (so several machines never
 * attempt one member at once, and a crash mid-attempt only delays it), runs
 * the attempt, then removes the member or reschedules it with backoff until
 * the retry window ends. Queuing a member that is already pending is a no-op.
 */
export class RedisRetryQueue {
  readonly pendingKey: string;
  private readonly now: () => number;
  private readonly backoffMinutes: number[];
  private readonly describe: (member: string) => string;
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;

  constructor(private readonly options: RedisRetryQueueOptions) {
    this.pendingKey = `${options.keyPrefix}:pending`;
    this.now = options.now ?? Date.now;
    this.backoffMinutes = options.backoffMinutes ?? DEFAULT_BACKOFF_MINUTES;
    this.describe = options.describe ?? ((member) => member);
  }

  /** Redis key of a member's meta. */
  metaKey(member: string): string {
    return `${this.options.keyPrefix}:meta:${member}`;
  }

  /**
   * Add a member, due now. A member already pending keeps its backoff and
   * first-seen time.
   * @returns true when the member was added.
   * @throws when Redis is unavailable, so a webhook answers non-2xx and its sender retries.
   */
  async enqueue(member: string): Promise<boolean> {
    const redis = await requireRedis();
    const now = this.now();
    const added = await redis.zAdd(this.pendingKey, { score: now, value: member }, { condition: 'NX' });
    if (added !== 1) return false;
    await this.writeMeta(member, { firstSeenAt: now, attempts: 0 });
    logInfo(this.options.scope, `Queued ${this.describe(member)}`);
    return true;
  }

  /** Start the periodic sweep, with one sweep at once. */
  start(): void {
    if (this.timer) return;
    this.kick();
    this.timer = setInterval(() => this.kick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  /** Stop the periodic sweep. */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Run a sweep in the background, unless one is already running. */
  kick(): void {
    void this.sweep().catch((error) => logWarn(this.options.scope, 'Sweep failed', error));
  }

  /** Attempt every due member this process can claim. Concurrent calls share one sweep. */
  sweep(): Promise<void> {
    if (!this.sweeping) {
      this.sweeping = this.runSweep().finally(() => {
        this.sweeping = null;
      });
    }
    return this.sweeping;
  }

  private async runSweep(): Promise<void> {
    const redis = await requireRedis();
    const now = this.now();
    const due = await redis.zRangeByScore(this.pendingKey, 0, now, {
      LIMIT: { offset: 0, count: SWEEP_BATCH },
    });
    for (const member of due) {
      const claimed = await redis.eval(CLAIM_SCRIPT, {
        keys: [this.pendingKey],
        arguments: [member, String(now), String(now + LEASE_MS)],
      });
      if (claimed !== 1) continue;
      await this.process(member);
    }
  }

  /** Make one attempt for a claimed member, then remove or reschedule it. */
  private async process(member: string): Promise<void> {
    const redis = await requireRedis();
    const meta = (await this.readMeta(member)) ?? { firstSeenAt: this.now(), attempts: 0 };
    let outcome: RetryOutcome;
    try {
      outcome = await this.options.attempt(member, meta);
    } catch (error) {
      logWarn(this.options.scope, `Attempt for ${this.describe(member)} failed`, error);
      outcome = 'retry';
    }

    if (outcome !== 'retry') {
      await this.remove(member);
      return;
    }

    const now = this.now();
    const attempts = meta.attempts + 1;
    if (now - meta.firstSeenAt >= this.options.retryWindowMs) {
      logWarn(this.options.scope, `Giving up on ${this.describe(member)} after ${attempts} attempts`);
      await this.remove(member);
      return;
    }
    const waitMinutes = this.backoffMinutes[Math.min(attempts, this.backoffMinutes.length) - 1];
    await redis.zAdd(this.pendingKey, { score: now + waitMinutes * 60_000, value: member });
    await this.writeMeta(member, { firstSeenAt: meta.firstSeenAt, attempts });
  }

  private async remove(member: string): Promise<void> {
    const redis = await requireRedis();
    await redis.zRem(this.pendingKey, member);
    await redis.del(this.metaKey(member));
  }

  private async readMeta(member: string): Promise<RetryMeta | null> {
    const redis = await requireRedis();
    const raw = await redis.get(this.metaKey(member));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as RetryMeta;
    } catch {
      return null;
    }
  }

  private async writeMeta(member: string, meta: RetryMeta): Promise<void> {
    const redis = await requireRedis();
    // Outlives the retry window so the give-up check always has firstSeenAt.
    const ttlSeconds = Math.ceil((this.options.retryWindowMs + LEASE_MS) / 1000) + 24 * 60 * 60;
    await redis.set(this.metaKey(member), JSON.stringify(meta), {
      expiration: { type: 'EX', value: ttlSeconds },
    });
  }
}

/** The Redis client, or a throw when Redis isn't configured. */
export async function requireRedis() {
  const redis = await getRedisClient();
  if (!redis) throw new Error('Redis is not configured');
  return redis;
}
