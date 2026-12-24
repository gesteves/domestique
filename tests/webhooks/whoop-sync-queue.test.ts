import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from './fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

const syncWhoopEvent = vi.hoisted(() => vi.fn());
vi.mock('../../src/webhooks/whoop-intervals-sync.js', () => ({ syncWhoopEvent }));

import { ApiError } from '../../src/errors/index.js';
import {
  WhoopSyncQueue,
  WHOOP_SYNC_KEY_PREFIX,
  parseWhoopSyncMember,
  whoopSyncMember,
} from '../../src/webhooks/whoop-sync-queue.js';

const PENDING = `${WHOOP_SYNC_KEY_PREFIX}:pending`;
const START = Date.parse('2026-07-09T14:00:00Z');

describe('whoopSyncMember', () => {
  it('round-trips principal, type and ID', () => {
    const member = whoopSyncMember('user-1', 'sleep.updated', 'sleep-uuid');
    expect(member).toBe('user-1|sleep.updated|sleep-uuid');
    expect(parseWhoopSyncMember(member)).toEqual({ principalKey: 'user-1', type: 'sleep.updated', id: 'sleep-uuid' });
  });

  it('rejects a malformed member', () => {
    expect(parseWhoopSyncMember('w-1')).toBeNull();
    expect(parseWhoopSyncMember('a||b')).toBeNull();
    expect(parseWhoopSyncMember('a|b|c|d')).toBeNull();
  });
});

describe('WhoopSyncQueue', () => {
  let now: number;
  const owner = { intervals: { who: 'owner' }, whoop: {} };
  const friend = { intervals: { who: 'friend' }, whoop: {} };
  const resolveTarget = vi.fn(async (key: string) => (key === 'owner' ? owner : key === 'friend' ? friend : null));

  beforeEach(() => {
    redis.strings.clear();
    redis.zsets.clear();
    now = START;
    syncWhoopEvent.mockReset().mockResolvedValue('done');
    resolveTarget.mockClear();
  });

  const queue = () => new WhoopSyncQueue({ resolveTarget: resolveTarget as any, now: () => now });

  it("syncs each event with its own athlete's clients and the first-seen time", async () => {
    const q = queue();
    await q.enqueue('owner', 'recovery.updated', 'sleep-1');
    await q.enqueue('friend', 'workout.updated', 'w-2');
    now += 30_000;
    await q.sweep();

    expect(syncWhoopEvent.mock.calls).toEqual([
      [{ principalKey: 'owner', type: 'recovery.updated', id: 'sleep-1', firstSeenAt: START }, owner, now],
      [{ principalKey: 'friend', type: 'workout.updated', id: 'w-2', firstSeenAt: START }, friend, now],
    ]);
    expect(redis.zsets.get(PENDING)?.size).toBe(0);
  });

  it('drops an event when the athlete has no clients any more', async () => {
    const q = queue();
    await q.enqueue('gone', 'sleep.updated', 'sleep-1');
    await q.sweep();
    expect(syncWhoopEvent).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING, 'gone|sleep.updated|sleep-1')).toBeNull();
  });

  it('drops an event when Whoop refuses the link, and retries other errors', async () => {
    const q = queue();
    syncWhoopEvent.mockRejectedValueOnce(new ApiError('Reconnect Whoop', 'authentication', false, { operation: 'test' }, 'whoop'));
    await q.enqueue('owner', 'recovery.updated', 'sleep-1');
    await q.sweep();
    expect(redis.zsets.get(PENDING)?.size).toBe(0);

    syncWhoopEvent.mockRejectedValueOnce(new ApiError('Down', 'service_unavailable', true, { operation: 'test' }, 'whoop'));
    await q.enqueue('owner', 'recovery.updated', 'sleep-1');
    await q.sweep();
    expect(redis.zsets.get(PENDING)?.size).toBe(1);
  });

  it('drops a malformed member', async () => {
    await redis.zAdd(PENDING, { score: now, value: 'garbage' });
    await queue().sweep();
    expect(resolveTarget).not.toHaveBeenCalled();
    expect(await redis.zScore(PENDING, 'garbage')).toBeNull();
  });

  it('reschedules an event the sync asks to retry', async () => {
    syncWhoopEvent.mockResolvedValueOnce('retry');
    const q = queue();
    await q.enqueue('owner', 'workout.updated', 'w-1');
    await q.sweep();
    expect(await redis.zScore(PENDING, 'owner|workout.updated|w-1')).toBe(now + 60_000);
  });
});
