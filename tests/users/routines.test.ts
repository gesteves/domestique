import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDatabase, migrateDatabase, type Database } from '../../src/db/index.js';
import { routine, user } from '../../src/db/schema.js';
import { MAX_ROUTINES, RoutineStore, parseRoutineUrl, type RoutineInput } from '../../src/users/routines.js';

const SECRET = 'a-long-random-test-secret-0123456789abcdef';
const URL_1 = 'https://api.anthropic.com/v1/claude_code/routines/trig_123/fire';
const URL_2 = 'https://api.anthropic.com/v1/claude_code/routines/trig_456/fire';

const analysis: RoutineInput = {
  name: 'Workout analysis',
  trigger: 'activity_uploaded',
  sports: ['Cycling', 'Running', 'Swimming'],
  url: URL_1,
  token: 'tok-1',
};

async function addUsers(db: Database, ...ids: string[]) {
  const now = new Date();
  for (const id of ids) {
    await db.insert(user).values({ id, name: id, email: `${id}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
  }
}

describe('RoutineStore', () => {
  let db: Database;
  let store: RoutineStore;

  beforeEach(async () => {
    db = createDatabase(':memory:');
    await migrateDatabase(db);
    await addUsers(db, 'u1', 'u2');
    store = new RoutineStore(db, SECRET);
  });

  it('adds and lists routines, oldest first, with tokens encrypted at rest', async () => {
    expect(await store.list('u1')).toEqual([]);
    const first = await store.create('u1', analysis);
    const second = await store.create('u1', { name: 'Morning check-in', trigger: 'whoop_recovery', sports: ['Cycling'], url: URL_2, token: 'tok-2' });
    expect(first.status).toBe('created');

    const listed = await store.list('u1');
    expect(listed.map((r) => [r.name, r.trigger, r.sports, r.url, r.token])).toEqual([
      ['Workout analysis', 'activity_uploaded', ['Cycling', 'Running', 'Swimming'], URL_1, 'tok-1'],
      // Only activity routines keep sports.
      ['Morning check-in', 'whoop_recovery', [], URL_2, 'tok-2'],
    ]);
    expect(second.status === 'created' && (await store.withTrigger('u1', 'whoop_recovery')).map((r) => r.id)).toEqual([
      second.status === 'created' ? second.id : null,
    ]);

    const rows = await db.select().from(routine);
    expect(rows.every((row) => !row.token.includes('tok-'))).toBe(true);
  });

  it('needs a token for a new routine', async () => {
    expect(await store.create('u1', { ...analysis, token: undefined })).toEqual({ status: 'no_token' });
  });

  it(`stops at ${MAX_ROUTINES} routines per athlete`, async () => {
    for (let i = 0; i < MAX_ROUTINES; i++) expect((await store.create('u1', analysis)).status).toBe('created');
    expect(await store.create('u1', analysis)).toEqual({ status: 'limit' });
    expect((await store.create('u2', analysis)).status).toBe('created');
  });

  it('updates a routine, keeping the saved token when none is given', async () => {
    const created = await store.create('u1', analysis);
    if (created.status !== 'created') throw new Error('not created');

    expect(await store.update('u1', created.id, { ...analysis, name: 'Ride notes', sports: ['Cycling'], url: URL_2, token: undefined })).toBe(true);
    expect(await store.get('u1', created.id)).toMatchObject({ name: 'Ride notes', sports: ['Cycling'], url: URL_2, token: 'tok-1' });

    await store.update('u1', created.id, { ...analysis, token: 'tok-new' });
    expect((await store.get('u1', created.id))?.token).toBe('tok-new');
  });

  it("keeps athletes' routines apart", async () => {
    const created = await store.create('u1', analysis);
    if (created.status !== 'created') throw new Error('not created');

    expect(await store.list('u2')).toEqual([]);
    expect(await store.get('u2', created.id)).toBeNull();
    expect(await store.update('u2', created.id, { ...analysis, name: 'Hijacked' })).toBe(false);
    expect(await store.delete('u2', created.id)).toBe(false);
    expect((await store.get('u1', created.id))?.name).toBe('Workout analysis');

    expect(await store.delete('u1', created.id)).toBe(true);
    expect(await store.list('u1')).toEqual([]);
  });

  it('cannot read tokens encrypted with another secret', async () => {
    await store.create('u1', analysis);
    await expect(new RoutineStore(db, 'another-secret-0123456789abcdefghij').list('u1')).rejects.toThrow();
  });
});

describe('the routine migration', () => {
  it("turns each athlete's saved analysis routine into their first task", async () => {
    const real = join(process.cwd(), 'src/db/migrations');
    // The migrations before routines existed.
    const before = mkdtempSync(join(tmpdir(), 'domestique-migrations-'));
    cpSync(real, before, { recursive: true });
    const journal = JSON.parse(readFileSync(join(before, 'meta/_journal.json'), 'utf8'));
    const routineMigration = journal.entries.findIndex((e: { tag: string }) => e.tag === '0002_claude_tasks');
    journal.entries = journal.entries.slice(0, routineMigration);
    writeFileSync(join(before, 'meta/_journal.json'), JSON.stringify(journal));

    const db = createDatabase(':memory:');
    await migrate(db, { migrationsFolder: before });
    await addUsers(db, 'u1', 'u2', 'u3');
    const store = new RoutineStore(db, SECRET);
    // An encrypted token, as the settings store saved it.
    const token = await (await import('better-auth/crypto')).symmetricEncrypt({ key: SECRET, data: 'old-token' });
    const now = Date.now();
    await db.$client.execute({
      sql: 'INSERT INTO user_settings (user_id, trainerroad_calendar_url, analysis_routine_url, analysis_routine_token, updated_at) VALUES (?, ?, ?, ?, ?)',
      args: ['u1', null, URL_1, token, now],
    });
    await db.$client.execute({
      sql: 'INSERT INTO user_settings (user_id, trainerroad_calendar_url, analysis_routine_url, analysis_routine_token, updated_at) VALUES (?, ?, ?, ?, ?)',
      args: ['u2', 'encrypted-feed', null, null, now],
    });

    await migrateDatabase(db);

    const [migrated] = await store.list('u1');
    expect(migrated).toMatchObject({
      name: 'Workout analysis',
      trigger: 'activity_uploaded',
      sports: ['Cycling', 'Running', 'Swimming'],
      url: URL_1,
      token: 'old-token',
    });
    expect(migrated.id).toMatch(/^[0-9a-f]{32}$/);
    expect(await store.list('u2')).toEqual([]);
    expect(await store.list('u3')).toEqual([]);
    const columns = await db.$client.execute('PRAGMA table_info(user_settings)');
    expect(columns.rows.map((r) => r.name)).not.toContain('analysis_routine_url');
  });
});

describe('parseRoutineUrl', () => {
  it.each([
    [URL_1, URL_1],
    ['https://api.anthropic.com/v1/claude_code/routines/trig_123', null],
    ['https://example.com/v1/claude_code/routines/trig_123/fire', null],
    ['http://api.anthropic.com/v1/claude_code/routines/trig_123/fire', null],
  ])('%s → %s', (raw, expected) => {
    expect(parseRoutineUrl(raw)).toBe(expected);
  });
});
