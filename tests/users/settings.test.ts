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
    expect(await store.get('u1')).toEqual({ trainerroadCalendarUrl: null, trainerroadSports: null, garminApiKey: null });
  });

  it('saves, reads and removes the TrainerRoad feed, encrypted at rest', async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);

    expect((await store.get('u1')).trainerroadCalendarUrl).toBe(FEED);
    const [row] = await db.select().from(userSettings);
    expect(row.trainerroadCalendarUrl).not.toContain('secret-feed-token');

    await store.setTrainerRoadCalendarUrl('u1', null);
    expect((await store.get('u1')).trainerroadCalendarUrl).toBeNull();
  });

  it('saves the sports TrainerRoad plans, and keeps them when the calendar link changes', async () => {
    await store.setTrainerRoadSports('u1', ['cycling']);
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    expect((await store.get('u1')).trainerroadSports).toEqual(['cycling']);
    expect((await store.get('u2')).trainerroadSports).toBeNull();

    await store.setTrainerRoadSports('u1', null);
    expect((await store.get('u1')).trainerroadSports).toBeNull();
  });

  it("keeps athletes' settings apart", async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    expect((await store.get('u2')).trainerroadCalendarUrl).toBeNull();
  });

  it('reads a feed encrypted with another secret as unset, instead of failing', async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    expect(await new UserSettingsStore(db, 'another-secret-0123456789abcdefghij').get('u1')).toEqual({
      trainerroadCalendarUrl: null,
      trainerroadSports: null,
      garminApiKey: null,
    });
  });

  it('saves, reads and removes the Garmin API key, encrypted at rest, beside the TrainerRoad feed', async () => {
    await store.setTrainerRoadCalendarUrl('u1', FEED);
    await store.setGarminApiKey('u1', 'garmin-secret-key');

    expect(await store.get('u1')).toEqual({ trainerroadCalendarUrl: FEED, trainerroadSports: null, garminApiKey: 'garmin-secret-key' });
    const [row] = await db.select().from(userSettings);
    expect(row.garminApiKey).not.toContain('garmin-secret-key');
    expect((await store.get('u2')).garminApiKey).toBeNull();

    await store.setGarminApiKey('u1', null);
    expect(await store.get('u1')).toEqual({ trainerroadCalendarUrl: FEED, trainerroadSports: null, garminApiKey: null });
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
