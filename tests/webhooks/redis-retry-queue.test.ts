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

  it('throws on enqueue when Redis is not configured', async () => {
    const { getRedisClient } = await import('../../src/utils/redis.js');
    vi.mocked(getRedisClient).mockResolvedValueOnce(null);
    await expect(setup().queue.enqueue('a')).rejects.toThrow('Redis is not configured');
  });
});
