import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

import { RedisRetryQueue, type RetryMeta, type RetryOutcome } from '../../src/webhooks/redis-retry-queue.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse('2026-07-09T14:00:00Z');

function setup(outcomes: Array<RetryOutcome | Error> = []) {
  let now = START;
  const seen: Array<{ member: string; meta: RetryMeta }> = [];
  const attempt = vi.fn(async (member: string, meta: RetryMeta) => {
    seen.push({ member, meta });
    const next = outcomes.shift() ?? 'done';
    if (next instanceof Error) throw next;
    return next;
  });
  const queue = new RedisRetryQueue({ keyPrefix: 'test_queue', scope: 'Test', retryWindowMs: 6 * HOUR, attempt, now: () => now });
  return {
    queue,
    attempt,
    seen,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe('RedisRetryQueue', () => {
  beforeEach(() => {
    redis.strings.clear();
    redis.ttls.clear();
    redis.zsets.clear();
  });

  it('attempts a queued member once and removes it when done', async () => {
    const t = setup(['done']);
    expect(await t.queue.enqueue('a')).toBe(true);
    await t.queue.sweep();

    expect(t.seen).toEqual([{ member: 'a', meta: { firstSeenAt: START, attempts: 0 } }]);
    expect(await redis.zScore('test_queue:pending', 'a')).toBeNull();
    expect(redis.strings.has('test_queue:meta:a')).toBe(false);
  });

  it('does not queue a member that is already pending', async () => {
    const t = setup();
    expect(await t.queue.enqueue('a')).toBe(true);
    t.advance(MINUTE);
    expect(await t.queue.enqueue('a')).toBe(false);
    await t.queue.sweep();
    expect(t.seen).toEqual([{ member: 'a', meta: { firstSeenAt: START, attempts: 0 } }]);
  });

  it('makes a member waiting out a backoff due now when it is queued again', async () => {
    const t = setup(['retry', 'done']);
    await t.queue.enqueue('a');
    await t.queue.sweep();
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(t.now() + MINUTE);

    expect(await t.queue.enqueue('a')).toBe(false);
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(t.now());
    await t.queue.sweep();
    expect(t.seen.map((s) => s.meta)).toEqual([
      { firstSeenAt: START, attempts: 0 },
      { firstSeenAt: START, attempts: 1 },
    ]);
  });

  it('runs a member again when it is queued during its attempt', async () => {
    let queuedMidAttempt = false;
    const t = setup();
    t.attempt.mockImplementation(async (member: string, meta: RetryMeta) => {
      t.seen.push({ member, meta });
      if (!queuedMidAttempt) {
        queuedMidAttempt = true;
        t.advance(MINUTE);
        // A webhook arrives while the first attempt is still reading.
        expect(await t.queue.enqueue('a')).toBe(false);
      }
      return 'drop';
    });
    await t.queue.enqueue('a');
    await t.queue.sweep();

    // Dropped, then queued afresh and due now.
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(t.now());
    expect(redis.strings.has('test_queue:rerun:a')).toBe(false);
    await t.queue.sweep();
    expect(t.seen.map((s) => s.meta)).toEqual([
      { firstSeenAt: START, attempts: 0 },
      { firstSeenAt: START + MINUTE, attempts: 0 },
    ]);
    expect(await redis.zScore('test_queue:pending', 'a')).toBeNull();
  });

  it('runs a member again right away when it is queued during an attempt that asks for a retry', async () => {
    const t = setup();
    t.attempt.mockImplementationOnce(async () => {
      await t.queue.enqueue('a');
      return 'retry';
    });
    await t.queue.enqueue('a');
    await t.queue.sweep();
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(t.now());
  });

  it('holds a lease marker only while attempting', async () => {
    const t = setup();
    t.attempt.mockImplementationOnce(async () => {
      expect(redis.strings.has('test_queue:lease:a')).toBe(true);
      return 'done';
    });
    await t.queue.enqueue('a');
    await t.queue.sweep();
    expect(t.attempt).toHaveBeenCalledOnce();
    expect(redis.strings.has('test_queue:lease:a')).toBe(false);
  });

  it('nudges matching pending members to due now, without adding any', async () => {
    const t = setup(['retry', 'retry']);
    await t.queue.enqueue('x:1');
    await t.queue.enqueue('y:1');
    await t.queue.sweep();

    expect(await t.queue.nudge((member) => member.startsWith('x:'))).toBe(1);
    expect(await redis.zScore('test_queue:pending', 'x:1')).toBe(t.now());
    expect(await redis.zScore('test_queue:pending', 'y:1')).toBe(t.now() + MINUTE);

    await t.queue.nudge((member) => member === 'z:1');
    expect(await redis.zScore('test_queue:pending', 'z:1')).toBeNull();
  });

  it('retries with backoff, keeping the first-seen time, and treats a throw as a retry', async () => {
    const t = setup(['retry', new Error('boom'), 'done']);
    await t.queue.enqueue('a');
    await t.queue.sweep();
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(t.now() + MINUTE);

    // Not due yet.
    await t.queue.sweep();
    expect(t.attempt).toHaveBeenCalledTimes(1);

    t.advance(MINUTE);
    await t.queue.sweep();
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(t.now() + 2 * MINUTE);

    t.advance(2 * MINUTE);
    await t.queue.sweep();
    expect(t.seen.map((s) => s.meta)).toEqual([
      { firstSeenAt: START, attempts: 0 },
      { firstSeenAt: START, attempts: 1 },
      { firstSeenAt: START, attempts: 2 },
    ]);
    expect(await redis.zScore('test_queue:pending', 'a')).toBeNull();
  });

  it('sweeps again when kicked during a sweep, for members queued since', async () => {
    const t = setup();
    t.attempt.mockImplementationOnce(async () => {
      await t.queue.enqueue('b');
      t.queue.kick();
      return 'done';
    });
    await t.queue.enqueue('a');
    await t.queue.sweep();

    await vi.waitFor(() => expect(t.seen.map((s) => s.member)).toEqual(['b']));
  });

  it('finishes the current attempt when stopped, and leaves the rest queued', async () => {
    const t = setup();
    let finish = () => {};
    t.attempt.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve('done'); }));
    await t.queue.enqueue('a');
    await t.queue.enqueue('b');
    void t.queue.sweep();
    await vi.waitFor(() => expect(t.attempt).toHaveBeenCalledTimes(1));

    let stopped = false;
    const stopping = t.queue.stop().then(() => { stopped = true; });
    await Promise.resolve();
    expect(stopped).toBe(false);
    finish();
    await stopping;

    expect(t.attempt).toHaveBeenCalledTimes(1);
    expect(await redis.zScore('test_queue:pending', 'a')).toBeNull();
    expect(await redis.zScore('test_queue:pending', 'b')).toBe(START);
  });

  it('drops a member without retrying', async () => {
    const t = setup(['drop']);
    await t.queue.enqueue('a');
    await t.queue.sweep();
    expect(await redis.zScore('test_queue:pending', 'a')).toBeNull();
  });

  it('gives up once the retry window has passed', async () => {
    const t = setup(['retry']);
    await t.queue.enqueue('a');
    t.advance(6 * HOUR);
    await t.queue.sweep();
    expect(await redis.zScore('test_queue:pending', 'a')).toBeNull();
    expect(redis.strings.has('test_queue:meta:a')).toBe(false);
  });

  it('skips a member another sweep has claimed', async () => {
    const t = setup();
    await t.queue.enqueue('a');
    // Another machine's lease moved it ten minutes out.
    await redis.zAdd('test_queue:pending', { score: t.now() + 10 * MINUTE, value: 'a' });
    await t.queue.sweep();
    expect(t.attempt).not.toHaveBeenCalled();
  });

  it("won't claim a member whose lease another machine still holds, even once its score is due", async () => {
    const t = setup();
    await t.queue.enqueue('a');
    redis.strings.set('test_queue:lease:a', 'other-machine');
    await t.queue.sweep();
    expect(t.attempt).not.toHaveBeenCalled();
    // And the other machine's lease is left alone.
    expect(redis.strings.get('test_queue:lease:a')).toBe('other-machine');
  });

  it('leaves the member to its new holder when its lease ran out mid-attempt', async () => {
    let now = START;
    const queue = new RedisRetryQueue({
      keyPrefix: 'test_queue',
      scope: 'Test',
      retryWindowMs: 6 * HOUR,
      now: () => now,
      attempt: async () => {
        // The attempt stalls past the lease; another machine claims the member.
        now += 11 * MINUTE;
        redis.strings.set('test_queue:lease:a', 'other-machine');
        await redis.zAdd('test_queue:pending', { score: now + 10 * MINUTE, value: 'a' });
        return 'done';
      },
    });
    await queue.enqueue('a');
    await queue.sweep();

    // Not removed from under the other machine, and its lease is untouched.
    expect(await redis.zScore('test_queue:pending', 'a')).toBe(now + 10 * MINUTE);
    expect(redis.strings.has('test_queue:meta:a')).toBe(true);
    expect(redis.strings.get('test_queue:lease:a')).toBe('other-machine');
  });

  it('gives each claim a full lease, counted from when it is claimed, not when the sweep began', async () => {
    const t = setup();
    await t.queue.enqueue('a');
    await t.queue.enqueue('b');
    const leases: number[] = [];
    t.attempt.mockImplementation(async (member: string) => {
      leases.push((await redis.zScore('test_queue:pending', member))! - t.now());
      t.advance(8 * MINUTE); // a slow attempt
      return 'done';
    });
    await t.queue.sweep();
    expect(leases).toEqual([10 * MINUTE, 10 * MINUTE]);
  });

  it('throws on enqueue when Redis is not configured', async () => {
    const { getRedisClient } = await import('../../src/utils/redis.js');
    vi.mocked(getRedisClient).mockResolvedValueOnce(null);
    await expect(setup().queue.enqueue('a')).rejects.toThrow('Redis is not configured');
  });
});
