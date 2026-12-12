import { describe, it, expect, beforeEach } from 'vitest';
import { createAuth } from '../../src/auth/better-auth.js';
import { isAthleteAllowed, normalizeAthleteId } from '../../src/auth/allowlist.js';
import { createDatabase, migrateDatabase, type Database } from '../../src/db/index.js';
import { account, user } from '../../src/db/schema.js';
import { UserDirectory } from '../../src/users/directory.js';

describe('normalizeAthleteId', () => {
  it.each([
    ['i123', 'i123'],
    ['I123', 'i123'],
    ['123', 'i123'],
    [123, 'i123'],
    [' i123 ', 'i123'],
    [undefined, ''],
  ])('normalizes %j to %j', (raw, expected) => {
    expect(normalizeAthleteId(raw)).toBe(expected);
  });
});

describe('UserDirectory', () => {
  let db: Database;
  let directory: UserDirectory;

  beforeEach(async () => {
    db = createDatabase(':memory:');
    await migrateDatabase(db);
    const auth = createAuth({
      baseUrl: 'http://localhost:3000',
      secret: 'a-long-random-test-secret-0123456789abcdef',
      db,
      intervals: { clientId: 'cid', clientSecret: 'csecret' },
      ownerAthleteId: 'i1',
    });
    directory = new UserDirectory(db, auth, '1');
  });

  /** A signed-in athlete, as Better Auth stores one. */
  async function addMember(userId: string, athleteId: string) {
    const now = new Date();
    await db.insert(user).values({ id: userId, name: userId, email: `${athleteId}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
    await db.insert(account).values({ id: `acct-${userId}`, accountId: athleteId, providerId: 'intervals', userId, createdAt: now, updatedAt: now });
  }

  it('always allows the owner, and others only while invited', async () => {
    expect(await isAthleteAllowed(db, 'i1', '1')).toBe(true);
    expect(await isAthleteAllowed(db, 'i2', '1')).toBe(false);
    await directory.addInvite('2');
    expect(await isAthleteAllowed(db, '2', '1')).toBe(true);
    expect(await isAthleteAllowed(db, '', '1')).toBe(false);
  });

  it('keeps an invite note to a sensible length', async () => {
    await directory.addInvite('2', `  ${'n'.repeat(500)}  `);
    expect((await directory.listInvites())[0].note).toHaveLength(200);
  });

  it('refuses invalid IDs and the owner as invites', async () => {
    expect(await directory.addInvite('not-an-id')).toBe('invalid');
    expect(await directory.addInvite('i1')).toBe('owner');
    expect(await directory.addInvite('2')).toBe('ok');
    await directory.removeInvite('i2');
    expect(await directory.listInvites()).toEqual([]);
  });

  it('updates the note when an athlete is invited again', async () => {
    await directory.addInvite('i2', 'first');
    await directory.addInvite('I2', ' second ');
    expect(await directory.listInvites()).toEqual([expect.objectContaining({ athleteId: 'i2', note: 'second', joined: false })]);
  });

  it('has no principal for the owner until they sign in', async () => {
    expect(await directory.principalForAthlete('1')).toBeNull();
    expect(await directory.principalForKey('owner')).toBeNull();

    await addMember('owner-user', 'i1');
    const owner = { key: 'owner', userId: 'owner-user', athleteId: 'i1', isOwner: true };
    expect(await directory.principalForAthlete('1')).toEqual(owner);
    expect(await directory.principalForKey('owner')).toEqual(owner);
  });

  it('keys the owner as owner once signed in, and friends by user ID', async () => {
    await addMember('owner-user', 'i1');
    await directory.addInvite('i2');
    await addMember('friend-user', 'i2');

    expect(await directory.principalForUser('owner-user')).toEqual({ key: 'owner', userId: 'owner-user', athleteId: 'i1', isOwner: true });
    expect(await directory.principalForAthlete('i2')).toEqual({ key: 'friend-user', userId: 'friend-user', athleteId: 'i2', isOwner: false });
    expect(await directory.listInvites()).toEqual([expect.objectContaining({ athleteId: 'i2', joined: true })]);
    expect((await directory.listMembers()).map((m) => [m.athleteId, m.isOwner])).toEqual([
      ['i1', true],
      ['i2', false],
    ]);
  });

  it('has no principal for an athlete whose invite was withdrawn, or who never signed in', async () => {
    await directory.addInvite('i2');
    await addMember('friend-user', 'i2');
    await directory.removeInvite('i2');

    expect(await directory.principalForUser('friend-user')).toBeNull();
    expect(await directory.principalForAthlete('i2')).toBeNull();
    expect(await directory.principalForAthlete('i3')).toBeNull();
    expect(await directory.principalForUser('nobody')).toBeNull();
  });

  it('has no Intervals.icu token for an athlete who never signed in', async () => {
    expect(await directory.intervalsAccessToken('i2')).toBeNull();
  });
});
