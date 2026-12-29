import { describe, it, expect, vi } from 'vitest';
import type { z } from 'zod';
import { ToolRegistry } from '../../src/tools/index.js';

vi.mock('../../src/clients/intervals.js', () => ({
  IntervalsClient: vi.fn().mockImplementation(function () {
    return {};
  }),
}));

function captureInputSchemas(): Map<string, z.ZodType> {
  const schemas = new Map<string, z.ZodType>();
  const server = {
    registerTool: vi.fn((name: string, config: { inputSchema: z.ZodType }) => {
      schemas.set(name, config.inputSchema);
    }),
  };
  const registry = new ToolRegistry({ intervals: { accessToken: 'k', athleteId: 'i1' } });
  registry.registerTools(server as unknown as Parameters<typeof registry.registerTools>[0]);
  return schemas;
}

describe('ID inputs that end up in Intervals.icu URL paths', () => {
  const schemas = captureInputSchemas();

  const cases: Array<[string, string, Record<string, unknown>]> = [
    ['get_workout_details', 'activity_id', {}],
    ['update_activity', 'activity_id', { name: 'x' }],
    ['set_workout_intervals', 'activity_id', { intervals: [] }],
    ['delete_workout', 'event_id', {}],
    ['update_workout', 'event_id', {}],
    ['update_calendar_event', 'event_id', {}],
    ['delete_calendar_event', 'event_id', {}],
    ['add_activity_comment', 'activity_id', { comment: 'x' }],
  ];

  it.each(cases)('%s rejects a path-traversal %s', (tool, field, extra) => {
    const schema = schemas.get(tool)!;
    expect(schema).toBeDefined();
    for (const bad of ['../athlete/i123', 'i1?x=1', 'i1#frag', '1/2', '']) {
      expect(schema.safeParse({ ...extra, [field]: bad }).success, `${tool} accepted ${JSON.stringify(bad)}`).toBe(false);
    }
  });

  it.each(cases)('%s accepts a normal %s', (tool, field, extra) => {
    const schema = schemas.get(tool)!;
    const id = field === 'activity_id' ? 'i111325719' : '98765432';
    const result = schema.safeParse({ ...extra, [field]: id });
    // Only assert the ID itself isn't what fails validation.
    const idIssues = result.success ? [] : result.error.issues.filter((i) => i.path[0] === field);
    expect(idIssues).toEqual([]);
  });
});

describe('tool inputs', () => {
  const schemas = captureInputSchemas();

  it('reject an argument the tool does not take, so a misnamed one is an error', () => {
    const result = schemas.get('get_power_curve')!.safeParse({ oldest: '2026-01-01', sports: 'cycling' });
    expect(result.success).toBe(false);
    expect(result.success ? [] : result.error.issues.map((i) => i.code)).toContain('unrecognized_keys');
  });

  it('cap free text, so one oversized value never reaches a tool', () => {
    const schema = schemas.get('create_workout')!;
    const base = { sport: 'cycling', scheduled_for: '2026-01-01', structure: 'x' };
    expect(schema.safeParse(base).success).toBe(true);
    expect(schema.safeParse({ ...base, structure: 'x'.repeat(4_001) }).success).toBe(false);
  });
});

describe('tool annotations', () => {
  const annotations = new Map<string, Record<string, unknown>>();
  const server = {
    registerTool: vi.fn((name: string, config: { annotations: Record<string, unknown> }) => {
      annotations.set(name, config.annotations);
    }),
  };
  const registry = new ToolRegistry({ intervals: { accessToken: 'k', athleteId: 'i1' } });
  registry.registerTools(server as unknown as Parameters<typeof registry.registerTools>[0]);

  it('mark every update that overwrites fields as destructive', () => {
    for (const tool of ['update_workout', 'update_calendar_event', 'update_activity', 'set_workout_intervals', 'update_sports_settings']) {
      expect(annotations.get(tool), tool).toMatchObject({ destructiveHint: true });
    }
  });

  it("don't call set_workout_intervals idempotent, since merging can add the intervals twice", () => {
    expect(annotations.get('set_workout_intervals')).toMatchObject({ idempotentHint: false });
  });

  it('mark log_wellness destructive: it replaces ratings and custom fields', () => {
    expect(annotations.get('log_wellness')).toMatchObject({ destructiveHint: true, readOnlyHint: false });
  });
});
