import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHmac } from 'crypto';
import { FakeRedis } from './fake-redis.js';

const SECRET = 'whoop-secret';
const USER_ID = 42;
const redis = new FakeRedis();
const fakeWhoop = {
  getUserId: vi.fn(async () => USER_ID),
  getWorkoutById: vi.fn(async () => ({ status: 'not_found' })),
};

vi.mock('../../src/utils/redis.js', () => ({
  getRedisClient: vi.fn(async () => redis),
}));

vi.mock('../../src/auth/middleware.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/auth/middleware.js')>();
  return {
    ...actual,
    rejectInvalidToken: vi.fn(() => undefined),
    getConfig: vi.fn(() => ({
      port: 3000,
      mcpAuthToken: 'test-token',
      mcpAllowedOrigins: [],
      intervals: { apiKey: 'k', athleteId: 'a' },
      whoop: { accessToken: '', refreshToken: '', clientId: 'id', clientSecret: SECRET },
      workoutAnalysis: { url: 'https://routine.invalid/fire', token: 'routine-token' },
      trainerRoad: null,
    })),
  };
});

vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function () {
    return {
      getWhoopClient: () => fakeWhoop,
      getIntervalsClient: () => ({ getActivities: vi.fn(async () => []) }),
      registerTools: vi.fn(),
    };
  }),
}));

import { createApp } from '../../src/http/app.js';
import { createAppFetch } from '../helpers/app-fetch.js';
import { PENDING_KEY } from '../../src/webhooks/workout-analysis-queue.js';
import { WHOOP_SYNC_KEY_PREFIX } from '../../src/webhooks/whoop-sync-queue.js';

describe('server wiring for the Whoop webhook', () => {
  let appFetch: ReturnType<typeof createAppFetch>;
  const base = 'http://localhost';

  beforeEach(() => {
    redis.strings.clear();
    redis.zsets.clear();
    appFetch = createAppFetch(createApp());
  });

  it('verifies the HMAC over the raw body and queues the workout for the sync and the analysis', async () => {
    // Odd spacing: a re-serialized JSON body would not match this signature.
    const body = `{ "user_id": ${USER_ID},  "id": "w-1", "type": "workout.updated", "trace_id": "t-1" }`;
    const ts = String(Date.now());
    const signature = createHmac('sha256', SECRET).update(ts).update(body).digest('base64');

    const response = await appFetch(`${base}/webhooks/whoop`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WHOOP-Signature': signature,
        'X-WHOOP-Signature-Timestamp': ts,
      },
      body,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(fakeWhoop.getUserId).toHaveBeenCalled();
    // The webhook reached the queue: the kicked sweep looks the workout up,
    // finds it gone, and drops the entry. Wait for the drop itself; the lookup
    // happens before it, while the entry is still leased.
    await vi.waitFor(async () => {
      expect(fakeWhoop.getWorkoutById).toHaveBeenCalledWith('w-1');
      expect(await redis.zScore(PENDING_KEY, 'w-1')).toBeNull();
    });
    // The sync queue has it too, for the owner. This fake Intervals.icu
    // client can't serve the sync, so the entry waits for a retry.
    await vi.waitFor(async () => {
      expect(await redis.zScore(`${WHOOP_SYNC_KEY_PREFIX}:pending`, 'owner|workout.updated|w-1')).toBeGreaterThan(Date.now());
    });
  });

  it('serves /mcp alongside the webhook', async () => {
    const response = await appFetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
    });
    // Each route reads its own body; the webhook's raw read must not affect /mcp.
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"result":{},"jsonrpc":"2.0","id":1');
  });
});
