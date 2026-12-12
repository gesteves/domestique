import { describe, it, expect, beforeEach, vi } from 'vitest';
import { FakeRedis } from '../webhooks/fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', () => ({ getRedisClient: vi.fn(async () => redis) }));

import { createDatabase, migrateDatabase } from '../../src/db/index.js';
import { user } from '../../src/db/schema.js';
import { RoutineManager, type RoutineManagerOptions } from '../../src/users/routine-manager.js';
import { MAX_ROUTINES, RoutineStore } from '../../src/users/routines.js';
import { recordRoutineRun, routineRunKey } from '../../src/webhooks/routine-last-run.js';

const SECRET = 'a-long-random-test-secret-0123456789abcdef';
const URL_1 = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';
const URL_2 = 'https://api.anthropic.com/v1/claude_code/routines/trig_2/fire';
const upload = { name: 'Workout analysis', trigger: 'activity_uploaded' as const, sports: ['Ride'], waitForWhoop: true };

describe('RoutineManager', () => {
  let store: RoutineStore;
  let whoopUser: number | null;
  let make: (options?: Partial<RoutineManagerOptions>) => RoutineManager;

  beforeEach(async () => {
    redis.strings.clear();
    const db = createDatabase(':memory:');
    await migrateDatabase(db);
    const now = new Date();
    for (const id of ['u1', 'u2']) {
      await db.insert(user).values({ id, name: id, email: `${id}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
    }
    store = new RoutineStore(db, SECRET);
    whoopUser = null;
    make = (options = {}) =>
      new RoutineManager({
        routines: store,
        settings: { whoopUserId: async () => whoopUser },
        userId: 'u1',
        uploadsAvailable: true,
        whoopAvailable: true,
        ...options,
      });
  });

  it('says why a trigger is unavailable', async () => {
    expect(await make().triggerProblem('activity_uploaded')).toBeNull();
    expect(await make({ uploadsAvailable: false }).triggerProblem('activity_uploaded')).toBe('uploads_off');
    expect(await make({ whoopAvailable: false }).triggerProblem('whoop_recovery')).toBe('whoop_off');
    expect(await make().triggerProblem('whoop_sleep')).toBe('whoop_not_linked');
    whoopUser = 7;
    expect(await make().triggerProblem('whoop_sleep')).toBeNull();
  });

  it('adds a draft, and refuses a trigger the athlete cannot use', async () => {
    const manager = make();
    const saved = await manager.save(null, upload);
    expect(saved).toMatchObject({ status: 'saved', routine: { name: 'Workout analysis', needsSetup: true } });
    expect(await manager.save(null, { ...upload, trigger: 'whoop_recovery' })).toEqual({ status: 'unavailable', problem: 'whoop_not_linked' });

    const [overview] = await manager.list();
    expect(overview).toMatchObject({ status: 'needs_setup', lastRun: null });
  });

  it(`stops at ${MAX_ROUTINES} routines`, async () => {
    const manager = make();
    for (let i = 0; i < MAX_ROUTINES; i++) expect((await manager.save(null, upload)).status).toBe('saved');
    expect(await manager.save(null, upload)).toEqual({ status: 'limit' });
  });

  it("keeps a trigger a routine already has, even once it's unavailable", async () => {
    const saved = await make().save(null, { ...upload, url: URL_1, token: 'tok-1' });
    if (saved.status !== 'saved') throw new Error('not saved');
    const off = make({ uploadsAvailable: false });
    expect((await off.save(saved.routine.id, { ...upload, name: 'Renamed' })).status).toBe('saved');
    expect((await off.list())[0].status).toBe('trigger_unavailable');
  });

  it('clears the last run on a new trigger, URL or token, but not on a rename', async () => {
    whoopUser = 7;
    const manager = make();
    const saved = await manager.save(null, { ...upload, url: URL_1, token: 'tok-1' });
    if (saved.status !== 'saved') throw new Error('not saved');
    const id = saved.routine.id;
    const record = () => recordRoutineRun(id, { activityId: 'i1', at: '2026-12-12T10:00:00Z', outcome: 'rejected', status: 401 });

    await record();
    await manager.save(id, { ...upload, name: 'Renamed' });
    expect((await manager.overview(id))?.lastRun).toMatchObject({ outcome: 'rejected' });

    await manager.save(id, { ...upload, url: URL_2 });
    expect(redis.strings.has(routineRunKey(id))).toBe(false);

    await record();
    await manager.save(id, { ...upload, url: URL_2, token: 'tok-2' });
    expect(redis.strings.has(routineRunKey(id))).toBe(false);

    await record();
    await manager.save(id, { ...upload, trigger: 'whoop_sleep' });
    expect(redis.strings.has(routineRunKey(id))).toBe(false);
  });

  it('needs a token with a URL for a routine that has none it can use', async () => {
    const manager = make();
    const saved = await manager.save(null, upload);
    if (saved.status !== 'saved') throw new Error('not saved');
    expect(await manager.save(saved.routine.id, { ...upload, url: URL_1 })).toEqual({ status: 'token_needed' });
    expect((await manager.save(saved.routine.id, { ...upload, url: URL_1, token: 'tok' })).status).toBe('saved');
    expect((await manager.list())[0].status).toBe('active');
  });

  it("can't see, change or delete another athlete's routine", async () => {
    const other = await make({ userId: 'u2' }).save(null, upload);
    if (other.status !== 'saved') throw new Error('not saved');
    const manager = make();
    expect(await manager.get(other.routine.id)).toBeNull();
    expect(await manager.save(other.routine.id, upload)).toEqual({ status: 'not_found' });
    expect(await manager.setPaused(other.routine.id, true)).toBeNull();
    expect(await manager.delete(other.routine.id)).toBe(false);
    expect(await manager.list()).toEqual([]);
  });

  it('pauses, resumes and deletes, forgetting the last run', async () => {
    const manager = make();
    const saved = await manager.save(null, { ...upload, url: URL_1, token: 'tok-1' });
    if (saved.status !== 'saved') throw new Error('not saved');
    const id = saved.routine.id;

    expect((await manager.setPaused(id, true))?.paused).toBe(true);
    expect((await manager.overview(id))?.status).toBe('paused');
    expect((await manager.setPaused(id, false))?.paused).toBe(false);

    await recordRoutineRun(id, { activityId: 'i1', at: '2026-12-12T10:00:00Z', outcome: 'started' });
    expect(await manager.delete(id)).toBe(true);
    expect(redis.strings.has(routineRunKey(id))).toBe(false);
    expect(await manager.get(id)).toBeNull();
  });
});
