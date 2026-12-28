import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { z } from 'zod';
import { FakeRedis } from '../webhooks/fake-redis.js';

const redis = new FakeRedis();
vi.mock('../../src/utils/redis.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/utils/redis.js')>()),
  getRedisClient: vi.fn(async () => redis),
}));

vi.mock('../../src/clients/intervals.js', () => ({
  IntervalsClient: vi.fn().mockImplementation(function () {
    return {
      getAthleteTimezone: vi.fn().mockResolvedValue('America/Denver'),
      getUnitPreferences: vi.fn().mockResolvedValue({ system: 'metric', weight: 'kg', temperature: 'celsius' }),
    };
  }),
}));

const runRoutineNow = vi.hoisted(() => vi.fn());
vi.mock('../../src/web/routine-run.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/web/routine-run.js')>()),
  runRoutineNow,
}));

const isCalendarFeed = vi.hoisted(() => vi.fn());
vi.mock('../../src/web/trainerroad-check.js', () => ({ isCalendarFeed }));

import { createDatabase, migrateDatabase } from '../../src/db/index.js';
import { user } from '../../src/db/schema.js';
import { RoutineManager } from '../../src/users/routine-manager.js';
import { RoutineStore } from '../../src/users/routines.js';
import { ToolRegistry } from '../../src/tools/index.js';

const SECRET = 'a-long-random-test-secret-0123456789abcdef';
const BASE = 'https://domestique.example';
const FIRE_URL = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';
const ROUTINE_TOOLS = ['list_routines', 'create_routine', 'update_routine', 'pause_routine', 'resume_routine', 'delete_routine', 'run_routine'];
const TRAINERROAD_TOOLS = ['set_trainerroad_calendar', 'remove_trainerroad_calendar'];

type Result = { isError?: boolean; structuredContent: Record<string, any> };
type Tool = { handler: (args: unknown) => Promise<Result>; inputSchema: z.ZodType; outputSchema: z.ZodType; annotations: Record<string, boolean> };

function registeredTools(registry: ToolRegistry): Map<string, Tool> {
  const tools = new Map<string, Tool>();
  const server = {
    registerTool: vi.fn((name: string, config: Omit<Tool, 'handler'>, handler: Tool['handler']) => {
      tools.set(name, { ...config, handler });
    }),
  };
  registry.registerTools(server as unknown as Parameters<typeof registry.registerTools>[0]);
  return tools;
}

describe('routine and TrainerRoad tools', () => {
  let store: RoutineStore;
  let tools: Map<string, Tool>;
  let trainerRoad: { save: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> };

  /** Call a tool, check its output against its schema, and return it. */
  async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
    const tool = tools.get(name)!;
    const input = tool.inputSchema.safeParse(args);
    expect(input.success, input.success ? '' : JSON.stringify(input.error.issues)).toBe(true);
    const result = await tool.handler(input.data);
    if (!result.isError) {
      const parsed = tool.outputSchema.safeParse(result.structuredContent);
      expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    }
    return result;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    redis.strings.clear();
    const db = createDatabase(':memory:');
    await migrateDatabase(db);
    const now = new Date();
    for (const id of ['u1', 'u2']) {
      await db.insert(user).values({ id, name: id, email: `${id}@x.invalid`, emailVerified: false, createdAt: now, updatedAt: now });
    }
    store = new RoutineStore(db, SECRET);
    trainerRoad = { save: vi.fn(), remove: vi.fn(async () => true) };
    const registry = new ToolRegistry({
      intervals: { accessToken: 'k', athleteId: 'i1' },
      settings: {
        routines: new RoutineManager({
          routines: store,
          settings: { whoopUserId: async () => null },
          userId: 'u1',
          uploadsAvailable: true,
          whoopAvailable: true,
        }),
        baseUrl: `${BASE}/`,
        intervals: { directory: { intervalsAccessToken: async () => 'tok' }, athleteId: 'i1' },
        trainerRoad,
      },
    });
    tools = registeredTools(registry);
  });

  it('are registered only with settings, which single-user mode never has', () => {
    for (const name of [...ROUTINE_TOOLS, ...TRAINERROAD_TOOLS]) expect(tools.has(name)).toBe(true);
    const without = registeredTools(new ToolRegistry({ intervals: { accessToken: 'k', athleteId: 'i1' } }));
    for (const name of [...ROUTINE_TOOLS, ...TRAINERROAD_TOOLS]) expect(without.has(name)).toBe(false);
  });

  it('never take a trigger URL or token', () => {
    for (const name of ROUTINE_TOOLS) {
      const shape = (tools.get(name)!.inputSchema as unknown as { shape: Record<string, unknown> }).shape;
      expect(Object.keys(shape)).not.toContain('url');
      expect(Object.keys(shape)).not.toContain('token');
    }
  });

  it('create a draft and give the link to finish it', async () => {
    const { structuredContent: created } = await call('create_routine', { name: 'Ride notes', trigger: 'activity_uploaded', sports: ['Ride', 'VirtualRide'] });
    const id = created.routine.id;
    expect(created).toMatchObject({
      routine: { name: 'Ride notes', sports: ['Ride', 'VirtualRide'], wait_for_whoop: true, status: 'needs_setup' },
      setup_url: `${BASE}/settings/tasks/${id}`,
    });
    expect(created.next_step).toContain(created.setup_url);
    expect(JSON.stringify(created)).not.toContain('token":');

    const { structuredContent: listed } = await call('list_routines');
    expect(listed.routines.map((r: { id: string }) => r.id)).toEqual([id]);
    expect(listed.settings_url).toBe(`${BASE}/settings`);
  });

  it('default to every kind of ride, run and swim', async () => {
    const { structuredContent } = await call('create_routine', { name: 'Analysis', trigger: 'activity_uploaded' });
    expect(structuredContent.routine.sports).toEqual(expect.arrayContaining(['Ride', 'VirtualRide', 'Run', 'TrailRun', 'Swim']));
  });

  it("refuse a Whoop trigger before Whoop is connected, saying where to connect it", async () => {
    const result = await call('create_routine', { name: 'Check-in', trigger: 'whoop_recovery' });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error.message).toContain(`${BASE}/settings`);
  });

  it('reject sports that are not Intervals.icu types', () => {
    const parsed = tools.get('create_routine')!.inputSchema.safeParse({ name: 'X', trigger: 'activity_uploaded', sports: ['Cycling'] });
    expect(parsed.success).toBe(false);
  });

  it('update only what they are given, keeping the URL and token', async () => {
    const created = await store.create('u1', { name: 'Analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FIRE_URL, token: 'tok-1' });
    if (created.status !== 'created') throw new Error('not created');

    const { structuredContent } = await call('update_routine', { id: created.id, name: 'Ride analysis', wait_for_whoop: false });
    expect(structuredContent.routine).toMatchObject({ name: 'Ride analysis', sports: ['Ride'], wait_for_whoop: false, status: 'active' });
    expect(await store.get('u1', created.id)).toMatchObject({ url: FIRE_URL, token: 'tok-1' });
  });

  it('set, keep and remove quiet hours', async () => {
    const quiet_hours = { start: '22:00', end: '07:00' };
    const { structuredContent: created } = await call('create_routine', { name: 'Check-in', trigger: 'activity_uploaded', quiet_hours });
    const id = created.routine.id;
    expect(created.routine.quiet_hours).toEqual(quiet_hours);

    // Left out, they stay.
    expect((await call('update_routine', { id, name: 'Morning check-in' })).structuredContent.routine.quiet_hours).toEqual(quiet_hours);

    const bad = await call('update_routine', { id, quiet_hours: { start: '7am', end: '09:00' } });
    expect(bad.isError).toBe(true);

    expect((await call('update_routine', { id, quiet_hours: null })).structuredContent.routine.quiet_hours).toBeUndefined();
    expect((await store.get('u1', id))?.quietHours).toBeNull();
  });

  it('pause, resume and delete', async () => {
    const { structuredContent: created } = await call('create_routine', { name: 'Analysis', trigger: 'activity_uploaded' });
    const id = created.routine.id;
    expect((await call('pause_routine', { id })).structuredContent.routine.status).toBe('paused');
    expect((await call('resume_routine', { id })).structuredContent.routine.status).toBe('needs_setup');
    expect((await call('delete_routine', { id })).structuredContent).toEqual({ deleted: true, id });
    expect((await call('list_routines')).structuredContent.routines).toEqual([]);
  });

  it("treat another athlete's routine as not found", async () => {
    const other = await store.create('u2', { name: 'Theirs', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FIRE_URL, token: 'tok' });
    if (other.status !== 'created') throw new Error('not created');
    for (const name of ['update_routine', 'pause_routine', 'resume_routine', 'delete_routine', 'run_routine']) {
      const result = await call(name, { id: other.id });
      expect(result.isError).toBe(true);
      expect(result.structuredContent.error).toMatchObject({ category: 'validation' });
      expect(result.structuredContent.error.message).toContain('list_routines');
    }
    expect(await store.get('u2', other.id)).toMatchObject({ name: 'Theirs', paused: false });
  });

  it("won't run a draft, and send the athlete to finish it", async () => {
    const { structuredContent: created } = await call('create_routine', { name: 'Analysis', trigger: 'activity_uploaded' });
    const result = await call('run_routine', { id: created.routine.id });
    expect(result.isError).toBe(true);
    expect(result.structuredContent.error.message).toContain(created.setup_url);
    expect(runRoutineNow).not.toHaveBeenCalled();
  });

  it('run a routine for an activity, from its ID or link', async () => {
    const created = await store.create('u1', { name: 'Analysis', trigger: 'activity_uploaded', sports: ['Ride'], waitForWhoop: true, url: FIRE_URL, token: 'tok-1' });
    if (created.status !== 'created') throw new Error('not created');
    runRoutineNow.mockResolvedValue({ status: 'started', activityId: 'i42' });

    const { structuredContent } = await call('run_routine', { id: created.id, activity_id: 'https://intervals.icu/activities/i42' });
    expect(structuredContent).toMatchObject({ started: true, activity_id: 'i42' });
    expect(runRoutineNow).toHaveBeenCalledWith(
      expect.objectContaining({ athleteId: 'i1' }),
      expect.objectContaining({ url: FIRE_URL, token: 'tok-1' }),
      'i42'
    );

    runRoutineNow.mockResolvedValue({ status: 'rejected', httpStatus: 401 });
    const rejected = await call('run_routine', { id: created.id });
    expect(rejected.isError).toBe(true);
    expect(rejected.structuredContent.error).toMatchObject({ can_retry: false });
    expect(rejected.structuredContent.error.message).toContain(`${BASE}/settings/tasks/${created.id}`);

    // Refused before starting: safe to repeat. No answer: it may have started.
    runRoutineNow.mockResolvedValue({ status: 'failed', httpStatus: 429 });
    expect((await call('run_routine', { id: created.id })).structuredContent.error).toMatchObject({ can_retry: true });
    runRoutineNow.mockResolvedValue({ status: 'failed' });
    expect((await call('run_routine', { id: created.id })).structuredContent.error).toMatchObject({ can_retry: false });

    const bad = await call('run_routine', { id: created.id, activity_id: 'not an id' });
    expect(bad.structuredContent.error.message).toContain('activity_id');
  });

  it('check the TrainerRoad feed before saving it', async () => {
    const url = 'https://www.trainerroad.com/app/calendar/ical/abc';
    const notTr = await call('set_trainerroad_calendar', { url: 'https://example.com/cal.ics' });
    expect(notTr.isError).toBe(true);
    expect(isCalendarFeed).not.toHaveBeenCalled();

    isCalendarFeed.mockResolvedValue(false);
    expect((await call('set_trainerroad_calendar', { url })).isError).toBe(true);
    expect(trainerRoad.save).not.toHaveBeenCalled();

    isCalendarFeed.mockResolvedValue(true);
    expect((await call('set_trainerroad_calendar', { url })).structuredContent).toMatchObject({ saved: true });
    expect(trainerRoad.save).toHaveBeenCalledWith(url);

    expect((await call('remove_trainerroad_calendar')).structuredContent).toMatchObject({ removed: true });
  });

  it('mark which tools only touch Domestique and which reach out', () => {
    expect(tools.get('list_routines')!.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(tools.get('delete_routine')!.annotations).toMatchObject({ destructiveHint: true, openWorldHint: false });
    expect(tools.get('run_routine')!.annotations).toMatchObject({ idempotentHint: false, openWorldHint: true });
  });

  it('mark tools that overwrite what the athlete saved as destructive, and toggles as not', () => {
    expect(tools.get('update_routine')!.annotations).toMatchObject({ destructiveHint: true });
    expect(tools.get('set_trainerroad_calendar')!.annotations).toMatchObject({ destructiveHint: true });
    expect(tools.get('pause_routine')!.annotations).toMatchObject({ destructiveHint: false });
    expect(tools.get('resume_routine')!.annotations).toMatchObject({ destructiveHint: false });
  });
});
