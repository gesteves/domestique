import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '../../src/tools/index.js';
import { buildInstructions } from '../../src/tools/instructions.js';
import { MAX_RESULT_CHARACTERS } from '../../src/utils/response-builder.js';

// The real clients, with only the network stubbed: what a failed request
// means for the model depends on every layer in between.

type Result = { isError?: boolean; structuredContent: { error: Record<string, unknown> } & Record<string, unknown> };
type Handler = (args: unknown) => Promise<Result>;

const TIMEOUT = () => Object.assign(new Error('aborted'), { name: 'TimeoutError' });

function collect(config: Record<string, unknown> = {}) {
  const handlers = new Map<string, Handler>();
  const configs = new Map<string, { annotations: { readOnlyHint?: boolean; idempotentHint?: boolean } }>();
  const registry = new ToolRegistry({ intervals: { accessToken: 'k', athleteId: 'i1' }, ...config } as never);
  registry.registerTools({
    registerTool: (name: string, toolConfig: never, handler: Handler) => {
      handlers.set(name, handler);
      configs.set(name, toolConfig);
    },
  } as never);
  return { registry, handlers, configs };
}

let onWrite: () => Promise<Response>;

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: unknown, init?: RequestInit) =>
      (init?.method ?? 'GET') === 'GET'
        ? Response.json({ id: 'i1', timezone: 'UTC', athlete: { id: 'i1', timezone: 'UTC' }, icu_athlete_id: 'i1' })
        : onWrite()
    )
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a write with no clear answer', () => {
  const comment = { activity_id: 'i5', comment: 'Felt good' };
  const call = async (tool: string, args: unknown) => (await collect().handlers.get(tool)!(args)).structuredContent.error;

  it.each([
    ['add_activity_comment', comment, 'get_workout_details'],
    ['log_activity', { sport: 'strength', name: 'Gym', duration_minutes: 30 }, 'search_activities'],
    ['create_calendar_event', { category: 'note', start_date: '2026-01-05', name: 'Trip' }, 'get_upcoming_activities'],
  ])("%s isn't offered as retryable, and says where to check", async (tool, args, checkWith) => {
    onWrite = async () => {
      throw TIMEOUT();
    };
    const error = await call(tool, args);
    expect(error).toMatchObject({ can_retry: false, message: expect.stringContaining('may or may not have been saved') });
    expect(error.how_to_fix).toContain(checkWith);
    expect(JSON.stringify(error)).not.toMatch(/try again/i);
  });

  it('is retryable when Intervals.icu turned the request away', async () => {
    onWrite = async () => new Response('', { status: 429 });
    expect(await call('add_activity_comment', comment)).toMatchObject({ can_retry: true, category: 'rate_limit' });
  });

  it('stays retryable for a tool that can be repeated safely', async () => {
    onWrite = async () => {
      throw TIMEOUT();
    };
    expect(await call('update_activity', { activity_id: 'i5', name: 'Ride' })).toMatchObject({ can_retry: true });
  });
});

describe('an unexpected error', () => {
  it("doesn't put the code's own message in the result", async () => {
    const { registry, handlers } = collect();
    const tools = registry as unknown as Record<string, Record<string, unknown>>;
    tools.currentTools.getAthleteProfile = vi.fn().mockRejectedValue(new TypeError("reading 'timezone'"));
    tools.planningTools.logActivity = vi.fn().mockRejectedValue(new TypeError("reading 'timezone'"));

    const read = await handlers.get('get_athlete_profile')!({});
    const write = await handlers.get('log_activity')!({});

    expect(JSON.stringify([read, write])).not.toContain('timezone');
    expect(read.structuredContent.error).toMatchObject({ can_retry: true, category: 'internal' });
    expect(write.structuredContent.error).toMatchObject({ can_retry: false });
  });
});

describe('a result longer than clients take', () => {
  it('is an error that says how to narrow the request', async () => {
    const { registry, handlers } = collect();
    const tools = registry as unknown as Record<string, Record<string, unknown>>;
    tools.historicalTools.getActivityHistory = vi.fn().mockResolvedValue({
      period: { start_date: '2026-01-01', end_date: '2026-06-30', days: 181 },
      workouts: [{ id: 'i1', description: 'x'.repeat(MAX_RESULT_CHARACTERS) }],
      annotations: [],
    });

    const result = await handlers.get('get_activity_history')!({ oldest: '2026-01-01' });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.error).toMatchObject({ can_retry: false, category: 'validation' });
    expect(result.structuredContent.error.how_to_fix).toContain('shorter date range');
  });
});

describe('server instructions', () => {
  const everything = {
    whoop: { accessToken: 't', refreshToken: 't', clientId: 't', clientSecret: 't' },
    trainerroad: { calendarUrl: 'https://test.com' },
    coach: { apiKey: 'k' },
  };

  it.each([
    ['everything connected', everything],
    ['only Intervals.icu', {}],
  ])('name only registered tools with %s', (_name, config) => {
    const { registry, handlers } = collect(config);
    const named = registry.getInstructions().match(/\b(get|search|create|update|delete|post|log|sync|set)_[a-z_]+/g)!;
    expect(named.length).toBeGreaterThan(5);
    for (const tool of named) expect(handlers.has(tool), tool).toBe(true);
  });

  it("don't mention services the athlete hasn't connected", () => {
    expect(collect().registry.getInstructions()).not.toMatch(/whoop|trainerroad|coach/i);
  });

  it('fit where older Claude Code versions cut them', () => {
    expect(buildInstructions({ hasWhoop: true, hasTrainerRoad: true, hasCoach: true }).length).toBeLessThan(2_048);
  });
});
