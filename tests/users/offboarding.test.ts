import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createAuth } from '../../src/auth/better-auth.js';
import { createDatabase, migrateDatabase, type Database } from '../../src/db/index.js';
import { account, routine, session, user, userSettings } from '../../src/db/schema.js';
import { UserDirectory } from '../../src/users/directory.js';
import { deleteAthleteData, type OffboardingDeps } from '../../src/users/offboarding.js';
import { RoutineStore } from '../../src/users/routines.js';

const redisDel = vi.fn(async (_key: string) => true);
vi.mock('../../src/utils/redis.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/redis.js')>()),
  redisDel: (key: string) => redisDel(key),
}));
const clearRoutineRun = vi.fn(async (_id: string) => {});
vi.mock('../../src/webhooks/routine-last-run.js', () => ({ clearRoutineRun: (id: string) => clearRoutineRun(id) }));

const SECRET = 'a-long-random-test-secret-0123456789abcdef';
const URL_1 = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';

describe('deleteAthleteData', () => {
  let db: Database;
  let directory: UserDirectory;
  let deps: OffboardingDeps;
  const whoopDisconnect = vi.fn(async () => {});
  const strideDisconnect = vi.fn(async () => {});
  const invalidate = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    db = createDatabase(':memory:');
    await migrateDatabase(db);
    const auth = createAuth({
      baseUrl: 'http://localhost:3000',
      secret: SECRET,
      db,
      intervals: { clientId: 'cid', clientSecret: 'csecret' },
      ownerAthleteId: 'i1',
    });
    directory = new UserDirectory(db, auth, '1');
    deps = {
      directory,
      routines: new RoutineStore(db, SECRET),
      whoopConnect: { disconnect: whoopDisconnect } as unknown as OffboardingDeps['whoopConnect'],
      strideConnect: { disconnect: strideDisconnect } as unknown as OffboardingDeps['strideConnect'],
      invalidate,
    };
  });

  async function addMember(userId: string, athleteId: string) {
    const now = new Date();
    await db.insert(user).values({ id: userId, name: userId, email: `${athleteId}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
    await db.insert(account).values({ id: `acct-${userId}`, accountId: athleteId, providerId: 'intervals', userId, accessToken: 'enc', createdAt: now, updatedAt: now });
    await db.insert(session).values({ id: `s-${userId}`, token: `t-${userId}`, userId, expiresAt: new Date(Date.now() + 86_400_000), createdAt: now, updatedAt: now });
    await db.insert(userSettings).values({ userId, trainerroadCalendarUrl: 'enc-url' });
  }

  it('deletes everything kept for a removed athlete, and leaves others alone', async () => {
    await addMember('u2', 'i2');
    await addMember('u3', 'i3');
    const task = await deps.routines.create('u2', { name: 'Debrief', trigger: 'activity_uploaded', sports: ['Run'], waitForWhoop: false, url: URL_1, token: 'tok' });

    expect(await deleteAthleteData(deps, 'i2')).toBe('deleted');

    const principal = { key: 'u2', userId: 'u2', athleteId: 'i2', isOwner: false };
    expect(whoopDisconnect).toHaveBeenCalledWith(principal);
    expect(strideDisconnect).toHaveBeenCalledWith(principal);
    expect(clearRoutineRun).toHaveBeenCalledWith(task.status === 'created' ? task.id : '');
    const keys = redisDel.mock.calls.map(([key]) => key);
    expect(keys).toEqual(expect.arrayContaining(['whoop:u2:refresh_token', 'stride:u2:access_token', 'garmin:u2:access_token', 'stride:u2:thresholds']));
    // Every key is the athlete's own: none of the owner's unscoped keys.
    expect(keys.every((key) => key.includes(':u2'))).toBe(true);
    expect(invalidate).toHaveBeenCalledWith('u2');

    // The cascades took the rest.
    expect(await db.select().from(user)).toEqual([expect.objectContaining({ id: 'u3' })]);
    expect((await db.select().from(account)).map((a) => a.userId)).toEqual(['u3']);
    expect((await db.select().from(session)).map((s) => s.userId)).toEqual(['u3']);
    expect((await db.select().from(userSettings)).map((s) => s.userId)).toEqual(['u3']);
    expect(await db.select().from(routine)).toEqual([]);
  });

  it('still deletes the account when Whoop or Redis fails', async () => {
    await addMember('u2', 'i2');
    whoopDisconnect.mockRejectedValueOnce(new Error('Whoop is down'));
    redisDel.mockRejectedValueOnce(new Error('Redis is down'));

    expect(await deleteAthleteData(deps, 'i2')).toBe('deleted');
    expect(await db.select().from(user)).toEqual([]);
  });

  it("refuses an invited athlete, the owner, and someone who never signed in", async () => {
    await addMember('u2', 'i2');
    await directory.addInvite('i2');
    await addMember('u1', 'i1');

    expect(await deleteAthleteData(deps, 'i2')).toBe('invited');
    expect(await deleteAthleteData(deps, 'i1')).toBe('owner');
    expect(await deleteAthleteData(deps, 'i9')).toBe('not_found');
    expect((await db.select().from(user)).map((u) => u.id).sort()).toEqual(['u1', 'u2']);
    expect(whoopDisconnect).not.toHaveBeenCalled();
  });
});
