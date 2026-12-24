import { randomUUID } from 'crypto';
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
 * Moves a due member's score to the lease deadline, only if it is still due
 * and nobody holds its lease, and leases it to this claim. Returns 1 for the
 * one caller that wins the claim.
 * KEYS: pending set, lease marker. ARGV: member, now, lease deadline, lease ms, claim token.
 */
export const CLAIM_SCRIPT = `-- claim
if redis.call("exists", KEYS[2]) == 1 then return 0 end
local score = redis.call("zscore", KEYS[1], ARGV[1])
if score and tonumber(score) <= tonumber(ARGV[2]) then
  redis.call("zadd", KEYS[1], ARGV[3], ARGV[1])
  redis.call("set", KEYS[2], ARGV[5], "PX", ARGV[4])
  return 1
end
return 0`;

/**
 * Releases a lease, only if it's still this claim's: a lease that expired
 * mid-attempt may have been claimed by another machine since.
 * KEYS: lease marker. ARGV: claim token.
 */
export const RELEASE_SCRIPT = `-- release
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
end
return 0`;

/**
 * Settles an attempt, only if this claim still holds the lease: an attempt
 * that outlived its lease may find another machine has claimed the member
 * since, and must not remove or reschedule it under that machine.
 * KEYS: pending set, lease marker, meta. ARGV: claim token, member, mode
 * ("remove" or "reschedule"), next score, meta JSON, meta TTL seconds.
 * Returns 1 when settled, 0 when the lease was lost.
 */
export const SETTLE_SCRIPT = `-- settle
if redis.call("get", KEYS[2]) ~= ARGV[1] then return 0 end
if ARGV[3] == "remove" then
  redis.call("zrem", KEYS[1], ARGV[2])
  redis.call("del", KEYS[3])
else
  redis.call("zadd", KEYS[1], ARGV[4], ARGV[2])
  redis.call("set", KEYS[3], ARGV[5], "EX", ARGV[6])
end
return 1`;

/**
 * Queues a member, due now. A member being attempted right now is flagged to
 * run again once the attempt ends; one waiting out a backoff becomes due now.
 * With ARGV[4] = "1" (a nudge), a member that isn't pending isn't added.
 * KEYS: pending set, lease marker, rerun flag. ARGV: member, now, lease ms, nudge.
 * Returns 1 when added, 2 when flagged to run again, 0 otherwise.
 */
export const ENQUEUE_SCRIPT = `-- enqueue
local score = redis.call("zscore", KEYS[1], ARGV[1])
if not score then
  if ARGV[4] == "1" then return 0 end
  redis.call("zadd", KEYS[1], ARGV[2], ARGV[1])
  return 1
end
if redis.call("exists", KEYS[2]) == 1 then
  redis.call("set", KEYS[3], "1", "PX", ARGV[3])
  return 2
end
if tonumber(score) > tonumber(ARGV[2]) then
  redis.call("zadd", KEYS[1], ARGV[2], ARGV[1])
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
 * the retry window ends.
 *
 * Queuing a member that is already pending makes it due now, keeping its
 * first-seen time. Queuing one while it's being attempted runs it once more
 * afterwards: the attempt may have read the data before the change that
 * queued it again (Whoop sends `workout.updated` when a workout is created,
 * and again when it's scored).
 */
export class RedisRetryQueue {
  readonly pendingKey: string;
  private readonly now: () => number;
  private readonly backoffMinutes: number[];
  private readonly describe: (member: string) => string;
  private timer: NodeJS.Timeout | null = null;
  private sweeping: Promise<void> | null = null;
  /** Kicked during a sweep, which may have read the due members already. */
  private kicked = false;
  private stopped = false;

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

  /** Redis key that marks a member as being attempted. */
  leaseKey(member: string): string {
    return `${this.options.keyPrefix}:lease:${member}`;
  }

  /** Redis key that asks for one more attempt once the current one ends. */
  rerunKey(member: string): string {
    return `${this.options.keyPrefix}:rerun:${member}`;
  }

  /**
   * Add a member, due now. A member already pending becomes due now and keeps
   * its first-seen time; one being attempted runs again afterwards.
   * @returns true when the member was added.
   * @throws when Redis is unavailable, so a webhook answers non-2xx and its sender retries.
   */
  async enqueue(member: string): Promise<boolean> {
    const result = await this.runEnqueue(member, false);
    if (result === 2) logInfo(this.options.scope, `${this.describe(member)} changed while being attempted; will run again`);
    if (result !== 1) return false;
    await this.writeMeta(member, { firstSeenAt: this.now(), attempts: 0 });
    logInfo(this.options.scope, `Queued ${this.describe(member)}`);
    return true;
  }

  /**
   * Make every pending member that `match` accepts due now (or, if it's being
   * attempted, run it again afterwards). Adds nothing.
   * @returns how many members were nudged.
   */
  async nudge(match: (member: string) => boolean): Promise<number> {
    const redis = await requireRedis();
    const members = (await redis.zRangeByScore(this.pendingKey, '-inf', '+inf')).filter(match);
    for (const member of members) await this.runEnqueue(member, true);
    return members.length;
  }

  private async runEnqueue(member: string, nudge: boolean): Promise<number> {
    const redis = await requireRedis();
    return Number(
      await redis.eval(ENQUEUE_SCRIPT, {
        keys: [this.pendingKey, this.leaseKey(member), this.rerunKey(member)],
        arguments: [member, String(this.now()), String(LEASE_MS), nudge ? '1' : '0'],
      })
    );
  }

  /** Start the periodic sweep, with one sweep at once. */
  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.kick();
    this.timer = setInterval(() => this.kick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  /** Stop sweeping. Resolves when the attempt in progress, if any, is done; the rest stay queued. */
  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.stopped = true;
    await this.sweeping?.catch(() => undefined);
  }

  /** Run a sweep in the background, or once more after the one that's running. */
  kick(): void {
    if (this.stopped) return;
    if (this.sweeping) {
      this.kicked = true;
      return;
    }
    void this.sweep().catch((error) => logWarn(this.options.scope, 'Sweep failed', error));
  }

  /** Attempt every due member this process can claim. Concurrent calls share one sweep. */
  sweep(): Promise<void> {
    if (!this.sweeping) {
      this.sweeping = this.runSweep().finally(() => {
        this.sweeping = null;
        if (!this.kicked) return;
        this.kicked = false;
        this.kick();
      });
    }
    return this.sweeping;
  }

  private async runSweep(): Promise<void> {
    const redis = await requireRedis();
    const due = await redis.zRangeByScore(this.pendingKey, 0, this.now(), {
      LIMIT: { offset: 0, count: SWEEP_BATCH },
    });
    for (const member of due) {
      if (this.stopped) return;
      // The clock is read for each claim: the attempts before it took time,
      // and a lease counted from the sweep's start could already be over.
      const now = this.now();
      const token = randomUUID();
      const claimed = await redis.eval(CLAIM_SCRIPT, {
        keys: [this.pendingKey, this.leaseKey(member)],
        arguments: [member, String(now), String(now + LEASE_MS), String(LEASE_MS), token],
      });
      if (claimed !== 1) continue;
      await this.process(member, token);
    }
  }

  /**
   * Make one attempt for a claimed member, then remove or reschedule it. If
   * the member was queued again during the attempt, it's queued once more
   * after the lease is released.
   */
  private async process(member: string, token: string): Promise<void> {
    const redis = await requireRedis();
    try {
      await this.settle(member, token);
    } finally {
      await redis.eval(RELEASE_SCRIPT, { keys: [this.leaseKey(member)], arguments: [token] });
      if ((await redis.del(this.rerunKey(member))) === 1) await this.enqueue(member);
    }
  }

  private async settle(member: string, token: string): Promise<void> {
    const meta = (await this.readMeta(member)) ?? { firstSeenAt: this.now(), attempts: 0 };
    let outcome: RetryOutcome;
    try {
      outcome = await this.options.attempt(member, meta);
    } catch (error) {
      logWarn(this.options.scope, `Attempt for ${this.describe(member)} failed`, error);
      outcome = 'retry';
    }

    if (outcome !== 'retry') {
      await this.finish(member, token, { mode: 'remove' });
      return;
    }

    const now = this.now();
    const attempts = meta.attempts + 1;
    if (now - meta.firstSeenAt >= this.options.retryWindowMs) {
      logWarn(this.options.scope, `Giving up on ${this.describe(member)} after ${attempts} attempts`);
      await this.finish(member, token, { mode: 'remove' });
      return;
    }
    const waitMinutes = this.backoffMinutes[Math.min(attempts, this.backoffMinutes.length) - 1];
    await this.finish(member, token, {
      mode: 'reschedule',
      score: now + waitMinutes * 60_000,
      meta: { firstSeenAt: meta.firstSeenAt, attempts },
    });
  }

  /** Remove or reschedule a member, only while this claim still holds its lease. */
  private async finish(
    member: string,
    token: string,
    next: { mode: 'remove' } | { mode: 'reschedule'; score: number; meta: RetryMeta }
  ): Promise<void> {
    const redis = await requireRedis();
    const settled = await redis.eval(SETTLE_SCRIPT, {
      keys: [this.pendingKey, this.leaseKey(member), this.metaKey(member)],
      arguments: [
        token,
        member,
        next.mode,
        next.mode === 'reschedule' ? String(next.score) : '0',
        next.mode === 'reschedule' ? JSON.stringify(next.meta) : '',
        String(this.metaTtlSeconds()),
      ],
    });
    if (settled !== 1) {
      logWarn(this.options.scope, `Lost the lease on ${this.describe(member)} mid-attempt; leaving it to its new holder`);
    }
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
    await redis.set(this.metaKey(member), JSON.stringify(meta), {
      expiration: { type: 'EX', value: this.metaTtlSeconds() },
    });
  }

  /** Meta outlives the retry window, so the give-up check always has firstSeenAt. */
  private metaTtlSeconds(): number {
    return Math.ceil((this.options.retryWindowMs + LEASE_MS) / 1000) + 24 * 60 * 60;
  }
}

/** The Redis client, or a throw when Redis isn't configured. */
export async function requireRedis() {
  const redis = await getRedisClient();
  if (!redis) throw new Error('Redis is not configured');
  return redis;
}
