import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, createHmac } from 'crypto';
import { createApp, type DomestiqueApp } from '../../src/http/app.js';
import { createDatabase } from '../../src/db/index.js';
import type { RoutineTarget, RoutineQueueDeps } from '../../src/webhooks/routine-queue.js';
import type { WhoopSyncQueueDeps } from '../../src/webhooks/whoop-sync-queue.js';
import { createAppFetch } from '../helpers/app-fetch.js';
import { ATHLETES, TEST_BASE_URL as BASE, browser, signIn, stubFetch, type Browser } from '../helpers/browser.js';

// Registries record the config they were built with.
const registryConfigs = vi.hoisted(() => [] as Array<Record<string, any>>);
vi.mock('../../src/tools/index.js', () => ({
  ToolRegistry: vi.fn().mockImplementation(function (config: Record<string, any>) {
    registryConfigs.push(config);
    return {
      // The owner's Whoop user is 100 (whoopUsers below).
      getStrideClient: vi.fn(() => (config.stride ? { tokenScope: config.stride.tokenScope } : null)),
      getWhoopClient: vi.fn(() => (config.whoop ? { tokenScope: config.whoop.tokenScope, getUserId: async () => 100 } : null)),
      getIntervalsClient: vi.fn(() => ({ athleteId: config.intervals.athleteId })),
      registerTools: vi.fn(),
    };
  }),
}));

// The queue is Redis-backed: capture its dependencies and what's enqueued.
const queue = vi.hoisted(() => ({
  deps: null as RoutineQueueDeps | null,
  enqueue: vi.fn(),
  enqueueActivity: vi.fn(),
  enqueueWhoop: vi.fn(),
  nudgeAthlete: vi.fn(),
  kick: vi.fn(),
}));
vi.mock('../../src/webhooks/routine-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/webhooks/routine-queue.js')>();
  return {
    ...actual,
    RoutineQueue: vi.fn().mockImplementation(function (deps: RoutineQueueDeps) {
      queue.deps = deps;
      return {
        enqueue: queue.enqueue,
        enqueueActivity: queue.enqueueActivity,
        enqueueWhoop: queue.enqueueWhoop,
        nudgeAthlete: queue.nudgeAthlete,
        kick: queue.kick,
        start: vi.fn(),
        stop: vi.fn(),
      };
    }),
  };
});

// The Whoop sync queue too.
const syncQueue = vi.hoisted(() => ({
  deps: null as WhoopSyncQueueDeps | null,
  enqueue: vi.fn(),
  kick: vi.fn(),
}));
vi.mock('../../src/webhooks/whoop-sync-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/webhooks/whoop-sync-queue.js')>();
  return {
    ...actual,
    WhoopSyncQueue: vi.fn().mockImplementation(function (deps: WhoopSyncQueueDeps) {
      syncQueue.deps = deps;
      return { enqueue: syncQueue.enqueue, kick: syncQueue.kick, start: vi.fn(), stop: vi.fn() };
    }),
  };
});

// And the Stride sync queue.
const strideSync = vi.hoisted(() => ({
  deps: null as import('../../src/webhooks/stride-sync-queue.js').StrideSyncQueueDeps | null,
  enqueue: vi.fn(),
  kick: vi.fn(),
}));
vi.mock('../../src/webhooks/stride-sync-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/webhooks/stride-sync-queue.js')>();
  return {
    ...actual,
    StrideSyncQueue: vi.fn().mockImplementation(function (deps: import('../../src/webhooks/stride-sync-queue.js').StrideSyncQueueDeps) {
      strideSync.deps = deps;
      return { enqueue: strideSync.enqueue, kick: strideSync.kick, start: vi.fn(), stop: vi.fn() };
    }),
  };
});

// Whoop tokens live in Redis.
const redis = vi.hoisted(() => ({
  storeWhoopTokens: vi.fn(async () => ({ success: true, version: 1 })),
  getWhoopAccessToken: vi.fn(async () => ({ token: 'whoop-access', expiresAt: Date.now() + 3_600_000 })),
  deleteWhoopTokens: vi.fn(async () => {}),
  // Stride's tokens go through the generic helpers.
  storeTokens: vi.fn(async () => ({ success: true, version: 1 })),
  deleteTokens: vi.fn(async () => {}),
}));
vi.mock('../../src/utils/redis.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/redis.js')>()),
  ...redis,
}));

const OWNER_ROUTINE = 'https://api.anthropic.com/v1/claude_code/routines/trig_owner/fire';
const FRIEND_ROUTINE = 'https://api.anthropic.com/v1/claude_code/routines/trig_friend/fire';
const ENV = {
  INTERVALS_ATHLETE_ID: 'i1',
  INTERVALS_CLIENT_ID: 'client-id',
  INTERVALS_CLIENT_SECRET: 'client-secret',
  BETTER_AUTH_SECRET: 'a-long-random-test-secret-0123456789abcdef',
  BETTER_AUTH_URL: BASE,
  DATABASE_PATH: ':memory:',
  INTERVALS_WEBHOOK_SECRET: 'hook-secret',
  WHOOP_CLIENT_ID: 'whoop-client',
  WHOOP_CLIENT_SECRET: 'whoop-secret',
  STRIDE_CLIENT_ID: 'stride-client',
  STRIDE_CLIENT_SECRET: 'stride-secret',
};
/** Retired variables: set, to show nothing reads them any more. */
const RETIRED_ENV = {
  MCP_AUTH_TOKEN: 'legacy-token',
  INTERVALS_API_KEY: 'owner-api-key',
  TRAINERROAD_CALENDAR_URL: 'https://www.trainerroad.com/app/calendar/ical/owner-env',
  WORKOUT_ANALYSIS_ROUTINE_URL: OWNER_ROUTINE,
  WORKOUT_ANALYSIS_ROUTINE_TOKEN: 'owner-env-token',
  STRIDE_API_TOKEN: 'stride_pat_owner',
};

/** Whoop's token and profile endpoints; the code names the Whoop user. */
const whoopUsers: Record<string, number> = { 'friend-code': 200, 'owner-code': 100, 'taken-code': 100 };
function whoopApi(url: string, init?: RequestInit): Response | undefined {
  if (url === 'https://api.prod.whoop.com/oauth/oauth2/token') {
    const code = new URLSearchParams(String(init?.body ?? '')).get('code') ?? '';
    if (!(code in whoopUsers)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({ access_token: `access-${code}`, refresh_token: `refresh-${code}`, expires_in: 3600 });
  }
  if (url === 'https://api.prod.whoop.com/developer/v2/user/profile/basic') {
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    return Response.json({ user_id: whoopUsers[auth.replace('Bearer access-', '')] });
  }
  if (url === 'https://api.prod.whoop.com/developer/v2/user/access') return new Response(null, { status: 204 });
  return strideApi(url, init);
}

/** Stride's token and athlete endpoints; the code names the Stride athlete. */
const strideAthletes: Record<string, string> = { 'friend-code': 'usr_friend', 'owner-code': 'usr_owner', 'taken-code': 'usr_owner' };
const strideTokenRequests: URLSearchParams[] = [];
function strideApi(url: string, init?: RequestInit): Response | undefined {
  if (url === 'https://api.stride.is/oauth/token') {
    const body = new URLSearchParams(String(init?.body ?? ''));
    strideTokenRequests.push(body);
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Basic ${Buffer.from('stride-client:stride-secret').toString('base64')}`) {
      return Response.json({ error: 'invalid_client' }, { status: 401 });
    }
    const code = body.get('code') ?? '';
    if (!(code in strideAthletes) || !body.get('code_verifier')) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    return Response.json({ access_token: `access-${code}`, refresh_token: `refresh-${code}`, expires_in: 3600 });
  }
  if (url === 'https://api.stride.is/v1/athlete') {
    const auth = new Headers(init?.headers).get('authorization') ?? '';
    return Response.json({ id: strideAthletes[auth.replace('Bearer access-', '')], timezone: 'America/Denver' });
  }
  return undefined;
}

describe('per-athlete integrations', () => {
  const savedEnv = { ...process.env };
  let app: DomestiqueApp;
  let appFetch: ReturnType<typeof createAppFetch>;
  let fetchStub: ReturnType<typeof stubFetch>;

  beforeEach(async () => {
    Object.assign(process.env, ENV, RETIRED_ENV);
    registryConfigs.length = 0;
    vi.clearAllMocks();
    fetchStub = stubFetch(whoopApi);
    app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...savedEnv };
  });

  /** Sign the friend in (inviting them first); returns their browser and user ID. */
  async function signInFriend(): Promise<{ b: Browser; userId: string }> {
    await app.web.directory.addInvite(ATHLETES.friend.id);
    const b = browser(appFetch);
    await signIn(b, 'friend');
    const principal = await app.web.directory.principalForAthlete(ATHLETES.friend.id);
    return { b, userId: principal!.userId };
  }

  /** Sign the owner in; returns their browser and user ID. */
  async function signInOwner(): Promise<{ b: Browser; userId: string }> {
    const b = browser(appFetch);
    await signIn(b, 'owner');
    const principal = await app.web.directory.principalForAthlete(ATHLETES.owner.id);
    return { b, userId: principal!.userId };
  }

  const resolveTarget = (key: string) => queue.deps!.resolveTarget(key) as Promise<RoutineTarget | null>;

  describe('tools', () => {
    it("builds a friend's tools from their own settings, with their own Redis scopes", async () => {
      const { userId } = await signInFriend();
      const settings = app.web.settings;
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      await settings.setTrainerRoadCalendarUrl(userId, 'https://www.trainerroad.com/app/calendar/ical/friend');
      await settings.setGarminApiKey(userId, 'friend-garmin-key');

      await resolveTarget(userId);
      expect(registryConfigs.at(-1)).toMatchObject({
        intervals: { athleteId: 'i2', accessToken: 'icu-i2' },
        trainerroad: { calendarUrl: 'https://www.trainerroad.com/app/calendar/ical/friend', cacheScope: userId },
        garmin: { apiKey: 'friend-garmin-key', tokenScope: userId },
        whoop: null,
      });

      // Linking Whoop rebuilds their tools with Whoop, under their scope.
      await settings.saveWhoopConnection(userId, 200);
      app.web.invalidate(userId);
      await resolveTarget(userId);
      expect(registryConfigs.at(-1)!.whoop).toMatchObject({ clientId: 'whoop-client', tokenScope: userId });
    });

    it("builds a friend's tools with Stride once they link it, under their scope", async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });

      await resolveTarget(userId);
      // Not linked yet; and never the owner's personal token from the environment.
      expect(registryConfigs.at(-1)!.stride).toBeNull();

      await app.web.settings.saveStrideConnection(userId, 'usr_friend');
      app.web.invalidate(userId);
      await resolveTarget(userId);
      expect(registryConfigs.at(-1)!.stride).toEqual({
        oauth: { clientId: 'stride-client', clientSecret: 'stride-secret' },
        tokenScope: userId,
      });
    });

    it("gives a friend none of the owner's TrainerRoad or Whoop", async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });

      await resolveTarget(userId);

      expect(registryConfigs.at(-1)).toMatchObject({ trainerroad: null, garmin: null, whoop: null });
    });

    it('has no tools for the owner before they sign in, whatever the environment says', async () => {
      expect(await resolveTarget('owner')).toBeNull();
      expect(registryConfigs).toHaveLength(0);
    });

    it("builds the owner's tools from their saved settings, under the original Redis keys", async () => {
      const { userId } = await signInOwner();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: OWNER_ROUTINE, token: 'owner-token' });

      await resolveTarget('owner');
      // Signed in but nothing saved: no TrainerRoad, and no Whoop until it's linked.
      expect(registryConfigs.at(-1)).toMatchObject({
        intervals: { athleteId: 'i1', accessToken: 'icu-i1' },
        trainerroad: null,
        whoop: null,
      });

      await app.web.settings.setTrainerRoadCalendarUrl(userId, 'https://www.trainerroad.com/app/calendar/ical/saved');
      await app.web.settings.setGarminApiKey(userId, 'owner-garmin-key');
      await app.web.settings.saveWhoopConnection(userId, 100);
      app.web.invalidate('owner');
      const target = await resolveTarget('owner');

      expect(registryConfigs.at(-1)).toMatchObject({
        trainerroad: { calendarUrl: 'https://www.trainerroad.com/app/calendar/ical/saved', cacheScope: undefined },
        garmin: { apiKey: 'owner-garmin-key', tokenScope: undefined },
        whoop: { clientId: 'whoop-client', tokenScope: undefined },
      });
      expect(target?.routines).toHaveLength(1);
    });

    it("gives each athlete routine tools for their own routines only, and never starts a draft", async () => {
      const { userId } = await signInFriend();
      const owner = await signInOwner();
      await app.web.routines.create(owner.userId, { name: 'Owner analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: OWNER_ROUTINE, token: 'owner-token' });
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });

      await resolveTarget(userId);
      const settings = registryConfigs.at(-1)!.settings;
      expect(settings.baseUrl).toBe(ENV.BETTER_AUTH_URL);
      expect(settings.intervals.athleteId).toBe('i2');

      // A routine added through the tools is the friend's, and a draft.
      const saved = await settings.routines.save(null, { name: 'Check-in', trigger: 'activity_uploaded', sports: ['Run'], waitForWhoop: false });
      expect(saved).toMatchObject({ status: 'saved', routine: { name: 'Check-in', needsSetup: true, url: null } });
      expect((await settings.routines.list()).map((r: { routine: { name: string } }) => r.routine.name)).toEqual(['Workout analysis', 'Check-in']);
      expect((await app.web.routines.list(owner.userId)).map((r) => r.name)).toEqual(['Owner analysis']);

      // No trigger starts it until the friend adds its URL and token.
      app.web.invalidate(userId);
      expect((await resolveTarget(userId))?.routines.map((r) => r.name)).toEqual(['Workout analysis']);
    });

    it('rebuilds the tools when a tool saves or removes the TrainerRoad calendar', async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      await resolveTarget(userId);
      const built = registryConfigs.length;
      const { trainerRoad } = registryConfigs.at(-1)!.settings;

      await trainerRoad.save('https://www.trainerroad.com/app/calendar/ical/friend');
      await resolveTarget(userId);
      expect(registryConfigs).toHaveLength(built + 1);
      expect(registryConfigs.at(-1)!.trainerroad).toMatchObject({ calendarUrl: 'https://www.trainerroad.com/app/calendar/ical/friend' });

      expect(await trainerRoad.remove()).toBe(true);
      expect(await trainerRoad.remove()).toBe(false);
      await resolveTarget(userId);
      expect(registryConfigs.at(-1)!.trainerroad).toBeNull();
    });
  });

  describe('workout analysis', () => {
    it("targets each athlete's own routine, and nobody without one", async () => {
      const { userId } = await signInFriend();
      expect(await resolveTarget(userId)).toBeNull();

      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      const target = await resolveTarget(userId);
      expect(target?.intervals).toEqual({ athleteId: 'i2' });
      // No Whoop linked: nothing to wait for.
      expect(target?.whoop).toBeNull();
      // Bare Whoop workout IDs are single-user mode's.
      expect(queue.deps!.whoopWorkouts).toBe(false);

      // The routine fires at the friend's URL with the friend's token.
      fetchStub.mockImplementationOnce(async () => new Response(null, { status: 200 }));
      await target!.routines[0].client.fire('Intervals.icu activity i100 was uploaded.');
      const [url, init] = fetchStub.mock.calls.at(-1)!;
      expect(String(url)).toBe(FRIEND_ROUTINE);
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer friend-token');
    });

    it('drops an athlete whose invite was withdrawn', async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      await app.web.directory.removeInvite(ATHLETES.friend.id);

      expect(await resolveTarget(userId)).toBeNull();
      expect(await resolveTarget('no-such-user')).toBeNull();
    });

    it("gives the analysis the athlete's Whoop, so it can wait for the score", async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      await app.web.settings.saveWhoopConnection(userId, 200);
      app.web.invalidate(userId);

      expect((await resolveTarget(userId))?.whoop).toMatchObject({ tokenScope: userId });
    });

    it("drops an athlete's cached tools when their app scope changes", async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      await resolveTarget(userId);
      const before = registryConfigs.length;
      const res = await appFetch(`${BASE}/webhooks/intervals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: 'i2', type: 'APP_SCOPE_CHANGED', scope: 'ACTIVITY:READ' }] }),
      });
      expect(res.status).toBe(200);

      // Built afresh on the next use.
      await resolveTarget(userId);
      expect(registryConfigs.length).toBe(before + 1);
    });

    it("doesn't queue uploads for an athlete whose only routines are Whoop's", async () => {
      const { userId } = await signInFriend();
      await app.web.routines.create(userId, {
        name: 'Morning check-in',
        trigger: 'whoop_recovery',
        sports: [],
        url: FRIEND_ROUTINE,
        token: 'friend-token',
      });
      await appFetch(`${BASE}/webhooks/intervals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: 'i2', type: 'ACTIVITY_UPLOADED', activity: { id: 'i200' } }] }),
      });
      expect(queue.enqueueActivity).not.toHaveBeenCalled();
    });

    it('skips paused routines, and queues nothing for an athlete whose routines are all paused', async () => {
      const { userId } = await signInFriend();
      const deliver = (activityId: string) =>
        appFetch(`${BASE}/webhooks/intervals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: 'i2', type: 'ACTIVITY_UPLOADED', activity: { id: activityId } }] }),
        });
      const created = await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      if (created.status !== 'created') throw new Error('not created');
      await app.web.routines.setPaused(userId, created.id, true);

      expect(await resolveTarget(userId)).toBeNull();
      await deliver('i200');
      expect(queue.enqueueActivity).not.toHaveBeenCalled();

      // Another routine still runs; the paused one stays out of it.
      await app.web.routines.create(userId, { name: 'Ride notes', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: false, url: FRIEND_ROUTINE, token: 'friend-token' });
      expect((await resolveTarget(userId))?.routines.map((r) => r.name)).toEqual(['Ride notes']);

      // Resumed, it's back.
      await app.web.routines.setPaused(userId, created.id, false);
      expect((await resolveTarget(userId))?.routines.map((r) => r.name)).toEqual(['Workout analysis', 'Ride notes']);
      await deliver('i201');
      expect(queue.enqueueActivity.mock.calls).toEqual([[userId, 'i201']]);
    });

    it('queues uploads from an athlete with Stride and no routine, so their intervals come from the plan', async () => {
      const { userId } = await signInFriend();
      await app.web.settings.saveStrideConnection(userId, 'usr_friend');
      app.web.invalidate(userId);

      await appFetch(`${BASE}/webhooks/intervals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: 'i2', type: 'ACTIVITY_UPLOADED', activity: { id: 'i200' } }] }),
      });

      expect(queue.enqueueActivity.mock.calls).toEqual([[userId, 'i200']]);
      const target = await resolveTarget(userId);
      expect(target?.routines).toEqual([]);
      expect(target?.stampPlan).toEqual(expect.any(Function));
    });

    it('queues uploads from athletes who have a routine', async () => {
      const { userId } = await signInFriend();
      const deliver = (athleteId: string, activityId: string) =>
        appFetch(`${BASE}/webhooks/intervals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: athleteId, type: 'ACTIVITY_UPLOADED', activity: { id: activityId } }] }),
        });

      await deliver('i2', 'i200');
      // The owner has no routine in settings; the single-user env routine doesn't count in sign-in mode.
      await deliver('i1', 'i099');
      expect(queue.enqueueActivity).not.toHaveBeenCalled();

      await app.web.routines.create(userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FRIEND_ROUTINE, token: 'friend-token' });
      const owner = await signInOwner();
      await app.web.routines.create(owner.userId, { name: 'Workout analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: OWNER_ROUTINE, token: 'owner-token' });
      await deliver('i2', 'i201');
      await deliver('i1', 'i100');
      expect(queue.enqueueActivity.mock.calls).toEqual([
        [userId, 'i201'],
        ['owner', 'i100'],
      ]);
    });
  });

  describe('Whoop webhook', () => {
    /** Deliver a signed Whoop event for a Whoop user. */
    function deliver(whoopUserId: number, type = 'sleep.updated', id = 'sleep-uuid') {
      const body = JSON.stringify({ user_id: whoopUserId, id, type, trace_id: `trace-${whoopUserId}-${type}` });
      const ts = String(Date.now());
      return appFetch(`${BASE}/webhooks/whoop`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-WHOOP-Signature': createHmac('sha256', 'whoop-secret').update(ts).update(body).digest('base64'),
          'X-WHOOP-Signature-Timestamp': ts,
        },
        body,
      });
    }

    it('queues the sync for the athlete who linked the Whoop user', async () => {
      const { userId } = await signInFriend();
      await app.web.settings.saveWhoopConnection(userId, 200);

      expect((await deliver(200)).status).toBe(200);
      expect((await deliver(200, 'workout.updated', 'workout-uuid')).status).toBe(200);

      expect(syncQueue.enqueue.mock.calls).toEqual([
        [userId, 'sleep.updated', 'sleep-uuid'],
        [userId, 'workout.updated', 'workout-uuid'],
      ]);
      // The Intervals.icu webhook starts the analysis, never Whoop; a
      // workout update only nudges analyses waiting for Whoop's score.
      expect(queue.enqueue).not.toHaveBeenCalled();
      expect(queue.enqueueActivity).not.toHaveBeenCalled();
      expect(queue.nudgeAthlete).toHaveBeenCalledExactlyOnceWith(userId);
    });

    it('queues scored recoveries and sleeps only for athletes with a routine for them', async () => {
      const { userId } = await signInFriend();
      await app.web.settings.saveWhoopConnection(userId, 200);

      expect((await deliver(200, 'recovery.updated', 'sleep-1')).status).toBe(200);
      expect(queue.enqueueWhoop).not.toHaveBeenCalled();

      await app.web.routines.create(userId, {
        name: 'Morning check-in',
        trigger: 'whoop_recovery',
        sports: [],
        url: FRIEND_ROUTINE,
        token: 'friend-token',
      });
      await deliver(200, 'recovery.updated', 'sleep-2');
      await deliver(200, 'sleep.updated', 'sleep-2');
      expect(queue.enqueueWhoop.mock.calls).toEqual([[userId, 'recovery', 'sleep-2']]);
      expect(queue.kick).toHaveBeenCalled();
      // The sync still gets every event.
      expect(syncQueue.enqueue).toHaveBeenCalledTimes(3);
    });

    it('still answers 200 when nudging the analysis fails', async () => {
      const { userId } = await signInFriend();
      await app.web.settings.saveWhoopConnection(userId, 200);
      queue.nudgeAthlete.mockRejectedValueOnce(new Error('Redis down'));

      expect((await deliver(200, 'workout.updated', 'workout-uuid')).status).toBe(200);
      expect(syncQueue.enqueue).toHaveBeenCalledExactlyOnceWith(userId, 'workout.updated', 'workout-uuid');
    });

    it('ignores a Whoop user nobody linked, and one whose athlete lost their invite', async () => {
      const { userId } = await signInFriend();
      await app.web.settings.saveWhoopConnection(userId, 200);
      await app.web.directory.removeInvite(ATHLETES.friend.id);

      for (const whoopUserId of [200, 999]) {
        const res = await deliver(whoopUserId);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ ok: true, ignored: true });
      }
      expect(syncQueue.enqueue).not.toHaveBeenCalled();
    });

    it("ignores the owner's Whoop until they link it on the settings page, then routes it to them", async () => {
      const ignored = await deliver(100);
      expect(await ignored.json()).toEqual({ ok: true, ignored: true });
      expect(syncQueue.enqueue).not.toHaveBeenCalled();

      const { userId } = await signInOwner();
      await app.web.settings.saveWhoopConnection(userId, 100);

      expect((await deliver(100, 'workout.updated', 'workout-uuid')).status).toBe(200);
      expect(syncQueue.enqueue).toHaveBeenCalledExactlyOnceWith('owner', 'workout.updated', 'workout-uuid');
      expect(queue.enqueue).not.toHaveBeenCalled();
      expect(queue.enqueueActivity).not.toHaveBeenCalled();
    });

    it("targets the athlete's own Intervals.icu and Whoop, and nobody without Whoop", async () => {
      const { userId } = await signInFriend();
      expect(await syncQueue.deps!.resolveTarget(userId)).toBeNull();

      await app.web.settings.saveWhoopConnection(userId, 200);
      app.web.invalidate(userId);
      expect(await syncQueue.deps!.resolveTarget(userId)).toMatchObject({
        intervals: { athleteId: 'i2' },
        whoop: { tokenScope: userId },
      });
      // The owner hasn't signed in.
      expect(await syncQueue.deps!.resolveTarget('owner')).toBeNull();
      const owner = await signInOwner();
      await app.web.settings.saveWhoopConnection(owner.userId, 100);
      expect(await syncQueue.deps!.resolveTarget('owner')).toMatchObject({
        intervals: { athleteId: 'i1' },
        whoop: { tokenScope: undefined },
      });
      expect(await syncQueue.deps!.resolveTarget('no-such-user')).toBeNull();
    });
  });

  describe('Stride webhooks', () => {
    const sign = (body: string, secret = 'stride-hook-secret') => {
      const t = Math.floor(Date.now() / 1000);
      return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
    };
    const strideEvent = (overrides: Record<string, unknown> = {}) =>
      JSON.stringify({ id: 'evt_1', type: 'activity.updated', athlete_id: 'usr_friend', object_id: 'act_9', object_type: 'activity', occurred_at: '2026-12-14T18:00:00Z', ...overrides });
    const deliverIntervals = (type: string, activityId: string) =>
      appFetch(`${BASE}/webhooks/intervals`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: 'i2', type, activity: { id: activityId } }] }),
      });

    async function withWebhookSecret() {
      process.env.STRIDE_WEBHOOK_SECRET = 'stride-hook-secret';
      app = createApp({ database: createDatabase(':memory:') });
      await app.ready();
      appFetch = createAppFetch(app);
    }

    it("answers Stride's subscription check, even before the secret is set", async () => {
      const res = await appFetch(`${BASE}/webhooks/stride?hub.mode=subscribe&hub.challenge=c-42&hub.verify_token=v`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ 'hub.challenge': 'c-42' });

      const body = strideEvent();
      const res2 = await appFetch(`${BASE}/webhooks/stride`, { method: 'POST', headers: { 'Stride-Signature': sign(body) }, body });
      expect(res2.status).toBe(404);
    });

    it("queues a Stride session's RPE and feel for the athlete who connected it", async () => {
      await withWebhookSecret();
      const { userId } = await signInFriend();
      await app.web.settings.saveStrideConnection(userId, 'usr_friend');

      const body = strideEvent();
      const res = await appFetch(`${BASE}/webhooks/stride`, { method: 'POST', headers: { 'Stride-Signature': sign(body) }, body });
      expect(res.status).toBe(200);
      expect(strideSync.enqueue.mock.calls).toEqual([[userId, 'effort_from_stride', 'act_9']]);

      const stranger = strideEvent({ id: 'evt_2', athlete_id: 'usr_nobody' });
      await appFetch(`${BASE}/webhooks/stride`, { method: 'POST', headers: { 'Stride-Signature': sign(stranger) }, body: stranger });
      const forged = strideEvent({ id: 'evt_3' });
      const refused = await appFetch(`${BASE}/webhooks/stride`, { method: 'POST', headers: { 'Stride-Signature': sign(forged, 'wrong') }, body: forged });
      expect(refused.status).toBe(401);
      expect(strideSync.enqueue).toHaveBeenCalledOnce();
    });

    it('queues new and changed sessions for renaming, only for athletes who turned it on', async () => {
      await withWebhookSecret();
      const { userId } = await signInFriend();
      await app.web.settings.saveStrideConnection(userId, 'usr_friend');
      await app.web.settings.setStrideRenameSessions(userId, true);

      const body = strideEvent({ type: 'activity.created' });
      await appFetch(`${BASE}/webhooks/stride`, { method: 'POST', headers: { 'Stride-Signature': sign(body) }, body });
      expect(strideSync.enqueue.mock.calls).toEqual([
        [userId, 'effort_from_stride', 'act_9'],
        [userId, 'name', 'act_9'],
      ]);
    });

    it('queues every planned session for renaming when the athlete turns it on', async () => {
      const { userId } = await signInFriend();
      const principal = (await app.web.directory.principalForUser(userId))!;

      await app.web.renameStrideSessions(principal);

      expect(strideSync.enqueue.mock.calls).toEqual([[userId, 'names', 'all']]);
      expect(strideSync.kick).toHaveBeenCalled();
    });

    it('queues Intervals.icu uploads and updates for the Stride sync, only for athletes with Stride', async () => {
      const { userId } = await signInFriend();
      await deliverIntervals('ACTIVITY_UPDATED', 'i300');
      expect(strideSync.enqueue).not.toHaveBeenCalled();

      await app.web.settings.saveStrideConnection(userId, 'usr_friend');
      await deliverIntervals('ACTIVITY_UPDATED', 'i300');
      await deliverIntervals('ACTIVITY_UPLOADED', 'i301');

      expect(strideSync.enqueue.mock.calls).toEqual([
        [userId, 'effort_from_icu', 'i300'],
        [userId, 'effort_from_icu', 'i301'],
      ]);
      // Only the upload goes to the routine queue, for its intervals.
      expect(queue.enqueueActivity.mock.calls).toEqual([[userId, 'i301']]);
    });

    it('syncs the thresholds on a Stride metric or an Intervals.icu sport settings change', async () => {
      const deliverSettings = () =>
        appFetch(`${BASE}/webhooks/intervals`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ secret: 'hook-secret', events: [{ athlete_id: 'i2', type: 'SPORT_SETTINGS_UPDATED', sportSettings: [] }] }),
        });
      const { userId } = await signInFriend();
      await app.web.settings.saveStrideConnection(userId, 'usr_friend');
      // Not without Stride's webhook: the sync would only go one way.
      await deliverSettings();
      expect(strideSync.enqueue).not.toHaveBeenCalled();

      await withWebhookSecret();
      const again = await signInFriend();
      await app.web.settings.saveStrideConnection(again.userId, 'usr_friend');
      await deliverSettings();
      const metric = strideEvent({ id: 'evt_m', type: 'metric.created', object_id: 'met_1', object_type: 'metric' });
      await appFetch(`${BASE}/webhooks/stride`, { method: 'POST', headers: { 'Stride-Signature': sign(metric) }, body: metric });

      expect(strideSync.enqueue.mock.calls).toEqual([
        [again.userId, 'thresholds', 'all'],
        [again.userId, 'thresholds', 'all'],
      ]);
    });

    it("gives the sync the athlete's Intervals.icu and Stride, and nothing without Stride", async () => {
      const { userId } = await signInFriend();
      expect(await strideSync.deps!.resolveTarget(userId)).toBeNull();

      await app.web.settings.saveStrideConnection(userId, 'usr_friend');
      app.web.invalidate(userId);
      expect(await strideSync.deps!.resolveTarget(userId)).toMatchObject({ intervals: { athleteId: 'i2' }, stride: { tokenScope: userId } });
    });
  });

  describe('connecting Whoop', () => {
    /** Start the flow; returns the state Whoop would send back. */
    async function start(b: Browser): Promise<string> {
      const res = await b('/api/connect/whoop/start');
      expect(res.status).toBe(303);
      const location = new URL(res.headers.get('location')!);
      expect(location.origin + location.pathname).toBe('https://api.prod.whoop.com/oauth/oauth2/auth');
      expect(location.searchParams.get('redirect_uri')).toBe(`${BASE}/api/connect/whoop/callback`);
      expect(location.searchParams.get('scope')).toContain('offline');
      return location.searchParams.get('state')!;
    }

    const settingsStatus = (res: Response) => new URL(res.headers.get('location')!, BASE).searchParams.get('whoop');

    it('sends someone signed out to sign in', async () => {
      const res = await browser(appFetch)('/api/connect/whoop/start');
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/login');
    });

    it("links a friend's Whoop and stores the tokens under their scope", async () => {
      const { b, userId } = await signInFriend();
      const state = await start(b);

      const res = await b(`/api/connect/whoop/callback?code=friend-code&state=${state}`);

      expect(settingsStatus(res)).toBe('connected');
      expect(redis.storeWhoopTokens).toHaveBeenCalledWith(
        expect.objectContaining({ accessToken: 'access-friend-code', refreshToken: 'refresh-friend-code' }),
        userId
      );
      expect(await app.web.settings.whoopUserId(userId)).toBe(200);
      // The state is single-use.
      expect(b.cookies.has('domestique_whoop_state')).toBe(false);
    });

    it("stores the owner's tokens under the original keys", async () => {
      const b = browser(appFetch);
      await signIn(b, 'owner');
      const state = await start(b);

      await b(`/api/connect/whoop/callback?code=owner-code&state=${state}`);

      expect(redis.storeWhoopTokens).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'access-owner-code' }), undefined);
    });

    it("refuses a Whoop account another athlete already linked, without revoking the first athlete's access", async () => {
      const b = browser(appFetch);
      await signIn(b, 'owner');
      await b(`/api/connect/whoop/callback?code=owner-code&state=${await start(b)}`);

      const { b: friend, userId } = await signInFriend();
      const res = await friend(`/api/connect/whoop/callback?code=taken-code&state=${await start(friend)}`);

      expect(settingsStatus(res)).toBe('in_use');
      expect(await app.web.settings.whoopUserId(userId)).toBeNull();
      // Revoking ends the app's access for the whole Whoop account, the owner's link included.
      expect(fetchStub).not.toHaveBeenCalledWith('https://api.prod.whoop.com/developer/v2/user/access', expect.objectContaining({ method: 'DELETE' }));
    });

    it("doesn't keep a link whose tokens couldn't be saved", async () => {
      const { b, userId } = await signInFriend();
      vi.mocked(redis.storeWhoopTokens).mockResolvedValueOnce({ success: false } as never);

      const res = await b(`/api/connect/whoop/callback?code=friend-code&state=${await start(b)}`);

      expect(settingsStatus(res)).toBe('error');
      expect(await app.web.settings.whoopUserId(userId)).toBeNull();
    });

    it.each([
      ['a state that does not match', (state: string) => `code=friend-code&state=${state}x`, 'error'],
      ['no state', () => 'code=friend-code', 'error'],
      ['a refused grant', (state: string) => `error=access_denied&state=${state}`, 'denied'],
      ['a code Whoop rejects', (state: string) => `code=bad-code&state=${state}`, 'error'],
    ])('reports %s without linking', async (_label, query, status) => {
      const { b, userId } = await signInFriend();
      const state = await start(b);

      const res = await b(`/api/connect/whoop/callback?${query(state)}`);

      expect(settingsStatus(res)).toBe(status);
      expect(redis.storeWhoopTokens).not.toHaveBeenCalled();
      expect(await app.web.settings.whoopUserId(userId)).toBeNull();
    });

    it('disconnects: revokes, forgets the tokens and the link', async () => {
      const { b, userId } = await signInFriend();
      await b(`/api/connect/whoop/callback?code=friend-code&state=${await start(b)}`);
      const principal = await app.web.directory.principalForUser(userId);

      await app.web.whoopConnect!.disconnect(principal!);

      expect(redis.getWhoopAccessToken).toHaveBeenCalledWith(userId);
      expect(fetchStub).toHaveBeenCalledWith(
        'https://api.prod.whoop.com/developer/v2/user/access',
        expect.objectContaining({ method: 'DELETE', headers: { Authorization: 'Bearer whoop-access' } })
      );
      expect(redis.deleteWhoopTokens).toHaveBeenCalledWith(userId);
      expect(await app.web.settings.whoopUserId(userId)).toBeNull();
    });

    it("disconnects the owner too, from the original keys", async () => {
      const { b, userId } = await signInOwner();
      await b(`/api/connect/whoop/callback?code=owner-code&state=${await start(b)}`);
      const principal = await app.web.directory.principalForUser(userId);

      await app.web.whoopConnect!.disconnect(principal!);

      expect(redis.getWhoopAccessToken).toHaveBeenCalledWith(undefined);
      expect(redis.deleteWhoopTokens).toHaveBeenCalledWith(undefined);
      expect(await app.web.settings.whoopUserId(userId)).toBeNull();
    });
  });
});

describe('connecting Stride', () => {
  const savedEnv = { ...process.env };
  let app: DomestiqueApp;
  let appFetch: ReturnType<typeof createAppFetch>;

  beforeEach(async () => {
    Object.assign(process.env, ENV, RETIRED_ENV);
    vi.clearAllMocks();
    strideTokenRequests.length = 0;
    stubFetch(whoopApi);
    app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...savedEnv };
  });

  async function signInAs(who: 'owner' | 'friend'): Promise<{ b: Browser; userId: string }> {
    if (who === 'friend') await app.web.directory.addInvite(ATHLETES.friend.id);
    const b = browser(appFetch);
    await signIn(b, who);
    const principal = await app.web.directory.principalForAthlete(ATHLETES[who].id);
    return { b, userId: principal!.userId };
  }

  /** Start the flow; returns the state Stride would send back, and the PKCE challenge. */
  async function start(b: Browser): Promise<{ state: string; challenge: string }> {
    const res = await b('/api/connect/stride/start');
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://api.stride.is/oauth/authorize');
    expect(location.searchParams.get('redirect_uri')).toBe(`${BASE}/api/connect/stride/callback`);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('resource')).toBe('https://api.stride.is/v1');
    expect(location.searchParams.get('scope')).toContain('activities.write');
    return { state: location.searchParams.get('state')!, challenge: location.searchParams.get('code_challenge')! };
  }

  const settingsStatus = (res: Response) => new URL(res.headers.get('location')!, BASE).searchParams.get('stride');

  it('sends someone signed out to sign in', async () => {
    const res = await browser(appFetch)('/api/connect/stride/start');
    expect(res.headers.get('location')).toBe('/login');
  });

  it("links a friend's Stride with PKCE and stores the tokens under their scope", async () => {
    const { b, userId } = await signInAs('friend');
    const { state, challenge } = await start(b);

    const res = await b(`/api/connect/stride/callback?code=friend-code&state=${state}`);

    expect(settingsStatus(res)).toBe('connected');
    // The verifier sent with the code matches the challenge sent to the consent page.
    const verifier = strideTokenRequests.at(-1)!.get('code_verifier')!;
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(challenge);
    expect(redis.storeTokens).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: `stride:${userId}:refresh_token` }),
      expect.objectContaining({ accessToken: 'access-friend-code', refreshToken: 'refresh-friend-code' })
    );
    expect(await app.web.settings.strideAthleteId(userId)).toBe('usr_friend');
    expect(b.cookies.has('domestique_stride_state')).toBe(false);
  });

  it('syncs the thresholds after connecting, once the Stride webhook is set up', async () => {
    const { b } = await signInAs('friend');
    await b(`/api/connect/stride/callback?code=friend-code&state=${(await start(b)).state}`);
    expect(strideSync.enqueue).not.toHaveBeenCalled();

    process.env.STRIDE_WEBHOOK_SECRET = 'stride-hook-secret';
    app = createApp({ database: createDatabase(':memory:') });
    await app.ready();
    appFetch = createAppFetch(app);
    const again = await signInAs('friend');
    await again.b(`/api/connect/stride/callback?code=friend-code&state=${(await start(again.b)).state}`);
    expect(strideSync.enqueue).toHaveBeenCalledWith(again.userId, 'thresholds', 'all');
  });

  it("stores the owner's tokens under unscoped keys", async () => {
    const { b } = await signInAs('owner');
    await b(`/api/connect/stride/callback?code=owner-code&state=${(await start(b)).state}`);

    expect(redis.storeTokens).toHaveBeenCalledWith(
      expect.objectContaining({ refreshToken: 'stride:refresh_token' }),
      expect.objectContaining({ accessToken: 'access-owner-code' })
    );
  });

  it('refuses a Stride account another athlete already linked', async () => {
    const owner = await signInAs('owner');
    await owner.b(`/api/connect/stride/callback?code=owner-code&state=${(await start(owner.b)).state}`);

    const { b, userId } = await signInAs('friend');
    const res = await b(`/api/connect/stride/callback?code=taken-code&state=${(await start(b)).state}`);

    expect(settingsStatus(res)).toBe('in_use');
    expect(await app.web.settings.strideAthleteId(userId)).toBeNull();
  });

  it("doesn't keep a link whose tokens couldn't be saved", async () => {
    const { b, userId } = await signInAs('friend');
    vi.mocked(redis.storeTokens).mockResolvedValueOnce({ success: false } as never);

    const res = await b(`/api/connect/stride/callback?code=friend-code&state=${(await start(b)).state}`);

    expect(settingsStatus(res)).toBe('error');
    expect(await app.web.settings.strideAthleteId(userId)).toBeNull();
  });

  it.each([
    ['a state that does not match', (state: string) => `code=friend-code&state=${state}x`, 'error'],
    ['no state', () => 'code=friend-code', 'error'],
    ['a refused grant', (state: string) => `error=access_denied&state=${state}`, 'denied'],
    ['a code Stride rejects', (state: string) => `code=bad-code&state=${state}`, 'error'],
  ])('reports %s without linking', async (_label, query, status) => {
    const { b, userId } = await signInAs('friend');
    const { state } = await start(b);

    const res = await b(`/api/connect/stride/callback?${query(state)}`);

    expect(settingsStatus(res)).toBe(status);
    expect(redis.storeTokens).not.toHaveBeenCalled();
    expect(await app.web.settings.strideAthleteId(userId)).toBeNull();
  });

  it('disconnects: forgets the tokens and the link', async () => {
    const { b, userId } = await signInAs('friend');
    await b(`/api/connect/stride/callback?code=friend-code&state=${(await start(b)).state}`);
    const principal = await app.web.directory.principalForUser(userId);

    await app.web.strideConnect!.disconnect(principal!);

    expect(redis.deleteTokens).toHaveBeenCalledWith(expect.objectContaining({ accessToken: `stride:${userId}:access_token` }));
    expect(await app.web.settings.strideAthleteId(userId)).toBeNull();
  });

  it('answers 404 without a Stride app', async () => {
    delete process.env.STRIDE_CLIENT_ID;
    const fetchWithout = createAppFetch(createApp({ database: createDatabase(':memory:') }));
    expect((await fetchWithout(`${BASE}/api/connect/stride/start`)).status).toBe(404);
    expect((await fetchWithout(`${BASE}/api/connect/stride/callback`)).status).toBe(404);
  });
});

describe('connecting Whoop without Whoop configured', () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('answers 404', async () => {
    Object.assign(process.env, ENV);
    delete process.env.WHOOP_CLIENT_ID;
    const appFetch = createAppFetch(createApp({ database: createDatabase(':memory:') }));
    expect((await appFetch(`${BASE}/api/connect/whoop/start`)).status).toBe(404);
    expect((await appFetch(`${BASE}/api/connect/whoop/callback`)).status).toBe(404);
  });
});
