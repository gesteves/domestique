import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase, migrateDatabase, type Database } from '../../src/db/index.js';
import { user, userSettings } from '../../src/db/schema.js';
import { UserSettingsStore, parseTrainerRoadCalendarUrl } from '../../src/users/settings.js';

const SECRET = 'a-long-random-test-secret-0123456789abcdef';
const FEED = 'https://www.trainerroad.com/app/calendar/ical/secret-feed-token';

describe('UserSettingsStore', () => {
  let db: Database;
  let store: UserSettingsStore;

  beforeEach(async () => {
    db = createDatabase(':memory:');
    await migrateDatabase(db);
    const now = new Date();
    for (const id of ['u1', 'u2']) {
      await db.insert(user).values({ id, name: id, email: `${id}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
    }
    store = new UserSettingsStore(db, SECRET);
  });

  it('is empty for an athlete with no settings', async () => {
    expect(await store.get('u1')).toEqual({ trainerroadCalendarUrl: null, garminApiKey: null });
  });

  it('saves, reads and removes the TrainerRoad feed, encrypted at rest', async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);

    expect((await store.get('u1')).trainerroadCalendarUrl).toBe(FEED);
    const [row] = await db.select().from(userSettings);
    expect(row.trainerroadCalendarUrl).not.toContain('secret-feed-token');

    await store.setTrainerRoadCalendarUrl('u1', null);
    expect((await store.get('u1')).trainerroadCalendarUrl).toBeNull();
  });

  it("keeps athletes' settings apart", async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    expect((await store.get('u2')).trainerroadCalendarUrl).toBeNull();
  });

  it('reads a feed encrypted with another secret as unset, instead of failing', async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    expect(await new UserSettingsStore(db, 'another-secret-0123456789abcdefghij').get('u1')).toEqual({
      trainerroadCalendarUrl: null,
      garminApiKey: null,
    });
  });

  it('saves, reads and removes the Garmin API key, encrypted at rest, beside the TrainerRoad feed', async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    await store.setGarminApiKey('u1', 'garmin-secret-key');

    expect(await store.get('u1')).toEqual({ trainerroadCalendarUrl: FEED, garminApiKey: 'garmin-secret-key' });
    const [row] = await db.select().from(userSettings);
    expect(row.garminApiKey).not.toContain('garmin-secret-key');
    expect((await store.get('u2')).garminApiKey).toBeNull();

    await store.setGarminApiKey('u1', null);
    expect(await store.get('u1')).toEqual({ trainerroadCalendarUrl: FEED, garminApiKey: null });
  });

  it('keeps the rename switch on the Stride link, off until turned on', async () => {
    expect(await store.setStrideRenameSessions('u1', true)).toBe(false);
    expect(await store.strideRenameSessions('u1')).toBe(false);

    await store.saveStrideConnection('u1', 'usr_a');
    expect(await store.strideRenameSessions('u1')).toBe(false);
    expect(await store.setStrideRenameSessions('u1', true)).toBe(true);
    expect(await store.strideRenameSessions('u1')).toBe(true);

    // Reconnecting keeps it; disconnecting turns it off.
    await store.saveStrideConnection('u1', 'usr_a');
    expect(await store.strideRenameSessions('u1')).toBe(true);
    await store.removeStrideConnection('u1');
    expect(await store.strideRenameSessions('u1')).toBe(false);
  });

  it('links each Stride account to one athlete', async () => {
    expect(await store.strideAthleteId('u1')).toBeNull();
    expect(await store.strideConnectedAt('u1')).toBeNull();
    const before = Date.now();
    await store.saveStrideConnection('u1', 'usr_a');
    expect(await store.strideAthleteId('u1')).toBe('usr_a');
    expect((await store.strideConnectedAt('u1'))!.getTime()).toBeGreaterThanOrEqual(before);
    expect(await store.userForStrideAthlete('usr_a')).toBe('u1');
    await expect(store.saveStrideConnection('u2', 'usr_a')).rejects.toThrow();

    await store.saveStrideConnection('u1', 'usr_b');
    expect(await store.userForStrideAthlete('usr_a')).toBeNull();
    await store.removeStrideConnection('u1');
    expect(await store.strideAthleteId('u1')).toBeNull();
  });

  it('links each Whoop account to one athlete', async () => {
    expect(await store.whoopUserId('u1')).toBeNull();

    expect(await store.whoopConnectedAt('u1')).toBeNull();
    const before = Date.now();
    await store.saveWhoopConnection('u1', 42);
    expect(await store.whoopUserId('u1')).toBe(42);
    expect((await store.whoopConnectedAt('u1'))!.getTime()).toBeGreaterThanOrEqual(before);
    expect(await store.userForWhoopUser(42)).toBe('u1');
    await expect(store.saveWhoopConnection('u2', 42)).rejects.toThrow();

    await store.saveWhoopConnection('u1', 43);
    expect(await store.userForWhoopUser(42)).toBeNull();

    await store.removeWhoopConnection('u1');
    expect(await store.whoopUserId('u1')).toBeNull();
  });
});

describe('parseTrainerRoadCalendarUrl', () => {
  it.each([
    [FEED, FEED],
    ['  webcal://www.trainerroad.com/app/calendar/ical/x  ', 'https://www.trainerroad.com/app/calendar/ical/x'],
    ['http://www.trainerroad.com/app/calendar/ical/x', null],
    ['https://trainerroad.com.evil.example/ical', null],
    ['https://user:pass@www.trainerroad.com/ical', null],
    ['not a url', null],
  ])('%s → %s', (raw, expected) => {
    expect(parseTrainerRoadCalendarUrl(raw)).toBe(expected);
  });
});
