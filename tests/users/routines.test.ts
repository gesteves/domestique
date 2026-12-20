import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { createDatabase, migrateDatabase, type Database } from '../../src/db/index.js';
import { routine, user } from '../../src/db/schema.js';
import { DEFAULT_ROUTINE_SPORTS, MAX_ROUTINES, RoutineStore, parseRoutineUrl, type RoutineInput } from '../../src/users/routines.js';

const SECRET = 'a-long-random-test-secret-0123456789abcdef';
const URL_1 = 'https://api.anthropic.com/v1/claude_code/routines/trig_123/fire';
const URL_2 = 'https://api.anthropic.com/v1/claude_code/routines/trig_456/fire';

const analysis: RoutineInput = {
  name: 'Workout analysis',
  trigger: 'activity_uploaded',
  sports: ['Ride', 'VirtualRide', 'Run', 'Swim'],
  waitForWhoop: true,
  quietHours: null,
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
    const second = await store.create('u1', { name: 'Morning check-in', trigger: 'whoop_recovery', sports: ['Ride'], waitForWhoop: true, url: URL_2, token: 'tok-2' });
    expect(first.status).toBe('created');

    const listed = await store.list('u1');
    expect(listed.map((r) => [r.name, r.trigger, r.sports, r.waitForWhoop, r.url, r.token])).toEqual([
      ['Workout analysis', 'activity_uploaded', ['Ride', 'VirtualRide', 'Run', 'Swim'], true, URL_1, 'tok-1'],
      // Only activity routines keep sports and wait for Whoop.
      ['Morning check-in', 'whoop_recovery', [], false, URL_2, 'tok-2'],
    ]);
    expect(second.status === 'created' && (await store.withTrigger('u1', 'whoop_recovery')).map((r) => r.id)).toEqual([
      second.status === 'created' ? second.id : null,
    ]);

    const rows = await db.select().from(routine);
    expect(rows.every((row) => !row.token!.includes('tok-'))).toBe(true);
  });

  it('needs a token for a new routine', async () => {
    expect(await store.create('u1', { ...analysis, token: undefined })).toEqual({ status: 'no_token' });
  });

  it(`stops at ${MAX_ROUTINES} routines per athlete`, async () => {
    for (let i = 0; i < MAX_ROUTINES; i++) expect((await store.create('u1', analysis)).status).toBe('created');
    expect(await store.create('u1', analysis)).toEqual({ status: 'limit' });
    expect((await store.create('u2', analysis)).status).toBe('created');
  });

  it(`never goes past ${MAX_ROUTINES}, even with several adds at once`, async () => {
    for (let i = 0; i < MAX_ROUTINES - 1; i++) await store.create('u1', analysis);
    const results = await Promise.all([1, 2, 3].map(() => store.create('u1', analysis)));
    expect(results.filter((r) => r.status === 'created')).toHaveLength(1);
    expect(await store.list('u1')).toHaveLength(MAX_ROUTINES);
  });

  it('updates a routine, keeping the saved token when none is given', async () => {
    const created = await store.create('u1', analysis);
    if (created.status !== 'created') throw new Error('not created');

    expect(await store.update('u1', created.id, { ...analysis, name: 'Ride notes', sports: ['Ride'], url: URL_2, token: undefined })).toBe(true);
    expect(await store.get('u1', created.id)).toMatchObject({ name: 'Ride notes', sports: ['Ride'], url: URL_2, token: 'tok-1' });

    await store.update('u1', created.id, { ...analysis, token: 'tok-new' });
    expect((await store.get('u1', created.id))?.token).toBe('tok-new');

    await store.update('u1', created.id, { ...analysis, waitForWhoop: false });
    expect((await store.get('u1', created.id))?.waitForWhoop).toBe(false);
  });

  it('saves quiet hours, and removes them', async () => {
    const quietHours = { start: '22:00', end: '07:00' };
    const created = await store.create('u1', { ...analysis, quietHours });
    if (created.status !== 'created') throw new Error('not created');
    expect((await store.get('u1', created.id))?.quietHours).toEqual(quietHours);
    expect((await store.active('u1'))[0]?.quietHours).toEqual(quietHours);

    await store.update('u1', created.id, { ...analysis, quietHours: { start: '21:30', end: '06:00' } });
    expect((await store.get('u1', created.id))?.quietHours).toEqual({ start: '21:30', end: '06:00' });

    await store.update('u1', created.id, { ...analysis, quietHours: null });
    expect((await store.get('u1', created.id))?.quietHours).toBeNull();
  });

  it('adds a draft with no URL or token, which no trigger starts until it has both', async () => {
    const { url: _url, token: _token, ...fields } = analysis;
    const created = await store.create('u1', fields);
    if (created.status !== 'created') throw new Error('not created');

    expect(await store.get('u1', created.id)).toMatchObject({ url: null, token: '', needsSetup: true, tokenUnreadable: false });
    expect(await store.active('u1')).toEqual([]);
    const [row] = await db.select().from(routine);
    expect([row.url, row.token]).toEqual([null, null]);

    // A change without them keeps it a draft; the athlete's URL and token finish it.
    await store.update('u1', created.id, { ...fields, name: 'Ride notes' });
    expect(await store.get('u1', created.id)).toMatchObject({ name: 'Ride notes', needsSetup: true });
    await store.update('u1', created.id, { ...fields, url: URL_1, token: 'tok-1' });
    expect(await store.get('u1', created.id)).toMatchObject({ url: URL_1, token: 'tok-1', needsSetup: false });
    expect((await store.active('u1')).map((r) => r.id)).toEqual([created.id]);
  });

  it('keeps the saved URL and token when a change leaves them out', async () => {
    const created = await store.create('u1', analysis);
    if (created.status !== 'created') throw new Error('not created');
    const { url: _url, token: _token, ...fields } = analysis;

    await store.update('u1', created.id, { ...fields, trigger: 'whoop_sleep' });
    expect(await store.get('u1', created.id)).toMatchObject({ trigger: 'whoop_sleep', url: URL_1, token: 'tok-1', needsSetup: false });
  });

  it('pauses and resumes a routine, leaving it out of its trigger while paused', async () => {
    const created = await store.create('u1', analysis);
    if (created.status !== 'created') throw new Error('not created');
    expect((await store.get('u1', created.id))?.paused).toBe(false);

    expect(await store.setPaused('u1', created.id, true)).toBe(true);
    expect(await store.get('u1', created.id)).toMatchObject({ paused: true, name: 'Workout analysis', token: 'tok-1' });
    expect(await store.list('u1')).toHaveLength(1);
    expect(await store.withTrigger('u1', 'activity_uploaded')).toEqual([]);

    // Editing a paused routine keeps it paused.
    await store.update('u1', created.id, { ...analysis, name: 'Ride notes', token: undefined });
    expect((await store.get('u1', created.id))?.paused).toBe(true);

    expect(await store.setPaused('u1', created.id, false)).toBe(true);
    expect((await store.withTrigger('u1', 'activity_uploaded')).map((r) => r.id)).toEqual([created.id]);
  });

  it("keeps athletes' routines apart", async () => {
    const created = await store.create('u1', analysis);
    if (created.status !== 'created') throw new Error('not created');

    expect(await store.list('u2')).toEqual([]);
    expect(await store.get('u2', created.id)).toBeNull();
    expect(await store.update('u2', created.id, { ...analysis, name: 'Hijacked' })).toBe(false);
    expect(await store.delete('u2', created.id)).toBe(false);
    expect(await store.setPaused('u2', created.id, true)).toBe(false);
    expect(await store.get('u1', created.id)).toMatchObject({ name: 'Workout analysis', paused: false });

    expect(await store.delete('u1', created.id)).toBe(true);
    expect(await store.list('u1')).toEqual([]);
  });

  it("marks a token it can't decrypt, keeps the other routines, and leaves it out of triggers", async () => {
    await store.create('u1', analysis);
    const other = new RoutineStore(db, 'another-secret-0123456789abcdefghij');
    await other.create('u1', { ...analysis, name: 'Readable', token: 'tok-ok' });

    const listed = await other.list('u1');
    expect(listed.map((r) => [r.name, r.token, r.tokenUnreadable])).toEqual([
      ['Workout analysis', '', true],
      ['Readable', 'tok-ok', false],
    ]);
    expect((await other.withTrigger('u1', 'activity_uploaded')).map((r) => r.name)).toEqual(['Readable']);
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
      // 0002 saved the broad sports; 0003 turns them into every Intervals.icu type of each.
      sports: [...DEFAULT_ROUTINE_SPORTS],
      // 0004: tasks saved before it keep waiting for Whoop, as they always did.
      waitForWhoop: true,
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

describe('the sport types migration', () => {
  it("turns each upload task's broad sports into every Intervals.icu type of each", async () => {
    const real = join(process.cwd(), 'src/db/migrations');
    const before = mkdtempSync(join(tmpdir(), 'domestique-migrations-'));
    cpSync(real, before, { recursive: true });
    const journal = JSON.parse(readFileSync(join(before, 'meta/_journal.json'), 'utf8'));
    const index = journal.entries.findIndex((e: { tag: string }) => e.tag === '0003_task_sport_types');
    journal.entries = journal.entries.slice(0, index);
    writeFileSync(join(before, 'meta/_journal.json'), JSON.stringify(journal));

    const db = createDatabase(':memory:');
    await migrate(db, { migrationsFolder: before });
    await addUsers(db, 'u1');
    const insert = (id: string, trigger: string, sports: string | null) =>
      db.$client.execute({
        sql: 'INSERT INTO routine (id, user_id, name, trigger, sports, url, token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        args: [id, 'u1', id, trigger, sports, URL_1, 'encrypted', Date.now(), Date.now()],
      });
    await insert('a', 'activity_uploaded', '["Running","Strength"]');
    await insert('b', 'activity_uploaded', '["Hiking"]');
    await insert('c', 'whoop_recovery', null);

    await migrateDatabase(db);

    const rows = await db.$client.execute('SELECT id, sports FROM routine ORDER BY id');
    const sports = Object.fromEntries(rows.rows.map((r) => [r.id, r.sports === null ? null : JSON.parse(String(r.sports))]));
    expect(sports).toEqual({
      a: ['Run', 'VirtualRun', 'TrailRun', 'WeightTraining', 'Workout', 'Crossfit', 'HighIntensityIntervalTraining', 'Elliptical', 'StairStepper', 'Pilates', 'Yoga', 'RockClimbing'],
      b: ['Walk', 'Hike', 'Snowshoe'],
      c: null,
    });
  });
});

describe('parseRoutineUrl', () => {
  it.each([
    [URL_1, URL_1],
    ['https://api.anthropic.com/v1/claude_code/routines/trig_123', null],
    ['https://example.com/v1/claude_code/routines/trig_123/fire', null],
    ['http://api.anthropic.com/v1/claude_code/routines/trig_123/fire', null],
    ['https://user:pass@api.anthropic.com/v1/claude_code/routines/trig_123/fire', null],
    ['https://api.anthropic.com:8443/v1/claude_code/routines/trig_123/fire', null],
    // The default port is the same URL.
    ['https://api.anthropic.com:443/v1/claude_code/routines/trig_123/fire', 'https://api.anthropic.com/v1/claude_code/routines/trig_123/fire'],
  ])('%s → %s', (raw, expected) => {
    expect(parseRoutineUrl(raw)).toBe(expected);
  });
});
