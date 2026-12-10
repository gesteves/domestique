import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer as createHttpServer, type Server } from 'http';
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
    validateToken: vi.fn((_req: any, _res: any, next: any) => next()),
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

import { createServer } from '../../src/server.js';
import { PENDING_KEY } from '../../src/webhooks/workout-analysis-queue.js';

describe('server wiring for the Whoop webhook', () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    redis.strings.clear();
    redis.zsets.clear();
    const app = await createServer({ port: 0 });
    server = createHttpServer(app);
    await new Promise<void>((resolve) => server.listen(0, () => resolve()));
    const address = server.address();
    base = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('verifies the HMAC over the raw body and queues the workout', async () => {
    // Odd spacing: a re-serialized JSON body would not match this signature.
    const body = `{ "user_id": ${USER_ID},  "id": "w-1", "type": "workout.updated", "trace_id": "t-1" }`;
    const ts = String(Date.now());
    const signature = createHmac('sha256', SECRET).update(ts).update(body).digest('base64');

    const response = await fetch(`${base}/webhooks/whoop`, {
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
    // The kicked sweep may already have dropped the not-found workout; either
    // way the webhook reached the queue.
    await vi.waitFor(() => expect(fakeWhoop.getWorkoutById).toHaveBeenCalledWith('w-1'));
    expect(await redis.zScore(PENDING_KEY, 'w-1')).toBeNull();
  });

  it('still parses JSON bodies on other routes', async () => {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
    });
    // The raw-body route is mounted first; /mcp must still get the parsed JSON.
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"result":{},"jsonrpc":"2.0","id":1');
  });
});
