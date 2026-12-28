import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHmac } from 'crypto';
import { FakeRedis } from './fake-redis.js';

const SECRET = 'whoop-secret';
const USER_ID = 42;
const redis = new FakeRedis();
const fakeWhoop = {
  getUserId: vi.fn(async () => USER_ID),
  getWorkoutById: vi.fn(async () => ({ status: 'not_found' })),
};
const ENV = {
  INTERVALS_ATHLETE_ID: 'i1',
  INTERVALS_CLIENT_ID: 'client-id',
  INTERVALS_CLIENT_SECRET: 'client-secret',
  BETTER_AUTH_SECRET: 'a-long-random-test-secret-0123456789abcdef',
  BETTER_AUTH_URL: 'http://localhost:3000',
  DATABASE_PATH: ':memory:',
  WHOOP_CLIENT_ID: 'id',
  WHOOP_CLIENT_SECRET: SECRET,
  INTERVALS_WEBHOOK_SECRET: 'hook-secret',
  REDIS_URL: 'redis://fake',
};

vi.mock('../../src/utils/redis.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/redis.js')>()),
  getRedisClient: vi.fn(async () => redis),
}));

vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function () {
    return {
      getWhoopClient: () => fakeWhoop,
      getIntervalsClient: () => ({ getActivities: vi.fn(async () => []) }),
      getInstructions: () => 'Test instructions',
      registerTools: vi.fn(),
    };
  }),
}));

import { createApp, type DomestiqueApp } from '../../src/http/app.js';
import { createDatabase } from '../../src/db/index.js';
import { createAppFetch } from '../helpers/app-fetch.js';
import { ATHLETES, browser, signIn, stubFetch } from '../helpers/browser.js';
import { connectorToken, mcpRequest } from '../helpers/connector.js';
import { restoreEnv } from '../helpers/env.js';
import { PENDING_KEY } from '../../src/webhooks/routine-queue.js';
import { WHOOP_SYNC_KEY_PREFIX } from '../../src/webhooks/whoop-sync-queue.js';

describe('server wiring for the Whoop webhook', () => {
  const savedEnv = { ...process.env };
  let app: DomestiqueApp;
  let appFetch: ReturnType<typeof createAppFetch>;
  const base = 'http://localhost:3000';

  beforeEach(async () => {
    redis.strings.clear();
    redis.zsets.clear();
    vi.clearAllMocks();
    Object.assign(process.env, ENV);
    stubFetch();
    app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
  });

  afterEach(() => {
    app.routineQueue?.stop();
    app.whoopSyncQueue?.stop();
    vi.unstubAllGlobals();
    restoreEnv(savedEnv);
  });

  /** Deliver a signed `workout.updated`; the odd spacing would break a re-serialized body's signature. */
  function deliverWorkout() {
    const body = `{ "user_id": ${USER_ID},  "id": "w-1", "type": "workout.updated", "trace_id": "t-1" }`;
    const ts = String(Date.now());
    return appFetch(`${base}/webhooks/whoop`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-WHOOP-Signature': createHmac('sha256', SECRET).update(ts).update(body).digest('base64'),
        'X-WHOOP-Signature-Timestamp': ts,
      },
      body,
    });
  }

  it('verifies the HMAC over the raw body and queues the sync for the linked athlete, never the analysis', async () => {
    await signIn(browser(appFetch), 'owner');
    const owner = await app.web.directory.principalForAthlete(ATHLETES.owner.id);
    await app.web.settings.saveWhoopConnection(owner!.userId, USER_ID);

    const response = await deliverWorkout();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    // The sync queue has it, for the owner. This fake Intervals.icu client
    // can't serve the sync, so the entry waits for a retry.
    await vi.waitFor(async () => {
      expect(await redis.zScore(`${WHOOP_SYNC_KEY_PREFIX}:pending`, 'owner|workout.updated|w-1')).toBeGreaterThan(Date.now());
    });
    // The Intervals.icu webhook starts analyses; a Whoop workout never does.
    expect(redis.zsets.get(PENDING_KEY)?.size ?? 0).toBe(0);
    expect(fakeWhoop.getWorkoutById).not.toHaveBeenCalled();
  });

  it("acknowledges a Whoop user nobody linked, without asking Whoop who it is", async () => {
    const response = await deliverWorkout();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, ignored: true });
    expect(fakeWhoop.getUserId).not.toHaveBeenCalled();
    expect(redis.zsets.get(`${WHOOP_SYNC_KEY_PREFIX}:pending`)?.size ?? 0).toBe(0);
  });

  it('serves /mcp alongside the webhook', async () => {
    const token = await connectorToken(appFetch, 'owner');
    const response = await appFetch(`${base}/mcp`, mcpRequest('server/discover', `Bearer ${token}`));
    // Each route reads its own body; the webhook's raw read must not affect /mcp.
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"supportedVersions"');
  });
});
